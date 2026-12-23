import { z } from "zod";
import type { StudentResidency, StudentStatus } from "./students";
import type { TermNameValue } from "./academic";

// v0.10 step 1 (SPEC_V0.10.md §3/§4) — the ceiling on one fee schedule
// LINE ITEM, in kobo: ₦10,000,000. Chosen with a wide margin under the
// `amount_kobo` Int column's actual ceiling (Postgres int4, ~₦21.47M) so a
// school can never get anywhere near a DB-level overflow from a single
// item, while comfortably covering any real tuition/boarding/levy figure.
// A school-wide AGGREGATE (many students × many terms) can and does
// exceed this and even exceed 2^31 — that's fine, and by design: sums run
// in SQL/Prisma's `_sum` aggregate (auto-promoted to a wider type by
// Postgres), never by reducing fetched rows in JS. Payments get their own,
// separate limit in Step 3 (a single payment is a different risk shape
// from a schedule's fixed line items).
export const MAX_FEE_ITEM_KOBO = 1_000_000_00;

// v0.10 step 1 review — sane upper bounds, not arbitrary: a real fee
// schedule has a handful of named lines (tuition, boarding, levy, books,
// uniform...), never anywhere close to 50; name length 100 is generous
// for a line-item label while still bounding a pathological payload.
export const MAX_FEE_SCHEDULE_ITEMS = 50;
export const MAX_FEE_ITEM_NAME_LENGTH = 100;

export interface FeeScheduleItem {
  id: string;
  name: string;
  amountKobo: number;
  position: number;
}

export interface FeeSchedule {
  id: string;
  termId: string;
  classLevelId: string;
  residency: StudentResidency;
  items: FeeScheduleItem[];
}

// Items are replaced as a set, matched by id where present (PATCH keeps
// stable ids — update in place, insert new, delete removed — never
// delete-and-recreate; see FeesService.replaceItems). An item with no id
// is a new one.
export const feeScheduleItemInputSchema = z.object({
  id: z.string().uuid().optional(),
  name: z
    .string()
    .trim()
    .min(1, "Item name is required")
    .max(MAX_FEE_ITEM_NAME_LENGTH, `Item name cannot exceed ${MAX_FEE_ITEM_NAME_LENGTH} characters`),
  amountKobo: z.number().int().positive().max(MAX_FEE_ITEM_KOBO, "Amount is too large"),
});
export type FeeScheduleItemInput = z.infer<typeof feeScheduleItemInputSchema>;

export const createFeeScheduleSchema = z.object({
  termId: z.string().uuid(),
  classLevelId: z.string().uuid(),
  residency: z.enum(["DAY", "BOARDING"]),
  items: z
    .array(feeScheduleItemInputSchema)
    .min(1, "At least one fee item is required")
    .max(MAX_FEE_SCHEDULE_ITEMS, `At most ${MAX_FEE_SCHEDULE_ITEMS} fee items are allowed`),
});
export type CreateFeeScheduleInput = z.infer<typeof createFeeScheduleSchema>;

export const updateFeeScheduleSchema = z.object({
  items: z
    .array(feeScheduleItemInputSchema)
    .min(1, "At least one fee item is required")
    .max(MAX_FEE_SCHEDULE_ITEMS, `At most ${MAX_FEE_SCHEDULE_ITEMS} fee items are allowed`),
});
export type UpdateFeeScheduleInput = z.infer<typeof updateFeeScheduleSchema>;

// GET /fees/students — the Bursar's own, narrower student lookup. Never
// the same response shape as GET /students (which the Bursar cannot
// reach at all).
export interface FeesStudentListItem {
  id: string;
  firstName: string;
  lastName: string;
  admissionNumber: string;
  classArmLabel: string | null;
  residency: StudentResidency;
}

// v0.10 step 2 (SPEC_V0.10.md §4) — mirrors the Prisma enum. PAYMENT and
// REFUND have no write path until Step 3; listed now so this union is
// already the complete shape every reader (balance/FIFO math, future UI)
// will ever see.
export type LedgerEntryType = "CHARGE" | "ADJUSTMENT" | "PAYMENT" | "REFUND" | "REVERSAL";

