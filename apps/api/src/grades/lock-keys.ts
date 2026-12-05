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

// v0.10 (SPEC_V0.10.md §5) — a THIRD, distinct namespace is coming for
// fees (ledger writes and receipt numbering, Step 3), same reasoning as
// the exams prefix above: fees locks touch entirely different tables from
// grades/exams, so there's no reason for them to contend with either
// track, or with each other beyond the one real shared resource (a
// school's receipt counter). No fees lock is taken anywhere yet — this is
// a placeholder for the order Step 3 must follow once it adds the actual
// key builders here:
//   1. the student lock (`fees:student:${schoolId}:${studentId}`) — every
//      ledger write (payment, adjustment, refund, reversal) takes this.
//   2. the school receipt-counter lock
//      (`fees:receipt-counter:${schoolId}`) — taken ONLY by a payment or
//      refund, AFTER the student lock above, never before it and never
//      without it.
// Never reversed, never interleaved with the grades/exams orderings above
// — fees locks are disjoint resources from both.
