import { INestApplication } from "@nestjs/common";
import request from "supertest";
import { createTestApp } from "./utils/create-test-app";
import { loginAs } from "./utils/login";
import { deleteLedgerEntriesForStudents } from "./ledger-test-helpers";
import { PrismaService } from "../src/prisma/prisma.service";

// v0.10 step 2 (SPEC_V0.10.md §4/§5/§8) — GET /fees/students/:id/ledger:
// balance, FIFO term breakdown, and the two raw-SQL DB objects (the
// idempotency partial index, the append-only trigger) this step adds
// outside schema.prisma's DSL.
describe("GET /fees/students/:id/ledger (e2e) — SPEC_V0.10.md §4/§5/§8", () => {
  let app: INestApplication;
  let prisma: PrismaService;

  let sunriseAdminToken: string;
  let sunriseTeacherToken: string;
  let sunriseBursarToken: string;
  let hillcrestAdminToken: string;

  let sunriseId: string;
  let sunriseSessionId: string;
  let firstTermId: string;
  let secondTermId: string;
  let jss3LevelId: string;
  let sunriseAdminUserId: string;
  let scratchStudentId: string;

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);

    sunriseAdminToken = await loginAs(app, "admin@sunrise.test", "sunrise");
    sunriseTeacherToken = await loginAs(app, "teacher@sunrise.test", "sunrise");
    sunriseBursarToken = await loginAs(app, "bursar@sunrise.test", "sunrise");
    hillcrestAdminToken = await loginAs(app, "admin@hillcrest.test", "hillcrest");

    const sunrise = await prisma.school.findUniqueOrThrow({ where: { slug: "sunrise" } });
    sunriseId = sunrise.id;
    const sunriseSession = await prisma.academicSession.findFirstOrThrow({ where: { schoolId: sunriseId, isCurrent: true } });
    sunriseSessionId = sunriseSession.id;
    firstTermId = (await prisma.term.findFirstOrThrow({ where: { sessionId: sunriseSession.id, name: "FIRST" } })).id;
    secondTermId = (await prisma.term.findFirstOrThrow({ where: { sessionId: sunriseSession.id, name: "SECOND" } })).id;
    jss3LevelId = (await prisma.classLevel.findFirstOrThrow({ where: { schoolId: sunriseId, name: "JSS 3" } })).id;
    sunriseAdminUserId = (await prisma.user.findFirstOrThrow({ where: { schoolId: sunriseId, email: "admin@sunrise.test" } })).id;

    const arm = await prisma.classArm.create({ data: { schoolId: sunriseId, classLevelId: jss3LevelId, name: "Ledger Scratch" } });
    const student = await prisma.student.create({
      data: {
        schoolId: sunriseId,
        admissionNumber: "SUN/2026/8401",
        firstName: "Scratch",
        lastName: "Ledger",
        gender: "FEMALE",
        dateOfBirth: new Date(Date.UTC(2015, 0, 1)),
        guardianName: "Scratch Household",
        guardianPhone: "+2348011115555",
        residency: "DAY",
      },
    });
    scratchStudentId = student.id;
    await prisma.studentEnrollment.create({
      data: { schoolId: sunriseId, studentId: student.id, classArmId: arm.id, sessionId: sunriseSession.id },
    });
  });

  afterAll(async () => {
    // review round 5 — cleanup and the leak assertion below now run
    // inside try, with app.close() in finally: a thrown leak error must
    // never also leave the Nest app/DB pool connection open behind it.
    try {
      await deleteLedgerEntriesForStudents(prisma, [scratchStudentId]);
      await prisma.studentEnrollment.deleteMany({ where: { studentId: scratchStudentId } });
      await prisma.student.delete({ where: { id: scratchStudentId } });
      await prisma.classArm.deleteMany({ where: { schoolId: sunriseId, classLevelId: jss3LevelId, name: "Ledger Scratch" } });

      // v0.10 step 2 review round 4 PROVE (2026-12-11) — per-file leak
      // assertion: every fixture above now keys its own schedules off a
      // scratch class level it creates and deletes itself, so by the time
      // every nested describe's own afterAll has run (which happens before
      // this outer one, per Jest's hook ordering), NOTHING in this file
      // should ever leave a fee_schedule under the real jss3LevelId. This
      // is the regression guard for that invariant — see also
      // test/global-teardown.ts for the whole-suite backstop.
      const leaked = await prisma.feeSchedule.findMany({ where: { schoolId: sunriseId, classLevelId: jss3LevelId } });
      if (leaked.length > 0) {
        throw new Error(
          `ledger-read.e2e-spec.ts leaked fee_schedule row(s) under the real JSS 3 class level: ${leaked.map((s) => `${s.id} (term ${s.termId}, residency ${s.residency})`).join(", ")}`,
        );
      }
    } finally {
      await app.close();
    }
  });

  interface SeedEntryInput {
    type: "CHARGE" | "ADJUSTMENT" | "PAYMENT" | "REFUND" | "REVERSAL";
    amountKobo: number;
    termId?: string;
    scheduleItemId?: string;
    reversesEntryId?: string;
    reason?: string;
    // v0.10 step 3a — PAYMENT/REFUND's own shape, now required by the
    // extended ledger_entries_type_shape_chk. receiptNumber/refundNumber
    // must be unique per school across every seedEntry/seedForSecondStudent
    // call in this whole file (one partial unique index covers all of it).
    method?: "CASH" | "BANK_TRANSFER" | "POS" | "OTHER";
    reference?: string;
    receiptNumber?: number;
    refundNumber?: number;
  }

  async function seedEntry(input: SeedEntryInput) {
    return prisma.ledgerEntry.create({
      data: {
        schoolId: sunriseId,
        studentId: scratchStudentId,
        // PROVE finding: Prisma's client rejects a bare "YYYY-MM-DD"
        // string for a @db.Date field — same fix as FeesService's two
        // write sites.
        entryDate: new Date("2026-01-01T00:00:00Z"),
        recordedByUserId: sunriseAdminUserId,
        ...input,
      },
    });
  }

  describe("access control", () => {
    it("401s unauthenticated", async () => {
      const response = await request(app.getHttpServer()).get(`/api/v1/fees/students/${scratchStudentId}/ledger`);
      expect(response.status).toBe(401);
    });

    it("403s a TEACHER", async () => {
      const response = await request(app.getHttpServer())
        .get(`/api/v1/fees/students/${scratchStudentId}/ledger`)
        .set(auth(sunriseTeacherToken));
      expect(response.status).toBe(403);
    });

    it("200s a BURSAR (read-only access, per §5's table)", async () => {
      const response = await request(app.getHttpServer())
        .get(`/api/v1/fees/students/${scratchStudentId}/ledger`)
        .set(auth(sunriseBursarToken));
      expect(response.status).toBe(200);
    });

    it("404s cross-tenant: Hillcrest's admin cannot read a Sunrise student's ledger", async () => {
      const response = await request(app.getHttpServer())
        .get(`/api/v1/fees/students/${scratchStudentId}/ledger`)
        .set(auth(hillcrestAdminToken));
      expect(response.status).toBe(404);
    });
  });

  describe("balance and FIFO breakdown — multi-term, with a refund and reversals", () => {
    let scratchLevelId: string;
    let scheduleId: string;
    let schedule2Id: string;

    beforeAll(async () => {
      // v0.10 step 2 review round 4 PROVE (2026-12-11) — this fixture used
      // to key its schedules off the REAL shared jss3LevelId with no
      // cleanup at all, leaking two BOARDING schedules under Sunrise's
      // real JSS 3 forever (every run). A dedicated scratch class level,
      // created and torn down by this describe alone, makes that
      // structurally impossible rather than relying on remembering to
      // delete it.
      const level = await prisma.classLevel.create({ data: { schoolId: sunriseId, name: "Ledger FIFO Scratch Level", rank: 900 } });
      scratchLevelId = level.id;

      // Scratch schedule items so CHARGE's required scheduleItemId (the
      // raw CHECK constraint) is satisfiable.
      const schedule = await prisma.feeSchedule.create({
        data: { schoolId: sunriseId, termId: firstTermId, classLevelId: scratchLevelId, residency: "BOARDING" },
      });
      scheduleId = schedule.id;
      const item1 = await prisma.feeScheduleItem.create({
        data: { schoolId: sunriseId, scheduleId: schedule.id, name: "T1 item", amountKobo: 8_000_00, position: 0 },
      });
      const schedule2 = await prisma.feeSchedule.create({
        data: { schoolId: sunriseId, termId: secondTermId, classLevelId: scratchLevelId, residency: "BOARDING" },
      });
      schedule2Id = schedule2.id;
      const item2 = await prisma.feeScheduleItem.create({
        data: { schoolId: sunriseId, scheduleId: schedule2.id, name: "T2 item", amountKobo: 9_000_00, position: 0 },
      });

      await seedEntry({ type: "CHARGE", amountKobo: 8_000_00, termId: firstTermId, scheduleItemId: item1.id });
      await seedEntry({ type: "CHARGE", amountKobo: 9_000_00, termId: secondTermId, scheduleItemId: item2.id });
      await seedEntry({ type: "ADJUSTMENT", amountKobo: 1_000_00, termId: firstTermId, reason: "Discount" });

      // 14,000 paid: fully clears T1's effective 7,000 (8,000 - 1,000),
      // leaves 7,000 against T2's 9,000.
      await seedEntry({ type: "PAYMENT", amountKobo: 14_000_00, method: "CASH", receiptNumber: 9001 });
      // A 500 refund, then reversed — net refund is 0.
      const refund = await seedEntry({ type: "REFUND", amountKobo: 500_00, method: "CASH", reference: "REF-1", refundNumber: 9001, reason: "Test refund" });
      await seedEntry({ type: "REVERSAL", amountKobo: 500_00, reversesEntryId: refund.id, reason: "Reversed for test" });
    });

    afterAll(async () => {
      // Delete order (RESTRICT FKs + the append-only ledger): ledger
      // entries first via the test-only bypass (unblocks the scheduleItem
      // FK, LedgerEntry.scheduleItem is onDelete: Restrict) — then items,
      // then schedules, then the scratch class level itself.
      await deleteLedgerEntriesForStudents(prisma, [scratchStudentId]);
      await prisma.feeScheduleItem.deleteMany({ where: { scheduleId: { in: [scheduleId, schedule2Id] } } });
      await prisma.feeSchedule.deleteMany({ where: { id: { in: [scheduleId, schedule2Id] } } });
      await prisma.classLevel.delete({ where: { id: scratchLevelId } });
    });

    it("computes the exact balance and per-term FIFO breakdown via the live DB aggregate", async () => {
      const response = await request(app.getHttpServer())
        .get(`/api/v1/fees/students/${scratchStudentId}/ledger`)
        .set(auth(sunriseAdminToken))
        .query({ page: 1, pageSize: 50 });

      expect(response.status).toBe(200);
      // balance = 8,000 + 9,000 - 1,000 - 14,000 + 500 - 500 = 2,000
      expect(response.body.balance.balanceKobo).toBe(2_000_00);
      expect(response.body.balance.creditKobo).toBe(0);

      const perTerm = response.body.balance.perTerm as { termId: string; chargedKobo: number; adjustedKobo: number; outstandingKobo: number }[];
      const t1 = perTerm.find((t) => t.termId === firstTermId)!;
      const t2 = perTerm.find((t) => t.termId === secondTermId)!;
      expect(t1).toMatchObject({ chargedKobo: 8_000_00, adjustedKobo: 1_000_00, outstandingKobo: 0 });
      expect(t2).toMatchObject({ chargedKobo: 9_000_00, adjustedKobo: 0, outstandingKobo: 2_000_00 });

      expect(response.body.entries.total).toBeGreaterThanOrEqual(6);
      expect(response.body.entries.items.length).toBeLessThanOrEqual(50);
    });

    it("paginates entries without changing the balance computation (which runs over the full, unpaginated set)", async () => {
      const response = await request(app.getHttpServer())
        .get(`/api/v1/fees/students/${scratchStudentId}/ledger`)
        .set(auth(sunriseAdminToken))
        .query({ page: 1, pageSize: 1 });
      expect(response.status).toBe(200);
      expect(response.body.entries.items).toHaveLength(1);
      expect(response.body.balance.balanceKobo).toBe(2_000_00);
    });
  });

  describe("money correctness — a school-wide aggregate above 2^31 kobo", () => {
    it("the live GET /ledger balance stays exact past a 32-bit integer total (kobo)", async () => {
      // v0.10 step 2 review round 4 PROVE (2026-12-11) — a dedicated
      // scratch class level, same reasoning as "balance and FIFO
      // breakdown" above, and the cleanup now lives in `finally` so it
      // runs even if an assertion below throws — the previous inline,
      // unguarded cleanup after these same assertions is exactly the
      // pattern that let a different fixture leak into a later test file.
      // review round 5 — creation moved INSIDE the try too: if the level
      // or schedule create itself had thrown while still outside, the
      // finally never ran at all and whatever one of them that DID
      // succeed would leak with zero cleanup. Each delete below is
      // guarded by its own variable being set, so a failure partway
      // through setup cleans up only what actually exists instead of
      // throwing a second, masking error on a row that was never created.
      let level: { id: string } | undefined;
      let schedule: { id: string } | undefined;
      try {
        level = await prisma.classLevel.create({ data: { schoolId: sunriseId, name: "Ledger Money Scratch Level", rank: 901 } });
        schedule = await prisma.feeSchedule.create({
          data: { schoolId: sunriseId, termId: firstTermId, classLevelId: level.id, residency: "DAY" },
        });

        // 25 charges at the per-item ceiling: comfortably past Int32's
        // 2,147,483,647 while every individual row stays within it.
        const items = await Promise.all(
          Array.from({ length: 25 }, (_, index) =>
            prisma.feeScheduleItem.create({
              data: { schoolId: sunriseId, scheduleId: schedule!.id, name: `Big ${index}`, amountKobo: 1_000_000_00, position: index },
            }),
          ),
        );
        await prisma.ledgerEntry.createMany({
          data: items.map((item) => ({
            schoolId: sunriseId,
            studentId: scratchStudentId,
            termId: firstTermId,
            type: "CHARGE" as const,
            amountKobo: 1_000_000_00,
            scheduleItemId: item.id,
            entryDate: new Date("2026-01-01"),
            recordedByUserId: sunriseAdminUserId,
          })),
        });

        const expectedTotal = 25 * 1_000_000_00;
        expect(expectedTotal).toBeGreaterThan(2 ** 31);

        const response = await request(app.getHttpServer())
          .get(`/api/v1/fees/students/${scratchStudentId}/ledger`)
          .set(auth(sunriseAdminToken));
        expect(response.status).toBe(200);
        // Includes the earlier describe block's seeded entries too — assert
        // the total is AT LEAST this big charge batch, past the int32 ceiling.
        expect(response.body.balance.balanceKobo).toBeGreaterThanOrEqual(expectedTotal);
      } finally {
        // Delete order: ledger entries first (unblocks the scheduleItem
        // FK), then items, then the schedule, then the scratch level.
        await deleteLedgerEntriesForStudents(prisma, [scratchStudentId]);
        if (schedule) {
          await prisma.feeScheduleItem.deleteMany({ where: { scheduleId: schedule.id } });
          await prisma.feeSchedule.delete({ where: { id: schedule.id } });
        }
        if (level) {
          await prisma.classLevel.delete({ where: { id: level.id } });
        }
      }
    });
  });

  describe("append-only — enforced at the database level, not just by there being no service method", () => {
    let entryId: string;

    beforeAll(async () => {
      const entry = await seedEntry({ type: "ADJUSTMENT", amountKobo: 1_00, termId: firstTermId, reason: "Append-only probe" });
      entryId = entry.id;
    });

    it("a direct UPDATE against ledger_entries is rejected by the trigger", async () => {
      await expect(prisma.ledgerEntry.update({ where: { id: entryId }, data: { amountKobo: 2_00 } })).rejects.toThrow();
    });

    it("a direct DELETE against ledger_entries is rejected by the trigger", async () => {
      await expect(prisma.ledgerEntry.delete({ where: { id: entryId } })).rejects.toThrow();
    });

    // review round 2 — TRUNCATE is NOT a sanctioned escape hatch (an
    // earlier draft left this open; see docs/DECISIONS.md's correction).
    // A row-level trigger alone never fires for TRUNCATE (no rows to
    // iterate), so this needs its own statement-level trigger — proven
    // here directly, not just by reading the migration.
    it("a direct TRUNCATE against ledger_entries is rejected by the statement-level trigger", async () => {
      await expect(prisma.$executeRawUnsafe(`TRUNCATE TABLE ledger_entries`)).rejects.toThrow();

      // The probe row is still there — TRUNCATE didn't partially succeed.
      const stillExists = await prisma.ledgerEntry.findUnique({ where: { id: entryId } });
      expect(stillExists).not.toBeNull();
    });
  });

  describe("schema invariants — a stray `migrate dev` must never silently drop these", () => {
    it("the charge-idempotency partial unique index exists", async () => {
      const rows = await prisma.$queryRaw<{ exists: boolean }[]>`
        SELECT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'ledger_entries_charge_idempotency_idx') AS exists
      `;
      expect(rows[0].exists).toBe(true);
    });

    it("the row-level append-only trigger (UPDATE/DELETE) exists", async () => {
      const rows = await prisma.$queryRaw<{ exists: boolean }[]>`
        SELECT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'ledger_entries_no_mutation_trg') AS exists
      `;
      expect(rows[0].exists).toBe(true);
    });

    it("the statement-level append-only trigger (TRUNCATE) exists", async () => {
      const rows = await prisma.$queryRaw<{ exists: boolean }[]>`
        SELECT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'ledger_entries_no_truncate_trg') AS exists
      `;
      expect(rows[0].exists).toBe(true);
    });

    it("the per-type shape CHECK constraint exists", async () => {
      const rows = await prisma.$queryRaw<{ exists: boolean }[]>`
        SELECT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ledger_entries_type_shape_chk') AS exists
      `;
      expect(rows[0].exists).toBe(true);
    });
  });

  // v0.10 step 2 review round 4 — the reversal BEFORE INSERT trigger and
  // the two round-3 CHECK clauses, exercised directly through
  // prisma.ledgerEntry.create() (not raw SQL) so these prove exactly what
  // the real write path would hit. Each row is seeded fresh per test
  // rather than shared, since the UNIQUE index on reverses_entry_id means
  // an entry can only ever be reversed once — sharing a seeded entry
  // across tests would make them order-dependent.
  describe("reversal validation trigger and extended CHECK — review round 4", () => {
    let secondStudentId: string;
    let roundFourScheduleItemId: string;
    let roundFourScheduleId: string;
    let roundFourLevelId: string;

    beforeAll(async () => {
      const arm = await prisma.classArm.findFirstOrThrow({
        where: { schoolId: sunriseId, classLevelId: jss3LevelId, name: "Ledger Scratch" },
      });
      const secondStudent = await prisma.student.create({
        data: {
          schoolId: sunriseId,
          admissionNumber: "SUN/2026/8402",
          firstName: "Scratch",
          lastName: "LedgerOther",
          gender: "MALE",
          dateOfBirth: new Date(Date.UTC(2015, 0, 1)),
          guardianName: "Scratch Household",
          guardianPhone: "+2348011115556",
          residency: "DAY",
        },
      });
      secondStudentId = secondStudent.id;
      await prisma.studentEnrollment.create({
        data: { schoolId: sunriseId, studentId: secondStudentId, classArmId: arm.id, sessionId: sunriseSessionId },
      });

      // v0.10 step 2 review round 4 PROVE (2026-12-11) — THIS schedule,
      // originally created directly under the real jss3LevelId with no
      // matching cleanup below, is exactly the row that leaked into
      // adjustments.e2e-spec.ts's beforeAll in CI (unique violation on
      // (school, term, class_level, residency)). A dedicated scratch
      // class level, created and deleted by this describe alone, fixes
      // it structurally rather than by remembering to add a delete call.
      const level = await prisma.classLevel.create({ data: { schoolId: sunriseId, name: "Ledger Round4 Scratch Level", rank: 902 } });
      roundFourLevelId = level.id;
      const schedule = await prisma.feeSchedule.create({
        data: { schoolId: sunriseId, termId: firstTermId, classLevelId: roundFourLevelId, residency: "DAY" },
      });
      roundFourScheduleId = schedule.id;
      const item = await prisma.feeScheduleItem.create({
        data: { schoolId: sunriseId, scheduleId: schedule.id, name: "Round 4 probe item", amountKobo: 7_00, position: 0 },
      });
      roundFourScheduleItemId = item.id;
    });

    afterAll(async () => {
      // Delete order: ledger entries first (unblocks the scheduleItem and
      // student FKs), then the student/enrollment, then the item, the
      // schedule, and finally the scratch class level itself.
      await deleteLedgerEntriesForStudents(prisma, [scratchStudentId, secondStudentId]);
      await prisma.studentEnrollment.deleteMany({ where: { studentId: secondStudentId } });
      await prisma.student.delete({ where: { id: secondStudentId } });
      await prisma.feeScheduleItem.deleteMany({ where: { scheduleId: roundFourScheduleId } });
      await prisma.feeSchedule.delete({ where: { id: roundFourScheduleId } });
      await prisma.classLevel.delete({ where: { id: roundFourLevelId } });
    });

    async function seedForSecondStudent(input: Omit<SeedEntryInput, "termId"> & { termId?: string }) {
      return prisma.ledgerEntry.create({
        data: {
          schoolId: sunriseId,
          studentId: secondStudentId,
          entryDate: new Date("2026-01-01T00:00:00Z"),
          recordedByUserId: sunriseAdminUserId,
          ...input,
        },
      });
    }

    async function captureRejection(fn: () => Promise<unknown>): Promise<Error> {
      try {
        await fn();
      } catch (error) {
        return error as Error;
      }
      throw new Error("Expected the write to be rejected, but it succeeded.");
    }

    describe("rejected by the DB", () => {
      it("a reversal of a REVERSAL", async () => {
        const payment = await seedEntry({ type: "PAYMENT", amountKobo: 50_00, method: "CASH", receiptNumber: 9002 });
        const firstReversal = await seedEntry({ type: "REVERSAL", amountKobo: 50_00, reversesEntryId: payment.id, reason: "first reversal" });

        const error = await captureRejection(() =>
          seedEntry({ type: "REVERSAL", amountKobo: 50_00, reversesEntryId: firstReversal.id, reason: "second reversal" }),
        );
        expect(error.message).toContain("only PAYMENT, REFUND, and ADJUSTMENT entries can be reversed, not REVERSAL");
      });

      it("a reversal of a CHARGE", async () => {
        const charge = await seedEntry({ type: "CHARGE", amountKobo: 7_00, termId: firstTermId, scheduleItemId: roundFourScheduleItemId });

        const error = await captureRejection(() =>
          seedEntry({ type: "REVERSAL", amountKobo: 7_00, reversesEntryId: charge.id, reason: "cannot reverse a charge" }),
        );
        expect(error.message).toContain("only PAYMENT, REFUND, and ADJUSTMENT entries can be reversed, not CHARGE");
      });

      it("a reversal pointing at another student's PAYMENT", async () => {
        const otherPayment = await seedForSecondStudent({ type: "PAYMENT", amountKobo: 30_00, method: "CASH", receiptNumber: 9003 });

        const error = await captureRejection(() =>
          seedEntry({ type: "REVERSAL", amountKobo: 30_00, reversesEntryId: otherPayment.id, reason: "wrong student" }),
        );
        expect(error.message).toContain("it belongs to a different school or student");
      });

      it("a reversal with a different amount_kobo than the reversed entry", async () => {
        const payment = await seedEntry({ type: "PAYMENT", amountKobo: 20_00, method: "CASH", receiptNumber: 9004 });

        const error = await captureRejection(() =>
          seedEntry({ type: "REVERSAL", amountKobo: 15_00, reversesEntryId: payment.id, reason: "wrong amount" }),
        );
        expect(error.message).toContain("amount_kobo must match the reversed entry exactly");
      });

      it("reverses_entry_id set on a non-REVERSAL row", async () => {
        const payment = await seedEntry({ type: "PAYMENT", amountKobo: 10_00, method: "CASH", receiptNumber: 9005 });

        const error = await captureRejection(() =>
          seedEntry({
            type: "ADJUSTMENT",
            amountKobo: 1_00,
            termId: firstTermId,
            reason: "ADJUSTMENT must never carry reverses_entry_id",
            reversesEntryId: payment.id,
          }),
        );
        expect(error.message).toContain("ledger_entries_type_shape_chk");
      });

      it("schedule_item_id set on a non-CHARGE row", async () => {
        const error = await captureRejection(() =>
          seedEntry({
            type: "ADJUSTMENT",
            amountKobo: 1_00,
            termId: firstTermId,
            reason: "ADJUSTMENT must never carry schedule_item_id",
            scheduleItemId: roundFourScheduleItemId,
          }),
        );
        expect(error.message).toContain("ledger_entries_type_shape_chk");
      });
    });

    describe("accepted by the DB — full-amount reversal, same student", () => {
      it("a reversal of a PAYMENT", async () => {
        const payment = await seedEntry({ type: "PAYMENT", amountKobo: 40_00, method: "CASH", receiptNumber: 9006 });
        const reversal = await seedEntry({ type: "REVERSAL", amountKobo: 40_00, reversesEntryId: payment.id, reason: "undo payment" });
        expect(reversal.id).toBeDefined();
      });

      it("a reversal of a REFUND", async () => {
        const refund = await seedEntry({ type: "REFUND", amountKobo: 12_00, method: "CASH", reference: "REF-2", refundNumber: 9002, reason: "Test refund" });
        const reversal = await seedEntry({ type: "REVERSAL", amountKobo: 12_00, reversesEntryId: refund.id, reason: "undo refund" });
        expect(reversal.id).toBeDefined();
      });

      it("a reversal of an ADJUSTMENT", async () => {
        const adjustment = await seedEntry({ type: "ADJUSTMENT", amountKobo: 3_00, termId: firstTermId, reason: "undo me" });
        const reversal = await seedEntry({ type: "REVERSAL", amountKobo: 3_00, reversesEntryId: adjustment.id, reason: "undo adjustment" });
        expect(reversal.id).toBeDefined();
      });
    });
  });
});