// v0.10 step 2 review — a separate ceiling from MAX_FEE_ITEM_KOBO on
// purpose: a single payment is a different risk shape from a schedule's
// fixed line items (Step 3 sets the payment ceiling separately when it
// adds that write path; this one bounds a single adjustment only).
export const MAX_ADJUSTMENT_KOBO = 1_000_000_00;

// POST /fees/charges/generate — exactly one of classArmId/studentId.
export const generateChargesSchema = z
  .object({
    termId: z.string().uuid(),
    classArmId: z.string().uuid().optional(),
    studentId: z.string().uuid().optional(),
  })
  .refine((data) => Boolean(data.classArmId) !== Boolean(data.studentId), {
    message: "Provide exactly one of classArmId or studentId.",
  });
export type GenerateChargesInput = z.infer<typeof generateChargesSchema>;

// v0.10 step 2 review, item 1 — a 4th bucket next to created/alreadyComplete/
// unmatched: covers BOTH a residency change and a class-level change after
// charges already exist for this student+term under a different schedule.
// A single-student generate call maps each bucket to a response status
// (see FeesService.generateCharges): created -> 201, scheduleChanged ->
// 409, unmatched/inactive -> 400, failed -> 503. A class-arm call always
// 200/201s with every bucket reported, never erroring the whole batch.
export interface GenerateChargesReport {
  // The student or class arm this call targeted — the entity id the
  // AuditInterceptor keys the audit_logs row off, not a fabricated id.
  id: string;
  created: { studentId: string; count: number }[];
  alreadyComplete: string[];
  scheduleChanged: string[];
  unmatched: string[];
  skippedInactive: string[];
  // Review item 2 — a per-student retryable failure (e.g. a lock timeout);
  // the arm batch continues past it rather than aborting the whole call.
  failed: string[];
}

// POST /fees/students/:id/adjustments — termId required (review item 2: the
// adjustment cap is scoped to one term), reason required and non-blank
// after trimming (mirrors the DB CHECK constraint), entryDate optional
// (defaults to schoolToday() server-side) and never in the future.
export const createAdjustmentSchema = z.object({
  termId: z.string().uuid(),
  amountKobo: z.number().int().positive().max(MAX_ADJUSTMENT_KOBO, "Amount is too large"),
  reason: z.string().trim().min(1, "A reason is required"),
  entryDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "entryDate must be YYYY-MM-DD")
    .optional(),
  // v0.10 step 6a (part a) — required, not optional, same reasoning as
  // createPaymentSchema/createRefundSchema.
  idempotencyKey: z.string().uuid(),
});
export type CreateAdjustmentInput = z.infer<typeof createAdjustmentSchema>;

// v0.10 step 3a (SPEC_V0.10.md §2/§4) — PAYMENT and REFUND only.
export type PaymentMethod = "CASH" | "BANK_TRANSFER" | "POS" | "OTHER";

// Chosen the same way MAX_FEE_ITEM_KOBO was: a wide margin under
// amount_kobo's actual int4 ceiling (2^31-1 kobo, ~₦21.47M) so no single
// row can approach a DB-level overflow, while comfortably covering a
// real lump-sum payment or refund. BACKLOG: amounts beyond this (or any
// future need to get closer to the real ₦21.47M int4 ceiling) need an
// amount_kobo BIGINT migration — see docs/BACKLOG.md.
export const MAX_PAYMENT_KOBO = 1_000_000_000;
export const MAX_REFUND_KOBO = 1_000_000_000;

export interface LedgerEntryRecord {
  id: string;
  type: LedgerEntryType;
  termId: string | null;
  amountKobo: number;
  description: string | null;
  scheduleItemId: string | null;
  reversesEntryId: string | null;
  reason: string | null;
  // v0.10 step 3a — PAYMENT and REFUND only.
  method: PaymentMethod | null;
  reference: string | null;
  receiptNumber: number | null;
  refundNumber: number | null;
  entryDate: string;
  recordedByUserId: string;
  createdAt: string;
  // Resolved via the reversedByEntry relation — null unless some OTHER
  // entry reverses this one. Always null on the record returned by the
  // write that just created it (nothing can reverse an entry before it
  // exists); populated by GET .../ledger for each row in the page.
  reversedByEntryId: string | null;
}

