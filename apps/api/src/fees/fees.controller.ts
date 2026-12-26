import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query, Res } from "@nestjs/common";
import type { Response } from "express";
import { UserRole } from "@prisma/client";
import { Roles } from "../common/decorators/roles.decorator";
import { Audit } from "../common/decorators/audit.decorator";
import { CurrentUser } from "../common/decorators/current-user.decorator";
import type { AuthenticatedUser } from "../common/types/authenticated-user";
import { PaginationQueryDto } from "../common/pagination/pagination-query.dto";
import { FeesService } from "./fees.service";
import { FeesReportsService } from "./fees-reports.service";
import { DebtorsReportQueryDto } from "./dto/debtors-report-query.dto";
import { OverviewQueryDto } from "./dto/overview-query.dto";
import { CollectionsReportQueryDto } from "./dto/collections-report-query.dto";
import { CreateFeeScheduleDto } from "./dto/create-fee-schedule.dto";
import { UpdateFeeScheduleDto } from "./dto/update-fee-schedule.dto";
import { ListFeeSchedulesQueryDto } from "./dto/list-fee-schedules-query.dto";
import { ListFeesStudentsQueryDto } from "./dto/list-fees-students-query.dto";
import { GenerateChargesDto } from "./dto/generate-charges.dto";
import { CreateAdjustmentDto } from "./dto/create-adjustment.dto";
import { CreatePaymentDto } from "./dto/create-payment.dto";
import { CreateRefundDto } from "./dto/create-refund.dto";
import { ReverseEntryDto } from "./dto/reverse-entry.dto";
import { ListPaymentNoticesQueryDto } from "./dto/list-payment-notices-query.dto";
import { ConfirmPaymentNoticeDto } from "./dto/confirm-payment-notice.dto";
import { RejectPaymentNoticeDto } from "./dto/reject-payment-notice.dto";
import { CreatePaymentDetailDto } from "./dto/create-payment-detail.dto";
import { UpdatePaymentDetailDto } from "./dto/update-payment-detail.dto";
import { CreatePaymentPlanDto } from "./dto/create-payment-plan.dto";
import { UpdatePaymentPlanDto } from "./dto/update-payment-plan.dto";
import { ListPlanRequestsQueryDto } from "./dto/list-plan-requests-query.dto";
import { DecidePlanRequestDto } from "./dto/decide-plan-request.dto";

// v0.10 step 1/2 (SPEC_V0.10.md §5/§6) — the role matrix for everything
// built so far: PROPRIETOR/SCHOOL_ADMIN write schedules AND adjustments;
// BURSAR reads schedules, the fees-only student lookup, generates charges,
// and reads a student's ledger, but never writes an adjustment (§5's
// table: "no" for Bursar there, unlike generate/record-payment). No
// TEACHER/PARENT/STUDENT path anywhere in this controller.
@Controller("fees")
export class FeesController {
  constructor(
    private readonly feesService: FeesService,
    private readonly feesReportsService: FeesReportsService,
  ) {}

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

  // v0.10 step 6a (part a) — same 201-always + Idempotent-Replayed header
  // contract as createPayment above, same reasoning (including the same
  // AuditInterceptor-ordering fix via passthrough mode).
  @Roles(UserRole.PROPRIETOR, UserRole.SCHOOL_ADMIN)
  @Audit("ledgerEntry", "adjustment")
  @Post("students/:id/adjustments")
  async createAdjustment(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: CreateAdjustmentDto,
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { record, replayed } = await this.feesService.createAdjustment(id, dto, user);
    if (replayed) {
      res.setHeader("Idempotent-Replayed", "true");
    }
    return record;
  }

  @Roles(UserRole.PROPRIETOR, UserRole.SCHOOL_ADMIN, UserRole.BURSAR)
  @Get("students/:id/ledger")
  getLedger(@Param("id", ParseUUIDPipe) id: string, @Query() query: PaginationQueryDto) {
    return this.feesService.getLedger(id, query);
  }

