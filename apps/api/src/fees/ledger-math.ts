import { LedgerEntryType } from "@prisma/client";

// v0.10 step 2 review, item 3 — these functions take PRE-AGGREGATED rows
// from the DB (one GROUP BY query, see FeesService.getLedger), never raw
// entry rows: the aggregate is the source of truth, this is just the sign
///distribution math layered on top of it. `effectiveTermId` is
// COALESCE(le.term_id, reversed.term_id) computed in that SQL, so a
// REVERSAL row (whose own term_id may be null) still lands in the right
// term bucket for FIFO purposes. `totalKobo` arrives as `bigint` because
// Postgres SUM() over an int4 column is auto-promoted to a wider type —
// a school-wide total can exceed 2^31 even though no single row can
// (SPEC_V0.10.md §3, CLAUDE.md §5). Converting to `number` is only safe
// at the very end, in the service layer, after every summation has
// already happened in SQL or in `bigint` here — JS's safe-integer range
// (2^53) is nowhere close to being a real risk for a school's total fees,
// unlike int32's 2^31.
export interface LedgerAggregateRow {
  effectiveTermId: string | null;
  type: LedgerEntryType;
  // Set only when type === "REVERSAL" — the type of the entry it reverses.
  reversedType: LedgerEntryType | null;
  totalKobo: bigint;
}

// SPEC_V0.10.md §4's balance formula, reduced to one sign per type: CHARGE
// and REFUND add, ADJUSTMENT and PAYMENT subtract. A REVERSAL's sign is
// always the OPPOSITE of whatever it reverses (undoing a PAYMENT adds
// back, undoing a REFUND or an ADJUSTMENT subtracts) — falling out of this
// instead of a hand-written case per reversal target keeps the two in
// sync by construction.
function baseSign(type: LedgerEntryType): bigint {
  switch (type) {
    case LedgerEntryType.CHARGE:
    case LedgerEntryType.REFUND:
      return 1n;
    case LedgerEntryType.ADJUSTMENT:
    case LedgerEntryType.PAYMENT:
      return -1n;
    case LedgerEntryType.REVERSAL:
      throw new Error("baseSign() called directly on a REVERSAL row — use signedContribution(), which needs reversedType.");
  }
}

function signedContribution(row: Pick<LedgerAggregateRow, "type" | "reversedType">): bigint {
  if (row.type !== LedgerEntryType.REVERSAL) {
    return baseSign(row.type);
  }
  if (!row.reversedType) {
    throw new Error("A REVERSAL aggregate row must carry the type of the entry it reverses.");
  }
  return -baseSign(row.reversedType);
}

/** Balance = sum of every row's signed contribution. Term-agnostic — see computeFifoTermBreakdown for the per-term view. */
export function computeBalance(rows: LedgerAggregateRow[]): bigint {
  return rows.reduce((sum, row) => sum + signedContribution(row) * row.totalKobo, 0n);
}

function sumWhere(rows: LedgerAggregateRow[], predicate: (row: LedgerAggregateRow) => boolean): bigint {
  return rows.filter(predicate).reduce((sum, row) => sum + row.totalKobo, 0n);
}

export interface TermBreakdownRow {
  termId: string;
  chargedKobo: bigint;
  adjustedKobo: bigint;
  outstandingKobo: bigint;
}

export interface FifoBreakdown {
  perTerm: TermBreakdownRow[];
  // v0.10 step 2 review, item 4 — leftover payment pool (after covering
  // every term's effective charge, oldest first) minus net refunds.
  // balance == sum(perTerm[].outstandingKobo) - creditKobo always (proven
  // algebraically and property-tested in ledger-math.spec.ts).
  creditKobo: bigint;
}

/**
 * Applies the net-payments pool to each term's effective charge
 * (chargedKobo - adjustedKobo), oldest term first, per SPEC_V0.10.md §5's
 * progress-bar/FIFO rule. CHARGE is never reversed (spec: corrections are
 * a new charge or an adjustment, not a reversal) so chargedKobo has no
 * reversal term; ADJUSTMENT can be reversed (review item 3) so
 * adjustedKobo is net of its own reversals. Payments/refunds are NOT
 * term-scoped at write time (a parent pays generally; which term it
 * settles is entirely a read-time FIFO construct) — netPaymentsKobo and
 * netRefundsKobo below are computed globally, not per term.
 */
