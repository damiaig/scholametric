import { Transform } from "class-transformer";
import { IsString, MaxLength, MinLength } from "class-validator";

// POST /fees/entries/:id/reversal (SPEC_V0.10.md §4/§5) — no entryDate
// field: a reversal is always recorded "today" (schoolToday()), server
// side, never backdated. 3a whitelists PAYMENT and ADJUSTMENT only
// (FeesService.reverseEntry); REFUND is added in Step 3b.
export class ReverseEntryDto {
  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString()
  @MinLength(1, { message: "A reason is required." })
  @MaxLength(500, { message: "Reason cannot exceed 500 characters." })
  reason!: string;
}
