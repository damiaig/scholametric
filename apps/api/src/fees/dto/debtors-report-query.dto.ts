import { IsOptional, IsUUID } from "class-validator";
import { PaginationQueryDto } from "../../common/pagination/pagination-query.dto";

// GET /fees/reports/debtors?termId&classArmId — both optional. termId
// defaults to the school's current term (404 if neither is given and
// there isn't one); classArmId, when given, must belong to this school
// (404 otherwise) — enforced in FeesReportsService, not here, same as
// every other cross-tenant existence check in this module.
export class DebtorsReportQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsUUID()
  termId?: string;

  @IsOptional()
  @IsUUID()
  classArmId?: string;
}
