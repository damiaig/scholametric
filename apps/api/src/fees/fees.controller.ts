import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { UserRole } from "@prisma/client";
import { Roles } from "../common/decorators/roles.decorator";
import { Audit } from "../common/decorators/audit.decorator";
import { CurrentUser } from "../common/decorators/current-user.decorator";
import type { AuthenticatedUser } from "../common/types/authenticated-user";
import { PaginationQueryDto } from "../common/pagination/pagination-query.dto";
import { FeesService } from "./fees.service";
import { CreateFeeScheduleDto } from "./dto/create-fee-schedule.dto";
import { UpdateFeeScheduleDto } from "./dto/update-fee-schedule.dto";
import { ListFeeSchedulesQueryDto } from "./dto/list-fee-schedules-query.dto";
import { ListFeesStudentsQueryDto } from "./dto/list-fees-students-query.dto";
import { GenerateChargesDto } from "./dto/generate-charges.dto";
import { CreateAdjustmentDto } from "./dto/create-adjustment.dto";

// v0.10 step 1/2 (SPEC_V0.10.md §5/§6) — the role matrix for everything
// built so far: PROPRIETOR/SCHOOL_ADMIN write schedules AND adjustments;
// BURSAR reads schedules, the fees-only student lookup, generates charges,
// and reads a student's ledger, but never writes an adjustment (§5's
// table: "no" for Bursar there, unlike generate/record-payment). No
// TEACHER/PARENT/STUDENT path anywhere in this controller.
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

  // v0.10 step 2 — the response's own `id` (the targeted student or class
  // arm) is what AuditInterceptor keys the audit_logs row off, same
  // contract as every other audited route (response.id), not a
  // fabricated id: this report has no single created/updated resource of
  // its own.
  @Roles(UserRole.PROPRIETOR, UserRole.SCHOOL_ADMIN, UserRole.BURSAR)
  @Audit("ledgerEntry", "generate")
  @Post("charges/generate")
  generateCharges(@Body() dto: GenerateChargesDto, @CurrentUser() user: AuthenticatedUser) {
    return this.feesService.generateCharges(dto, user);
  }

  @Roles(UserRole.PROPRIETOR, UserRole.SCHOOL_ADMIN)
  @Audit("ledgerEntry", "adjustment")
  @Post("students/:id/adjustments")
  createAdjustment(@Param("id", ParseUUIDPipe) id: string, @Body() dto: CreateAdjustmentDto, @CurrentUser() user: AuthenticatedUser) {
    return this.feesService.createAdjustment(id, dto, user);
  }

  @Roles(UserRole.PROPRIETOR, UserRole.SCHOOL_ADMIN, UserRole.BURSAR)
  @Get("students/:id/ledger")
  getLedger(@Param("id", ParseUUIDPipe) id: string, @Query() query: PaginationQueryDto) {
    return this.feesService.getLedger(id, query);
  }
}