// POST /fees/students/:id/payments — idempotencyKey is required, not
// optional (Q1/review item 4-5): an optional field is too easy for a
// future caller to forget, and a double-submitted payment is a real
// money-duplication risk. reference is required only when method is
// BANK_TRANSFER or POS (review item 1) — mirrored by the DB CHECK.
// review round 3 — matches CreatePaymentDto's own PaymentReferenceShapeConstraint
// exactly: blank/whitespace-only normalizes to undefined (NOT rejected by
// .min(1) the way `z.string().trim().min(1).max(200).optional()` used to —
// .optional() only allows the key to be ABSENT, not an empty string once
// present, so that shape rejected "" for every method including CASH/OTHER,
// where it should be accepted as "no reference given"); a real value is
// capped at 200 chars after trimming; required only for BANK_TRANSFER/POS.
export const createPaymentSchema = z
  .object({
    amountKobo: z.number().int().positive().max(MAX_PAYMENT_KOBO, "Amount is too large"),
    method: z.enum(["CASH", "BANK_TRANSFER", "POS", "OTHER"]),
    reference: z
      .string()
      .optional()
      .transform((value) => {
        const trimmed = value?.trim();
        return trimmed ? trimmed : undefined;
      }),
    entryDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "entryDate must be YYYY-MM-DD")
      .optional(),
    idempotencyKey: z.string().uuid(),
  })
  .refine((data) => data.reference === undefined || data.reference.length <= 200, {
    message: "Reference cannot exceed 200 characters.",
    path: ["reference"],
  })
  .refine((data) => (data.method !== "BANK_TRANSFER" && data.method !== "POS") || Boolean(data.reference), {
    message: "reference is required for BANK_TRANSFER and POS payments.",
    path: ["reference"],
  });
export type CreatePaymentInput = z.infer<typeof createPaymentSchema>;

// POST /fees/students/:id/refunds (v0.10 step 3b) — unlike payment's
// reference, both reference and reason are UNCONDITIONALLY required here
// (mirrors the DB CHECK, already extended for REFUND's shape in Step 3a).
export const createRefundSchema = z.object({
  amountKobo: z.number().int().positive().max(MAX_REFUND_KOBO, "Amount is too large"),
  method: z.enum(["CASH", "BANK_TRANSFER", "POS", "OTHER"]),
  reference: z.string().trim().min(1, "A reference is required").max(200, "Reference cannot exceed 200 characters"),
  reason: z.string().trim().min(1, "A reason is required").max(500, "Reason cannot exceed 500 characters"),
  entryDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "entryDate must be YYYY-MM-DD")
    .optional(),
  idempotencyKey: z.string().uuid(),
});
export type CreateRefundInput = z.infer<typeof createRefundSchema>;

// POST /fees/entries/:id/reversal — no entryDate field: a reversal is
// always recorded "today" (schoolToday()), never backdated. Whitelist is
// PAYMENT, ADJUSTMENT, and (v0.10 step 3b) REFUND.
export const reverseEntrySchema = z.object({
  reason: z.string().trim().min(1, "A reason is required"),
});
export type ReverseEntryInput = z.infer<typeof reverseEntrySchema>;

// GET /fees/students/:id/ledger — review item 4: perTerm covers only the
// terms that have charges; creditKobo is money paid in beyond what any
// term's charges account for (leftover payment pool minus net refunds),
// and balanceKobo == sum(perTerm[].outstandingKobo) - creditKobo always
// (property-tested in ledger-math.spec.ts).
export interface TermBreakdown {
  termId: string;
  chargedKobo: number;
  adjustedKobo: number;
  outstandingKobo: number;
}

export interface LedgerBalance {
  balanceKobo: number;
  creditKobo: number;
  perTerm: TermBreakdown[];
}

