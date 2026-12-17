import { LedgerEntryType } from "@prisma/client";
import { computeBalance, computeFifoTermBreakdown, wouldReversalOverdrawRefunds, type LedgerAggregateRow } from "./ledger-math";

const T1 = "term-1";
const T2 = "term-2";
const T3 = "term-3";

function row(type: LedgerEntryType, totalKobo: number, opts: { termId?: string | null; reversedType?: LedgerEntryType | null } = {}): LedgerAggregateRow {
  return {
    effectiveTermId: opts.termId ?? null,
    type,
    reversedType: opts.reversedType ?? null,
    totalKobo: BigInt(totalKobo),
  };
}

describe("computeBalance — SPEC_V0.10.md §4", () => {
  it("CHARGE adds, ADJUSTMENT and PAYMENT subtract, REFUND adds", () => {
    const rows = [
      row(LedgerEntryType.CHARGE, 10_000_00, { termId: T1 }),
      row(LedgerEntryType.ADJUSTMENT, 1_000_00, { termId: T1 }),
      row(LedgerEntryType.PAYMENT, 5_000_00),
      row(LedgerEntryType.REFUND, 500_00),
    ];
    // 10,000 - 1,000 - 5,000 + 500 = 4,500
    expect(computeBalance(rows)).toBe(4_500_00n);
  });

  it("a REVERSAL of a PAYMENT adds back (undoing a subtraction)", () => {
    const rows = [
      row(LedgerEntryType.CHARGE, 10_000_00, { termId: T1 }),
      row(LedgerEntryType.PAYMENT, 5_000_00),
      row(LedgerEntryType.REVERSAL, 5_000_00, { reversedType: LedgerEntryType.PAYMENT }),
    ];
    // 10,000 - 5,000 + 5,000 = 10,000 (payment fully undone)
    expect(computeBalance(rows)).toBe(10_000_00n);
  });

  it("a REVERSAL of a REFUND subtracts (undoing an addition)", () => {
    const rows = [
      row(LedgerEntryType.REFUND, 2_000_00),
      row(LedgerEntryType.REVERSAL, 2_000_00, { reversedType: LedgerEntryType.REFUND }),
    ];
    expect(computeBalance(rows)).toBe(0n);
  });

  it("a REVERSAL of an ADJUSTMENT adds back (review item 3 — adjustments are reversible)", () => {
    const rows = [
      row(LedgerEntryType.CHARGE, 10_000_00, { termId: T1 }),
      row(LedgerEntryType.ADJUSTMENT, 3_000_00, { termId: T1 }),
      row(LedgerEntryType.REVERSAL, 3_000_00, { termId: T1, reversedType: LedgerEntryType.ADJUSTMENT }),
    ];
    // 10,000 - 3,000 + 3,000 = 10,000 (adjustment fully undone)
    expect(computeBalance(rows)).toBe(10_000_00n);
  });

  it("empty ledger balances to zero", () => {
    expect(computeBalance([])).toBe(0n);
  });

  it("throws if a REVERSAL row is missing its reversedType — a malformed aggregate query, not a valid state", () => {
    const rows = [row(LedgerEntryType.REVERSAL, 100, { reversedType: null })];
    expect(() => computeBalance(rows)).toThrow();
  });
});

