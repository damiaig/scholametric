import { randomUUID } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import request from "supertest";
import { MAX_PAYMENT_KOBO, schoolToday } from "@scholametric/shared";
import { createTestApp } from "./utils/create-test-app";
import { loginAs } from "./utils/login";
import { deleteLedgerEntriesForStudents } from "./ledger-test-helpers";
import { PrismaService } from "../src/prisma/prisma.service";

const FAKE_ID = "00000000-0000-0000-0000-000000000000";

// v0.10 step 3a (SPEC_V0.10.md §2/§4/§5) — POST /fees/students/:id/payments.
// Never touches fee_schedules (a payment needs only a student), so this
// file needs no scratch class level (CLAUDE.md §7 item 9 only applies to
// fixtures that write a fee_schedule row) — a plain scratch student per
// test is enough, cleaned up via the ledger test helper.
describe("POST /fees/students/:id/payments (e2e) — SPEC_V0.10.md §2/§4/§5", () => {
  let app: INestApplication;
  let prisma: PrismaService;

  let sunriseAdminToken: string;
  let sunriseBursarToken: string;
  let sunriseTeacherToken: string;
  let hillcrestAdminToken: string;

  let sunriseId: string;
  let sunriseAdminUserId: string;
  let admissionCounter = 9100;
  const createdStudentIds: string[] = [];

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function createScratchStudent(overrides: Partial<{ status: "ACTIVE" | "WITHDRAWN"; deletedAt: Date | null }> = {}) {
    admissionCounter += 1;
    const student = await prisma.student.create({
      data: {
        schoolId: sunriseId,
        admissionNumber: `SUN/2026/${admissionCounter}`,
        firstName: "Scratch",
        lastName: "Payment",
        gender: "MALE",
        dateOfBirth: new Date(Date.UTC(2015, 0, 1)),
        guardianName: "Scratch Household",
        guardianPhone: "+2348012220000",
        residency: "DAY",
        status: overrides.status ?? "ACTIVE",
        deletedAt: overrides.deletedAt ?? null,
      },
    });
    createdStudentIds.push(student.id);
    return student;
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
    sunriseAdminUserId = (await prisma.user.findFirstOrThrow({ where: { schoolId: sunriseId, email: "admin@sunrise.test" } })).id;
  });

  afterAll(async () => {
    try {
      await deleteLedgerEntriesForStudents(prisma, createdStudentIds);
      await prisma.student.deleteMany({ where: { id: { in: createdStudentIds } } });

      // Per-file leak assertion — this file never creates a fee_schedule,
      // so nothing here should ever exist under the real JSS 3 level.
      const jss3 = await prisma.classLevel.findFirst({ where: { schoolId: sunriseId, name: "JSS 3" } });
      if (jss3) {
        const leaked = await prisma.feeSchedule.findMany({ where: { schoolId: sunriseId, classLevelId: jss3.id } });
        if (leaked.length > 0) {
          throw new Error(`payments.e2e-spec.ts leaked fee_schedule row(s) under the real JSS 3 class level: ${leaked.map((s) => s.id).join(", ")}`);
        }
      }
    } finally {
      await app.close();
    }
  });

  it("BURSAR records a CASH payment (no reference required) — 201, receiptNumber present", async () => {
    const student = await createScratchStudent();
    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${student.id}/payments`)
      .set(auth(sunriseBursarToken))
      .send({ amountKobo: 5_000_00, method: "CASH", idempotencyKey: randomUUID() });

    expect(response.status).toBe(201);
    expect(response.body.type).toBe("PAYMENT");
    expect(response.body.method).toBe("CASH");
    expect(response.body.reference).toBeNull();
    expect(typeof response.body.receiptNumber).toBe("number");
    expect(response.body.receiptNumber).toBeGreaterThan(0);
    expect(response.body.entryDate).toBe(schoolToday());
  });

  it("ADMIN records a BANK_TRANSFER payment with a reference — 201", async () => {
    const student = await createScratchStudent();
    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${student.id}/payments`)
      .set(auth(sunriseAdminToken))
      .send({ amountKobo: 2_000_00, method: "BANK_TRANSFER", reference: "GTB-REF-001", idempotencyKey: randomUUID() });

    expect(response.status).toBe(201);
    expect(response.body.reference).toBe("GTB-REF-001");
  });

  it("review item 1 — 400s BANK_TRANSFER and POS with no reference; 201s CASH and OTHER with no reference", async () => {
    const student = await createScratchStudent();

    for (const method of ["BANK_TRANSFER", "POS"]) {
      const response = await request(app.getHttpServer())
        .post(`/api/v1/fees/students/${student.id}/payments`)
        .set(auth(sunriseAdminToken))
        .send({ amountKobo: 1_00, method, idempotencyKey: randomUUID() });
      expect(response.status).toBe(400);
    }

    for (const method of ["CASH", "OTHER"]) {
      const response = await request(app.getHttpServer())
        .post(`/api/v1/fees/students/${student.id}/payments`)
        .set(auth(sunriseAdminToken))
        .send({ amountKobo: 1_00, method, idempotencyKey: randomUUID() });
      expect(response.status).toBe(201);
    }
  });

  it("400s a non-positive amount", async () => {
    const student = await createScratchStudent();
    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${student.id}/payments`)
      .set(auth(sunriseAdminToken))
      .send({ amountKobo: 0, method: "CASH", idempotencyKey: randomUUID() });
    expect(response.status).toBe(400);
  });

  it("400s an amount over MAX_PAYMENT_KOBO", async () => {
    const student = await createScratchStudent();
    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${student.id}/payments`)
      .set(auth(sunriseAdminToken))
      .send({ amountKobo: MAX_PAYMENT_KOBO + 1, method: "CASH", idempotencyKey: randomUUID() });
    expect(response.status).toBe(400);
  });

  it("400s an entryDate in the future (tomorrow, school time)", async () => {
    const student = await createScratchStudent();
    const tomorrow = schoolToday(new Date(Date.now() + 24 * 60 * 60 * 1000));
    expect(tomorrow > schoolToday()).toBe(true);
    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${student.id}/payments`)
      .set(auth(sunriseAdminToken))
      .send({ amountKobo: 1_00, method: "CASH", entryDate: tomorrow, idempotencyKey: randomUUID() });
    expect(response.status).toBe(400);
  });

  it("201s an explicit entryDate of exactly today", async () => {
    const student = await createScratchStudent();
    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${student.id}/payments`)
      .set(auth(sunriseAdminToken))
      .send({ amountKobo: 1_00, method: "CASH", entryDate: schoolToday(), idempotencyKey: randomUUID() });
    expect(response.status).toBe(201);
  });

  it("400s an entryDate given as a full ISO timestamp, not a date-only string", async () => {
    const student = await createScratchStudent();
    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${student.id}/payments`)
      .set(auth(sunriseAdminToken))
      .send({ amountKobo: 1_00, method: "CASH", entryDate: `${schoolToday()}T00:00:00.000Z`, idempotencyKey: randomUUID() });
    expect(response.status).toBe(400);
  });

  it("400s a missing idempotencyKey, and a non-UUID idempotencyKey", async () => {
    const student = await createScratchStudent();
    const missing = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${student.id}/payments`)
      .set(auth(sunriseAdminToken))
      .send({ amountKobo: 1_00, method: "CASH" });
    expect(missing.status).toBe(400);

    const notUuid = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${student.id}/payments`)
      .set(auth(sunriseAdminToken))
      .send({ amountKobo: 1_00, method: "CASH", idempotencyKey: "not-a-uuid" });
    expect(notUuid.status).toBe(400);
  });

  it("401s unauthenticated", async () => {
    const student = await createScratchStudent();
    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${student.id}/payments`)
      .send({ amountKobo: 1_00, method: "CASH", idempotencyKey: randomUUID() });
    expect(response.status).toBe(401);
  });

  it("403s a TEACHER — §5's table: Teacher never records payments", async () => {
    const student = await createScratchStudent();
    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${student.id}/payments`)
      .set(auth(sunriseTeacherToken))
      .send({ amountKobo: 1_00, method: "CASH", idempotencyKey: randomUUID() });
    expect(response.status).toBe(403);
  });

  it("404s cross-tenant: Hillcrest's admin cannot record a payment for a Sunrise student", async () => {
    const student = await createScratchStudent();
    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${student.id}/payments`)
      .set(auth(hillcrestAdminToken))
      .send({ amountKobo: 1_00, method: "CASH", idempotencyKey: randomUUID() });
    expect(response.status).toBe(404);
  });

  it("404s a nonexistent student id", async () => {
    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${FAKE_ID}/payments`)
      .set(auth(sunriseAdminToken))
      .send({ amountKobo: 1_00, method: "CASH", idempotencyKey: randomUUID() });
    expect(response.status).toBe(404);
  });

  // review item 7 — a payment is recordable against an inactive,
  // withdrawn, or soft-deleted student's existing balance (SPEC_V0.10.md
  // §5's "student leaving" rule); the lookup deliberately mirrors
  // getLedger's own (no deletedAt/status filter), not createAdjustment's
  // or generateChargesForOneStudent's ACTIVE-only check.
  describe("review item 7 — payments remain recordable for inactive/withdrawn/deleted students", () => {
    it("201s a payment for a WITHDRAWN student", async () => {
      const student = await createScratchStudent({ status: "WITHDRAWN" });
      const response = await request(app.getHttpServer())
        .post(`/api/v1/fees/students/${student.id}/payments`)
        .set(auth(sunriseAdminToken))
        .send({ amountKobo: 1_00, method: "CASH", idempotencyKey: randomUUID() });
      expect(response.status).toBe(201);
    });

    it("201s a payment for a soft-deleted (deletedAt set) student, mirroring getLedger's own lookup", async () => {
      const student = await createScratchStudent({ deletedAt: new Date() });
      const response = await request(app.getHttpServer())
        .post(`/api/v1/fees/students/${student.id}/payments`)
        .set(auth(sunriseAdminToken))
        .send({ amountKobo: 1_00, method: "CASH", idempotencyKey: randomUUID() });
      expect(response.status).toBe(201);
    });
  });

  // Q1 / review items 4-5 — the double-click guard.
  describe("idempotency — the double-click guard", () => {
    it("the SAME key with the SAME body, called twice sequentially: first 201, second 200 replay of the identical record, and writes no second audit_logs row", async () => {
      const student = await createScratchStudent();
      const key = randomUUID();
      const body = { amountKobo: 3_000_00, method: "CASH" as const, idempotencyKey: key };

      const first = await request(app.getHttpServer()).post(`/api/v1/fees/students/${student.id}/payments`).set(auth(sunriseAdminToken)).send(body);
      expect(first.status).toBe(201);

      const auditRowsAfterFirst = await prisma.auditLog.count({
        where: { schoolId: sunriseId, entityType: "ledgerEntry", action: "ledgerEntry.payment", entityId: first.body.id },
      });
      expect(auditRowsAfterFirst).toBe(1);

      const second = await request(app.getHttpServer()).post(`/api/v1/fees/students/${student.id}/payments`).set(auth(sunriseAdminToken)).send(body);
      expect(second.status).toBe(200);
      expect(second.body.id).toBe(first.body.id);
      expect(second.body.receiptNumber).toBe(first.body.receiptNumber);

      const auditRowsAfterReplay = await prisma.auditLog.count({
        where: { schoolId: sunriseId, entityType: "ledgerEntry", action: "ledgerEntry.payment", entityId: first.body.id },
      });
      expect(auditRowsAfterReplay).toBe(1);

      const paymentCount = await prisma.ledgerEntry.count({ where: { studentId: student.id, type: "PAYMENT" } });
      expect(paymentCount).toBe(1);
    });

    it("the SAME key with a DIFFERENT amount — second call 409s, nothing extra is created", async () => {
      const student = await createScratchStudent();
      const key = randomUUID();
      const first = await request(app.getHttpServer())
        .post(`/api/v1/fees/students/${student.id}/payments`)
        .set(auth(sunriseAdminToken))
        .send({ amountKobo: 1_000_00, method: "CASH", idempotencyKey: key });
      expect(first.status).toBe(201);

      const second = await request(app.getHttpServer())
        .post(`/api/v1/fees/students/${student.id}/payments`)
        .set(auth(sunriseAdminToken))
        .send({ amountKobo: 2_000_00, method: "CASH", idempotencyKey: key });
      expect(second.status).toBe(409);

      const paymentCount = await prisma.ledgerEntry.count({ where: { studentId: student.id, type: "PAYMENT" } });
      expect(paymentCount).toBe(1);
    });

    // review item 5(a)/5(b)/5(c) — mutation-checked manually during PROVE
    // (temporarily removing the in-lock pre-check alone, the unique index
    // alone, and both together — see the build report). This test exists
    // to be sensitive to EITHER protection being present.
    it("the SAME key and the SAME student, called truly concurrently: exactly one payment is created, the other replays", async () => {
      const student = await createScratchStudent();
      const key = randomUUID();
      const body = { amountKobo: 750_00, method: "CASH" as const, idempotencyKey: key };

      const [first, second] = await Promise.all([
        request(app.getHttpServer()).post(`/api/v1/fees/students/${student.id}/payments`).set(auth(sunriseAdminToken)).send(body),
        request(app.getHttpServer()).post(`/api/v1/fees/students/${student.id}/payments`).set(auth(sunriseAdminToken)).send(body),
      ]);

      const statuses = [first.status, second.status].sort();
      expect(statuses).toEqual([200, 201]);
      expect(first.body.id).toBe(second.body.id);

      const paymentCount = await prisma.ledgerEntry.count({ where: { studentId: student.id, type: "PAYMENT" } });
      expect(paymentCount).toBe(1);

      const auditRows = await prisma.auditLog.count({
        where: { schoolId: sunriseId, entityType: "ledgerEntry", action: "ledgerEntry.payment", entityId: first.body.id },
      });
      expect(auditRows).toBe(1);
    });

    // review item 5(d) — mutation-checked manually during PROVE (removing
    // the partial unique index must fail this one: without it, nothing
    // stops two different students' concurrent inserts under the same key).
    it("the SAME key on TWO DIFFERENT students, called concurrently: one succeeds, the loser gets the different-body 409", async () => {
      const studentA = await createScratchStudent();
      const studentB = await createScratchStudent();
      const key = randomUUID();

      const [resA, resB] = await Promise.all([
        request(app.getHttpServer())
          .post(`/api/v1/fees/students/${studentA.id}/payments`)
          .set(auth(sunriseAdminToken))
          .send({ amountKobo: 100_00, method: "CASH", idempotencyKey: key }),
        request(app.getHttpServer())
          .post(`/api/v1/fees/students/${studentB.id}/payments`)
          .set(auth(sunriseAdminToken))
          .send({ amountKobo: 100_00, method: "CASH", idempotencyKey: key }),
      ]);

      const statuses = [resA.status, resB.status].sort();
      expect(statuses).toEqual([201, 409]);

      const totalPayments = await prisma.ledgerEntry.count({ where: { studentId: { in: [studentA.id, studentB.id] }, type: "PAYMENT" } });
      expect(totalPayments).toBe(1);
    });
  });

  // SPEC_V0.10.md §8 — "parallel payments for one student produce unique,
  // gap-free receipt numbers and the correct balance."
  describe("concurrency — receipt numbering", () => {
    it("5 parallel payments for the SAME student (distinct idempotency keys) get 5 unique, gap-free receipt numbers", async () => {
      const student = await createScratchStudent();
      const responses = await Promise.all(
        Array.from({ length: 5 }, () =>
          request(app.getHttpServer())
            .post(`/api/v1/fees/students/${student.id}/payments`)
            .set(auth(sunriseAdminToken))
            .send({ amountKobo: 100_00, method: "CASH", idempotencyKey: randomUUID() }),
        ),
      );
      for (const response of responses) {
        expect(response.status).toBe(201);
      }

      const numbers = responses.map((r) => r.body.receiptNumber as number).sort((a, b) => a - b);
      expect(new Set(numbers).size).toBe(5);
      for (let i = 1; i < numbers.length; i++) {
        expect(numbers[i]).toBe(numbers[i - 1] + 1);
      }

      const totalKobo = await prisma.ledgerEntry.aggregate({ where: { studentId: student.id, type: "PAYMENT" }, _sum: { amountKobo: true } });
      expect(totalKobo._sum.amountKobo).toBe(500_00);
    });
  });

  // v0.10 step 3a review item 7 (mutation check 7) — the DB CHECK is the
  // backstop behind the DTO's own method/receiptNumber requirements;
  // these insert directly via Prisma, bypassing the DTO entirely, to
  // prove the constraint itself (not just the validator) rejects a
  // malformed PAYMENT row.
  describe("DB-level shape CHECK (ledger_entries_type_shape_chk) — bypasses the DTO entirely", () => {
    async function rawInsert(data: Record<string, unknown>) {
      return prisma.ledgerEntry.create({
        data: {
          schoolId: sunriseId,
          entryDate: new Date("2026-01-01T00:00:00Z"),
          recordedByUserId: sunriseAdminUserId,
          ...data,
        } as Parameters<typeof prisma.ledgerEntry.create>[0]["data"],
      });
    }

    it("rejects a PAYMENT with no method", async () => {
      const student = await createScratchStudent();
      await expect(
        rawInsert({ studentId: student.id, type: "PAYMENT", amountKobo: 1_00, receiptNumber: 50001 }),
      ).rejects.toThrow(/ledger_entries_type_shape_chk/);
    });

    it("rejects a PAYMENT with no receipt_number", async () => {
      const student = await createScratchStudent();
      await expect(
        rawInsert({ studentId: student.id, type: "PAYMENT", amountKobo: 1_00, method: "CASH" }),
      ).rejects.toThrow(/ledger_entries_type_shape_chk/);
    });
  });

  it("a user who has recorded a payment can still be deactivated via personnel (recordedByUserId FK outlives the user's active status)", async () => {
    const student = await createScratchStudent();
    const payment = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${student.id}/payments`)
      .set(auth(sunriseAdminToken))
      .send({ amountKobo: 1_00, method: "CASH", idempotencyKey: randomUUID() });
    expect(payment.status).toBe(201);

    const proprietorToken = await loginAs(app, "proprietor@sunrise.test", "sunrise");
    const deactivate = await request(app.getHttpServer())
      .patch(`/api/v1/personnel/${sunriseAdminUserId}`)
      .set(auth(proprietorToken))
      .send({ status: "DISABLED" });
    expect(deactivate.status).toBe(200);

    const entry = await prisma.ledgerEntry.findUnique({ where: { id: payment.body.id } });
    expect(entry).not.toBeNull();

    await prisma.user.update({ where: { id: sunriseAdminUserId }, data: { status: "ACTIVE" } });
  });
});
