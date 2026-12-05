import { Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, ValidateNested } from "class-validator";
import { MAX_FEE_SCHEDULE_ITEMS } from "@scholametric/shared";
import { FeeScheduleItemDto } from "./fee-schedule-item.dto";

// Items only — termId/classLevelId/residency are immutable after creation
// (changing any of them is really a different schedule, since they're the
// unique key; create a new one instead). See FeesService.replaceItems for
// the stable-id matching rule.
export class UpdateFeeScheduleDto {
  @IsArray()
  @ArrayMinSize(1, { message: "At least one fee item is required." })
  @ArrayMaxSize(MAX_FEE_SCHEDULE_ITEMS, { message: `At most ${MAX_FEE_SCHEDULE_ITEMS} fee items are allowed.` })
  @ValidateNested({ each: true })
  @Type(() => FeeScheduleItemDto)
  items!: FeeScheduleItemDto[];
}
