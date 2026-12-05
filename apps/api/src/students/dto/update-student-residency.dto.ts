import { IsEnum } from "class-validator";
import { StudentResidency } from "@prisma/client";

// PATCH /students/:id/residency (SPEC_V0.10.md §4, v0.10 step 1) — a
// dedicated single-purpose DTO, same shape as WithdrawStudentDto, rather
// than folded into UpdateStudentDto: PROPRIETOR/SCHOOL_ADMIN only, and
// refused (400) for BOARDING while the school's hasBoarding flag is off
// (StudentsService.setResidency).
export class UpdateStudentResidencyDto {
  @IsEnum(StudentResidency)
  residency!: StudentResidency;
}
