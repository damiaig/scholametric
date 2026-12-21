import { IsInt, Max, Min } from "class-validator";
import { PAYMENT_PLAN_TOTAL_BASIS_POINTS } from "@scholametric/shared";

// No `id` field — unlike FeeScheduleItemDto, a part has no stable
// identity any other table ever references (nothing snapshots a part's
// id), and parts are only ever written wholesale (create, or a full
// replace while unreferenced) — see PaymentPlan's schema comment for why
// they become immutable once any selection exists. `position` is the
// part's index in this array, not a field here.
export class PaymentPlanPartDto {
  @IsInt()
  @Min(1, { message: "Each part's share must be greater than 0 basis points." })
  @Max(PAYMENT_PLAN_TOTAL_BASIS_POINTS, { message: `A part's share cannot exceed ${PAYMENT_PLAN_TOTAL_BASIS_POINTS} basis points.` })
  shareBasisPoints!: number;

  @IsInt()
  @Min(0, { message: "A due offset cannot be negative." })
  dueOffsetDays!: number;
}
