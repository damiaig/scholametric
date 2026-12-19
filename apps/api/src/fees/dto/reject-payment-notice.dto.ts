import { Transform } from "class-transformer";
import { IsString, MaxLength, MinLength } from "class-validator";

// POST /fees/payment-notices/:id/reject — a single conditional UPDATE
// (FeesService.rejectPaymentNotice), no transaction, no lock: Postgres's
// own row-level lock on `UPDATE ... WHERE status = 'PENDING'` is what
// guarantees a notice is decided at most once (docs/DECISIONS.md, v0.10
// step 3c).
export class RejectPaymentNoticeDto {
  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString()
  @MinLength(1, { message: "A reason is required." })
  @MaxLength(500, { message: "Reason cannot exceed 500 characters." })
  reason!: string;
}
