import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { UserRole } from "@prisma/client";
import { Roles } from "../common/decorators/roles.decorator";
import { Audit } from "../common/decorators/audit.decorator";
import { FeesService } from "./fees.service";
import { CreateFeeScheduleDto } from "./dto/create-fee-schedule.dto";
import { UpdateFeeScheduleDto } from "./dto/update-fee-schedule.dto";
import { ListFeeSchedulesQueryDto } from "./dto/list-fee-schedules-query.dto";
import { ListFeesStudentsQueryDto } from "./dto/list-fees-students-query.dto";

// v0.10 step 1 (SPEC_V0.10.md §5/§6) — the role matrix for everything
// built so far: PROPRIETOR/SCHOOL_ADMIN write schedules, BURSAR reads them
// (needed later for charge generation) and reads the fees-only student
// lookup. No TEACHER/PARENT/STUDENT path anywhere in this controller.
@Controller("fees")
export class FeesController {
  constructor(private readonly feesService: FeesService) {}

  @Roles(UserRole.PROPRIETOR, UserRole.SCHOOL_ADMIN, UserRole.BURSAR)
  @Get("students")
  findStudents(@Query() query: ListFeesStudentsQueryDto) {
    return this.feesService.findStudents(query);
  }

  @Roles(UserRole.PROPRIETOR, UserRole.SCHOOL_ADMIN, UserRole.BURSAR)
  @Get("schedules")
  findAllSchedules(@Query() query: ListFeeSchedulesQueryDto) {
    return this.feesService.findAllSchedules(query);
  }

  @Roles(UserRole.PROPRIETOR, UserRole.SCHOOL_ADMIN, UserRole.BURSAR)
  @Get("schedules/:id")
  findOneSchedule(@Param("id", ParseUUIDPipe) id: string) {
    return this.feesService.findOneSchedule(id);
  }

  @Roles(UserRole.PROPRIETOR, UserRole.SCHOOL_ADMIN)
  @Audit("feeSchedule", "create")
  @Post("schedules")
  createSchedule(@Body() dto: CreateFeeScheduleDto) {
    return this.feesService.createSchedule(dto);
  }

  @Roles(UserRole.PROPRIETOR, UserRole.SCHOOL_ADMIN)
  @Audit("feeSchedule", "update")
  @Patch("schedules/:id")
  updateSchedule(@Param("id", ParseUUIDPipe) id: string, @Body() dto: UpdateFeeScheduleDto) {
    return this.feesService.updateSchedule(id, dto);
  }
}
