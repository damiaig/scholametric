import { Transform } from "class-transformer";
import { IsDateString, IsEnum, IsInt, IsOptional, IsPositive, IsString, IsUUID, Matches, Max, MaxLength, MinLength, ValidateIf } from "class-validator";
import { PaymentMethod } from "@prisma/client";
import { MAX_PAYMENT_KOBO } from "@scholametric/shared";

// POST /fees/students/:id/payments (SPEC_V0.10.md §2/§4/§5, v0.10 step 3a
// review item 1) — reference is required only when method is
// BANK_TRANSFER or POS (a cash/"other" desk payment often has no bank
// reference); mirrored exactly by the DB CHECK
// (ledger_entries_type_shape_chk). idempotencyKey is required, not
// optional (review item 4/5): an optional field is too easy for a future
// caller to forget, and this is a real money-duplication risk if skipped.
export class CreatePaymentDto {
  @IsInt()
  @IsPositive()
  @Max(MAX_PAYMENT_KOBO, { message: `Amount cannot exceed ${MAX_PAYMENT_KOBO} kobo.` })
  amountKobo!: number;

  @IsEnum(PaymentMethod)
  method!: PaymentMethod;

  // Trimmed before emptiness is checked, same precedent as
  // CreateAdjustmentDto.reason — mirrors the DB CHECK
  // (length(btrim(reference)) > 0), not just IS NOT NULL.
  @ValidateIf((dto: CreatePaymentDto) => dto.method === PaymentMethod.BANK_TRANSFER || dto.method === PaymentMethod.POS)
  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString()
  @MinLength(1, { message: "A reference is required for bank transfer and POS payments." })
  @MaxLength(200, { message: "Reference cannot exceed 200 characters." })
  // Still optional for CASH/OTHER — @ValidateIf above makes every decorator
  // below it a no-op when the condition is false, but a value sent for
  // CASH/OTHER anyway is still validated if present (no @IsOptional():
  // that would also skip validation when method IS BANK_TRANSFER/POS but
  // the field happens to be absent, which is exactly the case this must
  // reject).
  reference?: string;

  // review round 3 precedent (CreateAdjustmentDto) — @Matches pins this to
  // exactly YYYY-MM-DD; a full ISO-8601 timestamp 400s before it ever
  // reaches the service's own future-date check.
  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: "entryDate must be a date-only string (YYYY-MM-DD), not a timestamp." })
  entryDate?: string;

  @IsUUID()
  idempotencyKey!: string;
}