// v0.10 step 3c (SPEC_V0.10.md §4/§5/§6) — a parent's claim ("I have
// paid"), reviewed by staff into a real PAYMENT or rejected. Never
// changes a balance by itself (SPEC_V0.10.md §5's own rule).
export type PaymentNoticeStatus = "PENDING" | "CONFIRMED" | "REJECTED";

// POST /me/children/:id/fees/payment-notices — the claimed amount is
// capped the same way a real payment is (it becomes one, once
// confirmed), not a separate, looser ceiling.
export const createPaymentNoticeSchema = z.object({
  amountKobo: z.number().int().positive().max(MAX_PAYMENT_KOBO, "Amount is too large"),
  transferDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "transferDate must be YYYY-MM-DD"),
  bankReference: z.string().trim().min(1, "A bank reference is required").max(200, "Reference cannot exceed 200 characters"),
});
export type CreatePaymentNoticeInput = z.infer<typeof createPaymentNoticeSchema>;

// POST /fees/payment-notices/:id/confirm — amountKobo is the amount the
// Bursar reads off the bank statement, which may differ from the
// parent's claim (SPEC_V0.10.md §4: "both numbers stay on record").
// method is always BANK_TRANSFER and entryDate is always the notice's
// own transferDate — neither is a field here, both are fixed by the
// notice itself. idempotencyKey is required, same reasoning as
// createPaymentSchema's.
export const confirmPaymentNoticeSchema = z.object({
  amountKobo: z.number().int().positive().max(MAX_PAYMENT_KOBO, "Amount is too large"),
  idempotencyKey: z.string().uuid(),
});
export type ConfirmPaymentNoticeInput = z.infer<typeof confirmPaymentNoticeSchema>;

export const rejectPaymentNoticeSchema = z.object({
  reason: z.string().trim().min(1, "A reason is required").max(500, "Reason cannot exceed 500 characters"),
});
export type RejectPaymentNoticeInput = z.infer<typeof rejectPaymentNoticeSchema>;

// Returned to the sending PARENT (own-notices list and the create
// response) — deliberately omits who decided it and the resulting
// ledgerEntryId, per SPEC_V0.10.md §5's parent view: status, reason (if
// rejected), and receiptNumber (if confirmed) are all a parent needs.
export interface PaymentNoticeRecord {
  id: string;
  studentId: string;
  amountKobo: number;
  transferDate: string;
  bankReference: string;
  status: PaymentNoticeStatus;
  reason: string | null;
  receiptNumber: number | null;
  createdAt: string;
}

// Returned to STAFF (the list and the confirm/reject response) — the
// full row, plus the student identification a Bursar's queue needs
// (name/admission number/class) without a separate lookup.
export interface PaymentNoticeStaffRecord extends PaymentNoticeRecord {
  sentByUserId: string;
  decidedByUserId: string | null;
  decidedAt: string | null;
  ledgerEntryId: string | null;
  student: {
    firstName: string;
    lastName: string;
    admissionNumber: string;
    classArmLabel: string | null;
  };
}

// v0.10 step 3d (SPEC_V0.10.md §4/§5/§6) — the school's bank account(s)
// for parent transfers. accountNumber is free text (decided 2026-12-20:
// not a strict 10-digit NUBAN) — trimmed, 6-34 characters, letters/
// digits/spaces/hyphens only, so a 10-digit NUBAN and a longer IBAN both
// fit without a schema change either way.
export const MAX_PAYMENT_DETAIL_LABEL_LENGTH = 60;
export const MAX_PAYMENT_DETAIL_BANK_NAME_LENGTH = 100;
export const MAX_PAYMENT_DETAIL_ACCOUNT_NAME_LENGTH = 150;
export const MAX_PAYMENT_DETAIL_INSTRUCTIONS_LENGTH = 1000;

export const paymentDetailAccountNumberRegex = /^[A-Za-z0-9 -]{6,34}$/;

