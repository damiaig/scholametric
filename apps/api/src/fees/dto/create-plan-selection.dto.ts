import { Transform } from "class-transformer";
import { IsOptional, IsString, IsUUID, MaxLength } from "class-validator";

// POST /me/children/:childId/fees/plan-requests (SPEC_V0.10.md §5) —
// content-idempotent: the SAME student+term+plan while a REQUESTED row
// is already open replays it (201 + Idempotent-Replayed, no new audit
// row); a DIFFERENT plan while one is open is a 409 (see
// FeesService.createPlanSelection).
export class CreatePlanSelectionDto {
  @IsUUID()
  termId!: string;

  @IsUUID()
  planId!: string;

  @IsOptional()
  @Transform(({ value }) => (typeof value === "string" ? value.trim() || undefined : value))
  @IsString()
  @MaxLength(500)
  note?: string;
}
