import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query, Res } from "@nestjs/common";
import type { Response } from "express";
import { UserRole } from "@prisma/client";
import { Roles } from "../common/decorators/roles.decorator";
import { CurrentUser } from "../common/decorators/current-user.decorator";
import type { AuthenticatedUser } from "../common/types/authenticated-user";
import { GetStudentResultsQueryDto } from "../grades/dto/get-student-results-query.dto";
import { GetStudentSubjectExamsQueryDto } from "../exams/dto/get-student-subject-exams-query.dto";
import { GetYearExamsQueryDto } from "../exams/dto/get-year-exams-query.dto";
import { GetTimetableRangeDto } from "../calendar/dto/get-timetable-range.dto";
import { MarkHomeworkDoneDto } from "../homework/dto/mark-homework-done.dto";
import { RequestUploadUrlDto } from "../homework/dto/request-upload-url.dto";
import { CommitFileDto } from "../homework/dto/commit-file.dto";
import { CreatePaymentNoticeDto } from "../fees/dto/create-payment-notice.dto";
import { CreatePlanSelectionDto } from "../fees/dto/create-plan-selection.dto";
import { PaginationQueryDto } from "../common/pagination/pagination-query.dto";
import { MeService } from "./me.service";

// No @Roles() at the class level — every authenticated role may ask
// "what's my own teaching load"; the answer is just empty for someone with
// none. The v0.6 step 3 STUDENT routes and step 4 PARENT routes below each
// override with exactly one role — @Roles(STUDENT, PARENT) is deliberately
// NOT used on the param-less /me/report-card: that route resolves "self"
// as one student via user.studentId, which only means something for
// STUDENT; a PARENT (who may have several children) reaches their
// children exclusively through the /me/children* routes below, which take
// a childId and validate it against their own linked set (see
// MeService.assertChildBelongsToCaller's doc comment) before any grade
// query — not a param-less "self" read.
@Controller("me")
export class MeController {
  constructor(private readonly meService: MeService) {}

  @Get("teaching")
  teaching(@CurrentUser() user: AuthenticatedUser) {
    return this.meService.findMyTeaching(user.userId);
  }

  @Roles(UserRole.STUDENT)
  @Get("profile")
  profile(@CurrentUser() user: AuthenticatedUser) {
    return this.meService.getMyProfile(user.userId);
  }

  @Roles(UserRole.STUDENT)
  @Get("terms")
  terms(@CurrentUser() user: AuthenticatedUser) {
    return this.meService.getMyAcademicContext(user.userId);
  }

  @Roles(UserRole.STUDENT)
  @Get("report-card")
  reportCard(@CurrentUser() user: AuthenticatedUser, @Query() query: GetStudentResultsQueryDto) {
    return this.meService.getMyReportCard(user, query);
  }

  // v0.7 step 3 (SPEC_V0.7.md §4) — the per-term "Show exams" button and
  // the year-long Exams view, for a STUDENT's own record.
  @Roles(UserRole.STUDENT)
  @Get("exams")
  exams(@CurrentUser() user: AuthenticatedUser, @Query() query: GetStudentSubjectExamsQueryDto) {
    return this.meService.getMyExams(user, query);
  }

  @Roles(UserRole.STUDENT)
  @Get("year-exams")
  yearExams(@CurrentUser() user: AuthenticatedUser, @Query() query: GetYearExamsQueryDto) {
    return this.meService.getMyYearExams(user, query);
  }

  // v0.8 step 3 (SPEC_V0.8.md §7 item 3) — the student's own class's
  // resolved weekly schedule. No classArmId param anywhere on this route.
  @Roles(UserRole.STUDENT)
  @Get("timetable")
  timetable(@CurrentUser() user: AuthenticatedUser, @Query() query: GetTimetableRangeDto) {
    return this.meService.getMyTimetable(user.userId, query);
  }

  // v0.8.2 step 2 (SPEC_V0.8.2.md §6 item 2) — no classArmId/termId field
  // anywhere on this route; both resolved server-side (current
  // enrollment, current term).
  @Roles(UserRole.STUDENT)
  @Get("homework")
  homework(@CurrentUser() user: AuthenticatedUser) {
    return this.meService.getMyHomework(user.userId);
  }