// Fix round, 2026-12-20 — the shape regex alone let through strings with
// NO real content at all ("------", "- - - - -": 6-34 chars, charset-
// valid, zero letters/digits). A SEPARATE rule, checked everywhere this
// field is validated (Zod here, both class-validator DTOs, and a DB
// CHECK via a NEW migration — never editing the original 3d one):
// stripping every non-alphanumeric character must leave at least this
// many characters. Deliberately a strip-and-count, not a regex
// lookahead — the SAME operation in JS and SQL (`regexp_replace(...,
// '[^A-Za-z0-9]', '', 'g')` then `length(...)`) is far less likely to
// silently diverge between the two engines than a lookahead/Unicode-
// class subtlety would be (see docs/BACKLOG.md's existing note on the
// payment-notices duplicate-transfer guard's own JS-vs-Postgres `\s`
// risk — this is deliberately NOT repeating that mistake).
export const MIN_PAYMENT_DETAIL_ACCOUNT_NUMBER_ALPHANUMERIC = 6;

export function countPaymentDetailAccountNumberAlphanumeric(value: string): number {
  return value.replace(/[^A-Za-z0-9]/g, "").length;
}

// POST /fees/payment-details — "publish" is just an ordinary create with
// isActive true, not a separate draft/publish workflow; isActive is
// optional (default true) so an account can be prepared hidden before
// its first real use.
export const createPaymentDetailSchema = z.object({
  label: z.string().trim().min(1, "A label is required").max(MAX_PAYMENT_DETAIL_LABEL_LENGTH, `Label cannot exceed ${MAX_PAYMENT_DETAIL_LABEL_LENGTH} characters`),
  bankName: z
    .string()
    .trim()
    .min(1, "A bank name is required")
    .max(MAX_PAYMENT_DETAIL_BANK_NAME_LENGTH, `Bank name cannot exceed ${MAX_PAYMENT_DETAIL_BANK_NAME_LENGTH} characters`),
  accountName: z
    .string()
    .trim()
    .min(1, "An account name is required")
    .max(MAX_PAYMENT_DETAIL_ACCOUNT_NAME_LENGTH, `Account name cannot exceed ${MAX_PAYMENT_DETAIL_ACCOUNT_NAME_LENGTH} characters`),
  accountNumber: z
    .string()
    .trim()
    .regex(paymentDetailAccountNumberRegex, "Account number must be 6-34 characters of letters, digits, spaces, or hyphens")
    .refine(
      (value) => countPaymentDetailAccountNumberAlphanumeric(value) >= MIN_PAYMENT_DETAIL_ACCOUNT_NUMBER_ALPHANUMERIC,
      `Account number must contain at least ${MIN_PAYMENT_DETAIL_ACCOUNT_NUMBER_ALPHANUMERIC} letters or digits`,
    ),
  instructions: z
    .string()
    .trim()
    .max(MAX_PAYMENT_DETAIL_INSTRUCTIONS_LENGTH, `Instructions cannot exceed ${MAX_PAYMENT_DETAIL_INSTRUCTIONS_LENGTH} characters`)
    .optional(),
  isActive: z.boolean().optional(),
});
export type CreatePaymentDetailInput = z.infer<typeof createPaymentDetailSchema>;

