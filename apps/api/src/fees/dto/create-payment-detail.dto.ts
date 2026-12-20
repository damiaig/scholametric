import { Transform } from "class-transformer";
import { IsBoolean, IsOptional, IsString, Matches, MaxLength, MinLength, Validate } from "class-validator";
import {
  MAX_PAYMENT_DETAIL_ACCOUNT_NAME_LENGTH,
  MAX_PAYMENT_DETAIL_BANK_NAME_LENGTH,
  MAX_PAYMENT_DETAIL_INSTRUCTIONS_LENGTH,
  MAX_PAYMENT_DETAIL_LABEL_LENGTH,
  paymentDetailAccountNumberRegex,
} from "@scholametric/shared";
import { PaymentDetailAccountNumberAlphanumericConstraint } from "./payment-detail-account-number.validator";

// POST /fees/payment-details (SPEC_V0.10.md §4/§5/§6) — "publish" is
// just an ordinary create with isActive true, not a separate draft/
// publish workflow; isActive is optional (default true, applied in
// FeesService.createPaymentDetail) so an account can be prepared hidden
// before its first real use (decided 2026-12-20).
export class CreatePaymentDetailDto {
  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString()
  @MinLength(1, { message: "A label is required." })
  @MaxLength(MAX_PAYMENT_DETAIL_LABEL_LENGTH, { message: `Label cannot exceed ${MAX_PAYMENT_DETAIL_LABEL_LENGTH} characters.` })
  label!: string;

  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString()
  @MinLength(1, { message: "A bank name is required." })
  @MaxLength(MAX_PAYMENT_DETAIL_BANK_NAME_LENGTH, { message: `Bank name cannot exceed ${MAX_PAYMENT_DETAIL_BANK_NAME_LENGTH} characters.` })
  bankName!: string;

  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString()
  @MinLength(1, { message: "An account name is required." })
  @MaxLength(MAX_PAYMENT_DETAIL_ACCOUNT_NAME_LENGTH, {
    message: `Account name cannot exceed ${MAX_PAYMENT_DETAIL_ACCOUNT_NAME_LENGTH} characters.`,
  })
  accountName!: string;

  // Trimmed, 6-34 chars, letters/digits/spaces/hyphens only (decided
  // 2026-12-20: free text, not a strict 10-digit NUBAN) — mirrored
  // exactly by the DB CHECK (migration 20261220075756). PLUS, fix round
  // 2026-12-20: at least 6 of those characters must actually be a
  // letter or digit, closing the "------"/"- - - - -" gap (migration
  // 20261220082124).
  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString()
  @Matches(paymentDetailAccountNumberRegex, { message: "Account number must be 6-34 characters of letters, digits, spaces, or hyphens." })
  @Validate(PaymentDetailAccountNumberAlphanumericConstraint)
  accountNumber!: string;

  // Blank/whitespace-only -> undefined (same convention as
  // CreatePaymentDto.reference), stored as NULL.
  @IsOptional()
  @Transform(({ value }) => (typeof value === "string" ? value.trim() || undefined : value))
  @IsString()
  @MaxLength(MAX_PAYMENT_DETAIL_INSTRUCTIONS_LENGTH, {
    message: `Instructions cannot exceed ${MAX_PAYMENT_DETAIL_INSTRUCTIONS_LENGTH} characters.`,
  })
  instructions?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