  // v0.10 step 3a (SPEC_V0.10.md §5's table: Bursar/Admin/Proprietor
  // record payments) — review round 3's contract change: a replay now
  // answers 201 too (same as a real creation), signaled instead by the
  // `Idempotent-Replayed: true` response header, via
  // @Res({ passthrough: true }).
  //
  // The PREVIOUS shape (full manual @Res(), no passthrough, to return
  // 200 on replay) had a real, found-by-review bug: full manual mode
  // sets Nest's own isResponseHandled = true, skipping
  // responseController.apply()/reply() entirely, which means the
  // handler's own `res.status(...).json(record)` call sends the
  // response to the client SYNCHRONOUSLY, as part of this method's own
  // execution — i.e. BEFORE next.handle() even emits a value for
  // AuditInterceptor's concatMap to run against. The audit write and
  // the HTTP response had no guaranteed ordering: a test asserting "the
  // audit row exists right after getting the response" was racing the
  // interceptor's still-in-flight `await this.prisma.auditLog.create()`
  // against whatever had already been sent to the client, and could
  // only be made reliable with polling.
  //
  // Passthrough mode doesn't have this problem, and is now sufficient
  // since status is always 201 (nothing conditional left to set):
  // isResponseHandled stays false, so Nest's OWN reply() is still what
  // sends the response, and reply() only runs AFTER the full
  // interceptor chain (including AuditInterceptor's concatMap) has
  // resolved and emitted its final value — confirmed by reading
  // RouterExecutionContext's createHandleResponseFn, which calls
  // responseController.apply() with the Observable chain's fully
  // resolved result, never the handler's own synchronous side effects.
  // This makes "audit row exists" deterministic again: by the time the
  // client's request resolves at all, the audit write (or the
  // SKIP_AUDIT no-op decision) has already happened, no polling needed.
  // A header set via `res` in passthrough mode survives untouched:
  // ExpressAdapter#reply() only ever calls `response.status(...)` and
  // `.json(...)`, never anything that clears a header set earlier.
  @Roles(UserRole.PROPRIETOR, UserRole.SCHOOL_ADMIN, UserRole.BURSAR)
  @Audit("ledgerEntry", "payment")
  @Post("students/:id/payments")
  async createPayment(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: CreatePaymentDto,
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { record, replayed } = await this.feesService.createPayment(id, dto, user);
    if (replayed) {
      res.setHeader("Idempotent-Replayed", "true");
    }
    return record;
  }

  // v0.10 step 3b — §5's table: refunds are Admin/Proprietor only, never
  // Bursar (unlike payments). Same 201-always + Idempotent-Replayed
  // header contract as createPayment, same reasoning.
  @Roles(UserRole.PROPRIETOR, UserRole.SCHOOL_ADMIN)
  @Audit("ledgerEntry", "refund")
  @Post("students/:id/refunds")
  async createRefund(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: CreateRefundDto,
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { record, replayed } = await this.feesService.createRefund(id, dto, user);
    if (replayed) {
      res.setHeader("Idempotent-Replayed", "true");
    }
    return record;
  }

  // §5's table: reversals are Admin/Proprietor only, never Bursar.
  @Roles(UserRole.PROPRIETOR, UserRole.SCHOOL_ADMIN)
  @Audit("ledgerEntry", "reversal")
  @Post("entries/:id/reversal")
  reverseEntry(@Param("id", ParseUUIDPipe) id: string, @Body() dto: ReverseEntryDto, @CurrentUser() user: AuthenticatedUser) {
    return this.feesService.reverseEntry(id, dto, user);
  }

  // v0.10 step 3c (SPEC_V0.10.md §5/§6) — the decision queue: confirm or
  // reject a payment notice are Bursar/Admin/Proprietor, same as
  // createPayment, unlike refunds/reversals/adjustments above.
  @Roles(UserRole.PROPRIETOR, UserRole.SCHOOL_ADMIN, UserRole.BURSAR)
  @Get("payment-notices")
  listPaymentNotices(@Query() query: ListPaymentNoticesQueryDto) {
    return this.feesService.listPaymentNotices(query);
  }

  // Same 201-always + Idempotent-Replayed header contract as createPayment
  // above, same reasoning (review round 3's AuditInterceptor-ordering fix
  // applies identically here).
  @Roles(UserRole.PROPRIETOR, UserRole.SCHOOL_ADMIN, UserRole.BURSAR)
  @Audit("paymentNotice", "confirm")
  @Post("payment-notices/:id/confirm")
  async confirmPaymentNotice(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: ConfirmPaymentNoticeDto,
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { record, replayed } = await this.feesService.confirmPaymentNotice(id, dto, user);
    if (replayed) {
      res.setHeader("Idempotent-Replayed", "true");
    }
    return record;
  }

  // An action on an existing row, no new resource created — 200, not the
  // POST default 201 (same convention as /me/homework/:id/complete and
  // evaluations/:id/publish elsewhere in this codebase).
  @Roles(UserRole.PROPRIETOR, UserRole.SCHOOL_ADMIN, UserRole.BURSAR)
  @Audit("paymentNotice", "reject")
  @Post("payment-notices/:id/reject")
  @HttpCode(HttpStatus.OK)
  rejectPaymentNotice(@Param("id", ParseUUIDPipe) id: string, @Body() dto: RejectPaymentNoticeDto, @CurrentUser() user: AuthenticatedUser) {
    return this.feesService.rejectPaymentNotice(id, dto, user);
  }

