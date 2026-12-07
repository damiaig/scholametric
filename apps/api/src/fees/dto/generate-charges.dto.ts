import {
  IsOptional,
  IsUUID,
  Validate,
  ValidationArguments,
  ValidatorConstraint,
  ValidatorConstraintInterface,
} from "class-validator";

// POST /fees/charges/generate (SPEC_V0.10.md §6, v0.10 step 2) — exactly
// one of classArmId/studentId, never both, never neither. Same shape as
// RawScoreConsistentWithAbsenceConstraint (grades module) — a first-line
// 400 for a cross-field rule no single-field decorator can express.
@ValidatorConstraint({ name: "exactlyOneOfClassArmOrStudent", async: false })
class ExactlyOneOfClassArmOrStudentConstraint implements ValidatorConstraintInterface {
  validate(_value: unknown, args: ValidationArguments): boolean {
    const obj = args.object as GenerateChargesDto;
    return Boolean(obj.classArmId) !== Boolean(obj.studentId);
  }

  defaultMessage(): string {
    return "Provide exactly one of classArmId or studentId.";
  }
}

export class GenerateChargesDto {
  // The cross-field check is attached here, not to classArmId/studentId
  // themselves: both of those carry @IsOptional(), which short-circuits
  // EVERY other decorator on that same property (including a @Validate())
  // whenever the value is absent — so a payload with NEITHER field set
  // would otherwise skip the check entirely instead of failing it.
  // termId is always required and never skipped, so the constraint always
  // runs regardless of which of the other two is present.
  @IsUUID()
  @Validate(ExactlyOneOfClassArmOrStudentConstraint)
  termId!: string;

  @IsOptional()
  @IsUUID()
  classArmId?: string;

  @IsOptional()
  @IsUUID()
  studentId?: string;
}
