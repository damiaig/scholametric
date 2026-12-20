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

// PATCH /fees/payment-details/:id (SPEC_V0.10.md §4/§5/§6) — every
// field optional (a genuine partial PATCH, Q4: last-writer-wins, no
// optimistic locking). "At least one field provided" and "this PATCH
// actually changes something" are BOTH checked in FeesService.
// updatePaymentDetail, not here — the former needs no DB access and
// could live in a DTO-level cross-field validator, but the latter
// fundamentally can't (this DTO never sees the row's current values),
// so both live together, under the same row lock, for one obvious place
// to read the full rule.
//
// instructions is nullable, unlike CreatePaymentDetailDto: sending null
// (or a blank string, which transforms to null) explicitly CLEARS it;
// omitting the key leaves it unchanged — @IsOptional() short-circuits
// every validator below it on this property for both undefined AND
// null, so a null value reaches the service untouched by @IsString/
// @MaxLength.
export class UpdatePaymentDetailDto {
  @IsOptional()
  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString()
  @MinLength(1, { message: "A label is required." })
  @MaxLength(MAX_PAYMENT_DETAIL_LABEL_LENGTH, { message: `Label cannot exceed ${MAX_PAYMENT_DETAIL_LABEL_LENGTH} characters.` })
  label?: string;

  @IsOptional()
  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString()
  @MinLength(1, { message: "A bank name is required." })
  @MaxLength(MAX_PAYMENT_DETAIL_BANK_NAME_LENGTH, { message: `Bank name cannot exceed ${MAX_PAYMENT_DETAIL_BANK_NAME_LENGTH} characters.` })
  bankName?: string;

  @IsOptional()
  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString()
  @MinLength(1, { message: "An account name is required." })
  @MaxLength(MAX_PAYMENT_DETAIL_ACCOUNT_NAME_LENGTH, {
    message: `Account name cannot exceed ${MAX_PAYMENT_DETAIL_ACCOUNT_NAME_LENGTH} characters.`,
  })
  accountName?: string;

  // Same two-constraint shape as CreatePaymentDetailDto's own
  // accountNumber (fix round, 2026-12-20): shape regex plus a minimum
  // alphanumeric-character count, so "------"/"- - - - -" are rejected
  // even though they pass the shape alone.
  @IsOptional()
  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString()
  @Matches(paymentDetailAccountNumberRegex, { message: "Account number must be 6-34 characters of letters, digits, spaces, or hyphens." })
  @Validate(PaymentDetailAccountNumberAlphanumericConstraint)
  accountNumber?: string;

  @IsOptional()
  @Transform(({ value }) => (typeof value === "string" ? value.trim() || null : value))
  @IsString()
  @MaxLength(MAX_PAYMENT_DETAIL_INSTRUCTIONS_LENGTH, {
    message: `Instructions cannot exceed ${MAX_PAYMENT_DETAIL_INSTRUCTIONS_LENGTH} characters.`,
  })
  instructions?: string | null;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
