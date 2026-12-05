import { Transform } from "class-transformer";
import { IsInt, IsOptional, IsPositive, IsString, IsUUID, Max, MaxLength, MinLength } from "class-validator";
import { MAX_FEE_ITEM_KOBO, MAX_FEE_ITEM_NAME_LENGTH } from "@scholametric/shared";

// id present = update that existing row in place; id absent = insert a new
// one. FeesService.replaceItems matches by id, never deletes-and-recreates
// the whole set — see its own doc comment for why (Step 2's ledger entries
// will reference an item by id).
export class FeeScheduleItemDto {
  @IsOptional()
  @IsUUID()
  id?: string;

  // v0.10 step 1 review — trimmed before length/emptiness are checked, so
  // " Tuition " isn't accepted as a different name from "Tuition" (matters
  // for FeesService's case-insensitive duplicate-name check below, which
  // runs on this same trimmed value).
  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_FEE_ITEM_NAME_LENGTH)
  name!: string;

  @IsInt()
  @IsPositive()
  @Max(MAX_FEE_ITEM_KOBO, { message: `Amount cannot exceed ${MAX_FEE_ITEM_KOBO} kobo.` })
  amountKobo!: number;
}