// PATCH /fees/payment-details/:id — all fields optional, but at least
// one must be present (an empty body is a 400 — FeesService.
// updatePaymentDetail). instructions is nullable here, unlike create:
// sending null (or a blank string) explicitly clears it; omitting the
// key leaves it unchanged. A PATCH that changes nothing from the
// row's current values is a no-op — it writes no history row (see
// school_payment_detail_history's own comment) — not something this
// schema can express, since "current values" aren't known client-side.
export const updatePaymentDetailSchema = z
  .object({
    label: z
      .string()
      .trim()
      .min(1, "A label is required")
      .max(MAX_PAYMENT_DETAIL_LABEL_LENGTH, `Label cannot exceed ${MAX_PAYMENT_DETAIL_LABEL_LENGTH} characters`)
      .optional(),
    bankName: z
      .string()
      .trim()
      .min(1, "A bank name is required")
      .max(MAX_PAYMENT_DETAIL_BANK_NAME_LENGTH, `Bank name cannot exceed ${MAX_PAYMENT_DETAIL_BANK_NAME_LENGTH} characters`)
      .optional(),
    accountName: z
      .string()
      .trim()
      .min(1, "An account name is required")
      .max(MAX_PAYMENT_DETAIL_ACCOUNT_NAME_LENGTH, `Account name cannot exceed ${MAX_PAYMENT_DETAIL_ACCOUNT_NAME_LENGTH} characters`)
      .optional(),
    accountNumber: z
      .string()
      .trim()
      .regex(paymentDetailAccountNumberRegex, "Account number must be 6-34 characters of letters, digits, spaces, or hyphens")
      .refine(
        (value) => countPaymentDetailAccountNumberAlphanumeric(value) >= MIN_PAYMENT_DETAIL_ACCOUNT_NUMBER_ALPHANUMERIC,
        `Account number must contain at least ${MIN_PAYMENT_DETAIL_ACCOUNT_NUMBER_ALPHANUMERIC} letters or digits`,
      )
      .optional(),
    instructions: z
      .string()
      .trim()
      .max(MAX_PAYMENT_DETAIL_INSTRUCTIONS_LENGTH, `Instructions cannot exceed ${MAX_PAYMENT_DETAIL_INSTRUCTIONS_LENGTH} characters`)
      .nullable()
      .optional(),
    isActive: z.boolean().optional(),
  })
  .refine((data) => Object.values(data).some((value) => value !== undefined), { message: "At least one field must be provided." });
export type UpdatePaymentDetailInput = z.infer<typeof updatePaymentDetailSchema>;

export interface SchoolPaymentDetailRecord {
  id: string;
  label: string;
  bankName: string;
  accountName: string;
  accountNumber: string;
  instructions: string | null;
  isActive: boolean;
  createdByUserId: string;
  updatedByUserId: string;
  createdAt: string;
  updatedAt: string;
}

// Returned to a PARENT (GET /me/payment-details) — only what a parent
// transferring money needs: no isActive (only active rows are ever
// returned here at all, so the flag is redundant) and no created/
// updatedByUserId — same "parent view hides staff-only fields"
// precedent as PaymentNoticeRecord.
export interface SchoolPaymentDetailParentRecord {
  id: string;
  label: string;
  bankName: string;
  accountName: string;
  accountNumber: string;
  instructions: string | null;
}

// GET /fees/payment-details/:id/history — supersededByUserId/
// supersededAt name the EDITOR and the moment of the change that made
// these values stale, not this row's own "author": the values
// themselves are what this detail said immediately BEFORE that edit.
export interface SchoolPaymentDetailHistoryRecord {
  id: string;
  paymentDetailId: string;
  label: string;
  bankName: string;
  accountName: string;
  accountNumber: string;
  instructions: string | null;
  isActive: boolean;
  supersededByUserId: string;
  supersededAt: string;
}

// v0.10 step 4 (SPEC_V0.10.md §4/§5) — payment plans. A plan never
// changes what is owed, only when parts of it fall due — parts carry
// basis points and a day offset, never kobo (see apps/api's
// plan-math.ts). Max 12 parts per plan (app-level, DTO-enforced); the
// parts of a plan must sum to EXACTLY 10000, checked in FeesService
// inside the same transaction that writes them, not by a DB trigger
// (docs/DECISIONS.md explains why this one invariant doesn't get the
// same DB backstop every other money rule in this module has).
export const MAX_PAYMENT_PLAN_NAME_LENGTH = 60;
export const MAX_PAYMENT_PLAN_PARTS = 12;
export const PAYMENT_PLAN_TOTAL_BASIS_POINTS = 10_000;

export const paymentPlanPartInputSchema = z.object({
  shareBasisPoints: z.number().int().positive().max(PAYMENT_PLAN_TOTAL_BASIS_POINTS),
  dueOffsetDays: z.number().int().min(0),
});
export type PaymentPlanPartInput = z.infer<typeof paymentPlanPartInputSchema>;

