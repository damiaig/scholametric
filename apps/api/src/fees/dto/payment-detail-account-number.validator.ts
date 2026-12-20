import { ValidationArguments, ValidatorConstraint, ValidatorConstraintInterface } from "class-validator";
import { countPaymentDetailAccountNumberAlphanumeric, MIN_PAYMENT_DETAIL_ACCOUNT_NUMBER_ALPHANUMERIC } from "@scholametric/shared";

// Fix round, 2026-12-20 — shared by both CreatePaymentDetailDto and
// UpdatePaymentDetailDto (the only two call sites): the @Matches shape
// regex alone lets through content-free strings like "------" or
// "- - - - -" (6-34 chars, charset-valid, zero letters/digits). This
// constraint rejects those by requiring at least
// MIN_PAYMENT_DETAIL_ACCOUNT_NUMBER_ALPHANUMERIC real letters/digits,
// using the SAME strip-and-count helper the Zod schema and the DB CHECK
// both use — one definition of "enough," not three independently
// maintained ones.
@ValidatorConstraint({ name: "paymentDetailAccountNumberAlphanumeric", async: false })
export class PaymentDetailAccountNumberAlphanumericConstraint implements ValidatorConstraintInterface {
  validate(value: unknown, _args: ValidationArguments): boolean {
    return typeof value === "string" && countPaymentDetailAccountNumberAlphanumeric(value) >= MIN_PAYMENT_DETAIL_ACCOUNT_NUMBER_ALPHANUMERIC;
  }

  defaultMessage(): string {
    return `Account number must contain at least ${MIN_PAYMENT_DETAIL_ACCOUNT_NUMBER_ALPHANUMERIC} letters or digits.`;
  }
}
