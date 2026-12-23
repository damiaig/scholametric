import { IsOptional, IsUUID } from "class-validator";

// GET /fees/overview?termId — optional, defaults to the school's current
// term (404 if neither is given and there isn't one).
export class OverviewQueryDto {
  @IsOptional()
  @IsUUID()
  termId?: string;
}