  // v0.8.4 step 2 (SPEC_V0.8.4.md §4.2) — no classArmId field on this
  // route either; resolved server-side from current enrollment. No
  // termId at all (Lesson has none — session-scoped, not term-scoped).
  @Roles(UserRole.STUDENT)
  @Get("lessons")
  lessons(@CurrentUser() user: AuthenticatedUser) {
    return this.meService.getMyLessons(user.userId);
  }

  // v0.8.4 step 3 (SPEC_V0.8.4.md §5) — download the teacher's own lesson
  // attachment. Same shape as getHomeworkAttachmentDownloadUrl below.
  @Roles(UserRole.STUDENT)
  @Get("lessons/:id/attachments/:attachmentId/download-url")
  getLessonAttachmentDownloadUrl(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("attachmentId", ParseUUIDPipe) attachmentId: string,
  ) {
    return this.meService.getMyLessonAttachmentDownloadUrl(user.userId, id, attachmentId);
  }

  // An action on existing data, not a resource creation — 200, not the
  // POST default 201 (same convention as publish/unpublish/login/refresh
  // elsewhere in this codebase). markedDone toggles either direction
  // through this one call.
  @Roles(UserRole.STUDENT)
  @Post("homework/:id/complete")
  @HttpCode(HttpStatus.OK)
  completeHomework(@CurrentUser() user: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string, @Body() dto: MarkHomeworkDoneDto) {
    return this.meService.markMyHomeworkDone(user.userId, id, dto);
  }

  // v0.8.2 step 4 (SPEC_V0.8.2.md §6 item 4) — CHECKPOINT 1: no classArmId/
  // studentId field anywhere on this route, same as every other own-X
  // homework route above.
  @Roles(UserRole.STUDENT)
  @Post("homework/:id/submissions/upload-url")
  @HttpCode(HttpStatus.OK)
  issueHomeworkUploadUrl(@CurrentUser() user: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string, @Body() dto: RequestUploadUrlDto) {
    return this.meService.issueMyHomeworkUploadUrl(user.userId, id, dto);
  }

  // CHECKPOINT 2: commits the submission using the storage layer's
  // verified actual size.
  @Roles(UserRole.STUDENT)
  @Post("homework/:id/submissions")
  commitHomeworkSubmission(@CurrentUser() user: AuthenticatedUser, @Param("id", ParseUUIDPipe) id: string, @Body() dto: CommitFileDto) {
    return this.meService.commitMyHomeworkSubmission(user.userId, id, dto);
  }

  // v0.8.3 UX Round 2 Step A (SPEC_V0.8.3_ux_round2.md §Step A) — own-
  // submission only, no admin valve (unlike the teacher-side attachment
  // delete): this is the student's own file, never staff cleanup.
  @Roles(UserRole.STUDENT)
  @Delete("homework/:id/submissions/:submissionId")
  deleteHomeworkSubmission(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("submissionId", ParseUUIDPipe) submissionId: string,
  ) {
    return this.meService.deleteMyHomeworkSubmission(user.userId, id, submissionId);
  }

  // v0.8.2 step 4, flag 4 — download the teacher's own attachment.
  @Roles(UserRole.STUDENT)
  @Get("homework/:id/attachments/:attachmentId/download-url")
  getHomeworkAttachmentDownloadUrl(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("attachmentId", ParseUUIDPipe) attachmentId: string,
  ) {
    return this.meService.getMyHomeworkAttachmentDownloadUrl(user.userId, id, attachmentId);
  }

  // v0.8 step 3 — mirrors /me/teaching's own naming convention (the
  // teacher-flavored /me/* route gets an explicit word, unlike STUDENT's
  // plain names above).
  @Roles(UserRole.TEACHER)
  @Get("teaching-timetable")
  teachingTimetable(@CurrentUser() user: AuthenticatedUser, @Query() query: GetTimetableRangeDto) {
    return this.meService.getMyTeachingTimetable(user.userId, query);
  }

