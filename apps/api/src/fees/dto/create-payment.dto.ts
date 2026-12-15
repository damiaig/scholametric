import { Transform } from "class-transformer";
import {
  IsDateString,
  IsEnum,
  IsInt,
  IsOptional,
  IsPositive,
  IsUUID,
  Matches,
  Max,
  Validate,
  ValidationArguments,
  ValidatorConstraint,
  ValidatorConstraintInterface,
} from "class-validator";
import { PaymentMethod } from "@prisma/client";
import { MAX_PAYMENT_KOBO } from "@scholametric/shared";

// POST /fees/students/:id/payments (SPEC_V0.10.md §2/§4/§5, v0.10 step 3a
// review item 1 — fixed in review round 3) — reference is required only
// when method is BANK_TRANSFER or POS (a cash/"other" desk payment often
// has no bank reference), mirrored exactly by the DB CHECK
// (ledger_entries_type_shape_chk). idempotencyKey is required, not
// optional (review item 4/5): an optional field is too easy for a future
// caller to forget, and this is a real money-duplication risk if skipped.
//
// review round 3 — @ValidateIf(false) skips every OTHER validator on
// that property, regardless of decorator order (not just the ones
// textually written after it, and not just the "required" ones): the
// original shape
// (@ValidateIf guarding @IsString/@MinLength/@MaxLength) left a CASH/
// OTHER reference completely unvalidated whenever the condition was
// false, contradicting its own comment ("still validated if present").
// A blank/non-string/over-length reference for CASH/OTHER would reach
// the service unchanged and either get stored as whitespace (violating
// the DB CHECK's length(btrim(reference)) > 0 clause -> an uncaught,
// untranslated 500) or fail type-wise inside Prisma. One custom
// constraint (same precedent as generate-charges.dto.ts's
// ExactlyOneOfClassArmOrStudentConstraint, for a rule no single-field
// decorator chain can express) now encodes the FULL rule in one place:
//   - undefined/null: valid for CASH/OTHER, invalid for BANK_TRANSFER/POS.
//   - non-string present value: always invalid, regardless of method.
//   - string, blank after trimming: same as undefined/null above.
//   - string, non-blank after trimming, length > 200: always invalid.
//   - otherwise: valid.
// The @Transform below (which still runs even when @ValidateIf would
// have blocked everything) normalizes blank/whitespace-only input to
// `undefined` and trims a real value — so a valid reference is also
// stored trimmed, and the constraint only ever has to distinguish
// "genuinely absent" from "a real string" or "the wrong type".
@ValidatorConstraint({ name: "paymentReferenceShape", async: false })
class PaymentReferenceShapeConstraint implements ValidatorConstraintInterface {
  validate(value: unknown, args: ValidationArguments): boolean {
    const dto = args.object as CreatePaymentDto;
    const requiresReference = dto.method === PaymentMethod.BANK_TRANSFER || dto.method === PaymentMethod.POS;

    if (value === undefined || value === null) {
      return !requiresReference;
    }
    if (typeof value !== "string") {
      return false;
    }
    return value.length <= 200;
  }

  defaultMessage(args: ValidationArguments): string {
    const dto = args.object as CreatePaymentDto;
    const requiresReference = dto.method === PaymentMethod.BANK_TRANSFER || dto.method === PaymentMethod.POS;
    return requiresReference
      ? "A reference is required for bank transfer and POS payments."
      : "Reference must be a string of at most 200 characters.";
  }
}

export class CreatePaymentDto {
  @IsInt()
  @IsPositive()
  @Max(MAX_PAYMENT_KOBO, { message: `Amount cannot exceed ${MAX_PAYMENT_KOBO} kobo.` })
  amountKobo!: number;

  @IsEnum(PaymentMethod)
  method!: PaymentMethod;

  // Blank/whitespace-only -> undefined (review round 3's mutation check:
  // removing this normalization step alone makes a blank CASH reference
  // reach the service as non-null whitespace, which the DB CHECK's
  // length(btrim(reference)) > 0 clause rejects — an uncaught 500, not a
  // clean 400). A non-string value passes through unchanged for
  // PaymentReferenceShapeConstraint to reject by type.
  @Transform(({ value }) => (typeof value === "string" ? value.trim() || undefined : value))
  @Validate(PaymentReferenceShapeConstraint)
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