describe("computeFifoTermBreakdown — SPEC_V0.10.md §5", () => {
  it("no charges yet: zero outstanding everywhere, zero credit", () => {
    const result = computeFifoTermBreakdown([], [T1]);
    expect(result.perTerm).toEqual([{ termId: T1, chargedKobo: 0n, adjustedKobo: 0n, outstandingKobo: 0n }]);
    expect(result.creditKobo).toBe(0n);
  });

  it("a charge with no payment is fully outstanding", () => {
    const rows = [row(LedgerEntryType.CHARGE, 10_000_00, { termId: T1 })];
    const result = computeFifoTermBreakdown(rows, [T1]);
    expect(result.perTerm[0].outstandingKobo).toBe(10_000_00n);
    expect(result.creditKobo).toBe(0n);
  });

  it("a partial payment reduces outstanding, leaves no credit", () => {
    const rows = [row(LedgerEntryType.CHARGE, 10_000_00, { termId: T1 }), row(LedgerEntryType.PAYMENT, 4_000_00)];
    const result = computeFifoTermBreakdown(rows, [T1]);
    expect(result.perTerm[0].outstandingKobo).toBe(6_000_00n);
    expect(result.creditKobo).toBe(0n);
  });

  it("an overpayment zeroes outstanding and the excess becomes credit", () => {
    const rows = [row(LedgerEntryType.CHARGE, 10_000_00, { termId: T1 }), row(LedgerEntryType.PAYMENT, 15_000_00)];
    const result = computeFifoTermBreakdown(rows, [T1]);
    expect(result.perTerm[0].outstandingKobo).toBe(0n);
    expect(result.creditKobo).toBe(5_000_00n);
  });

  it("applies payment oldest-term-first across arrears before the current term", () => {
    const rows = [
      row(LedgerEntryType.CHARGE, 10_000_00, { termId: T1 }),
      row(LedgerEntryType.CHARGE, 10_000_00, { termId: T2 }),
      row(LedgerEntryType.PAYMENT, 12_000_00),
    ];
    const result = computeFifoTermBreakdown(rows, [T1, T2]);
    // T1 (oldest) fully cleared first, remaining 2,000 applied to T2.
    expect(result.perTerm.find((t) => t.termId === T1)?.outstandingKobo).toBe(0n);
    expect(result.perTerm.find((t) => t.termId === T2)?.outstandingKobo).toBe(8_000_00n);
    expect(result.creditKobo).toBe(0n);
  });

  it("an adjustment reduces a term's effective charge before FIFO distribution", () => {
    const rows = [
      row(LedgerEntryType.CHARGE, 10_000_00, { termId: T1 }),
      row(LedgerEntryType.ADJUSTMENT, 2_000_00, { termId: T1 }),
      row(LedgerEntryType.PAYMENT, 8_000_00),
    ];
    const result = computeFifoTermBreakdown(rows, [T1]);
    expect(result.perTerm[0]).toMatchObject({ chargedKobo: 10_000_00n, adjustedKobo: 2_000_00n, outstandingKobo: 0n });
    expect(result.creditKobo).toBe(0n);
  });

  it("a reversed adjustment restores the original effective charge (review item 3)", () => {
    const rows = [
      row(LedgerEntryType.CHARGE, 10_000_00, { termId: T1 }),
      row(LedgerEntryType.ADJUSTMENT, 2_000_00, { termId: T1 }),
      row(LedgerEntryType.REVERSAL, 2_000_00, { termId: T1, reversedType: LedgerEntryType.ADJUSTMENT }),
      row(LedgerEntryType.PAYMENT, 8_000_00),
    ];
    const result = computeFifoTermBreakdown(rows, [T1]);
    // net adjustment is 0 (2,000 given, then undone) -> full 10,000 charge stands, 8,000 paid -> 2,000 still outstanding.
    expect(result.perTerm[0].adjustedKobo).toBe(0n);
    expect(result.perTerm[0].outstandingKobo).toBe(2_000_00n);
  });

  it("a refund reduces credit directly; its reversal restores the credit", () => {
    const paidAhead = [row(LedgerEntryType.CHARGE, 10_000_00, { termId: T1 }), row(LedgerEntryType.PAYMENT, 15_000_00)];
    const withRefund = computeFifoTermBreakdown([...paidAhead, row(LedgerEntryType.REFUND, 3_000_00)], [T1]);
    expect(withRefund.creditKobo).toBe(2_000_00n); // 5,000 credit - 3,000 refunded

    const withReversedRefund = computeFifoTermBreakdown(
      [...paidAhead, row(LedgerEntryType.REFUND, 3_000_00), row(LedgerEntryType.REVERSAL, 3_000_00, { reversedType: LedgerEntryType.REFUND })],
      [T1],
    );
    expect(withReversedRefund.creditKobo).toBe(5_000_00n); // refund undone -> full original credit back
  });

  // review round 3 fix — the refund must reduce the pool BEFORE it's
  // distributed across terms, not just the leftover reported at the end.
  // 60 charged in T1, 100 paid (pool would be 100 under the old, buggy
  // code), 40 refunded (netted against the pool up front here, leaving
  // 60 to distribute), 50 charged in T2 (comes after the refund — FIFO
  // oldest-term-first still applies to the NETTED pool, not the raw
  // payment total).
  it("a refund nets against the pool before FIFO distribution, not just against the leftover credit", () => {
    const rows = [
      row(LedgerEntryType.CHARGE, 60_00, { termId: T1 }),
      row(LedgerEntryType.PAYMENT, 100_00),
      row(LedgerEntryType.REFUND, 40_00),
      row(LedgerEntryType.CHARGE, 50_00, { termId: T2 }),
    ];
    const result = computeFifoTermBreakdown(rows, [T1, T2]);
    expect(result.perTerm.find((t) => t.termId === T1)?.outstandingKobo).toBe(0n);
    expect(result.perTerm.find((t) => t.termId === T2)?.outstandingKobo).toBe(50_00n);
    expect(result.creditKobo).toBe(0n);
    const sumOutstanding = result.perTerm.reduce((sum, t) => sum + t.outstandingKobo, 0n);
    expect(sumOutstanding - result.creditKobo).toBe(computeBalance(rows));
    expect(computeBalance(rows)).toBe(50_00n);
  });

  // A payment reversed AFTER its refund already went out: the money the
  // refund paid back out is now entirely unaccounted for (the payment
  // that funded it no longer counts), so credit goes negative rather than
  // silently landing on 0 or being absorbed into some term's outstanding.
  it("a payment reversed after its refund produces a negative credit; balance stays consistent", () => {
    const rows = [
      row(LedgerEntryType.CHARGE, 60_00, { termId: T1 }),
      row(LedgerEntryType.PAYMENT, 100_00),
      row(LedgerEntryType.REFUND, 40_00),
      row(LedgerEntryType.REVERSAL, 100_00, { reversedType: LedgerEntryType.PAYMENT }),
    ];
    const result = computeFifoTermBreakdown(rows, [T1]);
    // netPayments = 100 - 100 (reversed) = 0; netRefunds = 40; pool = -40.
    // Non-positive pool -> nothing applied to T1's charge.
    expect(result.perTerm[0].outstandingKobo).toBe(60_00n);
    expect(result.creditKobo).toBe(-40_00n);
    const sumOutstanding = result.perTerm.reduce((sum, t) => sum + t.outstandingKobo, 0n);
    expect(sumOutstanding - result.creditKobo).toBe(computeBalance(rows));
  });

  it("3 terms, mixed charges/adjustments/payments/refunds/reversals: balance == sum(outstanding) - creditKobo", () => {
    const rows = [
      row(LedgerEntryType.CHARGE, 8_000_00, { termId: T1 }),
      row(LedgerEntryType.CHARGE, 9_000_00, { termId: T2 }),
      row(LedgerEntryType.CHARGE, 11_000_00, { termId: T3 }),
      row(LedgerEntryType.ADJUSTMENT, 1_000_00, { termId: T2 }),
      row(LedgerEntryType.PAYMENT, 14_000_00),
      row(LedgerEntryType.REFUND, 500_00),
      row(LedgerEntryType.REVERSAL, 500_00, { reversedType: LedgerEntryType.REFUND }),
    ];
    const breakdown = computeFifoTermBreakdown(rows, [T1, T2, T3]);
    const sumOutstanding = breakdown.perTerm.reduce((sum, t) => sum + t.outstandingKobo, 0n);
    expect(sumOutstanding - breakdown.creditKobo).toBe(computeBalance(rows));
  });
});

