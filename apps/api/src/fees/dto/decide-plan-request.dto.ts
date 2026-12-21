import { Transform } from "class-transformer";
import { IsEnum, IsOptional, IsString, MaxLength } from "class-validator";

export class DecidePlanRequestDto {
  @IsEnum(["APPROVED", "REJECTED"], { message: "status must be APPROVED or REJECTED." })
  status!: "APPROVED" | "REJECTED";

  @IsOptional()
  @Transform(({ value }) => (typeof value === "string" ? value.trim() || undefined : value))
  @IsString()
  @MaxLength(500)
  note?: string;
}
