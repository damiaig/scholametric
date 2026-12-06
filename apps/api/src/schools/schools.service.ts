import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import bcrypt from "bcrypt";
import type { School, User } from "@prisma/client";
import { UserRole } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { paginate, Paginated } from "../common/pagination/paginate";
import { throwIfUniqueConstraint } from "../common/prisma/prisma-errors";
import { runLockedTransaction } from "../common/prisma/locked-transaction";
import { BCRYPT_COST } from "../auth/auth.constants";
import type { AuthenticatedUser } from "../common/types/authenticated-user";
import { CreateSchoolDto } from "./dto/create-school.dto";
import { UpdateSchoolDto } from "./dto/update-school.dto";

const MIN_QUERY_LENGTH = 2;
const MAX_RESULTS = 10;

export interface SchoolSearchResult {
  id: string;
  name: string;
  slug: string;
}

@Injectable()
export class SchoolsService {
  constructor(private readonly prisma: PrismaService) {}

  async create(dto: CreateSchoolDto) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const school = await tx.school.create({
          data: { name: dto.name, slug: dto.slug, type: dto.type },
        });
        const passwordHash = await bcrypt.hash(dto.admin.password, BCRYPT_COST);
        const admin = await tx.user.create({
          data: {
            schoolId: school.id,
            email: dto.admin.email,
            passwordHash,
            firstName: dto.admin.firstName,
            lastName: dto.admin.lastName,
            role: UserRole.SCHOOL_ADMIN,
          },
        });
        return { ...school, admin: this.toAdminSummary(admin) };
      });
    } catch (error) {
      throwIfUniqueConstraint(error, "A school with this slug already exists.");
    }
  }

  async findAll(page: number, pageSize: number): Promise<Paginated<School>> {
    const [items, total] = await this.prisma.$transaction([
      this.prisma.school.findMany({
        orderBy: [{ name: "asc" }, { id: "asc" }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.school.count(),
    ]);
    return paginate(items, total, page, pageSize);
  }

  async findOne(id: string): Promise<School> {
    const school = await this.prisma.school.findUnique({ where: { id } });
    if (!school) {
      throw new NotFoundException("School not found.");
    }
    return school;
  }

  // SPEC_V0.2.md §2's RBAC resolution: SUPER_ADMIN may PATCH any school with
  // the full DTO. A school-level caller (PROPRIETOR/SCHOOL_ADMIN) may only
  // PATCH their OWN school (id must equal their JWT schoolId — a mismatch
  // 404s rather than 403, hiding whether the other school even exists, same
  // convention as every other cross-tenant lookup in this API) and may not
  // set `type`/`status` (400 — those stay SUPER_ADMIN-only fields).
  async update(id: string, dto: UpdateSchoolDto, caller: AuthenticatedUser): Promise<School> {
    if (caller.role !== UserRole.SUPER_ADMIN) {
      if (id !== caller.schoolId) {
        throw new NotFoundException("School not found.");
      }
      if (dto.type !== undefined || dto.status !== undefined) {
        throw new BadRequestException("Only name, address, phone, and email can be updated here.");
      }
    }

    await this.findOne(id);
    return this.prisma.school.update({ where: { id }, data: dto });
  }

  // v0.10 step 1 (SPEC_V0.10.md §4) — the caller's own school only, never
  // SUPER_ADMIN (enforced by @Roles on the controller, not re-checked here
  // — same division of labor as the rest of this class). Refuses (409) to
  // turn boarding off while any student is still BOARDING: silently
  // leaving those students' residency as-is would make the UI claim "this
  // school has no boarders" while boarder fee schedules/charges for them
  // still exist underneath.
  //
  // v0.10 step 1 review — check-then-write race: without a lock, this
  // check (count BOARDING students) and StudentsService.setResidency's own
  // check (read hasBoarding) can each read a stale "safe" state while the
  // other's write is in flight, landing on a BOARDING student at a school
  // with hasBoarding: false. Both methods lock the SAME row (this school)
  // with SELECT ... FOR UPDATE before checking, so they serialize against
  // each other regardless of which one runs first. Verified against a
  // concurrent Promise.all in fee-schedules.e2e-spec.ts.
  async setHasBoarding(id: string, hasBoarding: boolean, caller: AuthenticatedUser): Promise<School> {
    if (id !== caller.schoolId) {
      throw new NotFoundException("School not found.");
    }

    return runLockedTransaction(this.prisma, async (tx) => {
      // FOR NO KEY UPDATE, not FOR UPDATE — this row is referenced by many
      // FK children (students, fee_schedules, ...) whose own inserts/updates
      // take a FOR KEY SHARE lock on this parent row to enforce the FK.
      // FOR UPDATE would needlessly block those; FOR NO KEY UPDATE still
      // conflicts with itself (and with setResidency's own NO KEY UPDATE),
      // which is the only conflict this lock exists to serialize.
      await tx.$queryRaw`SELECT id FROM schools WHERE id = ${id}::uuid FOR NO KEY UPDATE`;

      if (!hasBoarding) {
        const boardingCount = await tx.student.count({
          where: { schoolId: id, residency: "BOARDING", deletedAt: null },
        });
        if (boardingCount > 0) {
          throw new ConflictException(
            `Cannot turn off boarding while ${boardingCount} student${boardingCount === 1 ? "" : "s"} ${boardingCount === 1 ? "is" : "are"} still marked boarding. Change their residency to day first.`,
          );
        }
      }

      return tx.school.update({ where: { id }, data: { hasBoarding } });
    });
  }

  private toAdminSummary(user: User) {
    return {
      id: user.id,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      role: user.role,
    };
  }

  async search(q: string | undefined): Promise<SchoolSearchResult[]> {
    const query = (q ?? "").trim();
    if (query.length < MIN_QUERY_LENGTH) {
      return [];
    }

    return this.prisma.school.findMany({
      where: {
        status: "ACTIVE",
        OR: [{ name: { contains: query, mode: "insensitive" } }, { slug: { contains: query, mode: "insensitive" } }],
      },
      select: { id: true, name: true, slug: true },
      orderBy: [{ name: "asc" }, { id: "asc" }],
      take: MAX_RESULTS,
    });
  }
}
