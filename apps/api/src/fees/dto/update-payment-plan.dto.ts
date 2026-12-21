import { Transform, Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsOptional, IsString, MaxLength, MinLength, Validate, ValidateNested } from "class-validator";
import { MAX_PAYMENT_PLAN_NAME_LENGTH, MAX_PAYMENT_PLAN_PARTS } from "@scholametric/shared";
import { PaymentPlanPartDto } from "./payment-plan-part.dto";
import { PaymentPlanPartsSumConstraint } from "./payment-plan-parts-sum.validator";

// PATCH /fees/plans/:id — every field optional, last-writer-wins, no
// optimistic locking (same shape as UpdatePaymentDetailDto). `parts`,
// if present, wholesale-replaces the existing set and is ONLY reachable
// while zero StudentPlanSelection rows reference this plan (checked
// under the plan row's own FOR UPDATE lock, not just here) — see
// PaymentPlan's schema comment. `isActive: false` is rejected (409)
// while `isDefault` is still true on this same plan.
export class UpdatePaymentPlanDto {
  @IsOptional()
  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString()
  @MinLength(1, { message: "A plan name is required." })
  @MaxLength(MAX_PAYMENT_PLAN_NAME_LENGTH, { message: `Plan name cannot exceed ${MAX_PAYMENT_PLAN_NAME_LENGTH} characters.` })
  name?: string;

  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1, { message: "At least one part is required." })
  @ArrayMaxSize(MAX_PAYMENT_PLAN_PARTS, { message: `At most ${MAX_PAYMENT_PLAN_PARTS} parts are allowed.` })
  @ValidateNested({ each: true })
  @Type(() => PaymentPlanPartDto)
  @Validate(PaymentPlanPartsSumConstraint)
  parts?: PaymentPlanPartDto[];
}
