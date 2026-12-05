import { z } from "zod";
import type { StudentResidency } from "./students";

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
