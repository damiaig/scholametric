import { IsEnum, IsIn, IsOptional, IsString, MinLength } from "class-validator";
import { JobTitle, UserRole, UserStatus } from "@prisma/client";

// BURSAR added v0.10 step 1 (SPEC_V0.10.md §2) — see create-personnel.dto.ts.
const PERSONNEL_ASSIGNABLE_ROLES = [UserRole.PROPRIETOR, UserRole.SCHOOL_ADMIN, UserRole.TEACHER, UserRole.BURSAR] as const;

export class UpdatePersonnelDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  firstName?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  lastName?: string;

  @IsOptional()
  @IsIn(PERSONNEL_ASSIGNABLE_ROLES)
  role?: (typeof PERSONNEL_ASSIGNABLE_ROLES)[number];

  @IsOptional()
  @IsEnum(JobTitle)
  jobTitle?: JobTitle;

  @IsOptional()
  @IsString()
  phone?: string;

  @IsOptional()
  @IsString()
  qualification?: string;

  @IsOptional()
  @IsIn([UserStatus.ACTIVE, UserStatus.DISABLED])
  status?: UserStatus;
}
