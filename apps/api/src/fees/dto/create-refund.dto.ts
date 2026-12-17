import { Transform } from "class-transformer";
import { IsDateString, IsEnum, IsInt, IsOptional, IsPositive, IsString, IsUUID, Matches, Max, MaxLength, MinLength } from "class-validator";
import { PaymentMethod } from "@prisma/client";
import { MAX_REFUND_KOBO } from "@scholametric/shared";

// POST /fees/students/:id/refunds (SPEC_V0.10.md §2/§4/§5, v0.10 step 3b) —
// PROPRIETOR/SCHOOL_ADMIN only. Unlike CreatePaymentDto's reference (which
// is conditional on method), `reference` and `reason` are UNCONDITIONALLY
// required for a refund — mirrored exactly by the DB CHECK
// (ledger_entries_type_shape_chk, already extended for REFUND's shape in
// Step 3a's migration). idempotencyKey is required, not optional, same
// reasoning as CreatePaymentDto — shares the same (school_id,
// idempotency_key) partial unique index, so a key already used for a
// payment is a genuine conflict here, not a coincidence (review item 4's
// resolveRefundReplay compares entry type for exactly this reason).
export class CreateRefundDto {
  @IsInt()
  @IsPositive()
  @Max(MAX_REFUND_KOBO, { message: `Amount cannot exceed ${MAX_REFUND_KOBO} kobo.` })
  amountKobo!: number;

  @IsEnum(PaymentMethod)
  method!: PaymentMethod;

  // Trimmed before emptiness is checked, same precedent as
  // CreateAdjustmentDto.reason / ReverseEntryDto.reason — mirrors the DB
  // CHECK (length(btrim(reference)) > 0), not just IS NOT NULL.
  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString()
  @MinLength(1, { message: "A reference is required." })
  @MaxLength(200, { message: "Reference cannot exceed 200 characters." })
  reference!: string;

  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString()
  @MinLength(1, { message: "A reason is required." })
  @MaxLength(500, { message: "Reason cannot exceed 500 characters." })
  reason!: string;

  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: "entryDate must be a date-only string (YYYY-MM-DD), not a timestamp." })
  entryDate?: string;

  @IsUUID()
  idempotencyKey!: string;
}