describe("wouldReversalOverdrawRefunds — SPEC_V0.10.md §5, v0.10 step 3b", () => {
  it("no refund exists: reversing a payment or an adjustment is always safe", () => {
    const rows = [row(LedgerEntryType.CHARGE, 10_000_00, { termId: T1 }), row(LedgerEntryType.PAYMENT, 5_000_00)];
    expect(wouldReversalOverdrawRefunds(rows, "PAYMENT", 5_000_00n)).toBe(false);
  });

  it("a refund fully within the credit a payment provided: reversing that payment overdraws", () => {
    // 10,000 charged, 15,000 paid (5,000 credit), 3,000 refunded (2,000
    // credit left). Reversing the 15,000 payment would leave: 10,000
    // charged, 0 paid, 3,000 still refunded — a 3,000 overdraw.
    const rows = [
      row(LedgerEntryType.CHARGE, 10_000_00, { termId: T1 }),
      row(LedgerEntryType.PAYMENT, 15_000_00),
      row(LedgerEntryType.REFUND, 3_000_00),
    ];
    expect(wouldReversalOverdrawRefunds(rows, "PAYMENT", 15_000_00n)).toBe(true);
  });

  it("reversing an ADJUSTMENT overdraws too — restoring a discount increases debt exactly like undoing a payment", () => {
    // 10,000 charged, 4,000 discounted (6,000 effective), 6,000 paid in
    // full, then a 2,000 refund request... no: construct credit first.
    // 10,000 charged, 4,000 discounted (6,000 effective), 8,000 paid
    // (2,000 credit), 2,000 refunded (0 credit left). Reversing the
    // 4,000 adjustment restores the full 10,000 charge: 10,000 charged,
    // 8,000 paid, 2,000 still refunded -> a 2,000 overdraw.
    const rows = [
      row(LedgerEntryType.CHARGE, 10_000_00, { termId: T1 }),
      row(LedgerEntryType.ADJUSTMENT, 4_000_00, { termId: T1 }),
      row(LedgerEntryType.PAYMENT, 8_000_00),
      row(LedgerEntryType.REFUND, 2_000_00),
    ];
    expect(wouldReversalOverdrawRefunds(rows, "ADJUSTMENT", 4_000_00n)).toBe(true);
  });

  it("a reversed refund frees the guard — reversing the payment is safe again", () => {
    const rows = [
      row(LedgerEntryType.CHARGE, 10_000_00, { termId: T1 }),
      row(LedgerEntryType.PAYMENT, 15_000_00),
      row(LedgerEntryType.REFUND, 3_000_00),
      row(LedgerEntryType.REVERSAL, 3_000_00, { reversedType: LedgerEntryType.REFUND }),
    ];
    expect(wouldReversalOverdrawRefunds(rows, "PAYMENT", 15_000_00n)).toBe(false);
  });

  // Multi-term coverage: the CURRENT state's own FIFO creditKobo is 0 (the
  // refund is already fully absorbed, nothing currently outstanding or in
  // credit) — proving that "creditKobo is currently 0" is NOT by itself
  // evidence that reversing the payment is safe; the dedicated check still
  // (correctly) blocks it, because removing the payment would leave the
  // 500 refund with nothing behind it.
  it("multi-term: a currently-zero FIFO credit does not mean a payment is safe to reverse", () => {
    const rows = [
      row(LedgerEntryType.CHARGE, 10_00, { termId: T1 }),
      row(LedgerEntryType.CHARGE, 10_00, { termId: T2 }),
      row(LedgerEntryType.PAYMENT, 18_00),
      row(LedgerEntryType.REFUND, 5_00),
    ];
    // pool = 18-5=13, T1 applied 10 (pool 3), T2 applied 3 (pool 0). creditKobo = 0 — looks "fully settled."
    const withRefund = computeFifoTermBreakdown(rows, [T1, T2]);
    expect(withRefund.creditKobo).toBe(0n);

    expect(wouldReversalOverdrawRefunds(rows, "PAYMENT", 18_00n)).toBe(true);
  });
});

