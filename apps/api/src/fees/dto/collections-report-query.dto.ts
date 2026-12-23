import { IsDateString, IsOptional, IsUUID, Matches } from "class-validator";

// GET /fees/reports/collections — exactly one of termId OR a from+to pair
// (never both, never neither; from without to or to without from is also
// invalid). All of this is cross-field, so it's enforced in
// FeesReportsService, not here — @IsOptional() on every field here means
// a validator attached to just one of them would silently not run when
// that field is the one omitted (see docs/DECISIONS.md, 2026-12-21, for
// why this differs from GenerateChargesDto's single-field XOR validator).
// `from`/`to` reuse the exact date-only format already established for
// entryDate elsewhere in this module (CreatePaymentDto etc.) — IsDateString
// with strict:true already rejects non-existent calendar dates (e.g.
// 2026-02-30), confirmed against this install's validator.js.
export class CollectionsReportQueryDto {
  @IsOptional()
  @IsUUID()
  termId?: string;

  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: "from must be a date-only string (YYYY-MM-DD), not a timestamp." })
  from?: string;

  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: "to must be a date-only string (YYYY-MM-DD), not a timestamp." })
  to?: string;
}
