import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { LedgerEntryType } from "@prisma/client";
import type { CollectionsSummary, DebtorRecord, FeesOverview } from "@scholametric/shared";
import { PrismaService } from "../prisma/prisma.service";
import { TenantContext } from "../common/tenant/tenant-context";
import { forSchool } from "../common/tenant/for-school";
import { paginate, type Paginated } from "../common/pagination/paginate";
import { computeFifoTermBreakdown, type LedgerAggregateRow } from "./ledger-math";
import { computePercentageCollected } from "./reports-math";
import { DebtorsReportQueryDto } from "./dto/debtors-report-query.dto";
import { OverviewQueryDto } from "./dto/overview-query.dto";
import { CollectionsReportQueryDto } from "./dto/collections-report-query.dto";

const MAX_COLLECTIONS_RANGE_DAYS = 366;

interface StudentTermFigures {
  chargedKobo: bigint;
  outstandingKobo: bigint;
  collectedKobo: bigint;
}

// v0.10 step 5 (SPEC_V0.10.md §5/§6/§7) — read-only reports, kept in a
// separate service from FeesService on purpose (approved: don't refactor
// getLedger's own aggregate query to share code with this one — it's
// per-student, this is school-wide; forcing a shared helper would cost
// more clarity than it'd save). Every figure here still goes through
// ledger-math.ts's computeFifoTermBreakdown, the SAME oracle getLedger
// uses, so a debtor's outstandingKobo here is guaranteed to agree with
// what that student's own GET .../ledger page would show.
@Injectable()
export class FeesReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContext,
  ) {}

  async debtors(query: DebtorsReportQueryDto): Promise<Paginated<DebtorRecord>> {
    const schoolId = this.tenantContext.schoolId;
    const term = await this.resolveTerm(schoolId, query.termId);

    if (query.classArmId) {
      const classArm = await this.prisma.classArm.findFirst({ where: forSchool(schoolId, { id: query.classArmId }) });
      if (!classArm) {
        throw new NotFoundException("Class arm not found.");
      }
    }

    const figures = await this.computePerStudentTermFigures(schoolId, term.id);

    // Fix round 1, item 7 — compute WHICH students actually owe money
    // first, then fetch only those student rows (id: { in: debtorIds }),
    // instead of fetching the whole roster and discarding non-debtors
    // after the fact. Query COUNT is unaffected (still one base query +
    // one batched relation query for `enrollments`, same as before) —
    // only the number of ROWS scanned/returned shrinks.
    const debtorIds = [...figures.entries()].filter(([, row]) => row.outstandingKobo > 0n).map(([studentId]) => studentId);
    if (debtorIds.length === 0) {
      return paginate([], 0, query.page, query.pageSize);
    }

    const roster = await this.prisma.student.findMany({
      where: forSchool(
        schoolId,
        query.classArmId
          ? { id: { in: debtorIds }, enrollments: { some: { session: { isCurrent: true }, classArmId: query.classArmId } } }
          : { id: { in: debtorIds } },
      ),
      include: {
        enrollments: { where: { session: { isCurrent: true } }, include: { classArm: { include: { classLevel: true } } }, take: 1 },
      },
    });

    const debtors: DebtorRecord[] = roster
      .map((student) => {
        // Every row here is already a debtor by construction (the query
        // above only ever fetches ids from debtorIds) — the figures map
        // lookup below cannot be undefined, but is still read via the
        // row rather than re-trusted blindly, in case a future school-
        // scope mismatch ever surfaces a student with no matching figure.
        const row = figures.get(student.id);
        if (!row) {
          return null;
        }
        const enrollment = student.enrollments[0] ?? null;
        const record: DebtorRecord = {
          id: student.id,
          firstName: student.firstName,
          lastName: student.lastName,
          admissionNumber: student.admissionNumber,
          classArmLabel: enrollment ? `${enrollment.classArm.classLevel.name} ${enrollment.classArm.name}` : null,
          status: student.status,
          outstandingKobo: Number(row.outstandingKobo),
        };
        return record;
      })
      .filter((record): record is DebtorRecord => record !== null)
      .sort((a, b) => b.outstandingKobo - a.outstandingKobo || a.lastName.localeCompare(b.lastName) || a.firstName.localeCompare(b.firstName) || a.id.localeCompare(b.id));

    const total = debtors.length;
    const start = (query.page - 1) * query.pageSize;
    const page = debtors.slice(start, start + query.pageSize);
    return paginate(page, total, query.page, query.pageSize);
  }

  async overview(query: OverviewQueryDto): Promise<FeesOverview> {
    const schoolId = this.tenantContext.schoolId;
    const term = await this.resolveTerm(schoolId, query.termId);

    const figures = await this.computePerStudentTermFigures(schoolId, term.id);

    let chargedKobo = 0n;
    let outstandingKobo = 0n;
    let collectedKobo = 0n;
    for (const row of figures.values()) {
      chargedKobo += row.chargedKobo;
      outstandingKobo += row.outstandingKobo;
      collectedKobo += row.collectedKobo;
    }

    return {
      termId: term.id,
      chargedKobo: Number(chargedKobo),
      collectedKobo: Number(collectedKobo),
      outstandingKobo: Number(outstandingKobo),
      percentageCollected: computePercentageCollected(Number(collectedKobo), Number(chargedKobo)),
    };
  }

  async collections(query: CollectionsReportQueryDto): Promise<CollectionsSummary> {
    const schoolId = this.tenantContext.schoolId;

    const hasTerm = query.termId !== undefined;
    const hasFrom = query.from !== undefined;
    const hasTo = query.to !== undefined;
    if (hasFrom !== hasTo) {
      throw new BadRequestException("Provide both from and to, or neither.");
    }
    const hasRange = hasFrom && hasTo;
    if (hasTerm === hasRange) {
      throw new BadRequestException("Provide exactly one of termId or a from/to date range.");
    }

    let from: string;
    let to: string;
    let termId: string | null = null;

    if (hasTerm) {
      const term = await this.prisma.term.findFirst({ where: forSchool(schoolId, { id: query.termId! }) });
      if (!term) {
        throw new NotFoundException("Term not found.");
      }
      termId = term.id;
      from = term.startsOn.toISOString().slice(0, 10);
      to = term.endsOn.toISOString().slice(0, 10);
    } else {
      from = query.from!;
      to = query.to!;
      if (from > to) {
        throw new BadRequestException("from must not be after to.");
      }
      const rangeDays = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
      if (rangeDays > MAX_COLLECTIONS_RANGE_DAYS) {
        throw new BadRequestException(`Date range cannot exceed ${MAX_COLLECTIONS_RANGE_DAYS} days.`);
      }
    }

    const rows = await this.prisma.$queryRaw<{ type: LedgerEntryType; reversed_type: LedgerEntryType | null; total_kobo: bigint }[]>`
      SELECT
        le.type AS type,
        reversed.type AS reversed_type,
        SUM(le.amount_kobo)::bigint AS total_kobo
      FROM ledger_entries le
      LEFT JOIN ledger_entries reversed ON reversed.id = le.reverses_entry_id
      WHERE le.school_id = ${schoolId}::uuid
        AND le.entry_date BETWEEN ${from}::date AND ${to}::date
        AND (
          le.type = 'PAYMENT'
          OR le.type = 'REFUND'
          OR (le.type = 'REVERSAL' AND reversed.type IN ('PAYMENT', 'REFUND'))
        )
      GROUP BY le.type, reversed.type
    `;

    const sumWhere = (predicate: (row: { type: LedgerEntryType; reversed_type: LedgerEntryType | null }) => boolean) =>
      rows.filter(predicate).reduce((sum, row) => sum + BigInt(row.total_kobo), 0n);

    const collectedKobo =
      sumWhere((r) => r.type === LedgerEntryType.PAYMENT) -
      sumWhere((r) => r.type === LedgerEntryType.REVERSAL && r.reversed_type === LedgerEntryType.PAYMENT);
    const refundKobo =
      sumWhere((r) => r.type === LedgerEntryType.REFUND) -
      sumWhere((r) => r.type === LedgerEntryType.REVERSAL && r.reversed_type === LedgerEntryType.REFUND);

    return {
      from,
      to,
      termId,
      collectedKobo: Number(collectedKobo),
      refundKobo: Number(refundKobo),
      netKobo: Number(collectedKobo - refundKobo),
    };
  }

  private async resolveTerm(schoolId: string, termId: string | undefined) {
    if (termId) {
      const term = await this.prisma.term.findFirst({ where: forSchool(schoolId, { id: termId }) });
      if (!term) {
        throw new NotFoundException("Term not found.");
      }
      return term;
    }
    const current = await this.prisma.term.findFirst({ where: forSchool(schoolId, { isCurrent: true }) });
    if (!current) {
      throw new NotFoundException("No current term is set for this school. Provide termId explicitly.");
    }
    return current;
  }

  // Single raw aggregate across EVERY student and EVERY term in the
  // school (no termId filter inside it — required so FIFO sees a
  // student's full ledger history, not just the requested term's rows),
  // then computeFifoTermBreakdown narrows each student down to the one
  // requested term. One query here, one for the school's term list —
  // both independent of how many students the school has.
  private async computePerStudentTermFigures(schoolId: string, termId: string): Promise<Map<string, StudentTermFigures>> {
    const terms = await this.prisma.term.findMany({ where: { schoolId }, orderBy: { startsOn: "asc" } });
    const termIdsOldestFirst = terms.map((term) => term.id);

    const rows = await this.prisma.$queryRaw<
      { student_id: string; effective_term_id: string | null; type: LedgerEntryType; reversed_type: LedgerEntryType | null; total_kobo: bigint }[]
    >`
      SELECT
        le.student_id AS student_id,
        COALESCE(le.term_id, reversed.term_id) AS effective_term_id,
        le.type AS type,
        reversed.type AS reversed_type,
        SUM(le.amount_kobo)::bigint AS total_kobo
      FROM ledger_entries le
      LEFT JOIN ledger_entries reversed ON reversed.id = le.reverses_entry_id
      WHERE le.school_id = ${schoolId}::uuid
      GROUP BY le.student_id, COALESCE(le.term_id, reversed.term_id), le.type, reversed.type
    `;

    const byStudent = new Map<string, LedgerAggregateRow[]>();
    for (const row of rows) {
      const list = byStudent.get(row.student_id) ?? [];
      list.push({
        effectiveTermId: row.effective_term_id,
        type: row.type,
        reversedType: row.reversed_type,
        totalKobo: BigInt(row.total_kobo),
      });
      byStudent.set(row.student_id, list);
    }

    const result = new Map<string, StudentTermFigures>();
    for (const [studentId, aggregateRows] of byStudent) {
      const fifo = computeFifoTermBreakdown(aggregateRows, termIdsOldestFirst);
      const termRow = fifo.perTerm.find((row) => row.termId === termId);
      if (!termRow) {
        continue;
      }
      const rawEffectiveCharge = termRow.chargedKobo - termRow.adjustedKobo;
      const chargedKobo = rawEffectiveCharge > 0n ? rawEffectiveCharge : 0n;
      result.set(studentId, {
        chargedKobo,
        outstandingKobo: termRow.outstandingKobo,
        collectedKobo: chargedKobo - termRow.outstandingKobo,
      });
    }
    return result;
  }
}