// Property-style: random sequences, assert the FIFO/balance identity holds
// (SPEC_V0.10.md §8's money-correctness proof requirement) via an
// INDEPENDENT recomputation of balance (plain signed sum, written without
// reusing computeBalance's own switch/reduce shape) rather than comparing
// the module to itself.
function independentBalance(rows: LedgerAggregateRow[]): bigint {
  let total = 0n;
  for (const r of rows) {
    let sign: bigint;
    const effectiveType = r.type === LedgerEntryType.REVERSAL ? r.reversedType! : r.type;
    const baseIsPositive = effectiveType === LedgerEntryType.CHARGE || effectiveType === LedgerEntryType.REFUND;
    sign = baseIsPositive ? 1n : -1n;
    if (r.type === LedgerEntryType.REVERSAL) sign = -sign;
    total += sign * r.totalKobo;
  }
  return total;
}

// Simulates a REALISTIC ledger — one the write-path's own invariants would
// actually allow, not arbitrary row soup: an adjustment's reversal always
// exactly undoes its original amount and each entry reverses at most once
// (spec: "can only happen once per entry, restores the balance"); a term's
// net adjustment never exceeds that term's net charges so far (the
// write-time cap, FeesService.createAdjustment); a refund never exceeds
// the credit available at that moment (the write-time cap, Step 3). This
// is what makes the property test meaningful — it walks only states the
// service layer can actually produce, rather than asserting the pure
// function behaves sanely on states it will never be asked to handle.
function simulateRealisticLedger(terms: string[]): LedgerAggregateRow[] {
  const rows: LedgerAggregateRow[] = [];
  const chargedByTerm = new Map<string, bigint>();
  const netAdjustedByTerm = new Map<string, bigint>();
  const reversableAdjustments: { termId: string; amount: bigint }[] = [];
  const reversablePayments: bigint[] = [];
  const reversableRefunds: bigint[] = [];
  let netPaid = 0n;
  let netRefunded = 0n;

  const amount = () => BigInt(100_00 + Math.floor(Math.random() * 100_000_00));
  const steps = 1 + Math.floor(Math.random() * 15);

  for (let i = 0; i < steps; i++) {
    const termId = terms[Math.floor(Math.random() * terms.length)];
    const roll = Math.random();

    if (roll < 0.3) {
      const a = amount();
      chargedByTerm.set(termId, (chargedByTerm.get(termId) ?? 0n) + a);
      rows.push(row(LedgerEntryType.CHARGE, Number(a), { termId }));
    } else if (roll < 0.45) {
      const charged = chargedByTerm.get(termId) ?? 0n;
      const already = netAdjustedByTerm.get(termId) ?? 0n;
      const room = charged - already;
      if (room <= 0n) continue;
      const a = BigInt(Math.floor(Number(room) * Math.random())) || 1n;
      const capped = a > room ? room : a;
      netAdjustedByTerm.set(termId, already + capped);
      reversableAdjustments.push({ termId, amount: capped });
      rows.push(row(LedgerEntryType.ADJUSTMENT, Number(capped), { termId }));
    } else if (roll < 0.55) {
      if (reversableAdjustments.length === 0) continue;
      const index = Math.floor(Math.random() * reversableAdjustments.length);
      const [target] = reversableAdjustments.splice(index, 1);
      netAdjustedByTerm.set(target.termId, (netAdjustedByTerm.get(target.termId) ?? 0n) - target.amount);
      rows.push(row(LedgerEntryType.REVERSAL, Number(target.amount), { termId: target.termId, reversedType: LedgerEntryType.ADJUSTMENT }));
    } else if (roll < 0.75) {
      const a = amount();
      netPaid += a;
      reversablePayments.push(a);
      rows.push(row(LedgerEntryType.PAYMENT, Number(a)));
    } else if (roll < 0.82) {
      if (reversablePayments.length === 0) continue;
      const index = Math.floor(Math.random() * reversablePayments.length);
      const [a] = reversablePayments.splice(index, 1);
      netPaid -= a;
      rows.push(row(LedgerEntryType.REVERSAL, Number(a), { reversedType: LedgerEntryType.PAYMENT }));
    } else if (roll < 0.95) {
      const creditAvailable = netPaid - [...chargedByTerm.entries()].reduce((sum, [t, c]) => sum + (c - (netAdjustedByTerm.get(t) ?? 0n)), 0n) - netRefunded;
      if (creditAvailable <= 0n) continue;
      const a = BigInt(Math.floor(Number(creditAvailable) * Math.random())) || 1n;
      const capped = a > creditAvailable ? creditAvailable : a;
      netRefunded += capped;
      reversableRefunds.push(capped);
      rows.push(row(LedgerEntryType.REFUND, Number(capped)));
    } else {
      if (reversableRefunds.length === 0) continue;
      const index = Math.floor(Math.random() * reversableRefunds.length);
      const [a] = reversableRefunds.splice(index, 1);
      netRefunded -= a;
      rows.push(row(LedgerEntryType.REVERSAL, Number(a), { reversedType: LedgerEntryType.REFUND }));
    }
  }

  return rows;
}

