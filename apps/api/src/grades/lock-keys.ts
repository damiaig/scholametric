// Advisory-lock key builders shared between GradesService and TermsService
// (SPEC_V0.5.md §2.3, v0.5 step 3) — extracted so the two services can never
// compute even slightly different strings for the same lock, which would
// silently break the serialization guarantee between them. Fixed acquisition
// order across this codebase: term -> subject -> class-arm, never reversed.
// saveGrid acquires all three (the third conditionally); close/unlock/relock
// acquire ONLY the term lock; publish/unpublish/recompute/override never
// touch the term lock at all. See grades.service.ts and terms.service.ts.
//
// v0.7 step 1 (SPEC_V0.7.md §5): termLockKey stays SHARED across both the
// evaluation and exam tracks — a closed term blocks editing either track,
// so close/unlock/relock's existing single lock still serializes against
// both. The exam-track subject/class-arm/year keys below are a DISTINCT
// string namespace (different prefix) from the evaluation-track ones —
// deliberately, so evaluation and exam writes for the SAME subject/term
// never contend with each other (they touch entirely different tables,
// so there's no lost-update risk between them, only within each track).
// Extended ordering, never reversed: term -> subject -> class-arm -> year.

export function termLockKey(schoolId: string, termId: string): string {
  return `grades:term:${schoolId}:${termId}`;
}

export function subjectLockKey(schoolId: string, subjectId: string, classArmId: string, termId: string): string {
  return `grades:${schoolId}:${subjectId}:${classArmId}:${termId}`;
}

export function classArmLockKey(schoolId: string, classArmId: string, termId: string): string {
  return `grades:${schoolId}:${classArmId}:${termId}`;
}

export function examSubjectLockKey(schoolId: string, subjectId: string, classArmId: string, termId: string): string {
  return `exams:${schoolId}:${subjectId}:${classArmId}:${termId}`;
}

export function examClassArmLockKey(schoolId: string, classArmId: string, termId: string): string {
  return `exams:${schoolId}:${classArmId}:${termId}`;
}

// Coarser scope (whole session, not one class arm/term) — guards the
// whole-year exam aggregate cascade, which spans all three terms.
export function examYearLockKey(schoolId: string, sessionId: string): string {
  return `exams:year:${schoolId}:${sessionId}`;
}

// v0.10 (SPEC_V0.10.md §5) — a THIRD, distinct namespace for fees
// (ledger writes and, from Step 3, receipt numbering), same reasoning as
// the exams prefix above: fees locks touch entirely different tables from
// grades/exams, so there's no reason for them to contend with either
// track, or with each other beyond the one real shared resource (a
// school's receipt counter, Step 3). Fixed order, never reversed, never
// interleaved with the grades/exams orderings above — fees locks are
// disjoint resources from both:
//   1. studentLockKey below — every ledger write (charge generation,
//      adjustment, and from Step 3: payment, refund, reversal) takes
//      this, FIRST, before reading or writing anything else. The ONE
//      exception: confirmPaymentNotice (step 3c fix round) takes the
//      notice row's own SELECT ... FOR UPDATE first (not an advisory
//      lock at all — a real Postgres row lock), then
//      paymentReferenceLockKey below, BEFORE this student lock —
//      documented there, not here, since it has nothing to do with
//      studentLockKey's own ordering rule among themselves.
//   2. the school receipt-counter lock (`fees:receipt-counter:${schoolId}`,
//      Step 3 adds the builder) — taken ONLY by a payment or refund,
//      AFTER the student lock above, never before it and never without it.

export function studentLockKey(schoolId: string, studentId: string): string {
  return `fees:student:${schoolId}:${studentId}`;
}

// v0.10 step 3a — taken ONLY by a payment or refund, ALWAYS after
// studentLockKey above, never before it and never without it (see
// FeesService.createPayment). The schools table's own row lock
// (SchoolsService#update, FOR NO KEY UPDATE) is a completely separate
// mechanism and is never touched by this.
export function receiptCounterLockKey(schoolId: string): string {
  return `fees:receipt-counter:${schoolId}`;
}