export const createPaymentPlanSchema = z
  .object({
    name: z.string().trim().min(1, "A plan name is required.").max(MAX_PAYMENT_PLAN_NAME_LENGTH),
    isDefault: z.boolean().optional(),
    isActive: z.boolean().optional(),
    parts: z
      .array(paymentPlanPartInputSchema)
      .min(1, "At least one part is required.")
      .max(MAX_PAYMENT_PLAN_PARTS, `At most ${MAX_PAYMENT_PLAN_PARTS} parts are allowed.`)
      .refine(
        (parts) => parts.reduce((sum, p) => sum + p.shareBasisPoints, 0) === PAYMENT_PLAN_TOTAL_BASIS_POINTS,
        "The parts' shares must add up to exactly 10000 basis points (100%).",
      ),
  })
  .refine((data) => !(data.isDefault === true && data.isActive === false), {
    message: "A plan cannot be both the default and inactive.",
  });
export type CreatePaymentPlanInput = z.infer<typeof createPaymentPlanSchema>;

// `parts`, if present, wholesale-replaces the plan's existing parts —
// only reachable while the plan has zero selections referencing it
// (FeesService.updatePlan, under a row lock); otherwise a 409. The
// plan's FINAL isActive/isDefault (each field merged with whatever the
// row already holds if omitted here) can never be isDefault: true with
// isActive: false — since this schema can't see the row's current
// values, that cross-field check is the service's job, not this one's;
// this schema only rejects the input shape that's unambiguously wrong
// on its own (isDefault: true explicitly paired with isActive: false in
// the SAME request).
export const updatePaymentPlanSchema = z
  .object({
    name: z.string().trim().min(1).max(MAX_PAYMENT_PLAN_NAME_LENGTH).optional(),
    isDefault: z.boolean().optional(),
    isActive: z.boolean().optional(),
    parts: z
      .array(paymentPlanPartInputSchema)
      .min(1, "At least one part is required.")
      .max(MAX_PAYMENT_PLAN_PARTS, `At most ${MAX_PAYMENT_PLAN_PARTS} parts are allowed.`)
      .refine(
        (parts) => parts.reduce((sum, p) => sum + p.shareBasisPoints, 0) === PAYMENT_PLAN_TOTAL_BASIS_POINTS,
        "The parts' shares must add up to exactly 10000 basis points (100%).",
      )
      .optional(),
  })
  .refine((data) => Object.values(data).some((v) => v !== undefined), { message: "At least one field must be provided." })
  .refine((data) => !(data.isDefault === true && data.isActive === false), {
    message: "A plan cannot be both the default and inactive.",
  });
export type UpdatePaymentPlanInput = z.infer<typeof updatePaymentPlanSchema>;

// No `id` — a plan's parts are wholesale-replaced on every edit, never
// patched individually, so they have no stable cross-referenced
// identity; `position` is the only thing that orders them.
export interface PaymentPlanPartRecord {
  position: number;
  shareBasisPoints: number;
  dueOffsetDays: number;
}

export interface PaymentPlanRecord {
  id: string;
  name: string;
  isDefault: boolean;
  isActive: boolean;
  parts: PaymentPlanPartRecord[];
  createdAt: string;
  updatedAt: string;
}

// Trimmed shape for a parent choosing a plan (GET /me/payment-plans) —
// no isDefault/created/updated (staff-only context), same "parent view
// hides staff-only fields" precedent as every other /me/... read here.
export interface PaymentPlanParentRecord {
  id: string;
  name: string;
  parts: PaymentPlanPartRecord[];
}

export type StudentPlanSelectionStatus = "REQUESTED" | "APPROVED" | "REJECTED";

export const createPlanSelectionSchema = z.object({
  termId: z.string().uuid(),
  planId: z.string().uuid(),
  note: z.string().trim().max(500).optional(),
});
export type CreatePlanSelectionInput = z.infer<typeof createPlanSelectionSchema>;