// review round 3 — the sum identity above (balance == sum(outstanding) -
// creditKobo) is a CONSERVATION law: it holds for ANY split between
// "outstanding" and "credit" that moves money by equal and opposite
// amounts, including the buggy pre-fix version (whenever net payments
// were non-negative, which every realistic sequence satisfies). It is
// structurally blind to a bug that moves the SAME total between terms
// and credit incorrectly — exactly the bug this round fixed (a refund
// was netted out of the leftover credit only, instead of out of the pool
// before distribution, which shifts kobo between an earlier term's
// outstanding and the credit figure without changing their sum). This
// independent oracle recomputes the PER-TERM breakdown from the rows
// directly — net pool BEFORE distribution, oldest term first — so a
// regression that preserves the sum but misallocates it per term is
// still caught.
function independentFifoPerTerm(
  rows: LedgerAggregateRow[],
  termIdsOldestFirst: string[],
): { termId: string; outstandingKobo: bigint }[] {
  const chargedByTerm = new Map<string, bigint>();
  const adjustedByTerm = new Map<string, bigint>();
  let netPaid = 0n;
  let netRefunded = 0n;

  for (const r of rows) {
    if (r.type === LedgerEntryType.CHARGE) {
      chargedByTerm.set(r.effectiveTermId!, (chargedByTerm.get(r.effectiveTermId!) ?? 0n) + r.totalKobo);
    } else if (r.type === LedgerEntryType.ADJUSTMENT) {
      adjustedByTerm.set(r.effectiveTermId!, (adjustedByTerm.get(r.effectiveTermId!) ?? 0n) + r.totalKobo);
    } else if (r.type === LedgerEntryType.PAYMENT) {
      netPaid += r.totalKobo;
    } else if (r.type === LedgerEntryType.REFUND) {
      netRefunded += r.totalKobo;
    } else if (r.type === LedgerEntryType.REVERSAL) {
      if (r.reversedType === LedgerEntryType.PAYMENT) netPaid -= r.totalKobo;
      else if (r.reversedType === LedgerEntryType.REFUND) netRefunded -= r.totalKobo;
      else if (r.reversedType === LedgerEntryType.ADJUSTMENT) {
        adjustedByTerm.set(r.effectiveTermId!, (adjustedByTerm.get(r.effectiveTermId!) ?? 0n) - r.totalKobo);
      }
    }
  }

  let pool = netPaid - netRefunded;
  return termIdsOldestFirst.map((termId) => {
    const charged = chargedByTerm.get(termId) ?? 0n;
    const adjusted = adjustedByTerm.get(termId) ?? 0n;
    const effective = charged - adjusted > 0n ? charged - adjusted : 0n;
    const applied = pool > 0n ? (pool < effective ? pool : effective) : 0n;
    pool -= applied;
    return { termId, outstandingKobo: effective - applied };
  });
}

describe("property: random realistic ledgers", () => {
  it("balance == sum(outstanding) - creditKobo, and matches an independent recomputation, for 300 random sequences", () => {
    const terms = [T1, T2, T3];
    for (let iteration = 0; iteration < 300; iteration++) {
      const rows = simulateRealisticLedger(terms);

      const balance = computeBalance(rows);
      expect(balance).toBe(independentBalance(rows));

      const breakdown = computeFifoTermBreakdown(rows, terms);
      const sumOutstanding = breakdown.perTerm.reduce((sum, t) => sum + t.outstandingKobo, 0n);
      expect(sumOutstanding - breakdown.creditKobo).toBe(balance);

      // Per-term check (review round 3) — not just the sum.
      const expectedPerTerm = independentFifoPerTerm(rows, terms);
      for (const expected of expectedPerTerm) {
        const actual = breakdown.perTerm.find((t) => t.termId === expected.termId);
        expect(actual?.outstandingKobo).toBe(expected.outstandingKobo);
      }
    }
  });
});