// v0.10 step 3c fix round (review item 1) — closes a race the first cut
// of confirmPaymentNotice missed: the duplicate-transfer guard's own
// "any active payment under this reference" check and the payment it
// then creates are two separate statements with no lock between them.
// Without this, two concurrent confirms for TWO DIFFERENT notices (so
// neither contends on the notice row's own FOR UPDATE, and typically not
// on studentLockKey either, since they're usually different students)
// under the SAME bank reference could both run their duplicate check,
// both see nothing yet, and both create a payment — the exact duplicate
// the guard exists to prevent.
//
// Keyed on the NORMALIZED reference (same normalizeReference() the guard
// query itself applies in SQL), never the raw one — two confirms whose
// references differ only by case or stray whitespace must still
// serialize against each other, for the same reason the guard's own SQL
// comparison normalizes both sides.
//
// Fixed order, confirmPaymentNotice only: notice row (FOR UPDATE, a real
// row lock, not this) -> this reference lock -> studentLockKey ->
// receiptCounterLockKey. Taken AFTER the notice row lock (so it's only
// ever acquired once that notice is confirmed PENDING and worth
// continuing for) and BEFORE studentLockKey (so a lock-timeout failure
// here never leaves the student lock held pointlessly). No other code
// path acquires this lock, so there is no reverse-order deadlock risk to
// reason about.
export function paymentReferenceLockKey(schoolId: string, normalizedReference: string): string {
  return `fees:payment-reference:${schoolId}:${normalizedReference}`;
}

// v0.10 step 4 (SPEC_V0.10.md §4/§5, 2026-12-21) — two MORE fees
// resources, both entirely disjoint from the three above and from each
// other (neither is ever acquired in combination with studentLockKey/
// receiptCounterLockKey/paymentReferenceLockKey, so there is no new
// cross-resource ordering to add to the list at the top of this file):
//
//   1. The plan row's own lock (FOR SHARE when creating a
//      StudentPlanSelection, FOR UPDATE — UNCONDITIONALLY, fix round 1,
//      2026-12-21 — on every FeesService.updatePlan call) — a REAL row
//      lock via raw SQL, like PaymentNotice's own SELECT ... FOR UPDATE,
//      not an advisory key, so there is no builder function for it
//      here. Guards the race between "a plan has zero selections, so
//      its parts are still editable" and "a brand-new selection is
//      being created against this plan right now" — see PaymentPlan's
//      schema comment — AND, since fix round 1, the "is the FINAL
//      isDefault/isActive combination valid" check. FOR SHARE holders
//      never block each other, only a concurrent FOR UPDATE; a FOR
//      UPDATE holder blocks every other acquirer (FOR SHARE or FOR
//      UPDATE) until it commits or rolls back.
//   2. planDefaultLockKey below — taken ONLY when a PATCH (or a
//      createPlan) sets isDefault: true, around the unset-old/set-new
//      pair (same unsetThenSet shape as TermsService's isCurrent
//      handling). Order with the plan row lock above, fix round 2
//      (2026-12-21, item 2) — REVERSED from fix round 1: this advisory
//      lock is now acquired FIRST, the row lock SECOND, whenever a
//      single updatePlan PATCH sets isDefault: true (whether or not it
//      also touches `parts`). The old order (row first) could deadlock
//      two concurrent default-flip PATCHes on two DIFFERENT plans P and
//      Q where P is the CURRENT default: PATCH Q locks row Q, acquires
//      this advisory lock, then tries to unset P's isDefault (needs to
//      lock row P) — while PATCH P has already locked row P (taken
//      first, under the old order) and is itself blocked waiting on
//      this SAME advisory lock (held by Q). Q waits on P's row; P waits
//      on Q's advisory lock — a genuine Postgres deadlock (40P01), not
//      merely slow. Taking this lock first closes it: neither PATCH can
//      touch ANY row lock until it holds this single, per-school
//      advisory lock, so the two sequences fully serialize and can
//      never form a cycle. createPlan never takes a row lock on its own
//      (new) row before this advisory lock, so it has nothing to
//      reorder — unaffected by this fix. Fixed order, never reversed
//      again; no other code path acquires either lock in combination
//      with the other, so there is no further deadlock to reason about.
//      See docs/DECISIONS.md, 2026-12-21.
export function planDefaultLockKey(schoolId: string): string {
  return `fees:plan-default:${schoolId}`;
}
