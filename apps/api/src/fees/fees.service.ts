import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { TenantContext } from "../common/tenant/tenant-context";
import { forSchool } from "../common/tenant/for-school";
import { paginate, type Paginated } from "../common/pagination/paginate";
import { throwIfUniqueConstraint } from "../common/prisma/prisma-errors";
import type { FeeSchedule, FeesStudentListItem } from "@scholametric/shared";
import { CreateFeeScheduleDto } from "./dto/create-fee-schedule.dto";
import { UpdateFeeScheduleDto } from "./dto/update-fee-schedule.dto";
import { ListFeeSchedulesQueryDto } from "./dto/list-fee-schedules-query.dto";
import { ListFeesStudentsQueryDto } from "./dto/list-fees-students-query.dto";
import { FeeScheduleItemDto } from "./dto/fee-schedule-item.dto";

const scheduleInclude = {
  items: { orderBy: { position: "asc" } },
} satisfies Prisma.FeeScheduleInclude;

type ScheduleRow = Prisma.FeeScheduleGetPayload<{ include: typeof scheduleInclude }>;

@Injectable()
export class FeesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContext,
  ) {}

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
  // delete-and-recreate the whole set: Step 2's ledger CHARGE entries will
  // reference a fee_schedule_item by id, and an item a charge references
  // can never be deleted (enforced there, not here — this step has no
  // charges yet).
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

    const updated = await this.prisma.feeSchedule.findUniqueOrThrow({ where: { id }, include: scheduleInclude });
    return toSchedule(updated);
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
