import { Transform, Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsOptional, IsString, MaxLength, MinLength, Validate, ValidateNested } from "class-validator";
import { MAX_PAYMENT_PLAN_NAME_LENGTH, MAX_PAYMENT_PLAN_PARTS } from "@scholametric/shared";
import { PaymentPlanPartDto } from "./payment-plan-part.dto";
import { PaymentPlanPartsSumConstraint } from "./payment-plan-parts-sum.validator";

// POST /fees/plans (SPEC_V0.10.md §4/§5) — isActive defaults true,
// isDefault defaults false (FeesService.createPlan), same "publish is
// just an ordinary create" shape as CreatePaymentDetailDto.
export class CreatePaymentPlanDto {
  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString()
  @MinLength(1, { message: "A plan name is required." })
  @MaxLength(MAX_PAYMENT_PLAN_NAME_LENGTH, { message: `Plan name cannot exceed ${MAX_PAYMENT_PLAN_NAME_LENGTH} characters.` })
  name!: string;

  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @IsArray()
  @ArrayMinSize(1, { message: "At least one part is required." })
  @ArrayMaxSize(MAX_PAYMENT_PLAN_PARTS, { message: `At most ${MAX_PAYMENT_PLAN_PARTS} parts are allowed.` })
  @ValidateNested({ each: true })
  @Type(() => PaymentPlanPartDto)
  @Validate(PaymentPlanPartsSumConstraint)
  parts!: PaymentPlanPartDto[];
}
