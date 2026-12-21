// v0.10 step 4 (SPEC_V0.10.md §4/§5) — pure functions, no DB, mirroring
// ledger-math.ts's own shape: every caller here passes already-resolved
// data (a term's FIFO effective charge, a plan's own parts, a list of
// selections), never raw entry rows. A plan never changes what is owed —
// nothing here ever touches computeBalance/computeFifoTermBreakdown's
// inputs or outputs beyond READING the one number (a term's effective
// charge, and that term's already-applied/"paid so far" amount) they
// already produce.
//
// Dates are plain "YYYY-MM-DD" strings throughout, never Date objects —
// same convention as schoolToday() (packages/shared/src/school-time.ts).
// ISO "YYYY-MM-DD" strings compare correctly with plain string <, <=, >
// (lexicographic order IS chronological order for this format), so no
// Date-object timezone arithmetic is needed anywhere in this module.

/**
 * Converts a Prisma `@db.Date` column's value (always UTC midnight for
 * the calendar date it represents, never a real instant) to a
 * "YYYY-MM-DD" string. Deliberately uses the UTC getters, not the local
 * ones — a @db.Date Date object carries no timezone-dependent
 * information to begin with, so reading it with local getters would
 * incorrectly reinterpret it through whatever timezone this process
 * happens to run in.
 */
export function dbDateToDateString(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** Adds `days` (may be 0) to a "YYYY-MM-DD" string, pure UTC calendar arithmetic. */
export function addDaysToDateString(dateString: string, days: number): string {
  const [year, month, day] = dateString.split("-").map(Number);
  const result = new Date(Date.UTC(year, month - 1, day + days));
  return dbDateToDateString(result);
}

/**
 * Splits `totalKobo` across `shareBasisPoints` (assumed to already sum to
 * exactly 10000 — that invariant is enforced where a plan's parts are
 * written, not re-checked here): every part but the last is
 * floor(totalKobo * bps / 10000); the last takes whatever remainder is
 * left, so the result always sums to exactly `totalKobo`. Handles
 * totalKobo === 0n (every part is 0n) and totalKobo smaller than the
 * number of parts (some parts are 0n, none negative) — both fall out of
 * the same floor-then-remainder arithmetic without a special case.
 */
export function computePlanPartAmounts(totalKobo: bigint, shareBasisPoints: number[]): bigint[] {
  const amounts: bigint[] = [];
  let distributed = 0n;
  for (let i = 0; i < shareBasisPoints.length - 1; i++) {
    const amount = (totalKobo * BigInt(shareBasisPoints[i])) / 10_000n;
    amounts.push(amount);
    distributed += amount;
  }
  amounts.push(totalKobo - distributed);
  return amounts;
}

export type PlanStatus = "NO_PLAN" | "ON_TRACK" | "DUE" | "OVERDUE";

export interface PlanPartDue {
  dueDate: string; // "YYYY-MM-DD"
  amountKobo: bigint;
}

/**
 * SPEC_V0.10.md §5's plan-status rule, computed on read:
 * - OVERDUE: a due date has strictly PASSED (dueDate < today) and what's
 *   been paid for this term doesn't cover everything due by then.
 * - DUE: not OVERDUE, but a part is due today or within the next 7 days
 *   (today <= dueDate <= today+7, both ends inclusive) and not yet
 *   covered.
 * - ON_TRACK: everything due within that window is covered.
 * - NO_PLAN: `parts` is null — no plan resolved for this student+term at
 *   all (resolveEffectivePlanId returned null; see its own comment). A
 *   term with zero effective charge (nothing owed) also naturally lands
 *   on ON_TRACK, not a special case — 0n paid is never less than 0n due.
 */
export function computePlanStatus(parts: PlanPartDue[] | null, paidForTermKobo: bigint, today: string): PlanStatus {
  if (parts === null) {
    return "NO_PLAN";
  }
  const dueStrictlyPast = parts.filter((p) => p.dueDate < today).reduce((sum, p) => sum + p.amountKobo, 0n);
  if (paidForTermKobo < dueStrictlyPast) {
    return "OVERDUE";
  }
  const dueWindowEnd = addDaysToDateString(today, 7);
  const dueWithinWindow = parts.filter((p) => p.dueDate <= dueWindowEnd).reduce((sum, p) => sum + p.amountKobo, 0n);
  if (paidForTermKobo < dueWithinWindow) {
    return "DUE";
  }
  return "ON_TRACK";
}

export interface ResolvableSelection {
  planId: string;
  decidedAt: Date;
  id: string;
}

/**
 * The EFFECTIVE plan for one student+term is a read-time rule, never a
 * stored/snapshotted value (see PaymentPlan's own schema comment): the
 * most recently decided APPROVED selection (decidedAt desc, id desc as
 * the tiebreak — same tiebreak convention as school_payment_detail_
 * history's own ordering), or the school's current default plan if no
 * APPROVED selection exists for this student+term, or null (NO_PLAN) if
 * neither exists. Callers pass ONLY this student+term's own APPROVED
 * rows (already filtered/queried that way) — this function does no
 * filtering of its own beyond picking the most recent.
 */
export function resolveEffectivePlanId(approvedSelections: ResolvableSelection[], defaultPlanId: string | null): string | null {
  if (approvedSelections.length === 0) {
    return defaultPlanId;
  }
  const mostRecent = approvedSelections.reduce((latest, candidate) => {
    if (candidate.decidedAt.getTime() !== latest.decidedAt.getTime()) {
      return candidate.decidedAt.getTime() > latest.decidedAt.getTime() ? candidate : latest;
    }
    return candidate.id > latest.id ? candidate : latest;
  });
  return mostRecent.planId;
}
