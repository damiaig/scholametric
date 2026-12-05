import { IsOptional, IsString } from "class-validator";
import { PaginationQueryDto } from "../../common/pagination/pagination-query.dto";

// GET /fees/students — deliberately its own, narrower query shape, not a
// re-export of ListStudentsQueryDto: the Bursar must never reach
// GET /students at all (SPEC_V0.10.md §5's role matrix).
export class ListFeesStudentsQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsString()
  search?: string;
}
