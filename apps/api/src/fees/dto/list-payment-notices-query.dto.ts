import { IsEnum, IsOptional } from "class-validator";
import { PaymentNoticeStatus } from "@prisma/client";
import { PaginationQueryDto } from "../../common/pagination/pagination-query.dto";

// GET /fees/payment-notices?status (SPEC_V0.10.md §6) — Bursar/Admin/
// Proprietor's decision queue. Unfiltered (no status) returns every
// notice, oldest-first (FeesService.listPaymentNotices).
export class ListPaymentNoticesQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsEnum(PaymentNoticeStatus)
  status?: PaymentNoticeStatus;
}
