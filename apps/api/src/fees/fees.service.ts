import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { LedgerEntryType, PaymentMethod, PaymentNoticeStatus, Prisma, StudentPlanSelectionStatus } from "@prisma/client";
import { PAYMENT_PLAN_TOTAL_BASIS_POINTS, schoolToday } from "@scholametric/shared";
import { PrismaService } from "../prisma/prisma.service";
import { TenantContext } from "../common/tenant/tenant-context";
import { forSchool } from "../common/tenant/for-school";
import { paginate, type Paginated } from "../common/pagination/paginate";
import { PaginationQueryDto } from "../common/pagination/pagination-query.dto";
import { throwIfForeignKeyConstraint, throwIfUniqueConstraint } from "../common/prisma/prisma-errors";
import { runLockedTransaction } from "../common/prisma/locked-transaction";
import { mapLockContentionError } from "../common/filters/all-exceptions.filter";
import { paymentReferenceLockKey, planDefaultLockKey, receiptCounterLockKey, studentLockKey } from "../grades/lock-keys";
import { SKIP_AUDIT } from "../common/decorators/audit.decorator";
import type { AuthenticatedUser } from "../common/types/authenticated-user";
import type {
  FeeSchedule,
  FeesStudentListItem,
  GenerateChargesReport,
  LedgerBalance,
  LedgerEntryRecord,
  PaymentNoticeRecord,
  PaymentNoticeStaffRecord,
  PaymentPlanParentRecord,
  PaymentPlanRecord,
  SchoolPaymentDetailHistoryRecord,
  SchoolPaymentDetailParentRecord,
  SchoolPaymentDetailRecord,
  StudentPlanSelectionParentRecord,
  StudentPlanSelectionRecord,
} from "@scholametric/shared";
import { computeBalance, computeFifoTermBreakdown, wouldReversalOverdrawRefunds, type LedgerAggregateRow } from "./ledger-math";
import { CreateFeeScheduleDto } from "./dto/create-fee-schedule.dto";
import { UpdateFeeScheduleDto } from "./dto/update-fee-schedule.dto";
import { ListFeeSchedulesQueryDto } from "./dto/list-fee-schedules-query.dto";
import { ListFeesStudentsQueryDto } from "./dto/list-fees-students-query.dto";
import { FeeScheduleItemDto } from "./dto/fee-schedule-item.dto";
import { GenerateChargesDto } from "./dto/generate-charges.dto";
import { CreateAdjustmentDto } from "./dto/create-adjustment.dto";
import { CreatePaymentDto } from "./dto/create-payment.dto";
import { CreateRefundDto } from "./dto/create-refund.dto";
import { ReverseEntryDto } from "./dto/reverse-entry.dto";
import { CreatePaymentNoticeDto } from "./dto/create-payment-notice.dto";
import { ConfirmPaymentNoticeDto } from "./dto/confirm-payment-notice.dto";
import { RejectPaymentNoticeDto } from "./dto/reject-payment-notice.dto";
import { ListPaymentNoticesQueryDto } from "./dto/list-payment-notices-query.dto";
import { CreatePaymentDetailDto } from "./dto/create-payment-detail.dto";
import { UpdatePaymentDetailDto } from "./dto/update-payment-detail.dto";
import { CreatePaymentPlanDto } from "./dto/create-payment-plan.dto";
import { UpdatePaymentPlanDto } from "./dto/update-payment-plan.dto";
import { ListPlanRequestsQueryDto } from "./dto/list-plan-requests-query.dto";
import { DecidePlanRequestDto } from "./dto/decide-plan-request.dto";
import { CreatePlanSelectionDto } from "./dto/create-plan-selection.dto";

const scheduleInclude = {
  items: { orderBy: { position: "asc" } },
} satisfies Prisma.FeeScheduleInclude;

type ScheduleRow = Prisma.FeeScheduleGetPayload<{ include: typeof scheduleInclude }>;

const planInclude = {
  parts: { orderBy: { position: "asc" } },
} satisfies Prisma.PaymentPlanInclude;
type PlanRow = Prisma.PaymentPlanGetPayload<{ include: typeof planInclude }>;
type SelectionRow = Prisma.StudentPlanSelectionGetPayload<Record<string, never>>;

// v0.10 step 6a — same Prisma nested-include batching as noticeStaffInclude
// above, for the SAME reason (BACKLOG.md): the staff plan-request queue
// needs the student's name/admission/class plus the term and plan names,
// in one query, not N+1. The parent-facing read (toParentSelectionRecord)
// still uses the bare SelectionRow — it never shows these fields.
const planRequestInclude = {
  student: {
    include: {
      enrollments: { where: { session: { isCurrent: true } }, include: { classArm: { include: { classLevel: true } } }, take: 1 },
    },
  },
  term: true,
  plan: true,
} satisfies Prisma.StudentPlanSelectionInclude;
type PlanRequestRow = Prisma.StudentPlanSelectionGetPayload<{ include: typeof planRequestInclude }>;
type LedgerEntryRow = Prisma.LedgerEntryGetPayload<Record<string, never>>;

// v0.10 step 3c — a parent never has to cross a second join to see their
// own notice's eventual receipt number; staff additionally see who sent
// it and who decided it, plus the student identification a decision
// queue needs (name/admission number/class), per SPEC_V0.10.md §5's
// "parent view hides the decider" rule.
const noticeParentInclude = {
  ledgerEntry: { select: { receiptNumber: true } },
} satisfies Prisma.PaymentNoticeInclude;
const noticeStaffInclude = {
  ledgerEntry: { select: { receiptNumber: true } },
  student: {
    include: {
      enrollments: { where: { session: { isCurrent: true } }, include: { classArm: { include: { classLevel: true } } }, take: 1 },
    },
  },
} satisfies Prisma.PaymentNoticeInclude;
type PaymentNoticeParentRow = Prisma.PaymentNoticeGetPayload<{ include: typeof noticeParentInclude }>;
type PaymentNoticeStaffRow = Prisma.PaymentNoticeGetPayload<{ include: typeof noticeStaffInclude }>;

// Review precedent: FOR UPDATE has no Prisma Client query-builder
// equivalent (same reason generateChargesForOneStudent's own
// FOR KEY SHARE read is raw SQL) — this raw row is read ONLY to decide
// what to do under the lock; the eventual response is always built from
// a second, ORM-shaped re-read (toStaffRecord/toParentRecord below),
// never from this one.
interface PaymentNoticeLockRow {
  id: string;
  studentId: string;
  bankReference: string;
  status: PaymentNoticeStatus;
  transferDate: Date;
  // Fix round, review item 3 — renamed from the column's original name
  // (idempotency_key) to confirm_idempotency_key: it is CONFIRM's own
  // idempotency key (ConfirmPaymentNoticeDto.idempotencyKey), never set
  // by notice creation (which is deduped by content instead — see
  // createPaymentNotice). Migration 20261218075201.
  confirmIdempotencyKey: string | null;
  // Fix round, review item 2 — needed to compare the dto's amountKobo
  // against the amount an earlier confirm with this SAME key actually
  // recorded, so a replay only replays when the body truly matches (see
  // the status !== PENDING branch below).
  ledgerEntryId: string | null;
}

const MAX_PENDING_PAYMENT_NOTICES_PER_STUDENT = 10;

// v0.10 step 3d — same reasoning as PaymentNoticeLockRow above: raw,
// read only to decide what to do under the lock (compute `next` and
// whether this PATCH is a no-op); the eventual response is always built
// from a second, ORM-shaped re-read (toPaymentDetailRecord), never from
// this one.
interface PaymentDetailLockRow {
  id: string;
  label: string;
  bankName: string;
  accountName: string;
  accountNumber: string;
  instructions: string | null;
  isActive: boolean;
}

type GenerationBucket = "created" | "alreadyComplete" | "scheduleChanged" | "unmatched" | "skippedInactive" | "failed";

interface GenerationOutcome {
  bucket: GenerationBucket;
  count?: number;
}

type AggregateQueryClient = PrismaService | Prisma.TransactionClient;

@Injectable()
export class FeesService {
  private readonly logger = new Logger(FeesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContext,
  ) {}

  // Review item 3(b) — TEST SEAM, no-op in production; never called with
  // intent outside payments.e2e-spec.ts, which monkey-patches this exact
  // static property for the duration of one test, then restores it.
  // `static`, not an instance property: FeesService is request-scoped
  // (it depends on the request-scoped TenantContext), so a NEW instance
  // backs every HTTP call — a test can never reliably get a HANDLE on
  // the specific instance that will serve its own request via app.get()/
  // app.resolve(). A static class property has no such problem: every
  // instance, however many Nest creates, reads the one shared hook. See
  // createPayment's own call site for why this exists.
  static testHookAfterIdempotencyPrecheck: () => Promise<void> = async () => {};

  // 3b-fix item 1(b) — TEST SEAM, no-op in production. Same reasoning as
  // testHookAfterIdempotencyPrecheck above (static, not instance: FeesService
  // is request-scoped). Called from reverseEntry, after the dependent-refund
  // guard, before the REVERSAL insert. See reverseEntry's own call site.
  static testHookAfterReversalGuardCheck: () => Promise<void> = async () => {};

  // v0.10 step 3c — TEST SEAM, no-op in production. Same reasoning as the
  // two hooks above. Called from confirmPaymentNotice, once the notice's
  // row lock (SELECT ... FOR UPDATE) is held AND its status has been
  // read as PENDING, before the duplicate-transfer check or the payment
  // itself is created. Lets a test pause a confirm mid-transaction,
  // WHILE it still holds the row lock, to prove a concurrent reject (a
  // plain conditional UPDATE) or a second concurrent confirm (its own
  // SELECT ... FOR UPDATE) genuinely blocks on it rather than racing
  // past. See confirmPaymentNotice's own call site.
  static testHookAfterNoticeLockAcquired: () => Promise<void> = async () => {};

  // Fix round, review item 1 — TEST SEAM, no-op in production. Same
  // reasoning as the hooks above. Called from confirmPaymentNotice,
  // AFTER the duplicate-transfer guard's own check has found nothing AND
  // while this confirm still holds the new paymentReferenceLockKey
  // advisory lock (lock-keys.ts), before the payment itself is created.
  // Lets a test pause a confirm mid-transaction, WHILE it still holds
  // that reference lock, to prove a concurrent confirm of a DIFFERENT
  // notice/student under the SAME bank reference genuinely blocks on it
  // rather than racing past and creating a second, duplicate payment.
  static testHookAfterDuplicateTransferCheck: () => Promise<void> = async () => {};

  // v0.10 step 3d — TEST SEAM, no-op in production. Same reasoning as
  // the hooks above (static, not instance: FeesService is request-
  // scoped). Called from updatePaymentDetail, right after the target
  // row's own SELECT ... FOR UPDATE has returned the CURRENT (locked,
  // fresh) row, before the no-op check, the history snapshot, or the
  // update itself. Lets a test pause a PATCH mid-transaction, WHILE it
  // still holds the row lock, to prove a concurrent PATCH of the SAME
  // row genuinely blocks on it — reads THIS PATCH's committed result as
  // its own "current" state, rather than racing past and losing an
  // update or a history snapshot. See updatePaymentDetail's own call site.
  static testHookAfterPaymentDetailLockAcquired: () => Promise<void> = async () => {};

  // v0.10 step 4 — TEST SEAM, no-op in production. Called from
  // createPlanSelection, right after the target plan row's own
  // SELECT ... FOR SHARE is granted, before the INSERT of the
  // StudentPlanSelection row (or the pending-duplicate catch/replay
  // logic around it). Lets a test pause a selection-create mid-
  // transaction, WHILE it still holds FOR SHARE on the plan row, to
  // prove a concurrent updatePlan parts-edit on the SAME plan (which
  // needs FOR UPDATE) genuinely blocks until this transaction commits —
  // so the edit's own "zero selections exist" re-check, taken after its
  // FOR UPDATE is finally granted, correctly sees the just-created
  // selection and refuses the edit, rather than racing past it. See
  // createPlanSelection's own call site.
  static testHookAfterPlanSelectionShareLockAcquired: () => Promise<void> = async () => {};

  // v0.10 step 4 fix round (2026-12-21, item 7) — TEST SEAM, no-op in
  // production. Called from createPlanSelection's catch block, right
  // after a P2002 is caught, BEFORE the re-read that decides
  // replay-vs-409. Lets a test open exactly the window the retry-once
  // logic exists for: something was REQUESTED at INSERT time (hence the
  // conflict), but is no longer REQUESTED by the time of the re-read
  // (e.g. decided in between) — the partial unique index no longer
  // blocks a fresh insert, so the re-read finds nothing and the retry
  // path runs. See createPlanSelection's own call site.
  static testHookAfterPlanSelectionConflictCaught: () => Promise<void> = async () => {};

  // v0.10 step 4 fix round 2 (2026-12-21, item 4) — TEST SEAM, no-op in
  // production. Called from createPlanSelection's catch block, AFTER
  // the re-read has found NOTHING REQUESTED for this student+term
  // (i.e. the code is actually about to retry the insert), unlike
  // testHookAfterPlanSelectionConflictCaught above, which fires BEFORE
  // that re-read. A side effect injected at the EARLIER hook that
  // creates a new REQUESTED row is found BY that re-read itself, so it
  // resolves via the existing "existing found, different plan" 409
  // branch and never actually reaches — let alone conflicts against —
  // the retry's own insert. This hook is the one place a test can
  // deterministically inject a fresh REQUESTED row into the EXACT
  // window the retry's own insert needs to race against, to prove its
  // own catch (not the earlier, unrelated branch) maps a second
  // conflict to a clean 409. See createPlanSelection's own call site.
  static testHookBeforePlanSelectionRetryInsert: () => Promise<void> = async () => {};