  // v0.6 step 4 (SPEC_V0.6.md §2.4) — the child-switcher's data.
  @Roles(UserRole.PARENT)
  @Get("children")
  children(@CurrentUser() user: AuthenticatedUser) {
    return this.meService.getMyChildren(user.userId);
  }

  @Roles(UserRole.PARENT)
  @Get("children/:childId/profile")
  childProfile(@CurrentUser() user: AuthenticatedUser, @Param("childId", ParseUUIDPipe) childId: string) {
    return this.meService.getChildProfile(user.userId, childId);
  }

  @Roles(UserRole.PARENT)
  @Get("children/:childId/terms")
  childTerms(@CurrentUser() user: AuthenticatedUser, @Param("childId", ParseUUIDPipe) childId: string) {
    return this.meService.getChildTerms(user.userId, childId);
  }

  @Roles(UserRole.PARENT)
  @Get("children/:childId/report-card")
  childReportCard(
    @CurrentUser() user: AuthenticatedUser,
    @Param("childId", ParseUUIDPipe) childId: string,
    @Query() query: GetStudentResultsQueryDto,
  ) {
    return this.meService.getChildReportCard(user, childId, query);
  }

  @Roles(UserRole.PARENT)
  @Get("children/:childId/exams")
  childExams(
    @CurrentUser() user: AuthenticatedUser,
    @Param("childId", ParseUUIDPipe) childId: string,
    @Query() query: GetStudentSubjectExamsQueryDto,
  ) {
    return this.meService.getChildExams(user, childId, query);
  }

  @Roles(UserRole.PARENT)
  @Get("children/:childId/year-exams")
  childYearExams(
    @CurrentUser() user: AuthenticatedUser,
    @Param("childId", ParseUUIDPipe) childId: string,
    @Query() query: GetYearExamsQueryDto,
  ) {
    return this.meService.getChildYearExams(user, childId, query);
  }

  // v0.8 step 3 — assertChildBelongsToCaller (inside getChildTimetable)
  // runs before any class resolution, same ordering as every other
  // children/:childId/* route above.
  @Roles(UserRole.PARENT)
  @Get("children/:childId/timetable")
  childTimetable(
    @CurrentUser() user: AuthenticatedUser,
    @Param("childId", ParseUUIDPipe) childId: string,
    @Query() query: GetTimetableRangeDto,
  ) {
    return this.meService.getChildTimetable(user.userId, childId, query);
  }

  // v0.8.2 step 2 — PARENT is read-only here by design; there is no
  // children/:childId/homework/:id/complete route (the spec's own framing
  // is "the STUDENT sets" the tick, not a parent acting on the child's
  // behalf — Dami's ruling at plan time).
  @Roles(UserRole.PARENT)
  @Get("children/:childId/homework")
  childHomework(@CurrentUser() user: AuthenticatedUser, @Param("childId", ParseUUIDPipe) childId: string) {
    return this.meService.getChildHomework(user.userId, childId);
  }

  // v0.8.4 step 2 (SPEC_V0.8.4.md §4.2) — same read-only-by-design
  // framing as childHomework above; assertChildBelongsToCaller (inside
  // getChildLessons) runs before any class resolution.
  @Roles(UserRole.PARENT)
  @Get("children/:childId/lessons")
  childLessons(@CurrentUser() user: AuthenticatedUser, @Param("childId", ParseUUIDPipe) childId: string) {
    return this.meService.getChildLessons(user.userId, childId);
  }

  // v0.8.4 step 3 (SPEC_V0.8.4.md §5) — the parent-side counterpart to
  // getLessonAttachmentDownloadUrl above.
  @Roles(UserRole.PARENT)
  @Get("children/:childId/lessons/:id/attachments/:attachmentId/download-url")
  getChildLessonAttachmentDownloadUrl(
    @CurrentUser() user: AuthenticatedUser,
    @Param("childId", ParseUUIDPipe) childId: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("attachmentId", ParseUUIDPipe) attachmentId: string,
  ) {
    return this.meService.getChildLessonAttachmentDownloadUrl(user.userId, childId, id, attachmentId);
  }

