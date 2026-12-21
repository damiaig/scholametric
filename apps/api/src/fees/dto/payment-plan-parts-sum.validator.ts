import { ValidationArguments, ValidatorConstraint, ValidatorConstraintInterface } from "class-validator";
import { PAYMENT_PLAN_TOTAL_BASIS_POINTS } from "@scholametric/shared";
import { PaymentPlanPartDto } from "./payment-plan-part.dto";

// DTO-level mirror of createPaymentPlanSchema/updatePaymentPlanSchema's
// own Zod .refine() — same dual-validation precedent as
// PaymentDetailAccountNumberAlphanumericConstraint (API DTO + shared Zod
// schema both check the same rule independently). FeesService itself
// ALSO re-checks the sum inside the write transaction (see
// docs/DECISIONS.md) — this is the first of three independent checks,
// not a substitute for the other two.
@ValidatorConstraint({ name: "paymentPlanPartsSum", async: false })
export class PaymentPlanPartsSumConstraint implements ValidatorConstraintInterface {
  validate(parts: unknown, _args: ValidationArguments): boolean {
    if (!Array.isArray(parts)) {
      return false;
    }
    const sum = (parts as PaymentPlanPartDto[]).reduce((total, part) => total + (part?.shareBasisPoints ?? 0), 0);
    return sum === PAYMENT_PLAN_TOTAL_BASIS_POINTS;
  }

  defaultMessage(): string {
    return `The parts' shares must add up to exactly ${PAYMENT_PLAN_TOTAL_BASIS_POINTS} basis points (100%).`;
  }
}