  // v0.10 step 4 — TEST SEAM, no-op in production. Called from
  // updatePlan, right after the planDefaultLockKey advisory lock
  // (lock-keys.ts) is acquired. Fix round 2 (2026-12-21, item 2): the
  // advisory lock is now acquired BEFORE the plan row's own FOR UPDATE
  // (reversed from fix round 1 — see updatePlan's own doc comment and
  // lock-keys.ts's planDefaultLockKey comment for why), so this hook now
  // fires before the row lock too, not between it and the unset-old-
  // default/set-new-default pair. Lets a test pause a "make me the
  // default" PATCH at this exact point to observe lock-acquisition
  // ordering. See updatePlan's own call site.
  static testHookAfterPlanDefaultLockAcquired: () => Promise<void> = async () => {};

  // v0.10 step 4 fix round 2 (2026-12-21, item 3) — TEST SEAM, no-op in
  // production. Called from updatePlan, right after the plan row's own
  // SELECT ... FOR UPDATE is granted, on EVERY updatePlan path (whether
  // or not dto.isDefault is set — this is the ONE call site, reached by
  // every PATCH). Lets a test pause a PATCH mid-transaction, WHILE it
  // still holds the row lock, to prove a concurrent PATCH of the SAME
  // plan genuinely blocks on it and then reads THIS PATCH's committed
  // result as its own "current" state, rather than racing past it. See
  // updatePlan's own call site.
  static testHookAfterPlanRowLockAcquired: () => Promise<void> = async () => {};

  // v0.10 step 4 — TEST SEAM, no-op in production. Called from
  // createPlan/updatePlan's isDefault branch, BEFORE the
  // planDefaultLockKey advisory lock attempt — i.e. before either
  // transaction has done anything serializing. A test uses this as a
  // BARRIER (same shape as testHookBeforePlanRequestDecisionUpdate):
  // it holds BOTH of two concurrent "make me default" calls here, then
  // releases both at once, so their two lock-acquire-then-flip
  // sequences race for real rather than one being staggered well clear
  // of the other by an artificial delay (which would hide whether the
  // lock is actually doing anything — a fixed delay AFTER the lock is
  // acquired dominates ordering by itself, regardless of whether the
  // lock exists, since by construction only one caller can even be
  // inside that later hook at a time). With the lock, both still
  // resolve 200 with exactly one is_default: true; without it, the
  // flips can race into a genuine partial-unique-index violation (a
  // raw 500) or a transient double-default. See createPlan/updatePlan's
  // own call sites.
  static testHookBeforePlanDefaultLockAttempt: () => Promise<void> = async () => {};

  // v0.10 step 4 — TEST SEAM, no-op in production. Called from
  // decidePlanRequest, after the pre-read (404 check) but BEFORE the
  // atomic conditional UPDATE (`WHERE status = 'REQUESTED'`). Deliberately
  // NOT paired with any lock — this race is resolved by the UPDATE
  // statement's own row-level atomicity, same as PaymentNotice's
  // original (pre-fix-round) double-reject case. A test uses this as a
  // BARRIER: it holds BOTH of two concurrent decide calls here, then
  // releases both at once, so their two UPDATE statements race for real
  // at the database level rather than one simply running before the
  // other starts. See decidePlanRequest's own call site.
  static testHookBeforePlanRequestDecisionUpdate: () => Promise<void> = async () => {};

  // GET /fees/students (SPEC_V0.10.md §5) — the Bursar's own, narrower
  // lookup. Deliberately NOT a call into StudentsService: the Bursar must
  // never reach GET /students, so this stays its own query with its own,
  // smaller response shape.
  async findStudents(query: ListFeesStudentsQueryDto): Promise<Paginated<FeesStudentListItem>> {
    const schoolId = this.tenantContext.schoolId;
    const where: Prisma.StudentWhereInput = forSchool(schoolId, { deletedAt: null });

    if (query.search) {
      where.OR = [
        { firstName: { contains: query.search, mode: "insensitive" } },
        { lastName: { contains: query.search, mode: "insensitive" } },
        { admissionNumber: { contains: query.search, mode: "insensitive" } },
      ];
    }

    const [rows, total] = await this.prisma.$transaction([
      this.prisma.student.findMany({
        where,
        orderBy: [{ lastName: "asc" }, { firstName: "asc" }, { id: "asc" }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        include: {
          enrollments: {
            where: { session: { isCurrent: true } },
            include: { classArm: { include: { classLevel: true } } },
            take: 1,
          },
        },
      }),
      this.prisma.student.count({ where }),
    ]);

    const items: FeesStudentListItem[] = rows.map((student) => {
      const enrollment = student.enrollments[0] ?? null;
      return {
        id: student.id,
        firstName: student.firstName,
        lastName: student.lastName,
        admissionNumber: student.admissionNumber,
        classArmLabel: enrollment ? `${enrollment.classArm.classLevel.name} ${enrollment.classArm.name}` : null,
        residency: student.residency,
      };
    });

    return paginate(items, total, query.page, query.pageSize);
  }

  async findAllSchedules(query: ListFeeSchedulesQueryDto): Promise<Paginated<FeeSchedule>> {
    const schoolId = this.tenantContext.schoolId;
    const where: Prisma.FeeScheduleWhereInput = forSchool(schoolId, {});
    if (query.termId) where.termId = query.termId;
    if (query.classLevelId) where.classLevelId = query.classLevelId;
    if (query.residency) where.residency = query.residency;

    const [rows, total] = await this.prisma.$transaction([
      this.prisma.feeSchedule.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        include: scheduleInclude,
      }),
      this.prisma.feeSchedule.count({ where }),
    ]);