export function computeFifoTermBreakdown(rows: LedgerAggregateRow[], termIdsOldestFirst: string[]): FifoBreakdown {
  const netPaymentsKobo =
    sumWhere(rows, (r) => r.type === LedgerEntryType.PAYMENT) -
    sumWhere(rows, (r) => r.type === LedgerEntryType.REVERSAL && r.reversedType === LedgerEntryType.PAYMENT);
  const netRefundsKobo =
    sumWhere(rows, (r) => r.type === LedgerEntryType.REFUND) -
    sumWhere(rows, (r) => r.type === LedgerEntryType.REVERSAL && r.reversedType === LedgerEntryType.REFUND);

  // review round 3 fix — net the pool BEFORE distributing, not after.
  // Refunding money un-pays whatever it was applied to, so it must reduce
  // what's actually available to apply against charges; subtracting it
  // only from the LEFTOVER (the old code: `pool = max(netPayments, 0)`,
  // distribute, THEN `creditKobo = leftoverPool - netRefunds`) double-
  // counts the payment — it gets applied to a term's charge in full, and
  // the refund is deducted a second time from what's left over, instead
  // of from the same money. A non-positive pool means refunds already
  // consumed everything that was ever paid in (or more, if a payment is
  // reversed after its refund went out) — nothing is applied to any term
  // in that case, and the shortfall surfaces as a NEGATIVE creditKobo
  // instead of being silently absorbed into outstanding.
  let pool = netPaymentsKobo - netRefundsKobo;

  const perTerm = termIdsOldestFirst.map((termId) => {
    const chargedKobo = sumWhere(rows, (r) => r.effectiveTermId === termId && r.type === LedgerEntryType.CHARGE);
    const adjustedKobo =
      sumWhere(rows, (r) => r.effectiveTermId === termId && r.type === LedgerEntryType.ADJUSTMENT) -
      sumWhere(
        rows,
        (r) => r.effectiveTermId === termId && r.type === LedgerEntryType.REVERSAL && r.reversedType === LedgerEntryType.ADJUSTMENT,
      );
    const rawEffectiveCharge = chargedKobo - adjustedKobo;
    // Defensive clamp only — the adjustment cap (FeesService.createAdjustment)
    // keeps this non-negative in practice; a pure function shouldn't produce
    // a nonsensical negative "outstanding" for a degenerate input either.
    const effectiveCharge = rawEffectiveCharge > 0n ? rawEffectiveCharge : 0n;
    const applied = pool > 0n ? (pool > effectiveCharge ? effectiveCharge : pool) : 0n;
    pool -= applied;
    return { termId, chargedKobo, adjustedKobo, outstandingKobo: effectiveCharge - applied };
  });

  return { perTerm, creditKobo: pool };
}

// v0.10 step 3b (SPEC_V0.10.md §5) — "a payment cannot be reversed while a
// refund depends on it," generalized: an ADJUSTMENT reversal overdraws the
// same way a PAYMENT reversal does (restoring a discount increases debt
// exactly like undoing a payment does — both have baseSign -1n, so
// signedContribution(REVERSAL-of-either) is identically +1n*amount; see
// baseSign/signedContribution above). REFUND and REVERSAL-of-REFUND targets
// never reach this function — reversing either only ever ADDS to available
// credit, never overdraws it.
//
// Deliberately flat/term-agnostic, NOT a per-term FIFO simulation (unlike
// computeFifoTermBreakdown's creditKobo): reversing a PAYMENT or ADJUSTMENT
// adds the same amount back to `balance` regardless of which term(s) a FIFO
// redistribution would touch, so this simple, unfloored balance identity is
// enough on its own — see DECISIONS.md (2026-12-15) for the formula and
// the worked examples this is tested against. This function calls
// computeBalance only, never computeFifoTermBreakdown, so creditKobo's own
// not-floored-at-0 behavior (confirmed above) is not a concern here — it
// never enters this calculation at all.
export function wouldReversalOverdrawRefunds(
  rows: LedgerAggregateRow[],
  // Accepted but not branched on: reversing either type adds
  // reversedAmountKobo back to balance identically (both PAYMENT and
  // ADJUSTMENT have baseSign -1n). Typed to exactly these two so a
  // caller can't pass REFUND/REVERSAL by mistake — this function must
  // never be asked to guard reversing either of those.
  _reversedType: "PAYMENT" | "ADJUSTMENT",
  reversedAmountKobo: bigint,
): boolean {
  const balance = computeBalance(rows);
  const activeRefundsNet =
    sumWhere(rows, (r) => r.type === LedgerEntryType.REFUND) -
    sumWhere(rows, (r) => r.type === LedgerEntryType.REVERSAL && r.reversedType === LedgerEntryType.REFUND);
  const balanceWithoutRefunds = balance + reversedAmountKobo - activeRefundsNet;
  const cap = balanceWithoutRefunds < 0n ? -balanceWithoutRefunds : 0n;
  return activeRefundsNet > cap;
}
