import { randomUUID } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import request from "supertest";
import { createTestApp } from "./utils/create-test-app";
import { loginAs } from "./utils/login";
import { deleteLedgerEntriesForStudents } from "./ledger-test-helpers";
import { PrismaService } from "../src/prisma/prisma.service";

const FAKE_ID = "00000000-0000-0000-0000-000000000000";

// v0.10 step 3a (SPEC_V0.10.md §4/§5) — POST /fees/entries/:id/reversal.
// 3a's whitelist is PAYMENT and ADJUSTMENT only; REFUND lands in Step 3b.
// Admin/Proprietor only, never Bursar (§5's table).
describe("POST /fees/entries/:id/reversal (e2e) — SPEC_V0.10.md §4/§5", () => {
  let app: INestApplication;
  let prisma: PrismaService;

  let sunriseAdminToken: string;
  let sunriseBursarToken: string;
  let sunriseTeacherToken: string;
  let hillcrestAdminToken: string;

  let sunriseId: string;
  let sunriseTermId: string;
  let sunriseAdminUserId: string;
  let admissionCounter = 9400;
  const createdStudentIds: string[] = [];

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function createScratchStudent() {
    admissionCounter += 1;
    const student = await prisma.student.create({
      data: {
        schoolId: sunriseId,
        admissionNumber: `SUN/2026/${admissionCounter}`,
        firstName: "Scratch",
        lastName: "Reversal",
        gender: "MALE",
        dateOfBirth: new Date(Date.UTC(2015, 0, 1)),
        guardianName: "Scratch Household",
        guardianPhone: "+2348013330000",
        residency: "DAY",
      },
    });
    createdStudentIds.push(student.id);
    return student;
  }

  async function createPaymentViaApi(studentId: string, amountKobo = 1_000_00) {
    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${studentId}/payments`)
      .set(auth(sunriseAdminToken))
      .send({ amountKobo, method: "CASH", idempotencyKey: randomUUID() });
    expect(response.status).toBe(201);
    return response.body as { id: string; amountKobo: number };
  }

  async function createAdjustmentDirectly(studentId: string, amountKobo = 500_00) {
    return prisma.ledgerEntry.create({
      data: {
        schoolId: sunriseId,
        studentId,
        termId: sunriseTermId,
        type: "ADJUSTMENT",
        amountKobo,
        reason: "Seeded for reversal test",
        entryDate: new Date("2026-01-01T00:00:00Z"),
        recordedByUserId: sunriseAdminUserId,
      },
    });
  }

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);

    sunriseAdminToken = await loginAs(app, "admin@sunrise.test", "sunrise");
    sunriseBursarToken = await loginAs(app, "bursar@sunrise.test", "sunrise");
    sunriseTeacherToken = await loginAs(app, "teacher@sunrise.test", "sunrise");
    hillcrestAdminToken = await loginAs(app, "admin@hillcrest.test", "hillcrest");

    const sunrise = await prisma.school.findUniqueOrThrow({ where: { slug: "sunrise" } });
    sunriseId = sunrise.id;
    const sunriseSession = await prisma.academicSession.findFirstOrThrow({ where: { schoolId: sunriseId, isCurrent: true } });
    sunriseTermId = (await prisma.term.findFirstOrThrow({ where: { sessionId: sunriseSession.id, name: "FIRST" } })).id;
    sunriseAdminUserId = (await prisma.user.findFirstOrThrow({ where: { schoolId: sunriseId, email: "admin@sunrise.test" } })).id;
  });

  afterAll(async () => {
    try {
      await deleteLedgerEntriesForStudents(prisma, createdStudentIds);
      await prisma.student.deleteMany({ where: { id: { in: createdStudentIds } } });

      const jss3 = await prisma.classLevel.findFirst({ where: { schoolId: sunriseId, name: "JSS 3" } });
      if (jss3) {
        const leaked = await prisma.feeSchedule.findMany({ where: { schoolId: sunriseId, classLevelId: jss3.id } });
        if (leaked.length > 0) {
          throw new Error(`reversals.e2e-spec.ts leaked fee_schedule row(s) under the real JSS 3 class level: ${leaked.map((s) => s.id).join(", ")}`);
        }
      }
    } finally {
      await app.close();
    }
  });

  it("ADMIN reverses a PAYMENT — 201, reversesEntryId points at it, amountKobo matches, balance is restored", async () => {
    const student = await createScratchStudent();
    const payment = await createPaymentViaApi(student.id, 1_500_00);

    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/entries/${payment.id}/reversal`)
      .set(auth(sunriseAdminToken))
      .send({ reason: "Recorded in error" });

    expect(response.status).toBe(201);
    expect(response.body.type).toBe("REVERSAL");
    expect(response.body.reversesEntryId).toBe(payment.id);
    expect(response.body.amountKobo).toBe(1_500_00);

    const ledger = await request(app.getHttpServer()).get(`/api/v1/fees/students/${student.id}/ledger`).set(auth(sunriseAdminToken));
    expect(ledger.body.balance.balanceKobo).toBe(0);

    const reversedEntry = ledger.body.entries.items.find((e: { id: string }) => e.id === payment.id);
    expect(reversedEntry.reversedByEntryId).toBe(response.body.id);
  });

  it("PROPRIETOR reverses an ADJUSTMENT — 201", async () => {
    const student = await createScratchStudent();
    const adjustment = await createAdjustmentDirectly(student.id);
    const proprietorToken = await loginAs(app, "proprietor@sunrise.test", "sunrise");

    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/entries/${adjustment.id}/reversal`)
      .set(auth(proprietorToken))
      .send({ reason: "Discount reversed" });

    expect(response.status).toBe(201);
    expect(response.body.reversesEntryId).toBe(adjustment.id);
  });

  it("409s a second reversal of the same entry; the balance stays at its post-first-reversal value", async () => {
    const student = await createScratchStudent();
    const payment = await createPaymentViaApi(student.id, 800_00);

    const first = await request(app.getHttpServer()).post(`/api/v1/fees/entries/${payment.id}/reversal`).set(auth(sunriseAdminToken)).send({ reason: "First" });
    expect(first.status).toBe(201);

    const second = await request(app.getHttpServer()).post(`/api/v1/fees/entries/${payment.id}/reversal`).set(auth(sunriseAdminToken)).send({ reason: "Second" });
    expect(second.status).toBe(409);

    const reversalCount = await prisma.ledgerEntry.count({ where: { reversesEntryId: payment.id } });
    expect(reversalCount).toBe(1);
  });

  it("400s reversing a REVERSAL row directly", async () => {
    const student = await createScratchStudent();
    const payment = await createPaymentViaApi(student.id);
    const reversal = await request(app.getHttpServer()).post(`/api/v1/fees/entries/${payment.id}/reversal`).set(auth(sunriseAdminToken)).send({ reason: "Undo" });
    expect(reversal.status).toBe(201);

    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/entries/${reversal.body.id}/reversal`)
      .set(auth(sunriseAdminToken))
      .send({ reason: "Undo the undo" });
    expect(response.status).toBe(400);
  });

  // Needs a real CHARGE row, which needs a schedule item — the one place
  // in this file that touches fee_schedules, scoped to its own scratch
  // class level with guaranteed cleanup (CLAUDE.md §7 item 9).
  describe("400s reversing a CHARGE", () => {
    let scratchLevelId: string;
    let scratchScheduleId: string;
    let chargeStudentId: string;

    beforeAll(async () => {
      const level = await prisma.classLevel.create({ data: { schoolId: sunriseId, name: "Reversals Scratch Level", rank: 905 } });
      scratchLevelId = level.id;
      const schedule = await prisma.feeSchedule.create({ data: { schoolId: sunriseId, termId: sunriseTermId, classLevelId: scratchLevelId, residency: "DAY" } });
      scratchScheduleId = schedule.id;
      const item = await prisma.feeScheduleItem.create({ data: { schoolId: sunriseId, scheduleId: scratchScheduleId, name: "Tuition", amountKobo: 1_000_00, position: 0 } });

      const student = await createScratchStudent();
      chargeStudentId = student.id;
      await prisma.ledgerEntry.create({
        data: {
          schoolId: sunriseId,
          studentId: chargeStudentId,
          termId: sunriseTermId,
          type: "CHARGE",
          amountKobo: 1_000_00,
          scheduleItemId: item.id,
          entryDate: new Date("2026-01-01T00:00:00Z"),
          recordedByUserId: sunriseAdminUserId,
        },
      });
    });

    afterAll(async () => {
      // The CHARGE row must go first — it's what references the item via
      // the schedule_item_id FK (onDelete: Restrict).
      await deleteLedgerEntriesForStudents(prisma, [chargeStudentId]);
      await prisma.feeScheduleItem.deleteMany({ where: { scheduleId: scratchScheduleId } });
      await prisma.feeSchedule.delete({ where: { id: scratchScheduleId } });
      await prisma.classLevel.delete({ where: { id: scratchLevelId } });
    });

    it("rejects before ever reaching the DB trigger", async () => {
      const charge = await prisma.ledgerEntry.findFirstOrThrow({ where: { studentId: chargeStudentId, type: "CHARGE" } });
      const response = await request(app.getHttpServer())
        .post(`/api/v1/fees/entries/${charge.id}/reversal`)
        .set(auth(sunriseAdminToken))
        .send({ reason: "Attempted" });
      expect(response.status).toBe(400);
    });
  });

  it("400s a missing or blank reason", async () => {
    const student = await createScratchStudent();
    const payment = await createPaymentViaApi(student.id);

    const missing = await request(app.getHttpServer()).post(`/api/v1/fees/entries/${payment.id}/reversal`).set(auth(sunriseAdminToken)).send({});
    expect(missing.status).toBe(400);

    const blank = await request(app.getHttpServer()).post(`/api/v1/fees/entries/${payment.id}/reversal`).set(auth(sunriseAdminToken)).send({ reason: "   " });
    expect(blank.status).toBe(400);
  });

  it("401s unauthenticated", async () => {
    const response = await request(app.getHttpServer()).post(`/api/v1/fees/entries/${FAKE_ID}/reversal`).send({ reason: "x" });
    expect(response.status).toBe(401);
  });

  it("403s a BURSAR and a TEACHER — §5's table: reversals are Admin/Proprietor only", async () => {
    const student = await createScratchStudent();
    const payment = await createPaymentViaApi(student.id);
    for (const token of [sunriseBursarToken, sunriseTeacherToken]) {
      const response = await request(app.getHttpServer()).post(`/api/v1/fees/entries/${payment.id}/reversal`).set(auth(token)).send({ reason: "x" });
      expect(response.status).toBe(403);
    }
  });

  it("404s a nonexistent entry id", async () => {
    const response = await request(app.getHttpServer()).post(`/api/v1/fees/entries/${FAKE_ID}/reversal`).set(auth(sunriseAdminToken)).send({ reason: "x" });
    expect(response.status).toBe(404);
  });

  it("404s cross-tenant: Hillcrest's admin cannot reverse a Sunrise entry", async () => {
    const student = await createScratchStudent();
    const payment = await createPaymentViaApi(student.id);
    const response = await request(app.getHttpServer()).post(`/api/v1/fees/entries/${payment.id}/reversal`).set(auth(hillcrestAdminToken)).send({ reason: "x" });
    expect(response.status).toBe(404);
  });

  // A TRUE double-click: two simultaneous reversal attempts on the SAME
  // entry. The per-student advisory lock plus the fresh re-read under it
  // is the intended serialization; Step 2's pre-existing unique index on
  // reverses_entry_id is a second, independent backstop — see the build
  // report for what mutation-testing each one actually showed.
  it("concurrency — two simultaneous reversal attempts on the same entry: exactly one succeeds", async () => {
    const student = await createScratchStudent();
    const payment = await createPaymentViaApi(student.id);

    const [first, second] = await Promise.all([
      request(app.getHttpServer()).post(`/api/v1/fees/entries/${payment.id}/reversal`).set(auth(sunriseAdminToken)).send({ reason: "First" }),
      request(app.getHttpServer()).post(`/api/v1/fees/entries/${payment.id}/reversal`).set(auth(sunriseAdminToken)).send({ reason: "Second" }),
    ]);

    const statuses = [first.status, second.status].sort();
    expect(statuses).toEqual([201, 409]);

    const reversalCount = await prisma.ledgerEntry.count({ where: { reversesEntryId: payment.id } });
    expect(reversalCount).toBe(1);
  });
});
