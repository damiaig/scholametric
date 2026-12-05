import { IsEnum, IsOptional, IsUUID } from "class-validator";
import { StudentResidency } from "@prisma/client";
import { PaginationQueryDto } from "../../common/pagination/pagination-query.dto";

export class ListFeeSchedulesQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsUUID()
  termId?: string;

  @IsOptional()
  @IsUUID()
  classLevelId?: string;

  @IsOptional()
  @IsEnum(StudentResidency)
  residency?: StudentResidency;
}
