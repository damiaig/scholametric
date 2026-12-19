import { Transform } from "class-transformer";
import { IsDateString, IsInt, IsPositive, IsString, Matches, Max, MaxLength, MinLength } from "class-validator";
import { MAX_PAYMENT_KOBO } from "@scholametric/shared";

// POST /me/children/:id/fees/payment-notices (SPEC_V0.10.md §4/§5/§6) —
// a parent's claim, nothing more: no idempotencyKey (this never writes a
// ledger entry by itself — FeesService.createPaymentNotice's own 10-
// PENDING cap is what stops a double-submit from piling up unboundedly,
// not an idempotency key). transferDate is checked against "not in the
// future" server-side (schoolToday()), same reasoning as
// CreatePaymentDto's entryDate — not expressible as a fixed decorator
// value.
export class CreatePaymentNoticeDto {
  @IsInt()
  @IsPositive()
  @Max(MAX_PAYMENT_KOBO, { message: `Amount cannot exceed ${MAX_PAYMENT_KOBO} kobo.` })
  amountKobo!: number;

  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: "transferDate must be a date-only string (YYYY-MM-DD), not a timestamp." })
  transferDate!: string;

  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString()
  @MinLength(1, { message: "A bank reference is required." })
  @MaxLength(200, { message: "Reference cannot exceed 200 characters." })
  bankReference!: string;
}