export const decidePlanSelectionSchema = z.object({
  status: z.enum(["APPROVED", "REJECTED"]),
  note: z.string().trim().max(500).optional(),
});
export type DecidePlanSelectionInput = z.infer<typeof decidePlanSelectionSchema>;

// v0.10 step 6a (BACKLOG.md's plan-request display-fields item) — widened
// with the student/term/plan names this queue needs to be usable at all
// (previously pure FK soup); the parent-facing StudentPlanSelectionParentRecord
// below stays trimmed, same precedent as PaymentNoticeStaffRecord vs.
// PaymentNoticeRecord. This type is staff-only (listPlanRequests,
// decidePlanRequest) — never returned to a parent.
export interface StudentPlanSelectionRecord {
  id: string;
  studentId: string;
  termId: string;
  planId: string;
  status: StudentPlanSelectionStatus;
  requestedByUserId: string;
  decidedByUserId: string | null;
  decidedAt: string | null;
  note: string | null;
  createdAt: string;
  updatedAt: string;
  student: {
    firstName: string;
    lastName: string;
    admissionNumber: string;
    classArmLabel: string | null;
  };
  term: {
    name: TermNameValue;
  };
  plan: {
    name: string;
  };
}

// Trimmed shape for a parent's own view of their child's plan requests
// (POST/GET /me/children/:id/fees/plan-requests) — omits
// requestedByUserId/decidedByUserId (staff-only identity fields; the
// parent already knows they're the requester, and who on staff decided
// it isn't their business), same "parent view hides staff-only fields"
// precedent as PaymentPlanParentRecord/SchoolPaymentDetailParentRecord.
export interface StudentPlanSelectionParentRecord {
  id: string;
  studentId: string;
  termId: string;
  planId: string;
  status: StudentPlanSelectionStatus;
  decidedAt: string | null;
  note: string | null;
  createdAt: string;
  updatedAt: string;
}

export type PlanStatus = "NO_PLAN" | "ON_TRACK" | "DUE" | "OVERDUE";

// v0.10 step 5 (SPEC_V0.10.md §5/§6/§7) — read-only reports, Bursar/Admin/
// Proprietor only (same tier as GET /fees/students and /fees/schedules).
// Every figure here is derived from the SAME oracle GET /fees/students/:id/
// ledger uses (ledger-math.ts's computeFifoTermBreakdown, run across the
// school's FULL term history per student, then narrowed to one requested
// term) — there is no separate "reports" math. `status` is included
// because a withdrawn/soft-deleted student can still owe money (same
// precedent as GET /fees/students/:id/ledger, which never filters on it).
export interface DebtorRecord {
  id: string;
  firstName: string;
  lastName: string;
  admissionNumber: string;
  classArmLabel: string | null;
  status: StudentStatus;
  outstandingKobo: number;
}

// GET /fees/overview?termId — chargedKobo here is the NET-of-adjustments
// effective charge for the term (chargedKobo - adjustedKobo, floored at 0
// by ledger-math), NOT the raw gross charge, specifically so that
// chargedKobo === collectedKobo + outstandingKobo holds exactly, always.
// percentageCollected is null (never 0 or NaN) when chargedKobo is 0 —
// "nothing was ever charged this term" is a different fact from "charged
// but fully paid," and the two must not collide on the same value.
export interface FeesOverview {
  termId: string;
  chargedKobo: number;
  collectedKobo: number;
  outstandingKobo: number;
  percentageCollected: number | null;
}

// GET /fees/reports/collections?termId OR ?from&to (exactly one; see
// DECISIONS.md 2026-12-21 for the full business-date rule). `from`/`to`
// are always the resolved concrete range, even in term mode (the term's
// own startsOn/endsOn) — `termId` is null when the date-range mode was
// used instead. collectedKobo is net of reversals-of-payments, each
// counted on the REVERSAL's own entry_date, never the original payment's
// date. refundKobo is a separate, subtracted-out line (net of reversals-
// of-refunds the same way), never merged into collectedKobo.
export interface CollectionsSummary {
  from: string;
  to: string;
  termId: string | null;
  collectedKobo: number;
  refundKobo: number;
  netKobo: number;
}
