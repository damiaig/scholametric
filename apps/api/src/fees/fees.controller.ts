import { Body, Controller, Get, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query, Res } from "@nestjs/common";
import type { Response } from "express";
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
import { CreatePaymentDto } from "./dto/create-payment.dto";
import { ReverseEntryDto } from "./dto/reverse-entry.dto";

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

  // v0.10 step 3a (SPEC_V0.10.md §5's table: Bursar/Admin/Proprietor
  // record payments) — a replay must answer 200, a real creation 201.
  // @Res({ passthrough: true }) does NOT work for this: confirmed by
  // reading @nestjs/core's RouterExecutionContext — with passthrough,
  // Nest still calls responseController.apply(result, res,
  // httpStatusCode) afterward, where httpStatusCode was already fixed
  // at request-dispatch time (getStatusByMethod -> 201 for every POST,
  // since no @HttpCode() here), and ExpressAdapter#reply() then calls
  // `response.status(statusCode)` UNCONDITIONALLY, silently overwriting
  // whatever this handler set. Using full manual mode (@Res() with NO
  // passthrough) instead sets isResponseHandled = true, which skips
  // Nest's own apply()/reply() entirely — this handler sends the
  // response itself. AuditInterceptor is unaffected either way: it
  // reads the handler's RETURN value directly from the Observable
  // chain, independent of how (or whether) Nest itself sends the HTTP
  // response — so `return record` below still drives the audit write
  // (or SKIP_AUDIT no-op) exactly as it would under passthrough.
  @Roles(UserRole.PROPRIETOR, UserRole.SCHOOL_ADMIN, UserRole.BURSAR)
  @Audit("ledgerEntry", "payment")
  @Post("students/:id/payments")
  async createPayment(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: CreatePaymentDto,
    @CurrentUser() user: AuthenticatedUser,
    @Res() res: Response,
  ) {
    const { record, replayed } = await this.feesService.createPayment(id, dto, user);
    res.status(replayed ? HttpStatus.OK : HttpStatus.CREATED).json(record);
    return record;
  }

  // §5's table: reversals are Admin/Proprietor only, never Bursar.
  @Roles(UserRole.PROPRIETOR, UserRole.SCHOOL_ADMIN)
  @Audit("ledgerEntry", "reversal")
  @Post("entries/:id/reversal")
  reverseEntry(@Param("id", ParseUUIDPipe) id: string, @Body() dto: ReverseEntryDto, @CurrentUser() user: AuthenticatedUser) {
    return this.feesService.reverseEntry(id, dto, user);
  }
}