  // v0.8.2 step 7 (SPEC_V0.8.2.md §6 item 7) — the parent-side counterpart
  // to getHomeworkAttachmentDownloadUrl above, closing Step 6's flagged gap.
  @Roles(UserRole.PARENT)
  @Get("children/:childId/homework/:id/attachments/:attachmentId/download-url")
  getChildHomeworkAttachmentDownloadUrl(
    @CurrentUser() user: AuthenticatedUser,
    @Param("childId", ParseUUIDPipe) childId: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("attachmentId", ParseUUIDPipe) attachmentId: string,
  ) {
    return this.meService.getChildHomeworkAttachmentDownloadUrl(user.userId, childId, id, attachmentId);
  }

  // v0.10 step 3c (SPEC_V0.10.md §4/§5/§6) — "I have paid," for the
  // caller's own child only (assertChildBelongsToCaller, inside
  // MeService.createChildPaymentNotice, runs before anything else).
  //
  // Fix round item 3 — a double-click/retry with the SAME content
  // (amount, transferDate, normalized bankReference) against an
  // existing PENDING notice replays it instead of creating a second row;
  // same 201-always + Idempotent-Replayed header contract as
  // createPayment/confirmPaymentNotice elsewhere in this module.
  @Roles(UserRole.PARENT)
  @Post("children/:childId/fees/payment-notices")
  async createChildPaymentNotice(
    @CurrentUser() user: AuthenticatedUser,
    @Param("childId", ParseUUIDPipe) childId: string,
    @Body() dto: CreatePaymentNoticeDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { record, replayed } = await this.meService.createChildPaymentNotice(user, childId, dto);
    if (replayed) {
      res.setHeader("Idempotent-Replayed", "true");
    }
    return record;
  }

  @Roles(UserRole.PARENT)
  @Get("children/:childId/fees/payment-notices")
  childPaymentNotices(
    @CurrentUser() user: AuthenticatedUser,
    @Param("childId", ParseUUIDPipe) childId: string,
    @Query() query: PaginationQueryDto,
  ) {
    return this.meService.listChildPaymentNotices(user.userId, childId, query);
  }

  // v0.10 step 3d (SPEC_V0.10.md §4/§5/§6) — school-wide, not per-child
  // (no childId param, unlike every route above): the active bank
  // account(s) a parent transfers fees into.
  @Roles(UserRole.PARENT)
  @Get("payment-details")
  myPaymentDetails(@Query() query: PaginationQueryDto) {
    return this.meService.getMyPaymentDetails(query);
  }

  // v0.10 step 4 (SPEC_V0.10.md §4/§5) — same school-wide shape as
  // myPaymentDetails above: the offered plan list isn't per-child.
  @Roles(UserRole.PARENT)
  @Get("payment-plans")
  myPaymentPlans(@Query() query: PaginationQueryDto) {
    return this.meService.getMyPaymentPlans(query);
  }

  // Content-idempotent (MeService.createChildPlanSelection ->
  // FeesService.createPlanSelection): the same student+term+plan while
  // a REQUESTED row is already open replays it, 201 + Idempotent-
  // Replayed, same contract as createChildPaymentNotice above.
  @Roles(UserRole.PARENT)
  @Post("children/:childId/fees/plan-requests")
  async createChildPlanSelection(
    @CurrentUser() user: AuthenticatedUser,
    @Param("childId", ParseUUIDPipe) childId: string,
    @Body() dto: CreatePlanSelectionDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { record, replayed } = await this.meService.createChildPlanSelection(user, childId, dto);
    if (replayed) {
      res.setHeader("Idempotent-Replayed", "true");
    }
    return record;
  }

  @Roles(UserRole.PARENT)
  @Get("children/:childId/fees/plan-requests")
  childPlanSelections(@CurrentUser() user: AuthenticatedUser, @Param("childId", ParseUUIDPipe) childId: string, @Query() query: PaginationQueryDto) {
    return this.meService.listChildPlanSelections(user.userId, childId, query);
  }
}
