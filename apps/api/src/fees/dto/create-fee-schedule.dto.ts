import { Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsEnum, IsUUID, ValidateNested } from "class-validator";
import { StudentResidency } from "@prisma/client";
import { MAX_FEE_SCHEDULE_ITEMS } from "@scholametric/shared";
import { FeeScheduleItemDto } from "./fee-schedule-item.dto";

export class CreateFeeScheduleDto {
  @IsUUID()
  termId!: string;

  @IsUUID()
  classLevelId!: string;

  @IsEnum(StudentResidency)
  residency!: StudentResidency;

  @IsArray()
  @ArrayMinSize(1, { message: "At least one fee item is required." })
  @ArrayMaxSize(MAX_FEE_SCHEDULE_ITEMS, { message: `At most ${MAX_FEE_SCHEDULE_ITEMS} fee items are allowed.` })
  @ValidateNested({ each: true })
  @Type(() => FeeScheduleItemDto)
  items!: FeeScheduleItemDto[];
}
