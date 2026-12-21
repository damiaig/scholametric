import { IsEnum, IsOptional, IsUUID } from "class-validator";
import { StudentPlanSelectionStatus } from "@prisma/client";
import { PaginationQueryDto } from "../../common/pagination/pagination-query.dto";

export class ListPlanRequestsQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsEnum(StudentPlanSelectionStatus)
  status?: StudentPlanSelectionStatus;

  @IsOptional()
  @IsUUID()
  termId?: string;

  @IsOptional()
  @IsUUID()
  studentId?: string;
}