  // v0.10 step 3d (SPEC_V0.10.md §5/§6) — Bursar reads the list (same
  // tier as the ledger/schedule reads above); publishing (create/edit)
  // and the audit history are Admin/Proprietor only, one tier narrower
  // than payment notices' decision queue.
  @Roles(UserRole.PROPRIETOR, UserRole.SCHOOL_ADMIN, UserRole.BURSAR)
  @Get("payment-details")
  listPaymentDetails(@Query() query: PaginationQueryDto) {
    return this.feesService.listPaymentDetails(query);
  }

  @Roles(UserRole.PROPRIETOR, UserRole.SCHOOL_ADMIN)
  @Audit("schoolPaymentDetail", "create")
  @Post("payment-details")
  createPaymentDetail(@Body() dto: CreatePaymentDetailDto, @CurrentUser() user: AuthenticatedUser) {
    return this.feesService.createPaymentDetail(dto, user);
  }

  // PATCH already defaults to 200 (only POST defaults to 201) — no
  // @HttpCode override needed, same as updateSchedule above. Same
  // 200-always + Idempotent-Replayed header contract as every other
  // replay-capable route in this module: a no-op PATCH (merged values
  // identical to the row's current ones) still 200s, just tagged.
  @Roles(UserRole.PROPRIETOR, UserRole.SCHOOL_ADMIN)
  @Audit("schoolPaymentDetail", "update")
  @Patch("payment-details/:id")
  async updatePaymentDetail(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: UpdatePaymentDetailDto,
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { record, replayed } = await this.feesService.updatePaymentDetail(id, dto, user);
    if (replayed) {
      res.setHeader("Idempotent-Replayed", "true");
    }
    return record;
  }

  @Roles(UserRole.PROPRIETOR, UserRole.SCHOOL_ADMIN)
  @Get("payment-details/:id/history")
  listPaymentDetailHistory(@Param("id", ParseUUIDPipe) id: string, @Query() query: PaginationQueryDto) {
    return this.feesService.listPaymentDetailHistory(id, query);
  }

  // v0.10 step 4 (SPEC_V0.10.md §4/§5) — Bursar reads the plan list
  // (same precedent as GET /fees/schedules) but never the approval
  // queue below, and never writes (see docs/BACKLOG.md for why).
  @Roles(UserRole.PROPRIETOR, UserRole.SCHOOL_ADMIN, UserRole.BURSAR)
  @Get("plans")
  listPlans(@Query() query: PaginationQueryDto) {
    return this.feesService.listPlans(query);
  }

  @Roles(UserRole.PROPRIETOR, UserRole.SCHOOL_ADMIN)
  @Audit("paymentPlan", "create")
  @Post("plans")
  createPlan(@Body() dto: CreatePaymentPlanDto) {
    return this.feesService.createPlan(dto);
  }

  @Roles(UserRole.PROPRIETOR, UserRole.SCHOOL_ADMIN)
  @Audit("paymentPlan", "update")
  @Patch("plans/:id")
  updatePlan(@Param("id", ParseUUIDPipe) id: string, @Body() dto: UpdatePaymentPlanDto) {
    return this.feesService.updatePlan(id, dto);
  }

  @Roles(UserRole.PROPRIETOR, UserRole.SCHOOL_ADMIN)
  @Get("plan-requests")
  listPlanRequests(@Query() query: ListPlanRequestsQueryDto) {
    return this.feesService.listPlanRequests(query);
  }

  @Roles(UserRole.PROPRIETOR, UserRole.SCHOOL_ADMIN)
  @Audit("studentPlanSelection", "decide")
  @Patch("plan-requests/:id")
  decidePlanRequest(@Param("id", ParseUUIDPipe) id: string, @Body() dto: DecidePlanRequestDto, @CurrentUser() user: AuthenticatedUser) {
    return this.feesService.decidePlanRequest(id, dto, user);
  }

  // v0.10 step 5 (SPEC_V0.10.md §5's table: "see overall fee status,
  // reports" — Bursar/Admin/Proprietor, same tier as GET /fees/students).
  // All three below are read-only: no @Audit, no state change possible.
  @Roles(UserRole.PROPRIETOR, UserRole.SCHOOL_ADMIN, UserRole.BURSAR)
  @Get("reports/debtors")
  debtorsReport(@Query() query: DebtorsReportQueryDto) {
    return this.feesReportsService.debtors(query);
  }

  @Roles(UserRole.PROPRIETOR, UserRole.SCHOOL_ADMIN, UserRole.BURSAR)
  @Get("reports/collections")
  collectionsReport(@Query() query: CollectionsReportQueryDto) {
    return this.feesReportsService.collections(query);
  }

  @Roles(UserRole.PROPRIETOR, UserRole.SCHOOL_ADMIN, UserRole.BURSAR)
  @Get("overview")
  overview(@Query() query: OverviewQueryDto) {
    return this.feesReportsService.overview(query);
  }
}
