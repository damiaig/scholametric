import { Transform } from "class-transformer";
import { IsDateString, IsInt, IsOptional, IsPositive, IsString, IsUUID, Matches, Max, MaxLength, MinLength } from "class-validator";
import { MAX_ADJUSTMENT_KOBO } from "@scholametric/shared";

// POST /fees/students/:id/adjustments (SPEC_V0.10.md §4/§5, v0.10 step 2
// review item 2) — termId required (the cap below is scoped to one term);
// amountKobo capped by a dedicated ceiling, not MAX_FEE_ITEM_KOBO (a
// single adjustment is a different risk shape from a schedule's fixed
// line items — same reasoning Step 3 will use for payments); entryDate
// optional, defaults to schoolToday() server-side (FeesService.
// createAdjustment) and is rejected there if it's in the future — not
// expressible as a DTO decorator since "the future" depends on the call
// time, not a fixed value.
export class CreateAdjustmentDto {
  @IsUUID()
  termId!: string;

  @IsInt()
  @IsPositive()
  @Max(MAX_ADJUSTMENT_KOBO, { message: `Amount cannot exceed ${MAX_ADJUSTMENT_KOBO} kobo.` })
  amountKobo!: number;

  // Trimmed before emptiness is checked, same precedent as
  // FeeScheduleItemDto.name — mirrors the DB CHECK constraint
  // (length(btrim(reason)) > 0), not just IS NOT NULL.
  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString()
  @MinLength(1, { message: "A reason is required." })
  @MaxLength(500, { message: "Reason cannot exceed 500 characters." })
  reason!: string;

  // review round 3 — @IsDateString({ strict: true }) alone still accepts
  // a full ISO-8601 timestamp (e.g. "2026-01-01T00:00:00.000Z"), since
  // "strict" there means strict ISO-8601, not "date-only". @Matches pins
  // it down to exactly YYYY-MM-DD; anything with a T or a timezone offset
  // 400s before it ever reaches the service's own future-date check.
  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: "entryDate must be a date-only string (YYYY-MM-DD), not a timestamp." })
  entryDate?: string;

  // v0.10 step 6a (part a) — same reasoning as CreatePaymentDto/
  // CreateRefundDto: required, not optional, sharing the same
  // (school_id, idempotency_key) partial unique index (widened by this
  // step's own migration to admit ADJUSTMENT alongside PAYMENT/REFUND).
  @IsUUID()
  idempotencyKey!: string;
}
