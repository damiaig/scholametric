import { IsBoolean } from "class-validator";

// PATCH /schools/:id/has-boarding (SPEC_V0.10.md §4, v0.10 step 1) — a
// dedicated DTO/endpoint rather than a field on UpdateSchoolDto: this one
// is SCHOOL_ADMIN/PROPRIETOR only, never SUPER_ADMIN, unlike every field on
// the general update.
export class SetHasBoardingDto {
  @IsBoolean()
  hasBoarding!: boolean;
}