    return paginate(rows.map(toSchedule), total, query.page, query.pageSize);
  }

  async findOneSchedule(id: string): Promise<FeeSchedule> {
    const schoolId = this.tenantContext.schoolId;
    const schedule = await this.findScheduleOrThrow(schoolId, id);
    return toSchedule(schedule);
  }

  async createSchedule(dto: CreateFeeScheduleDto): Promise<FeeSchedule> {
    const schoolId = this.tenantContext.schoolId;

    const term = await this.prisma.term.findFirst({ where: forSchool(schoolId, { id: dto.termId }) });
    if (!term) {
      throw new NotFoundException("Term not found.");
    }
    const classLevel = await this.prisma.classLevel.findFirst({ where: forSchool(schoolId, { id: dto.classLevelId }) });
    if (!classLevel) {
      throw new NotFoundException("Class level not found.");
    }

    if (dto.residency === "BOARDING") {
      const school = await this.prisma.school.findUniqueOrThrow({ where: { id: schoolId } });
      if (!school.hasBoarding) {
        throw new BadRequestException("This school has not turned on boarding. Turn it on in Settings first.");
      }
    }

    assertNoDuplicateItems(dto.items);

    try {
      const schedule = await this.prisma.$transaction(async (tx) => {
        const created = await tx.feeSchedule.create({
          data: { schoolId, termId: dto.termId, classLevelId: dto.classLevelId, residency: dto.residency },
        });
        await tx.feeScheduleItem.createMany({
          data: dto.items.map((item, index) => ({
            schoolId,
            scheduleId: created.id,
            name: item.name,
            amountKobo: item.amountKobo,
            position: index,
          })),
        });
        return tx.feeSchedule.findUniqueOrThrow({ where: { id: created.id }, include: scheduleInclude });
      });
      return toSchedule(schedule);
    } catch (error) {
      throwIfUniqueConstraint(
        error,
        "A fee schedule already exists for this term, class level, and residency. Edit it instead of creating another.",
      );
    }
  }

  // Matches items by id — updates existing rows in place, inserts items
  // with no id, deletes rows whose id is no longer present. Never
  // delete-and-recreate the whole set: Step 2's ledger CHARGE entries
  // reference a fee_schedule_item by id, and an item a charge references
  // can never be deleted — LedgerEntry.scheduleItem is onDelete: Restrict,
  // so the deleteMany below throws P2003 if any removed item has a
  // charge against it; caught below as a readable 409 instead of a raw 500.
  async updateSchedule(id: string, dto: UpdateFeeScheduleDto): Promise<FeeSchedule> {
    const schoolId = this.tenantContext.schoolId;
    const existing = await this.findScheduleOrThrow(schoolId, id);

    assertNoDuplicateItems(dto.items);

    const existingIds = new Set(existing.items.map((item) => item.id));
    for (const item of dto.items) {
      if (item.id && !existingIds.has(item.id)) {
        throw new NotFoundException("Fee schedule item not found.");
      }
    }

    const incomingIds = new Set(dto.items.filter((item) => item.id).map((item) => item.id as string));
    const idsToDelete = existing.items.filter((item) => !incomingIds.has(item.id)).map((item) => item.id);

    try {
      await this.prisma.$transaction(async (tx) => {
        // v0.10 step 1 review — every write below filters on schoolId too,
        // not just id/scheduleId: defense in depth, never trusting that an
        // id reaching this point was already validated against the
        // caller's tenant (it was, via existingIds above, but a write path
        // should not depend on that alone).
        if (idsToDelete.length > 0) {
          await tx.feeScheduleItem.deleteMany({ where: { id: { in: idsToDelete }, schoolId } });
        }
        for (const [index, item] of dto.items.entries()) {
          if (item.id) {
            await tx.feeScheduleItem.updateMany({
              where: { id: item.id, schoolId },
              data: { name: item.name, amountKobo: item.amountKobo, position: index },
            });
          } else {
            await tx.feeScheduleItem.create({
              data: { schoolId, scheduleId: id, name: item.name, amountKobo: item.amountKobo, position: index },
            });
          }
        }
      });
    } catch (error) {
      throwIfForeignKeyConstraint(error, "This fee item has charges against it and cannot be removed.");
    }

    const updated = await this.prisma.feeSchedule.findUniqueOrThrow({ where: { id }, include: scheduleInclude });
    return toSchedule(updated);
  }

  // v0.10 step 2 (SPEC_V0.10.md §5/§6) — exactly one of dto.classArmId/
  // dto.studentId (GenerateChargesDto's own cross-field validator). Both
  // shapes run through the SAME per-student outcome function below, one
  // transaction per student, sequentially (never Promise.all — a 100+
  // student arm must not open 100 concurrent transactions competing for
  // the connection pool at once). A single-student call turns its one
  // outcome into the matching HTTP status (review item 2); a class-arm
  // call always returns the full report, never erroring the whole batch.
  async generateCharges(dto: GenerateChargesDto, currentUser: AuthenticatedUser): Promise<GenerateChargesReport> {
    const schoolId = this.tenantContext.schoolId;
    const term = await this.prisma.term.findFirst({ where: forSchool(schoolId, { id: dto.termId }) });
    if (!term) {
      throw new NotFoundException("Term not found.");
    }

    let studentIds: string[];
    let targetId: string;
    if (dto.studentId) {
      const student = await this.prisma.student.findFirst({ where: forSchool(schoolId, { id: dto.studentId }) });
      if (!student) {
        throw new NotFoundException("Student not found.");
      }
      studentIds = [student.id];
      targetId = student.id;
    } else {
      const classArm = await this.prisma.classArm.findFirst({ where: forSchool(schoolId, { id: dto.classArmId! }) });
      if (!classArm) {
        throw new NotFoundException("Class arm not found.");
      }
      const enrollments = await this.prisma.studentEnrollment.findMany({
        where: { schoolId, classArmId: classArm.id, sessionId: term.sessionId },
        select: { studentId: true },
      });
      studentIds = enrollments.map((enrollment) => enrollment.studentId);
      targetId = classArm.id;
    }

    const report: GenerateChargesReport = {
      id: targetId,
      created: [],
      alreadyComplete: [],
      scheduleChanged: [],
      unmatched: [],
      skippedInactive: [],
      failed: [],
    };

    for (const studentId of studentIds) {
      const outcome = await this.generateChargesForOneStudent(schoolId, term, studentId, currentUser.userId);
      switch (outcome.bucket) {
        case "created":
          report.created.push({ studentId, count: outcome.count! });
          break;
        case "alreadyComplete":
          report.alreadyComplete.push(studentId);
          break;
        case "scheduleChanged":
          report.scheduleChanged.push(studentId);
          break;
        case "unmatched":
          report.unmatched.push(studentId);
          break;
        case "skippedInactive":
          report.skippedInactive.push(studentId);
          break;
        case "failed":
          report.failed.push(studentId);
          break;
      }
    }

    if (dto.studentId) {
      this.throwForSingleStudentOutcome(report);
    }

    return report;
  }

  // review item 2 — single-student status mapping. Order matters:
  // scheduleChanged is checked before the plainer unmatched/inactive
  // cases since it's a more specific, more surprising state ("this used
  // to work, now it doesn't" vs. "this never matched anything").
  private throwForSingleStudentOutcome(report: GenerateChargesReport): void {
    if (report.scheduleChanged.length > 0) {
      throw new ConflictException(
        "This student's residency or class level changed after charges were generated for this term under a different schedule. No new charges were created — correct the difference with an adjustment or a new charge next term.",
      );
    }
    if (report.skippedInactive.length > 0) {
      throw new BadRequestException("This student is not active and cannot be charged.");
    }
    if (report.unmatched.length > 0) {
      throw new BadRequestException("No fee schedule matches this student's class level, residency, and term.");
    }
    if (report.failed.length > 0) {
      throw new ServiceUnavailableException("Could not generate charges right now. Please try again in a moment.");
    }
    if (report.alreadyComplete.length > 0) {
      // The double-click guard: every item this schedule has was already
      // charged for this student and term, so a resubmit creates nothing.
      throw new ConflictException("All items are already charged for this student and term.");
    }
    // Otherwise report.created is non-empty -> 201, handled by the
    // controller's default POST status.
  }

  // One transaction per student. Review item 6 — class level comes from
  // the student's enrollment in the TERM'S session (not their current,
  // possibly different, class level), and the schedule-items read takes
  // FOR KEY SHARE so a concurrent item delete (updateSchedule's deleteMany
  // above) waits for this transaction instead of racing a half-deleted
  // item into a charge row.
  private async generateChargesForOneStudent(
    schoolId: string,
    term: { id: string; sessionId: string },
    studentId: string,
    recordedByUserId: string,
  ): Promise<GenerationOutcome> {
    try {
      return await runLockedTransaction(this.prisma, async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${studentLockKey(schoolId, studentId)}))`;

        // Fresh read under the lock, not whatever the caller had — same
        // reasoning as grades.service.ts's termLock-then-fresh-term-read.
        const student = await tx.student.findFirst({ where: { id: studentId, schoolId } });
        if (!student || student.status !== "ACTIVE" || student.deletedAt !== null) {
          return { bucket: "skippedInactive" };
        }

        const enrollment = await tx.studentEnrollment.findFirst({
          where: { studentId, sessionId: term.sessionId },
          include: { classArm: true },
        });
        if (!enrollment) {
          return { bucket: "unmatched" };
        }

        const schedule = await tx.feeSchedule.findFirst({
          where: {
            schoolId,
            termId: term.id,
            classLevelId: enrollment.classArm.classLevelId,
            residency: student.residency,
          },
        });
        if (!schedule) {
          return { bucket: "unmatched" };
        }

        const existingCharges = await tx.ledgerEntry.findMany({
          where: { schoolId, studentId, termId: term.id, type: LedgerEntryType.CHARGE },
          include: { scheduleItem: true },
        });
        // review item 1 — a 4th bucket: this student already has charges
        // for this term under a DIFFERENT schedule than the one their
        // CURRENT residency/class-level resolves to (a mid-term switch).
        // No new charges either way — a mid-term switch takes effect next
        // term, never retroactively (docs/DECISIONS.md).
        if (existingCharges.some((charge) => charge.scheduleItem?.scheduleId !== schedule.id)) {
          return { bucket: "scheduleChanged" };
        }

        const items = await tx.$queryRaw<{ id: string; amount_kobo: number }[]>`
          SELECT id, amount_kobo FROM fee_schedule_items WHERE schedule_id = ${schedule.id}::uuid FOR KEY SHARE
        `;
        const alreadyChargedItemIds = new Set(existingCharges.map((charge) => charge.scheduleItemId));
        const missingItems = items.filter((item) => !alreadyChargedItemIds.has(item.id));
        if (missingItems.length === 0) {
          return { bucket: "alreadyComplete" };
        }

        try {
          await tx.ledgerEntry.createMany({
            data: missingItems.map((item) => ({
              schoolId,
              studentId,
              termId: term.id,
              type: LedgerEntryType.CHARGE,
              amountKobo: item.amount_kobo,
              scheduleItemId: item.id,
              // PROVE finding: Prisma's client rejects a bare "YYYY-MM-DD"
              // string for a @db.Date field ("premature end of input,
              // expected ISO-8601 DateTime") — same conversion
              // homework.service.ts already uses for its own @db.Date
              // dueDate writes.
              entryDate: new Date(`${schoolToday()}T00:00:00Z`),
              recordedByUserId,
            })),
          });
        } catch (error) {
          // Backstop only (review item 6: "index is the backstop") — the
          // advisory lock above already serializes same-student
          // generation, so this path means the idempotency partial index
          // caught a race nothing upstream should have let through.
          if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
            return { bucket: "alreadyComplete" };
          }
          throw error;
        }

        return { bucket: "created", count: missingItems.length };
      });
    } catch (error) {
      // review item 2 — a per-student retryable failure (lock timeout or
      // pool exhaustion) must not abort every other student's generation
      // in a class-arm batch; reuses AllExceptionsFilter's own detection
      // so "what counts as retryable" has one definition, not two.
      if (mapLockContentionError(error)) {
        return { bucket: "failed" };
      }
      // review round 3 — an UNEXPECTED (non-lock) error used to rethrow
      // here, aborting every other student in the same class-arm batch
      // over one student's problem. Bucket it as "failed" like the
      // retryable case so the batch still completes, but log it (unlike
      // the retryable case, which is routine and already logged by
      // AllExceptionsFilter elsewhere) — "failed" alone would make a
      // genuine bug indistinguishable from an ordinary lock timeout.
      this.logger.error(
        `generateChargesForOneStudent failed unexpectedly (schoolId=${schoolId}, studentId=${studentId}, termId=${term.id})`,
        error instanceof Error ? error.stack : error,
      );
      return { bucket: "failed" };
    }
  }

  // v0.10 step 2 (SPEC_V0.10.md §4/§5, review item 2) — termId required
  // (the cap is scoped to one term); amount capped under the NET
  // adjustment already in effect for that term (ADJUSTMENT minus any
  // REVERSAL of an ADJUSTMENT — review item 3, adjustments are reversible;
  // the reversal endpoint itself is Step 3). entryDate defaults to
  // schoolToday() and is rejected if it's in the future — not expressible
  // as a DTO decorator since "the future" depends on the call time.
  //
  // v0.10 step 6a (part a) — idempotency added, same shape as
  // createPayment/createRefund: a cheap pre-check inside the student lock
  // (helps only against a race with ANOTHER request for the SAME
  // student), the (school_id, idempotency_key) partial unique index as
  // the real backstop for two DIFFERENT students' locks racing on the
  // SAME key, and resolveAdjustmentReplay (below) as the single place
  // both paths converge — never re-querying inside an aborted
  // transaction, same reasoning as resolvePaymentReplay's own comment.
  // The cap check runs AFTER the pre-check, same ordering as createRefund's
  // credit check: a replay needs no fresh cap check at all.
  async createAdjustment(
    studentId: string,
    dto: CreateAdjustmentDto,
    currentUser: AuthenticatedUser,
  ): Promise<{ record: LedgerEntryRecord; replayed: boolean }> {
    const schoolId = this.tenantContext.schoolId;
    const student = await this.prisma.student.findFirst({ where: forSchool(schoolId, { id: studentId, deletedAt: null }) });
    if (!student) {
      throw new NotFoundException("Student not found.");
    }
    const term = await this.prisma.term.findFirst({ where: forSchool(schoolId, { id: dto.termId }) });
    if (!term) {
      throw new NotFoundException("Term not found.");
    }

    const entryDate = dto.entryDate ?? schoolToday();
    if (entryDate > schoolToday()) {
      throw new BadRequestException("entryDate cannot be in the future.");
    }

    try {
      const result = await runLockedTransaction(this.prisma, async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${studentLockKey(schoolId, studentId)}))`;

        const existing = await tx.ledgerEntry.findFirst({ where: { schoolId, idempotencyKey: dto.idempotencyKey } });
        if (existing) {
          return { kind: "existing" as const, entry: existing };
        }

        // Same test seam as createPayment/createRefund — shared, not
        // duplicated, keyed by call site in each test, not by entry type.
        await FeesService.testHookAfterIdempotencyPrecheck();

        const aggregate = await this.aggregateLedgerForStudent(tx, schoolId, studentId);
        const termRows = aggregate.filter((row) => row.effectiveTermId === dto.termId);
        const chargedKobo = sumRows(termRows, (row) => row.type === LedgerEntryType.CHARGE);
        const netAdjustedKobo =
          sumRows(termRows, (row) => row.type === LedgerEntryType.ADJUSTMENT) -
          sumRows(termRows, (row) => row.type === LedgerEntryType.REVERSAL && row.reversedType === LedgerEntryType.ADJUSTMENT);
        const cap = chargedKobo - netAdjustedKobo;

        if (BigInt(dto.amountKobo) > cap) {
          throw new BadRequestException(
            `Amount exceeds the ${cap} kobo still charged for this term after existing adjustments.`,
          );
        }

        const entry = await tx.ledgerEntry.create({
          data: {
            schoolId,
            studentId,
            termId: dto.termId,
            type: LedgerEntryType.ADJUSTMENT,
            amountKobo: dto.amountKobo,
            reason: dto.reason,
            // PROVE finding: Prisma's client rejects a bare "YYYY-MM-DD"
            // string for a @db.Date field — entryDate itself stays a plain
            // string above (correct for the string comparison against
            // schoolToday() just above), converted only here at the point
            // of the actual write, same as generateChargesForOneStudent's
            // identical fix.
            entryDate: new Date(`${entryDate}T00:00:00Z`),
            recordedByUserId: currentUser.userId,
            idempotencyKey: dto.idempotencyKey,
          },
        });
        return { kind: "created" as const, entry };
      });

      if (result.kind === "existing") {
        return this.resolveAdjustmentReplay(result.entry, studentId, dto);
      }
      return { record: toLedgerEntryRecord(result.entry), replayed: false };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        const existing = await this.prisma.ledgerEntry.findFirst({ where: { schoolId, idempotencyKey: dto.idempotencyKey } });
        if (existing) {
          return this.resolveAdjustmentReplay(existing, studentId, dto);
        }
      }
      throw error;
    }
  }

  // Mirrors resolvePaymentReplay/resolveRefundReplay exactly, including
  // comparing `type` (review item 4's cross-type key-reuse case, Step 3a)
  // — PLUS `termId` and `reason`, which an adjustment has and a payment
  // doesn't.
  //
  // v0.10 step 6a review round, item 1 — entryDate is compared against
  // the STORED row only when the request explicitly provided one. dto's
  // own entryDate (never the already-defaulted `schoolToday()` value) is
  // used here deliberately: that default is recomputed fresh on every
  // call, including a replay attempt, so comparing against it would make
  // a genuine replay spanning a school-day boundary (Africa/Lagos
  // midnight) 409 as "different" even though nothing about the request
  // actually differs. An explicit entryDate that genuinely differs still
  // 409s. See docs/DECISIONS.md.
  private resolveAdjustmentReplay(
    existing: LedgerEntryRow,
    studentId: string,
    dto: CreateAdjustmentDto,
  ): { record: LedgerEntryRecord; replayed: boolean } {
    const matches =
      existing.type === LedgerEntryType.ADJUSTMENT &&
      existing.studentId === studentId &&
      existing.termId === dto.termId &&
      existing.amountKobo === dto.amountKobo &&
      existing.reason === dto.reason &&
      (dto.entryDate === undefined || existing.entryDate.toISOString().slice(0, 10) === dto.entryDate);

    if (!matches) {
      throw new ConflictException("This idempotency key was already used for a different adjustment.");
    }

    const record = toLedgerEntryRecord(existing) as LedgerEntryRecord & Record<symbol, unknown>;
    record[SKIP_AUDIT] = true;
    return { record, replayed: true };
  }

  // v0.10 step 3a (SPEC_V0.10.md §2/§4/§5) — review item 7: deliberately
  // the SAME student lookup as getLedger below (no deletedAt/status
  // filter), NOT createAdjustment's (which filters deletedAt: null) and
  // NOT generateChargesForOneStudent's ACTIVE-only check. A payment must
  // be recordable against an inactive, withdrawn, or soft-deleted
  // student's existing balance — SPEC_V0.10.md §5's "student leaving"
  // rule says the ledger and whatever is still owed on it outlive the
  // student's active enrollment; recording money already owed is a
  // different operation from generating NEW charges, which does stay
  // ACTIVE-only.
  //
  // Idempotency (Q1/review items 4-5): a cheap pre-check happens INSIDE
  // the locked transaction, right after the student lock and before the
  // receipt-counter lock — it only helps against a race with ANOTHER
  // request for the SAME student (same lock, so genuinely serialized).
  // The partial unique index on (school_id, idempotency_key) is the
  // actual correctness backstop, for the case this pre-check cannot see:
  // the SAME key reused across two DIFFERENT students, who hold two
  // DIFFERENT locks and are never serialized against each other. Either
  // path converges on the same resolvePaymentReplay() below, which never
  // re-queries inside an aborted transaction (review item 4) — a Postgres
  // transaction that has already thrown refuses any further command
  // until it ends, so the "what already exists" lookup after a P2002
  // always runs as a fresh query via this.prisma, never tx.
  async createPayment(studentId: string, dto: CreatePaymentDto, currentUser: AuthenticatedUser): Promise<{ record: LedgerEntryRecord; replayed: boolean }> {
    const schoolId = this.tenantContext.schoolId;
    const student = await this.prisma.student.findFirst({ where: forSchool(schoolId, { id: studentId }) });
    if (!student) {
      throw new NotFoundException("Student not found.");
    }

    const entryDate = dto.entryDate ?? schoolToday();
    if (entryDate > schoolToday()) {
      throw new BadRequestException("entryDate cannot be in the future.");
    }

    try {
      const result = await runLockedTransaction(this.prisma, (tx) =>
        this.createLockedPaymentEntry(
          tx,
          schoolId,
          studentId,
          { amountKobo: dto.amountKobo, method: dto.method, reference: dto.reference ?? null, idempotencyKey: dto.idempotencyKey, entryDate },
          currentUser,
        ),
      );

      if (result.kind === "existing") {
        return this.resolvePaymentReplay(result.entry, studentId, dto);
      }
      return { record: toLedgerEntryRecord(result.entry), replayed: false };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        const existing = await this.prisma.ledgerEntry.findFirst({ where: { schoolId, idempotencyKey: dto.idempotencyKey } });
        if (existing) {
          return this.resolvePaymentReplay(existing, studentId, dto);
        }
      }
      throw error;
    }
  }

  // v0.10 step 3c (plan item 5) — the "inside-tx core" extracted out of
  // createPayment, no behavior change: same statements, same order,
  // same seam hook. Takes an ALREADY-OPEN transaction client (never
  // opens its own) so a caller can compose it with locks/checks of its
  // OWN taken earlier in the SAME transaction — confirmPaymentNotice is
  // the reason this exists at all: it needs this exact machinery, but
  // only AFTER its own notice-row lock, inside one outer transaction,
  // not a second nested one. createPayment's own wrapper above is the
  // "outer wrapper with P2002 recovery" half of the split — it still
  // owns opening runLockedTransaction and the P2002 catch/replay dance;
  // this method owns only what happens once a transaction already
  // exists. This is the THIRD caller of this exact lock/idempotency
  // shape BACKLOG.md's step 3b note predicted would justify extracting
  // it — see that note (now closed) and docs/DECISIONS.md, step 3c.
  private async createLockedPaymentEntry(
    tx: Prisma.TransactionClient,
    schoolId: string,
    studentId: string,
    params: { amountKobo: number; method: PaymentMethod; reference: string | null; idempotencyKey: string; entryDate: string },
    currentUser: AuthenticatedUser,
  ): Promise<{ kind: "existing" | "created"; entry: LedgerEntryRow }> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${studentLockKey(schoolId, studentId)}))`;

    const existing = await tx.ledgerEntry.findFirst({ where: { schoolId, idempotencyKey: params.idempotencyKey } });
    if (existing) {
      return { kind: "existing" as const, entry: existing };
    }

    // Review item 3(b) — TEST SEAM, no-op in production. A real race
    // between this pre-check and the insert below only happens under
    // genuine concurrency (see payments.e2e-spec.ts's own
    // Promise.all-based test), which is timing-dependent, not
    // deterministic. This hook lets a test insert a conflicting row
    // deterministically at exactly this point, forcing the P2002
    // recovery branch below every single time, to assert its
    // replay/409 behavior without relying on a race window.
    await FeesService.testHookAfterIdempotencyPrecheck();

    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${receiptCounterLockKey(schoolId)}))`;

    // updated_at has no DB-level default (Prisma's @updatedAt is a
    // client-side behavior on generated create/update calls, not a
    // column default) — a raw INSERT must set it explicitly, on the
    // insert branch too, not only the ON CONFLICT UPDATE branch.
    const [{ last_number: receiptNumber }] = await tx.$queryRaw<{ last_number: number }[]>`
      INSERT INTO receipt_counters (school_id, last_number, last_refund_number, updated_at)
      VALUES (${schoolId}::uuid, 1, 0, now())
      ON CONFLICT (school_id) DO UPDATE SET last_number = receipt_counters.last_number + 1, updated_at = now()
      RETURNING last_number
    `;

    const entry = await tx.ledgerEntry.create({
      data: {
        schoolId,
        studentId,
        type: LedgerEntryType.PAYMENT,
        amountKobo: params.amountKobo,
        method: params.method,
        reference: params.reference,
        receiptNumber,
        entryDate: new Date(`${params.entryDate}T00:00:00Z`),
        recordedByUserId: currentUser.userId,
        idempotencyKey: params.idempotencyKey,
      },
    });
    return { kind: "created" as const, entry };
  }

  // Shared by both the in-lock pre-check path and the P2002-backstop
  // path above. "The comparison includes entry type" (review item 4) —
  // not meaningful within 3a alone (this endpoint only ever creates
  // PAYMENT rows), but the idempotency_key column/index is shared with
  // Step 3b's refund endpoint; comparing type here stops a key minted
  // for one endpoint from being silently treated as a replay of the
  // other. A replay tags its response with SKIP_AUDIT (audit.decorator.ts)
  // so AuditInterceptor writes no second audit_logs row — nothing new
  // actually happened.
  // v0.10 step 6a review round, item 1 — entryDate is compared against
  // the STORED row only when the request explicitly provided one (dto's
  // own field, never the already-defaulted `schoolToday()` value — that
  // default is recomputed fresh on every call, so comparing against it
  // would make a genuine replay spanning a school-day boundary
  // (Africa/Lagos midnight) 409 as "different"). An explicit entryDate
  // that genuinely differs still 409s. See docs/DECISIONS.md.
  private resolvePaymentReplay(
    existing: LedgerEntryRow,
    studentId: string,
    dto: CreatePaymentDto,
  ): { record: LedgerEntryRecord; replayed: boolean } {
    const matches =
      existing.type === LedgerEntryType.PAYMENT &&
      existing.studentId === studentId &&
      existing.amountKobo === dto.amountKobo &&
      existing.method === dto.method &&
      (existing.reference ?? null) === (dto.reference ?? null) &&
      (dto.entryDate === undefined || existing.entryDate.toISOString().slice(0, 10) === dto.entryDate);

    if (!matches) {
      throw new ConflictException("This idempotency key was already used for a different payment.");
    }

    const record = toLedgerEntryRecord(existing) as LedgerEntryRecord & Record<symbol, unknown>;
    record[SKIP_AUDIT] = true;
    return { record, replayed: true };
  }

  // v0.10 step 3b (SPEC_V0.10.md §4/§5, open question 6) — student lookup
  // deliberately mirrors createPayment's (no deletedAt/status filter),
  // same reasoning: a withdrawn or soft-deleted student's family can
  // still be owed a refund of money already paid in.
  //
  // Credit check: reuses aggregateLedgerForStudent + computeFifoTermBreakdown
  // — the EXACT functions getLedger calls, not a second implementation —
  // under the student lock, inside this same transaction, so a refund and
  // a payment (or another refund) arriving "together" can never overdraw
  // the credit (SPEC_V0.10.md §5's refund rule). Runs AFTER the idempotency
  // pre-check (a replay doesn't need a fresh credit check at all) and
  // BEFORE the receipt-counter lock (no point taking it if the amount is
  // already invalid).
  async createRefund(studentId: string, dto: CreateRefundDto, currentUser: AuthenticatedUser): Promise<{ record: LedgerEntryRecord; replayed: boolean }> {
    const schoolId = this.tenantContext.schoolId;
    const student = await this.prisma.student.findFirst({ where: forSchool(schoolId, { id: studentId }) });
    if (!student) {
      throw new NotFoundException("Student not found.");
    }

    const entryDate = dto.entryDate ?? schoolToday();
    if (entryDate > schoolToday()) {
      throw new BadRequestException("entryDate cannot be in the future.");
    }

    try {
      const result = await runLockedTransaction(this.prisma, async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${studentLockKey(schoolId, studentId)}))`;

        const existing = await tx.ledgerEntry.findFirst({ where: { schoolId, idempotencyKey: dto.idempotencyKey } });
        if (existing) {
          return { kind: "existing" as const, entry: existing };
        }

        // Same test seam as createPayment — shared, not duplicated, since
        // it's keyed by call site in each test, not by entry type.
        await FeesService.testHookAfterIdempotencyPrecheck();

        const aggregate = await this.aggregateLedgerForStudent(tx, schoolId, studentId);
        const termIds = [...new Set(aggregate.map((row) => row.effectiveTermId).filter((id): id is string => id !== null))];
        const terms =
          termIds.length > 0 ? await tx.term.findMany({ where: { schoolId, id: { in: termIds } }, orderBy: { startsOn: "asc" } }) : [];
        const fifo = computeFifoTermBreakdown(aggregate, terms.map((term) => term.id));
        if (BigInt(dto.amountKobo) > fifo.creditKobo) {
          // Review 3b-fix item 4 — fifo.creditKobo is deliberately NOT
          // floored at 0 (see computeFifoTermBreakdown's own comment); a
          // negative value is a real, documented state (e.g. a payment
          // reversed after its refund), but it reads as a confusing
          // negative "available credit" in an error message. max(0, ...)
          // here is display-only — the comparison above still uses the
          // raw, unfloored value.
          const displayCreditKobo = fifo.creditKobo < 0n ? 0n : fifo.creditKobo;
          throw new BadRequestException(`Amount exceeds the account's available credit of ${displayCreditKobo} kobo.`);
        }

        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${receiptCounterLockKey(schoolId)}))`;

        const [{ last_refund_number: refundNumber }] = await tx.$queryRaw<{ last_refund_number: number }[]>`
          INSERT INTO receipt_counters (school_id, last_number, last_refund_number, updated_at)
          VALUES (${schoolId}::uuid, 0, 1, now())
          ON CONFLICT (school_id) DO UPDATE SET last_refund_number = receipt_counters.last_refund_number + 1, updated_at = now()
          RETURNING last_refund_number
        `;

        const entry = await tx.ledgerEntry.create({
          data: {
            schoolId,
            studentId,
            type: LedgerEntryType.REFUND,
            amountKobo: dto.amountKobo,
            method: dto.method,
            reference: dto.reference,
            reason: dto.reason,
            refundNumber,
            entryDate: new Date(`${entryDate}T00:00:00Z`),
            recordedByUserId: currentUser.userId,
            idempotencyKey: dto.idempotencyKey,
          },
        });
        return { kind: "created" as const, entry };
      });

      if (result.kind === "existing") {
        return this.resolveRefundReplay(result.entry, studentId, dto);
      }
      return { record: toLedgerEntryRecord(result.entry), replayed: false };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        const existing = await this.prisma.ledgerEntry.findFirst({ where: { schoolId, idempotencyKey: dto.idempotencyKey } });
        if (existing) {
          return this.resolveRefundReplay(existing, studentId, dto);
        }
      }
      throw error;
    }
  }

  // Mirrors resolvePaymentReplay exactly, including comparing `type`
  // (review item 4's cross-type key-reuse case) — PLUS `reason`, which
  // resolvePaymentReplay has no equivalent of (PAYMENT never has one).
  // v0.10 step 6a review round, item 1 — entryDate is compared against
  // the STORED row only when the request explicitly provided one (dto's
  // own field, never the already-defaulted `schoolToday()` value — see
  // resolvePaymentReplay's identical comment and docs/DECISIONS.md).
  private resolveRefundReplay(
    existing: LedgerEntryRow,
    studentId: string,
    dto: CreateRefundDto,
  ): { record: LedgerEntryRecord; replayed: boolean } {
    const matches =
      existing.type === LedgerEntryType.REFUND &&
      existing.studentId === studentId &&
      existing.amountKobo === dto.amountKobo &&
      existing.method === dto.method &&
      existing.reference === dto.reference &&
      existing.reason === dto.reason &&
      (dto.entryDate === undefined || existing.entryDate.toISOString().slice(0, 10) === dto.entryDate);

    if (!matches) {
      throw new ConflictException("This idempotency key was already used for a different refund.");
    }

    const record = toLedgerEntryRecord(existing) as LedgerEntryRecord & Record<symbol, unknown>;
    record[SKIP_AUDIT] = true;
    return { record, replayed: true };
  }

  // v0.10 step 3a/3b (SPEC_V0.10.md §4/§5, review item 6) — ONE reversal
  // method for PAYMENT, ADJUSTMENT, and (3b) REFUND. Pre-read WITHOUT any
  // lock first, purely to resolve studentId and reject an unreversible
  // type cheaply; the STUDENT lock is taken before the authoritative
  // re-read, same "fresh read under the lock" pattern
  // generateChargesForOneStudent already uses. Entry type never changes
  // after insert (append-only), so checking it once, before the lock, is
  // safe.
  async reverseEntry(entryId: string, dto: ReverseEntryDto, currentUser: AuthenticatedUser): Promise<LedgerEntryRecord> {
    const schoolId = this.tenantContext.schoolId;
    const target = await this.prisma.ledgerEntry.findFirst({ where: { schoolId, id: entryId } });
    if (!target) {
      throw new NotFoundException("Ledger entry not found.");
    }
    if (target.type !== LedgerEntryType.PAYMENT && target.type !== LedgerEntryType.ADJUSTMENT && target.type !== LedgerEntryType.REFUND) {
      throw new BadRequestException(`A ${target.type} entry cannot be reversed.`);
    }

    const entryDate = schoolToday();

    return runLockedTransaction(this.prisma, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${studentLockKey(schoolId, target.studentId)}))`;

      const fresh = await tx.ledgerEntry.findFirst({ where: { schoolId, id: entryId } });
      if (!fresh) {
        throw new NotFoundException("Ledger entry not found.");
      }

      const alreadyReversed = await tx.ledgerEntry.findFirst({ where: { schoolId, reversesEntryId: fresh.id } });
      if (alreadyReversed) {
        throw new ConflictException({ message: "This entry has already been reversed.", code: "ENTRY_ALREADY_REVERSED" });
      }

      // v0.10 step 3b (SPEC_V0.10.md §5, DECISIONS.md 2026-12-15) — "a
      // refund depends on this payment," generalized to ADJUSTMENT too.
      // Never for REFUND itself (reversing a refund only ever adds
      // credit back, can't overdraw). Fresh aggregate, same lock, same
      // transaction — never a stale read.
      if (fresh.type === LedgerEntryType.PAYMENT || fresh.type === LedgerEntryType.ADJUSTMENT) {
        const aggregate = await this.aggregateLedgerForStudent(tx, schoolId, fresh.studentId);
        if (wouldReversalOverdrawRefunds(aggregate, fresh.type, BigInt(fresh.amountKobo))) {
          throw new ConflictException(
            "A refund depends on this entry; reverse the refund first.",
          );
        }
      }

      // 3b-fix item 1(b) — TEST SEAM, no-op in production. Positioned
      // deliberately AFTER the guard above, not instead of it: the guard's
      // own correctness (does it refuse when it should) is already proven
      // deterministically by the plain sequential 409 tests in
      // reversals.e2e-spec.ts, with no seam needed. This hook exists only
      // to make the STUDENT LOCK's role provable without it: it gives a
      // concurrent createRefund call a deterministic window, while this
      // transaction still holds (or, under the mutation, doesn't hold) the
      // advisory lock, to attempt to commit before this reversal inserts.
      await FeesService.testHookAfterReversalGuardCheck();

      try {
        const created = await tx.ledgerEntry.create({
          data: {
            schoolId,
            studentId: fresh.studentId,
            termId: fresh.termId,
            type: LedgerEntryType.REVERSAL,
            amountKobo: fresh.amountKobo,
            reversesEntryId: fresh.id,
            reason: dto.reason,
            entryDate: new Date(`${entryDate}T00:00:00Z`),
            recordedByUserId: currentUser.userId,
          },
        });
        return toLedgerEntryRecord(created);
      } catch (error) {
        // v0.10 step 6a (part b) — inlined rather than routed through the
        // shared throwIfUniqueConstraint (prisma-errors.ts), which has 15+
        // other call sites and no `code` field of its own; changing its
        // signature would ripple everywhere for a need only this one site has.
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
          throw new ConflictException({ message: "This entry has already been reversed.", code: "ENTRY_ALREADY_REVERSED" });
        }
        throw error;
      }
    });
  }

  // v0.10 step 3c (SPEC_V0.10.md §4/§5/§6) — studentId is already
  // validated against the caller's own family by MeService.
  // assertChildBelongsToCaller BEFORE this ever runs (same contract as
  // every other getChild*/getMy* delegation in me.service.ts) — no
  // existence/tenant check repeated here. The student advisory lock is
  // taken for the PENDING-count read-then-insert pair below: without it,
  // two concurrent sends for the same child could both read count=9 and
  // both insert, landing at 11. No receipt-counter lock — a notice never
  // touches receipt numbering.
  //
  // Fix round, review item 3 — idempotent by CONTENT, not by a dedicated
  // key: this DTO deliberately has no idempotencyKey field (unchanged
  // from the original build — a notice still moves no money, so there is
  // nothing for a key to protect that content-matching doesn't already
  // cover). A double-click/retried submit for the SAME child with the
  // SAME amount, transferDate, and normalized bank reference as an
  // EXISTING PENDING notice replays that notice instead of creating a
  // second one — checked against PENDING notices only (an already-
  // decided notice with the same content is a genuinely new claim, not a
  // retry of the old one) and BEFORE the 10-PENDING cap below, so a
  // retry of an already-at-cap notice never 409s against its own cap.
  async createPaymentNotice(
    studentId: string,
    dto: CreatePaymentNoticeDto,
    currentUser: AuthenticatedUser,
  ): Promise<{ record: PaymentNoticeRecord; replayed: boolean }> {
    const schoolId = this.tenantContext.schoolId;

    if (dto.transferDate > schoolToday()) {
      throw new BadRequestException("transferDate cannot be in the future.");
    }

    const normalizedReference = normalizeReference(dto.bankReference);

    const outcome = await runLockedTransaction(this.prisma, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${studentLockKey(schoolId, studentId)}))`;

      const pending = await tx.paymentNotice.findMany({
        where: { schoolId, studentId, status: PaymentNoticeStatus.PENDING },
        include: noticeParentInclude,
      });

      const duplicate = pending.find(
        (notice) =>
          notice.amountKobo === dto.amountKobo &&
          notice.transferDate.toISOString().slice(0, 10) === dto.transferDate &&
          normalizeReference(notice.bankReference) === normalizedReference,
      );
      if (duplicate) {
        return { kind: "replay" as const, notice: duplicate };
      }

      if (pending.length >= MAX_PENDING_PAYMENT_NOTICES_PER_STUDENT) {
        throw new ConflictException(
          `This student already has ${MAX_PENDING_PAYMENT_NOTICES_PER_STUDENT} payment notices awaiting a decision. Wait for one to be confirmed or rejected before sending another.`,
        );
      }

      const created = await tx.paymentNotice.create({
        data: {
          schoolId,
          studentId,
          sentByUserId: currentUser.userId,
          amountKobo: dto.amountKobo,
          transferDate: new Date(`${dto.transferDate}T00:00:00Z`),
          bankReference: dto.bankReference,
        },
        include: noticeParentInclude,
      });
      return { kind: "created" as const, notice: created };
    });

    return { record: toParentRecord(outcome.notice), replayed: outcome.kind === "replay" };
  }

  // v0.10 step 3c — studentId already validated by MeService (same
  // contract as createPaymentNotice above). Newest-first: a parent wants
  // to see their most recent claim first, unlike staff's queue below
  // (oldest-first, a work queue).
  async listPaymentNoticesForStudent(studentId: string, query: PaginationQueryDto): Promise<Paginated<PaymentNoticeRecord>> {
    const schoolId = this.tenantContext.schoolId;
    const where: Prisma.PaymentNoticeWhereInput = { schoolId, studentId };

    const [rows, total] = await this.prisma.$transaction([
      this.prisma.paymentNotice.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        include: noticeParentInclude,
      }),
      this.prisma.paymentNotice.count({ where }),
    ]);

    return paginate(rows.map(toParentRecord), total, query.page, query.pageSize);
  }

  // v0.10 step 3c (SPEC_V0.10.md §6) — the Bursar/Admin/Proprietor
  // decision queue, oldest-first: the longest-waiting claim should be the
  // first one a reviewer sees.
  async listPaymentNotices(query: ListPaymentNoticesQueryDto): Promise<Paginated<PaymentNoticeStaffRecord>> {
    const schoolId = this.tenantContext.schoolId;
    const where: Prisma.PaymentNoticeWhereInput = forSchool(schoolId, {});
    if (query.status) {
      where.status = query.status;
    }

    const [rows, total] = await this.prisma.$transaction([
      this.prisma.paymentNotice.findMany({
        where,
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        include: noticeStaffInclude,
      }),
      this.prisma.paymentNotice.count({ where }),
    ]);

    return paginate(rows.map(toStaffRecord), total, query.page, query.pageSize);
  }

  // v0.10 step 3c plan items 1-3, fix round items 1-2 (SPEC_V0.10.md
  // §4/§5) — ONE transaction: SELECT the notice FOR UPDATE (Postgres's
  // own row lock is what guarantees "decided at most once" here — see
  // reject below for the same guarantee via a plain conditional UPDATE
  // instead; DECISIONS.md has the full argument), THEN the
  // paymentReferenceLockKey advisory lock (fix round item 1, lock-keys.ts),
  // THEN the student lock (inside createLockedPaymentEntry), THEN the
  // receipt-counter lock (also inside it) — notice row, reference,
  // student, receipt-counter is the fixed order lock-keys.ts documents.
  // A concurrent reject or second confirm on the SAME notice blocks on
  // the FOR UPDATE until this transaction ends, then re-reads status as
  // no-longer-PENDING and 409s; it is never serialized against a confirm
  // of a DIFFERENT notice at all UNLESS they share a bank reference, in
  // which case the reference lock below is what serializes them instead.
  async confirmPaymentNotice(
    noticeId: string,
    dto: ConfirmPaymentNoticeDto,
    currentUser: AuthenticatedUser,
  ): Promise<{ record: PaymentNoticeStaffRecord; replayed: boolean }> {
    const schoolId = this.tenantContext.schoolId;

    // Cheap pre-check, same reasoning as reverseEntry's own pre-read: the
    // authoritative check is the locked re-read just below.
    const exists = await this.prisma.paymentNotice.findFirst({ where: { schoolId, id: noticeId } });
    if (!exists) {
      throw new NotFoundException("Payment notice not found.");
    }

    try {
      const outcome = await runLockedTransaction(this.prisma, async (tx) => {
        const rows = await tx.$queryRaw<PaymentNoticeLockRow[]>`
          SELECT id, student_id AS "studentId", bank_reference AS "bankReference",
                 status, transfer_date AS "transferDate",
                 confirm_idempotency_key AS "confirmIdempotencyKey", ledger_entry_id AS "ledgerEntryId"
          FROM payment_notices
          WHERE id = ${noticeId}::uuid AND school_id = ${schoolId}::uuid
          FOR UPDATE
        `;
        const notice = rows[0];
        if (!notice) {
          return { kind: "notFound" as const };
        }

        if (notice.status !== PaymentNoticeStatus.PENDING) {
          // Plan item 2 — a retry with the SAME key that already decided
          // THIS notice (CONFIRMED) replays; anything else about an
          // already-decided notice (REJECTED, or CONFIRMED with a
          // different/absent key) is a genuine conflict.
          if (notice.status === PaymentNoticeStatus.CONFIRMED && notice.confirmIdempotencyKey === dto.idempotencyKey) {
            // Fix round item 2 — the key matching is not enough on its
            // own: the SAME key reused with a DIFFERENT amountKobo must
            // still 409, same contract as resolvePaymentReplay's own
            // body comparison. notice.ledgerEntryId is guaranteed set
            // here (the status-shape CHECK requires it for CONFIRMED).
            const confirmedEntry = await tx.ledgerEntry.findUniqueOrThrow({ where: { id: notice.ledgerEntryId! } });
            if (confirmedEntry.amountKobo !== dto.amountKobo) {
              throw new ConflictException("This idempotency key was already used for a different payment.");
            }
            return { kind: "replay" as const };
          }
          return { kind: "alreadyDecided" as const, status: notice.status };
        }

        // v0.10 step 3c — TEST SEAM, no-op in production. See the static
        // property's own comment for why this exists.
        await FeesService.testHookAfterNoticeLockAcquired();

        // Fix round item 1 — the reference advisory lock, taken BEFORE
        // the duplicate-transfer check it protects (lock-keys.ts has the
        // full race this closes). Held until this transaction ends, so
        // it spans both the check below AND the payment creation that
        // follows it — the exact gap where two confirms for different
        // notices under the same reference could otherwise both pass
        // the check and both create a payment.
        const normalizedReference = normalizeReference(notice.bankReference);
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${paymentReferenceLockKey(schoolId, normalizedReference)}))`;

        // Plan item 3 — 409 if an ACTIVE (unreversed) BANK_TRANSFER
        // PAYMENT already exists for this school under the same
        // normalized reference. Normalization is applied identically on
        // both sides (JS here, the matching SQL expression on the
        // column) so formatting differences (case, stray whitespace)
        // don't let the same real-world transfer be confirmed twice
        // under two notices. BACKLOG.md — createPayment itself has no
        // equivalent guard.
        const duplicates = await tx.$queryRaw<{ id: string; receiptNumber: number }[]>`
          SELECT le.id, le.receipt_number AS "receiptNumber"
          FROM ledger_entries le
          WHERE le.school_id = ${schoolId}::uuid
            AND le.type = 'PAYMENT'
            AND le.method = 'BANK_TRANSFER'
            AND UPPER(regexp_replace(le.reference, '\\s+', '', 'g')) = ${normalizedReference}
            AND NOT EXISTS (SELECT 1 FROM ledger_entries rv WHERE rv.reverses_entry_id = le.id)
          LIMIT 1
        `;
        if (duplicates[0]) {
          return { kind: "duplicateTransfer" as const, receiptNumber: duplicates[0].receiptNumber };
        }

        // Fix round item 1 — TEST SEAM, no-op in production. See the
        // static property's own comment for why this exists: called
        // only once the duplicate check above has found nothing, while
        // the reference lock above is still held, so a test can pause a
        // confirm here and prove a concurrent confirm under the same
        // reference genuinely blocks on that lock rather than racing past.
        await FeesService.testHookAfterDuplicateTransferCheck();

        const entryDate = notice.transferDate.toISOString().slice(0, 10);
        const paymentResult = await this.createLockedPaymentEntry(
          tx,
          schoolId,
          notice.studentId,
          {
            amountKobo: dto.amountKobo,
            method: PaymentMethod.BANK_TRANSFER,
            reference: notice.bankReference,
            idempotencyKey: dto.idempotencyKey,
            entryDate,
          },
          currentUser,
        );
        if (paymentResult.kind === "existing") {
          // This exact key already names a DIFFERENT ledger entry (not
          // one this confirm just created) — the notice must NOT be
          // confirmed against it. Rolls back the whole transaction, same
          // as any other thrown error inside runLockedTransaction.
          throw new ConflictException("This idempotency key was already used for a different payment.");
        }

        const updated = await tx.paymentNotice.update({
          where: { id: noticeId },
          data: {
            status: PaymentNoticeStatus.CONFIRMED,
            decidedByUserId: currentUser.userId,
            decidedAt: new Date(),
            ledgerEntryId: paymentResult.entry.id,
            confirmIdempotencyKey: dto.idempotencyKey,
          },
        });
        return { kind: "confirmed" as const, id: updated.id };
      });

      switch (outcome.kind) {
        case "notFound":
          throw new NotFoundException("Payment notice not found.");
        case "alreadyDecided":
          throw new ConflictException(`This payment notice has already been ${outcome.status.toLowerCase()}.`);
        case "duplicateTransfer":
          throw new ConflictException(`A payment with this bank reference already exists (receipt #${outcome.receiptNumber}).`);
        case "replay": {
          // Fix round item 2 — a replay writes no second audit_logs row:
          // nothing new actually happened. Same SKIP_AUDIT tagging
          // convention as resolvePaymentReplay/resolveRefundReplay.
          const replayed = await this.prisma.paymentNotice.findUniqueOrThrow({ where: { id: noticeId }, include: noticeStaffInclude });
          const record = toStaffRecord(replayed) as PaymentNoticeStaffRecord & Record<symbol, unknown>;
          record[SKIP_AUDIT] = true;
          return { record, replayed: true };
        }
        case "confirmed": {
          const confirmed = await this.prisma.paymentNotice.findUniqueOrThrow({ where: { id: outcome.id }, include: noticeStaffInclude });
          return { record: toStaffRecord(confirmed), replayed: false };
        }
      }
    } catch (error) {
      // payment_notices' OWN partial unique index on (school_id,
      // idempotency_key) — this exact key is already recorded against a
      // DIFFERENT notice's confirmation (not caught by the "existing"
      // branch above, which only sees ledger_entries).
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new ConflictException("This idempotency key was already used to confirm a different payment notice.");
      }
      throw error;
    }
  }

  // v0.10 step 3c plan item 1 — reject needs none of confirm's machinery:
  // a single conditional UPDATE, no transaction, no advisory lock.
  // Postgres's own row-level lock on this UPDATE's WHERE clause is the
  // ENTIRE guarantee that a notice is decided at most once here — a
  // concurrent confirm/reject on the same row blocks until this commits,
  // then re-evaluates WHERE status = 'PENDING' and matches zero rows.
  // The payment_notices_no_redecision_trg guard trigger (migration
  // 20261217090759) is a backstop against some FUTURE write that forgets
  // this WHERE clause, not load-bearing for THIS method's own
  // correctness.
  async rejectPaymentNotice(noticeId: string, dto: RejectPaymentNoticeDto, currentUser: AuthenticatedUser): Promise<PaymentNoticeStaffRecord> {
    const schoolId = this.tenantContext.schoolId;

    const exists = await this.prisma.paymentNotice.findFirst({ where: { schoolId, id: noticeId } });
    if (!exists) {
      throw new NotFoundException("Payment notice not found.");
    }

    const result = await this.prisma.paymentNotice.updateMany({
      where: { id: noticeId, schoolId, status: PaymentNoticeStatus.PENDING },
      data: {
        status: PaymentNoticeStatus.REJECTED,
        decidedByUserId: currentUser.userId,
        decidedAt: new Date(),
        reason: dto.reason,
      },
    });

    if (result.count === 0) {
      throw new ConflictException("This payment notice has already been decided.");
    }

    const updated = await this.prisma.paymentNotice.findUniqueOrThrow({ where: { id: noticeId }, include: noticeStaffInclude });
    return toStaffRecord(updated);
  }

  // v0.10 step 3d (SPEC_V0.10.md §4/§5/§6) — "publish" is an ordinary
  // create with isActive true, not a separate draft/publish workflow
  // (decided 2026-12-20); isActive defaults true when absent so a
  // normal create "publishes" immediately, but an Admin/Proprietor can
  // pass isActive: false to prepare an account hidden. No lock needed —
  // a plain insert, serialized against a same-label collision only by
  // the partial unique index (school_id, label) WHERE is_active = true,
  // same as createSchedule's own P2002 -> 409 translation above.
  async createPaymentDetail(dto: CreatePaymentDetailDto, currentUser: AuthenticatedUser): Promise<SchoolPaymentDetailRecord> {
    const schoolId = this.tenantContext.schoolId;
    try {
      const created = await this.prisma.schoolPaymentDetail.create({
        data: {
          schoolId,
          label: dto.label,
          bankName: dto.bankName,
          accountName: dto.accountName,
          accountNumber: dto.accountNumber,
          instructions: dto.instructions ?? null,
          isActive: dto.isActive ?? true,
          createdByUserId: currentUser.userId,
          updatedByUserId: currentUser.userId,
        },
      });
      return toPaymentDetailRecord(created);
    } catch (error) {
      throwIfUniqueConstraint(error, "An active payment detail with this label already exists.");
    }
  }

  // Bursar/Admin/Proprietor's own management list (SPEC_V0.10.md §5) —
  // every row, active AND inactive: staff need to see a retired account
  // to reactivate or review it, unlike the parent-facing list below,
  // which is active-only. Active rows first, alphabetically — this is a
  // small, hand-managed list (a school has a handful of accounts), not a
  // work queue, so there's no "oldest first" reasoning to apply here.
  async listPaymentDetails(query: PaginationQueryDto): Promise<Paginated<SchoolPaymentDetailRecord>> {
    const schoolId = this.tenantContext.schoolId;
    const where = forSchool(schoolId, {});

    const [rows, total] = await this.prisma.$transaction([
      this.prisma.schoolPaymentDetail.findMany({
        where,
        orderBy: [{ isActive: "desc" }, { label: "asc" }, { id: "asc" }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.schoolPaymentDetail.count({ where }),
    ]);

    return paginate(rows.map(toPaymentDetailRecord), total, query.page, query.pageSize);
  }

  // GET /me/payment-details (SPEC_V0.10.md §4/§5/§6) — active rows only
  // ("parents see all active ones"), trimmed to the parent-facing shape
  // (toParentPaymentDetailRecord). Paginated like every other list
  // endpoint (CLAUDE.md §5) even though a real school has only a handful
  // of accounts. No childId/assertChildBelongsToCaller — this is
  // school-wide, not per-child, resolved purely from the caller's own
  // JWT-scoped TenantContext, same schoolId source every other method on
  // this service already uses directly.
  async listActivePaymentDetailsForParent(query: PaginationQueryDto): Promise<Paginated<SchoolPaymentDetailParentRecord>> {
    const schoolId = this.tenantContext.schoolId;
    const where = { schoolId, isActive: true };

    const [rows, total] = await this.prisma.$transaction([
      this.prisma.schoolPaymentDetail.findMany({
        where,
        orderBy: [{ label: "asc" }, { id: "asc" }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.schoolPaymentDetail.count({ where }),
    ]);

    return paginate(rows.map(toParentPaymentDetailRecord), total, query.page, query.pageSize);
  }

  // v0.10 step 3d (SPEC_V0.10.md §4/§5/§6, Q4) — last-writer-wins, no
  // optimistic locking: a genuine partial PATCH, serialized only against
  // ANOTHER concurrent PATCH of the SAME row (the FOR UPDATE row lock
  // below — same mechanism confirmPaymentNotice's own notice-row lock
  // uses, no new advisory lock needed). Two rules enforced here, not in
  // the DTO (neither can be, without reading the row): an entirely
  // empty body is a 400, checked BEFORE the lock (cheap, no DB access
  // needed); a PATCH whose merged values are IDENTICAL to the row's
  // CURRENT ones is a no-op — it writes no history row and no update at
  // all, tagged SKIP_AUDIT same as every other idempotent-replay path
  // in this module, since nothing new actually happened. Order inside
  // the transaction: lock the row (FOR UPDATE) -> read it fresh -> seam
  // -> compute `next` and compare to `current` -> (if different) write
  // the history snapshot of `current` THEN apply the update, same
  // transaction — a P2002 on the update (the active-label unique index)
  // rolls back the whole transaction, so a FAILED PATCH never leaves a
  // history row behind either.
  async updatePaymentDetail(
    id: string,
    dto: UpdatePaymentDetailDto,
    currentUser: AuthenticatedUser,
  ): Promise<{ record: SchoolPaymentDetailRecord; replayed: boolean }> {
    const schoolId = this.tenantContext.schoolId;

    const hasAnyField = [dto.label, dto.bankName, dto.accountName, dto.accountNumber, dto.instructions, dto.isActive].some(
      (field) => field !== undefined,
    );
    if (!hasAnyField) {
      throw new BadRequestException("At least one field must be provided.");
    }

    const exists = await this.prisma.schoolPaymentDetail.findFirst({ where: { schoolId, id } });
    if (!exists) {
      throw new NotFoundException("Payment detail not found.");
    }

    try {
      const outcome = await runLockedTransaction(this.prisma, async (tx) => {
        const rows = await tx.$queryRaw<PaymentDetailLockRow[]>`
          SELECT id, label, bank_name AS "bankName", account_name AS "accountName",
                 account_number AS "accountNumber", instructions, is_active AS "isActive"
          FROM school_payment_details
          WHERE id = ${id}::uuid AND school_id = ${schoolId}::uuid
          FOR UPDATE
        `;
        const current = rows[0];
        if (!current) {
          return { kind: "notFound" as const };
        }

        // v0.10 step 3d — TEST SEAM, no-op in production. See the
        // static property's own comment for why this exists.
        await FeesService.testHookAfterPaymentDetailLockAcquired();

        const next = {
          label: dto.label ?? current.label,
          bankName: dto.bankName ?? current.bankName,
          accountName: dto.accountName ?? current.accountName,
          accountNumber: dto.accountNumber ?? current.accountNumber,
          instructions: dto.instructions !== undefined ? dto.instructions : current.instructions,
          isActive: dto.isActive ?? current.isActive,
        };

        const unchanged =
          next.label === current.label &&
          next.bankName === current.bankName &&
          next.accountName === current.accountName &&
          next.accountNumber === current.accountNumber &&
          (next.instructions ?? null) === (current.instructions ?? null) &&
          next.isActive === current.isActive;

        if (unchanged) {
          return { kind: "noop" as const };
        }

        await tx.schoolPaymentDetailHistory.create({
          data: {
            schoolId,
            paymentDetailId: id,
            label: current.label,
            bankName: current.bankName,
            accountName: current.accountName,
            accountNumber: current.accountNumber,
            instructions: current.instructions,
            isActive: current.isActive,
            supersededByUserId: currentUser.userId,
            supersededAt: new Date(),
          },
        });

        await tx.schoolPaymentDetail.update({
          where: { id },
          data: { ...next, updatedByUserId: currentUser.userId },
        });

        return { kind: "updated" as const };
      });

      switch (outcome.kind) {
        case "notFound":
          throw new NotFoundException("Payment detail not found.");
        case "noop": {
          const row = await this.prisma.schoolPaymentDetail.findUniqueOrThrow({ where: { id } });
          const record = toPaymentDetailRecord(row) as SchoolPaymentDetailRecord & Record<symbol, unknown>;
          record[SKIP_AUDIT] = true;
          return { record, replayed: true };
        }
        case "updated": {
          const row = await this.prisma.schoolPaymentDetail.findUniqueOrThrow({ where: { id } });
          return { record: toPaymentDetailRecord(row), replayed: false };
        }
      }
    } catch (error) {
      throwIfUniqueConstraint(error, "An active payment detail with this label already exists.");
    }
  }

  // GET /fees/payment-details/:id/history (SPEC_V0.10.md §5 — Admin +
  // Proprietor, same pair as everything else this step gates) — newest
  // change first, unlike listPaymentDetails' alphabetical order: a
  // reviewer wants the most recent edit at the top.
  async listPaymentDetailHistory(id: string, query: PaginationQueryDto): Promise<Paginated<SchoolPaymentDetailHistoryRecord>> {
    const schoolId = this.tenantContext.schoolId;
    const detail = await this.prisma.schoolPaymentDetail.findFirst({ where: { schoolId, id } });
    if (!detail) {
      throw new NotFoundException("Payment detail not found.");
    }

    const where = { schoolId, paymentDetailId: id };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.schoolPaymentDetailHistory.findMany({
        where,
        orderBy: [{ supersededAt: "desc" }, { id: "desc" }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.schoolPaymentDetailHistory.count({ where }),
    ]);

    return paginate(rows.map(toHistoryRecord), total, query.page, query.pageSize);
  }

  // v0.10 step 2 (SPEC_V0.10.md §4) — review item 3: the DB aggregate
  // (GROUP BY type and effective term, reversals joined to the type AND
  // term they reverse) is the source of truth; computeBalance/
  // computeFifoTermBreakdown (ledger-math.ts) only ever consume ITS
  // output, never raw entry rows. effective_term_id is
  // COALESCE(le.term_id, reversed.term_id) — a REVERSAL's own term_id may
  // be null (it reverses a PAYMENT/REFUND, which aren't term-scoped), but
  // a REVERSAL of an ADJUSTMENT must still land in that adjustment's term
  // for the per-term cap/FIFO math to see it.
  async getLedger(
    studentId: string,
    query: PaginationQueryDto,
  ): Promise<{ entries: Paginated<LedgerEntryRecord>; balance: LedgerBalance }> {
    const schoolId = this.tenantContext.schoolId;
    const student = await this.prisma.student.findFirst({ where: forSchool(schoolId, { id: studentId }) });
    if (!student) {
      throw new NotFoundException("Student not found.");
    }

    const [rows, total] = await this.prisma.$transaction([
      this.prisma.ledgerEntry.findMany({
        where: { schoolId, studentId },
        orderBy: [{ entryDate: "desc" }, { createdAt: "desc" }, { id: "asc" }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.ledgerEntry.count({ where: { schoolId, studentId } }),
    ]);

    // v0.10 step 3a — reversedByEntryId per row, for the "this receipt was
    // reversed" banner Step 7's print view needs. One extra query, not a
    // per-row N+1: every entry on THIS page that is reversed by something
    // is found in a single batch lookup keyed by reverses_entry_id.
    const reversals = rows.length
      ? await this.prisma.ledgerEntry.findMany({
          where: { schoolId, reversesEntryId: { in: rows.map((row) => row.id) } },
          select: { id: true, reversesEntryId: true },
        })
      : [];
    const reversedByMap = new Map(reversals.map((r) => [r.reversesEntryId as string, r.id]));

    const aggregate = await this.aggregateLedgerForStudent(this.prisma, schoolId, studentId);
    const balanceKobo = computeBalance(aggregate);

    const termIds = [...new Set(aggregate.map((row) => row.effectiveTermId).filter((id): id is string => id !== null))];
    // review round 3 — schoolId on this lookup too, even though termIds
    // here only ever came from THIS school's own aggregate rows above
    // (defense in depth per CLAUDE.md §4: every Prisma query on a tenant
    // table filters by school_id structurally, not only when a bug could
    // otherwise leak across tenants).
    const terms =
      termIds.length > 0 ? await this.prisma.term.findMany({ where: { schoolId, id: { in: termIds } }, orderBy: { startsOn: "asc" } }) : [];
    const fifo = computeFifoTermBreakdown(aggregate, terms.map((term) => term.id));

    return {
      entries: paginate(
        rows.map((row) => toLedgerEntryRecord(row, reversedByMap.get(row.id) ?? null)),
        total,
        query.page,
        query.pageSize,
      ),
      balance: {
        balanceKobo: Number(balanceKobo),
        creditKobo: Number(fifo.creditKobo),
        perTerm: fifo.perTerm.map((term) => ({
          termId: term.termId,
          chargedKobo: Number(term.chargedKobo),
          adjustedKobo: Number(term.adjustedKobo),
          outstandingKobo: Number(term.outstandingKobo),
        })),
      },
    };
  }

  private async aggregateLedgerForStudent(client: AggregateQueryClient, schoolId: string, studentId: string): Promise<LedgerAggregateRow[]> {
    const rows = await client.$queryRaw<
      { effective_term_id: string | null; type: LedgerEntryType; reversed_type: LedgerEntryType | null; total_kobo: bigint }[]
    >`
      SELECT
        COALESCE(le.term_id, reversed.term_id) AS effective_term_id,
        le.type AS type,
        reversed.type AS reversed_type,
        SUM(le.amount_kobo)::bigint AS total_kobo
      FROM ledger_entries le
      LEFT JOIN ledger_entries reversed ON reversed.id = le.reverses_entry_id
      WHERE le.school_id = ${schoolId}::uuid AND le.student_id = ${studentId}::uuid
      GROUP BY COALESCE(le.term_id, reversed.term_id), le.type, reversed.type
    `;
    return rows.map((row) => ({
      effectiveTermId: row.effective_term_id,
      type: row.type,
      reversedType: row.reversed_type,
      totalKobo: BigInt(row.total_kobo),
    }));
  }

  private async findScheduleOrThrow(schoolId: string, id: string): Promise<ScheduleRow> {
    const schedule = await this.prisma.feeSchedule.findFirst({
      where: forSchool(schoolId, { id }),
      include: scheduleInclude,
    });
    if (!schedule) {
      throw new NotFoundException("Fee schedule not found.");
    }
    return schedule;
  }

  // GET /fees/plans (SPEC_V0.10.md §4/§5) — staff list, Bursar read-only,
  // same precedent as GET /fees/schedules.
  async listPlans(query: PaginationQueryDto): Promise<Paginated<PaymentPlanRecord>> {
    const schoolId = this.tenantContext.schoolId;
    const where = forSchool(schoolId, {});
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.paymentPlan.findMany({
        where,
        include: planInclude,
        orderBy: [{ isActive: "desc" }, { name: "asc" }, { id: "asc" }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.paymentPlan.count({ where }),
    ]);
    return paginate(rows.map(toPlanRecord), total, query.page, query.pageSize);
  }

  // GET /me/payment-plans (SPEC_V0.10.md §4/§5) — a parent choosing a
  // plan sees only ACTIVE ones, trimmed (no isDefault/created/updated —
  // same "parent view hides staff-only fields" precedent as
  // listActivePaymentDetailsForParent).
  async listActivePlansForParent(query: PaginationQueryDto): Promise<Paginated<PaymentPlanParentRecord>> {
    const schoolId = this.tenantContext.schoolId;
    const where = forSchool(schoolId, { isActive: true });
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.paymentPlan.findMany({
        where,
        include: planInclude,
        orderBy: [{ name: "asc" }, { id: "asc" }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.paymentPlan.count({ where }),
    ]);
    return paginate(rows.map(toParentPlanRecord), total, query.page, query.pageSize);
  }

  // POST /fees/plans (SPEC_V0.10.md §4/§5) — no createdBy/updatedBy
  // column exists on PaymentPlan (same reasoning as FeeSchedule's own
  // createSchedule, which also takes no currentUser — neither table
  // tracks authorship). isDefault defaults false, isActive defaults
  // true. The parts' shares summing to exactly 10000 is re-checked here
  // (the DTO/Zod already checked it) because this is the one real
  // enforcement point — deliberately app-level, not a DB trigger, see
  // docs/DECISIONS.md.
  async createPlan(dto: CreatePaymentPlanDto): Promise<PaymentPlanRecord> {
    const schoolId = this.tenantContext.schoolId;
    const sum = dto.parts.reduce((total, part) => total + part.shareBasisPoints, 0);
    if (sum !== PAYMENT_PLAN_TOTAL_BASIS_POINTS) {
      throw new BadRequestException(`The parts' shares must add up to exactly ${PAYMENT_PLAN_TOTAL_BASIS_POINTS} basis points (100%).`);
    }
    if (dto.isDefault === true && dto.isActive === false) {
      throw new BadRequestException("A plan cannot be both the default and inactive.");
    }

    try {
      const created = await runLockedTransaction(this.prisma, async (tx) => {
        if (dto.isDefault) {
          await FeesService.testHookBeforePlanDefaultLockAttempt();
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${planDefaultLockKey(schoolId)}))`;
          await FeesService.testHookAfterPlanDefaultLockAcquired();
          await tx.paymentPlan.updateMany({ where: forSchool(schoolId, { isDefault: true }), data: { isDefault: false } });
        }
        return tx.paymentPlan.create({
          data: {
            schoolId,
            name: dto.name,
            isDefault: dto.isDefault ?? false,
            isActive: dto.isActive ?? true,
            parts: {
              create: dto.parts.map((part, index) => ({
                schoolId,
                position: index,
                shareBasisPoints: part.shareBasisPoints,
                dueOffsetDays: part.dueOffsetDays,
              })),
            },
          },
          include: planInclude,
        });
      });
      return toPlanRecord(created);
    } catch (error) {
      throwIfUniqueConstraint(error, "An active plan with this name already exists.");
    }
  }

  // PATCH /fees/plans/:id (SPEC_V0.10.md §4/§5) — every field optional,
  // last-writer-wins. The plan row's own FOR UPDATE lock (lock-keys.ts's
  // fees:plan namespace note) is taken UNCONDITIONALLY, before even
  // checking `parts` — fix round 1, 2026-12-21: the OLD code only locked
  // when `parts` was present, so the "is the FINAL isDefault/isActive
  // combination valid" check below read `current.isDefault` via a plain,
  // unlocked `findUniqueOrThrow` and had a real (if low-probability,
  // admin-only) race — see docs/DECISIONS.md, 2026-12-21, for the
  // superseded note.
  //
  // Lock ORDER, fix round 2 (2026-12-21, item 2) — REVERSED from fix
  // round 1: when dto.isDefault === true, the planDefaultLockKey
  // advisory lock (lock-keys.ts) is now taken FIRST, before this row
  // lock, not after. Fix round 1's order (row first, then advisory)
  // could deadlock two concurrent default-flip PATCHes on two DIFFERENT
  // plans P and Q where P is the CURRENT default: PATCH Q locks row Q,
  // then acquires the advisory lock, then tries to unset P's isDefault
  // (needs to lock row P) — while PATCH P has already locked row P
  // (taken first, under the old order) and is itself blocked waiting on
  // the SAME advisory lock (held by Q). Q waits on P's row; P waits on
  // Q's advisory lock — a genuine Postgres deadlock (40P01), not merely
  // slow. Taking the advisory lock first closes this: neither PATCH can
  // touch ANY row lock until it holds the single, per-school advisory
  // lock, so the two sequences fully serialize and can never form a
  // cycle. See lock-keys.ts's planDefaultLockKey comment and
  // docs/DECISIONS.md for the full account. testHookAfterPlanRowLockAcquired
  // fires right after the row lock, on EVERY path (isDefault or not).
  //
  // Item 1 fix round 2 — the FINAL merged-state check (isDefault/
  // isActive) now runs BEFORE any parts replacement, so a PATCH that
  // will be rejected for an invalid final state never mutates parts
  // first. This is NOT moot: returning an Outcome value (even a
  // rejection kind like "cannotBeInactiveDefault") is a normal return,
  // not a thrown error, so runLockedTransaction's wrapped callback
  // still COMMITS — under the old order (parts replaced, THEN this
  // check), a PATCH rejected for an invalid final isDefault/isActive
  // combination would have already committed the parts replacement
  // before the caller ever saw the 409. Checking first means a rejected
  // PATCH never touches parts at all, and also means the parts-locked/
  // selection-count query below never runs needlessly on a request that
  // was always going to be rejected anyway.
  //
  // The FINAL merged state (dto value if provided, else the row's
  // current value) can never be isDefault: true with isActive: false —
  // this covers BOTH deactivating the current default (dto.isActive:
  // false, isDefault unchanged true) AND making an inactive plan default
  // (dto.isDefault: true, isActive unchanged false), one check either
  // way. {isActive: false, isDefault: false} together is explicitly
  // fine — both land false, no conflict.
  async updatePlan(id: string, dto: UpdatePaymentPlanDto): Promise<PaymentPlanRecord> {
    const schoolId = this.tenantContext.schoolId;
    if (Object.values(dto).every((value) => value === undefined)) {
      throw new BadRequestException("At least one field must be provided.");
    }
    if (dto.parts) {
      const sum = dto.parts.reduce((total, part) => total + part.shareBasisPoints, 0);
      if (sum !== PAYMENT_PLAN_TOTAL_BASIS_POINTS) {
        throw new BadRequestException(`The parts' shares must add up to exactly ${PAYMENT_PLAN_TOTAL_BASIS_POINTS} basis points (100%).`);
      }
    }

    type Outcome =
      | { kind: "notFound" }
      | { kind: "partsLocked" }
      | { kind: "cannotBeInactiveDefault" }
      | { kind: "updated"; plan: PlanRow };

    try {
      const outcome = await runLockedTransaction(this.prisma, async (tx): Promise<Outcome> => {
        if (dto.isDefault === true) {
          await FeesService.testHookBeforePlanDefaultLockAttempt();
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${planDefaultLockKey(schoolId)}))`;
          await FeesService.testHookAfterPlanDefaultLockAcquired();
        }

        const rows = await tx.$queryRaw<{ isDefault: boolean; isActive: boolean }[]>`
          SELECT is_default AS "isDefault", is_active AS "isActive" FROM payment_plans
          WHERE id = ${id}::uuid AND school_id = ${schoolId}::uuid FOR UPDATE
        `;
        await FeesService.testHookAfterPlanRowLockAcquired();
        const current = rows[0];
        if (!current) {
          return { kind: "notFound" };
        }

        const finalIsActive = dto.isActive ?? current.isActive;
        const finalIsDefault = dto.isDefault ?? current.isDefault;
        if (finalIsDefault && !finalIsActive) {
          return { kind: "cannotBeInactiveDefault" };
        }

        if (dto.parts) {
          const selectionCount = await tx.studentPlanSelection.count({ where: forSchool(schoolId, { planId: id }) });
          if (selectionCount > 0) {
            return { kind: "partsLocked" };
          }
          await tx.paymentPlanPart.deleteMany({ where: forSchool(schoolId, { planId: id }) });
          await tx.paymentPlanPart.createMany({
            data: dto.parts.map((part, index) => ({
              schoolId,
              planId: id,
              position: index,
              shareBasisPoints: part.shareBasisPoints,
              dueOffsetDays: part.dueOffsetDays,
            })),
          });
        }

        if (dto.isDefault === true) {
          await tx.paymentPlan.updateMany({ where: forSchool(schoolId, { isDefault: true, NOT: { id } }), data: { isDefault: false } });
        }

        const data: Prisma.PaymentPlanUpdateInput = {};
        if (dto.name !== undefined) data.name = dto.name;
        if (dto.isDefault !== undefined) data.isDefault = dto.isDefault;
        if (dto.isActive !== undefined) data.isActive = dto.isActive;

        const plan = await tx.paymentPlan.update({ where: { id }, data, include: planInclude });
        return { kind: "updated", plan };
      });

      switch (outcome.kind) {
        case "notFound":
          throw new NotFoundException("Payment plan not found.");
        case "partsLocked":
          throw new ConflictException("This plan's parts cannot be edited once any selection references it.");
        case "cannotBeInactiveDefault":
          throw new ConflictException("A plan cannot be both the default and inactive.");
        case "updated":
          return toPlanRecord(outcome.plan);
      }
    } catch (error) {
      throwIfUniqueConstraint(error, "An active plan with this name already exists.");
    }
  }

  // GET /fees/plan-requests (SPEC_V0.10.md §5) — Admin/Proprietor only
  // (the approval queue; Bursar is deliberately NOT given this, unlike
  // GET /fees/plans — see docs/BACKLOG.md).
  async listPlanRequests(query: ListPlanRequestsQueryDto): Promise<Paginated<StudentPlanSelectionRecord>> {
    const schoolId = this.tenantContext.schoolId;
    const where = forSchool(schoolId, {
      ...(query.status ? { status: query.status } : {}),
      ...(query.termId ? { termId: query.termId } : {}),
      ...(query.studentId ? { studentId: query.studentId } : {}),
    });
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.studentPlanSelection.findMany({
        where,
        include: planRequestInclude,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.studentPlanSelection.count({ where }),
    ]);
    return paginate(rows.map(toSelectionRecord), total, query.page, query.pageSize);
  }

  // PATCH /fees/plan-requests/:id (SPEC_V0.10.md §5) — REQUESTED ->
  // APPROVED/REJECTED exactly once. No lock: the atomic conditional
  // UPDATE's own row-level atomicity resolves the double-decide race
  // (same reasoning as PaymentNotice's original cut) — see
  // testHookBeforePlanRequestDecisionUpdate's own comment for how the
  // deterministic test exploits this. Approving a request is ALLOWED
  // even if the plan has since been deactivated (decided 2026-12-21,
  // docs/DECISIONS.md) — deactivation only stops NEW requests from
  // choosing a plan, never blocks deciding one already pending.
  async decidePlanRequest(id: string, dto: DecidePlanRequestDto, currentUser: AuthenticatedUser): Promise<StudentPlanSelectionRecord> {
    const schoolId = this.tenantContext.schoolId;

    const exists = await this.prisma.studentPlanSelection.findFirst({ where: forSchool(schoolId, { id }) });
    if (!exists) {
      throw new NotFoundException("Plan request not found.");
    }

    await FeesService.testHookBeforePlanRequestDecisionUpdate();

    const result = await this.prisma.studentPlanSelection.updateMany({
      where: { id, schoolId, status: StudentPlanSelectionStatus.REQUESTED },
      data: {
        status: dto.status,
        decidedByUserId: currentUser.userId,
        decidedAt: new Date(),
        note: dto.note ?? null,
      },
    });

    if (result.count === 0) {
      throw new ConflictException("This plan request has already been decided.");
    }

    const updated = await this.prisma.studentPlanSelection.findUniqueOrThrow({ where: { id }, include: planRequestInclude });
    return toSelectionRecord(updated);
  }

  // POST /me/children/:childId/fees/plan-requests (SPEC_V0.10.md §5) —
  // PARENT only, assertChildBelongsToCaller already run by the caller
  // (same contract as createPaymentNotice). Content-idempotent: the
  // SAME student+term+plan while a REQUESTED row is already open
  // replays it (201 + Idempotent-Replayed, no new audit row, via
  // SKIP_AUDIT); a DIFFERENT plan while one is open is a 409 (decided
  // 2026-12-21). A nonexistent or foreign-school termId/planId is a
  // 404 (never leaks existence across tenants); an existing but
  // INACTIVE plan is a 400 (it exists in this school, it just isn't
  // offered right now); a term with no CHARGE rows yet for this
  // student is a 400 (SPEC_V0.10.md §5: "only for a term whose charges
  // exist"). Returns the trimmed parent record (no requestedByUserId/
  // decidedByUserId — see StudentPlanSelectionParentRecord).
  async createPlanSelection(
    studentId: string,
    dto: CreatePlanSelectionDto,
    currentUser: AuthenticatedUser,
  ): Promise<{ record: StudentPlanSelectionParentRecord; replayed: boolean }> {
    const schoolId = this.tenantContext.schoolId;

    const term = await this.prisma.term.findFirst({ where: forSchool(schoolId, { id: dto.termId }) });
    if (!term) {
      throw new NotFoundException("Term not found.");
    }
    const hasCharges = await this.prisma.ledgerEntry.findFirst({
      where: forSchool(schoolId, { studentId, termId: dto.termId, type: LedgerEntryType.CHARGE }),
    });
    if (!hasCharges) {
      throw new BadRequestException("No charges have been generated for this term yet.");
    }

    const plan = await this.prisma.paymentPlan.findFirst({ where: forSchool(schoolId, { id: dto.planId }) });
    if (!plan) {
      throw new NotFoundException("Payment plan not found.");
    }
    if (!plan.isActive) {
      throw new BadRequestException("This plan is not currently offered.");
    }

    const attemptInsert = () =>
      runLockedTransaction(this.prisma, async (tx) => {
        await tx.$queryRaw`SELECT id FROM payment_plans WHERE id = ${dto.planId}::uuid AND school_id = ${schoolId}::uuid FOR SHARE`;
        await FeesService.testHookAfterPlanSelectionShareLockAcquired();
        return tx.studentPlanSelection.create({
          data: {
            schoolId,
            studentId,
            termId: dto.termId,
            planId: dto.planId,
            requestedByUserId: currentUser.userId,
            note: dto.note,
          },
        });
      });

    try {
      const created = await attemptInsert();
      return { record: toParentSelectionRecord(created), replayed: false };
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) {
        throw error;
      }
      await FeesService.testHookAfterPlanSelectionConflictCaught();
      const existing = await this.prisma.studentPlanSelection.findFirst({
        where: forSchool(schoolId, { studentId, termId: dto.termId, status: StudentPlanSelectionStatus.REQUESTED }),
      });
      if (existing) {
        if (existing.planId === dto.planId) {
          const record = toParentSelectionRecord(existing) as StudentPlanSelectionParentRecord & Record<symbol, unknown>;
          record[SKIP_AUDIT] = true;
          return { record, replayed: true };
        }
        throw new ConflictException("A pending plan request already exists for this term with a different plan.");
      }

      // The REQUESTED row that caused the P2002 was decided (or
      // otherwise stopped being REQUESTED) between the failed insert
      // and this re-read — the partial unique index no longer blocks a
      // fresh insert, so retry exactly once rather than surfacing a
      // raw 500. If the retry ALSO conflicts (a genuinely new
      // REQUESTED row won the race in between), give up with a clean
      // 409 instead of looping.
      //
      // Fix round 2 (2026-12-21, item 5) — accepted: this also covers a
      // same-plan double-click where the FIRST click's row is decided in
      // this exact window and a THIRD, unrelated request for the SAME
      // plan wins the retry's own race. The retry then conflicts against
      // that new row rather than finding nothing, so the double-clicker
      // gets a plain 409, not a replay — correct (there is no longer any
      // REQUESTED row that is "theirs" to replay), if occasionally
      // surprising to a user who only ever intended one request.
      await FeesService.testHookBeforePlanSelectionRetryInsert();
      try {
        const retried = await attemptInsert();
        return { record: toParentSelectionRecord(retried), replayed: false };
      } catch (retryError) {
        if (retryError instanceof Prisma.PrismaClientKnownRequestError && retryError.code === "P2002") {
          throw new ConflictException("A pending plan request already exists for this term with a different plan.");
        }
        throw retryError;
      }
    }
  }

  // GET /me/children/:childId/fees/plan-requests (SPEC_V0.10.md §5) —
  // PARENT only, own child — the full request history (every status),
  // not just the current one, so a family can see a past rejection's
  // reason alongside a newer pending/approved request. Trimmed parent
  // record, same shape as createPlanSelection's own response.
  async listPlanSelectionsForStudent(studentId: string, query: PaginationQueryDto): Promise<Paginated<StudentPlanSelectionParentRecord>> {
    const schoolId = this.tenantContext.schoolId;
    const where = forSchool(schoolId, { studentId });
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.studentPlanSelection.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.studentPlanSelection.count({ where }),
    ]);
    return paginate(rows.map(toParentSelectionRecord), total, query.page, query.pageSize);
  }
}

function sumRows(rows: LedgerAggregateRow[], predicate: (row: LedgerAggregateRow) => boolean): bigint {
  return rows.filter(predicate).reduce((sum, row) => sum + row.totalKobo, 0n);
}

// reversedByEntryId defaults to null — correct for every write-path
// caller (createAdjustment, createPayment, reverseEntry): nothing can
// reverse an entry before it exists. Only getLedger ever passes a real
// value, resolved via its own batch lookup above.
function toLedgerEntryRecord(entry: LedgerEntryRow, reversedByEntryId: string | null = null): LedgerEntryRecord {
  return {
    id: entry.id,
    type: entry.type,
    termId: entry.termId,
    amountKobo: entry.amountKobo,
    description: entry.description,
    scheduleItemId: entry.scheduleItemId,
    reversesEntryId: entry.reversesEntryId,
    reason: entry.reason,
    method: entry.method,
    reference: entry.reference,
    receiptNumber: entry.receiptNumber,
    refundNumber: entry.refundNumber,
    entryDate: entry.entryDate.toISOString().slice(0, 10),
    recordedByUserId: entry.recordedByUserId,
    createdAt: entry.createdAt.toISOString(),
    reversedByEntryId,
  };
}

// v0.10 step 3c — same normalization applied on both sides of the
// duplicate-transfer guard (confirmPaymentNotice): trimmed, internal
// whitespace collapsed away entirely (not just trimmed), uppercased.
// Catches "trx-123", " TRX-123 ", and "trx 123" as the same reference
// without touching what is actually stored on the ledger entry (the
// original, as-entered bankReference).
function normalizeReference(reference: string): string {
  return reference.trim().replace(/\s+/g, "").toUpperCase();
}

function toParentRecord(row: PaymentNoticeParentRow): PaymentNoticeRecord {
  return {
    id: row.id,
    studentId: row.studentId,
    amountKobo: row.amountKobo,
    transferDate: row.transferDate.toISOString().slice(0, 10),
    bankReference: row.bankReference,
    status: row.status,
    reason: row.reason,
    receiptNumber: row.ledgerEntry?.receiptNumber ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

type SchoolPaymentDetailRow = Prisma.SchoolPaymentDetailGetPayload<Record<string, never>>;
type SchoolPaymentDetailHistoryRow = Prisma.SchoolPaymentDetailHistoryGetPayload<Record<string, never>>;

function toPaymentDetailRecord(row: SchoolPaymentDetailRow): SchoolPaymentDetailRecord {
  return {
    id: row.id,
    label: row.label,
    bankName: row.bankName,
    accountName: row.accountName,
    accountNumber: row.accountNumber,
    instructions: row.instructions,
    isActive: row.isActive,
    createdByUserId: row.createdByUserId,
    updatedByUserId: row.updatedByUserId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toParentPaymentDetailRecord(row: SchoolPaymentDetailRow): SchoolPaymentDetailParentRecord {
  return {
    id: row.id,
    label: row.label,
    bankName: row.bankName,
    accountName: row.accountName,
    accountNumber: row.accountNumber,
    instructions: row.instructions,
  };
}

function toHistoryRecord(row: SchoolPaymentDetailHistoryRow): SchoolPaymentDetailHistoryRecord {
  return {
    id: row.id,
    paymentDetailId: row.paymentDetailId,
    label: row.label,
    bankName: row.bankName,
    accountName: row.accountName,
    accountNumber: row.accountNumber,
    instructions: row.instructions,
    isActive: row.isActive,
    supersededByUserId: row.supersededByUserId,
    supersededAt: row.supersededAt.toISOString(),
  };
}

function toPlanRecord(row: PlanRow): PaymentPlanRecord {
  return {
    id: row.id,
    name: row.name,
    isDefault: row.isDefault,
    isActive: row.isActive,
    parts: row.parts.map((part) => ({
      position: part.position,
      shareBasisPoints: part.shareBasisPoints,
      dueOffsetDays: part.dueOffsetDays,
    })),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toParentPlanRecord(row: PlanRow): PaymentPlanParentRecord {
  return {
    id: row.id,
    name: row.name,
    parts: row.parts.map((part) => ({
      position: part.position,
      shareBasisPoints: part.shareBasisPoints,
      dueOffsetDays: part.dueOffsetDays,
    })),
  };
}

function toSelectionRecord(row: PlanRequestRow): StudentPlanSelectionRecord {
  const enrollment = row.student.enrollments[0] ?? null;
  return {
    id: row.id,
    studentId: row.studentId,
    termId: row.termId,
    planId: row.planId,
    status: row.status,
    requestedByUserId: row.requestedByUserId,
    decidedByUserId: row.decidedByUserId,
    decidedAt: row.decidedAt ? row.decidedAt.toISOString() : null,
    note: row.note,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    student: {
      firstName: row.student.firstName,
      lastName: row.student.lastName,
      admissionNumber: row.student.admissionNumber,
      classArmLabel: enrollment ? `${enrollment.classArm.classLevel.name} ${enrollment.classArm.name}` : null,
    },
    term: { name: row.term.name },
    plan: { name: row.plan.name },
  };
}

// Trimmed shape for a parent's own view (createPlanSelection,
// listPlanSelectionsForStudent) — omits requestedByUserId/
// decidedByUserId, see StudentPlanSelectionParentRecord's own comment
// in packages/shared.
function toParentSelectionRecord(row: SelectionRow): StudentPlanSelectionParentRecord {
  return {
    id: row.id,
    studentId: row.studentId,
    termId: row.termId,
    planId: row.planId,
    status: row.status,
    decidedAt: row.decidedAt ? row.decidedAt.toISOString() : null,
    note: row.note,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toStaffRecord(row: PaymentNoticeStaffRow): PaymentNoticeStaffRecord {
  const enrollment = row.student.enrollments[0] ?? null;
  return {
    id: row.id,
    studentId: row.studentId,
    amountKobo: row.amountKobo,
    transferDate: row.transferDate.toISOString().slice(0, 10),
    bankReference: row.bankReference,
    status: row.status,
    reason: row.reason,
    receiptNumber: row.ledgerEntry?.receiptNumber ?? null,
    createdAt: row.createdAt.toISOString(),
    sentByUserId: row.sentByUserId,
    decidedByUserId: row.decidedByUserId,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    ledgerEntryId: row.ledgerEntryId,
    student: {
      firstName: row.student.firstName,
      lastName: row.student.lastName,
      admissionNumber: row.student.admissionNumber,
      classArmLabel: enrollment ? `${enrollment.classArm.classLevel.name} ${enrollment.classArm.name}` : null,
    },
  };
}

// v0.10 step 1 review — cross-item rules, same precedent as
// GradeBoundariesService's tiling/uniqueness checks (no single-field
// decorator can express "unique within this array"). Names are compared
// trimmed + case-insensitive, matching how FeeScheduleItemDto.name is
// already trimmed before this runs.
function assertNoDuplicateItems(items: FeeScheduleItemDto[]): void {
  const seenIds = new Set<string>();
  for (const item of items) {
    if (!item.id) continue;
    if (seenIds.has(item.id)) {
      throw new BadRequestException("Duplicate item id in the same request.");
    }
    seenIds.add(item.id);
  }

  const seenNames = new Set<string>();
  for (const item of items) {
    const key = item.name.toLowerCase();
    if (seenNames.has(key)) {
      throw new BadRequestException(`Duplicate fee item name: "${item.name}". Each item needs a distinct name.`);
    }
    seenNames.add(key);
  }
}

function toSchedule(row: ScheduleRow): FeeSchedule {
  return {
    id: row.id,
    termId: row.termId,
    classLevelId: row.classLevelId,
    residency: row.residency,
    items: row.items.map((item) => ({
      id: item.id,
      name: item.name,
      amountKobo: item.amountKobo,
      position: item.position,
    })),
  };
}
