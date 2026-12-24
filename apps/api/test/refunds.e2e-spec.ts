import { randomUUID } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import request from "supertest";
import { MAX_REFUND_KOBO, schoolToday } from "@scholametric/shared";
import { createTestApp } from "./utils/create-test-app";
import { loginAs } from "./utils/login";
import { deleteLedgerEntriesForStudents } from "./ledger-test-helpers";
import { PrismaService } from "../src/prisma/prisma.service";
import { FeesService } from "../src/fees/fees.service";

const FAKE_ID = "00000000-0000-0000-0000-000000000000";

// v0.10 step 3b (SPEC_V0.10.md §2/§4/§5) — POST /fees/students/:id/refunds.
// Never touches fee_schedules (same as payments.e2e-spec.ts) — a refund
// needs only a student with existing credit, which a plain PAYMENT with
// no charges already provides in full (computeFifoTermBreakdown's
// creditKobo, with zero terms to distribute against, is the whole net
// payment pool). No scratch class level needed anywhere in this file.
describe("POST /fees/students/:id/refunds (e2e) — SPEC_V0.10.md §2/§4/§5", () => {
  let app: INestApplication;
  let prisma: PrismaService;

  let sunriseAdminToken: string;
  let sunriseBursarToken: string;
  let sunriseTeacherToken: string;
  let hillcrestAdminToken: string;

  let sunriseId: string;
  let sunriseAdminUserId: string;
  let admissionCounter = 9900;
  let syntheticRefundNumber = 980000;
  const createdStudentIds: string[] = [];

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function createScratchStudent() {
    admissionCounter += 1;
    const student = await prisma.student.create({
      data: {
        schoolId: sunriseId,
        admissionNumber: `SUN/2026/${admissionCounter}`,
        firstName: "Scratch",
        lastName: "Refund",
        gender: "FEMALE",
        dateOfBirth: new Date(Date.UTC(2015, 0, 1)),
        guardianName: "Scratch Household",
        guardianPhone: "+2348015550000",
        residency: "DAY",
      },
    });
    createdStudentIds.push(student.id);
    return student;
  }

  // Gives a student `amountKobo` of credit via a plain payment (no
  // charges needed) through the REAL API, so the credit check under test
  // is exercised through the same write path refunds actually race against.
  async function givePaymentCredit(studentId: string, amountKobo: number) {
    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${studentId}/payments`)
      .set(auth(sunriseAdminToken))
      .send({ amountKobo, method: "CASH", idempotencyKey: randomUUID() });
    expect(response.status).toBe(201);
    return response.body as { id: string };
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

      const jss3 = await prisma.classLevel.findFirst({ where: { schoolId: sunriseId, name: "JSS 3" } });
      if (jss3) {
        const leaked = await prisma.feeSchedule.findMany({ where: { schoolId: sunriseId, classLevelId: jss3.id } });
        if (leaked.length > 0) {
          throw new Error(`refunds.e2e-spec.ts leaked fee_schedule row(s) under the real JSS 3 class level: ${leaked.map((s) => s.id).join(", ")}`);
        }
      }
    } finally {
      await app.close();
    }
  });

  it("ADMIN records a refund within credit — 201, refundNumber present, reference/reason stored", async () => {
    const student = await createScratchStudent();
    await givePaymentCredit(student.id, 5_000_00);

    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${student.id}/refunds`)
      .set(auth(sunriseAdminToken))
      .send({ amountKobo: 2_000_00, method: "CASH", reference: "Voucher #1", reason: "Overpayment", idempotencyKey: randomUUID() });

    expect(response.status).toBe(201);
    expect(response.body.type).toBe("REFUND");
    expect(response.body.reference).toBe("Voucher #1");
    expect(response.body.reason).toBe("Overpayment");
    expect(typeof response.body.refundNumber).toBe("number");
    expect(response.body.refundNumber).toBeGreaterThan(0);
    expect(response.body.entryDate).toBe(schoolToday());
  });

  it("400s a missing or blank reference", async () => {
    const student = await createScratchStudent();
    await givePaymentCredit(student.id, 5_000_00);
    const missing = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${student.id}/refunds`)
      .set(auth(sunriseAdminToken))
      .send({ amountKobo: 1_00, method: "CASH", reason: "x", idempotencyKey: randomUUID() });
    expect(missing.status).toBe(400);

    const blank = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${student.id}/refunds`)
      .set(auth(sunriseAdminToken))
      .send({ amountKobo: 1_00, method: "CASH", reference: "   ", reason: "x", idempotencyKey: randomUUID() });
    expect(blank.status).toBe(400);
  });

  it("400s a missing or blank reason", async () => {
    const student = await createScratchStudent();
    await givePaymentCredit(student.id, 5_000_00);
    const missing = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${student.id}/refunds`)
      .set(auth(sunriseAdminToken))
      .send({ amountKobo: 1_00, method: "CASH", reference: "x", idempotencyKey: randomUUID() });
    expect(missing.status).toBe(400);

    const blank = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${student.id}/refunds`)
      .set(auth(sunriseAdminToken))
      .send({ amountKobo: 1_00, method: "CASH", reference: "x", reason: "   ", idempotencyKey: randomUUID() });
    expect(blank.status).toBe(400);
  });

  // Review 3b-fix item 5(b) — payments.e2e-spec.ts has the equivalent
  // reference-length case (see "CASH with a 201-character reference — 400");
  // refunds never got one, nor one for reason's own @MaxLength(500).
  it("400s a reference over 200 characters", async () => {
    const student = await createScratchStudent();
    await givePaymentCredit(student.id, 5_000_00);
    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${student.id}/refunds`)
      .set(auth(sunriseAdminToken))
      .send({ amountKobo: 1_00, method: "CASH", reference: "x".repeat(201), reason: "x", idempotencyKey: randomUUID() });
    expect(response.status).toBe(400);
  });

  it("400s a reason over 500 characters", async () => {
    const student = await createScratchStudent();
    await givePaymentCredit(student.id, 5_000_00);
    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${student.id}/refunds`)
      .set(auth(sunriseAdminToken))
      .send({ amountKobo: 1_00, method: "CASH", reference: "x", reason: "x".repeat(501), idempotencyKey: randomUUID() });
    expect(response.status).toBe(400);
  });

  it("400s an amount exceeding the account's credit, and 400s any refund on an account with no credit at all", async () => {
    const studentWithCredit = await createScratchStudent();
    await givePaymentCredit(studentWithCredit.id, 1_000_00);
    const overCredit = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${studentWithCredit.id}/refunds`)
      .set(auth(sunriseAdminToken))
      .send({ amountKobo: 1_000_01, method: "CASH", reference: "x", reason: "x", idempotencyKey: randomUUID() });
    expect(overCredit.status).toBe(400);

    const studentNoCredit = await createScratchStudent();
    const noCredit = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${studentNoCredit.id}/refunds`)
      .set(auth(sunriseAdminToken))
      .send({ amountKobo: 1_00, method: "CASH", reference: "x", reason: "x", idempotencyKey: randomUUID() });
    expect(noCredit.status).toBe(400);
  });

  it("400s an amount over MAX_REFUND_KOBO", async () => {
    const student = await createScratchStudent();
    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${student.id}/refunds`)
      .set(auth(sunriseAdminToken))
      .send({ amountKobo: MAX_REFUND_KOBO + 1, method: "CASH", reference: "x", reason: "x", idempotencyKey: randomUUID() });
    expect(response.status).toBe(400);
  });

  it("400s an entryDate in the future (tomorrow, school time)", async () => {
    const student = await createScratchStudent();
    await givePaymentCredit(student.id, 5_000_00);
    const tomorrow = schoolToday(new Date(Date.now() + 24 * 60 * 60 * 1000));
    expect(tomorrow > schoolToday()).toBe(true);
    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${student.id}/refunds`)
      .set(auth(sunriseAdminToken))
      .send({ amountKobo: 1_00, method: "CASH", reference: "x", reason: "x", entryDate: tomorrow, idempotencyKey: randomUUID() });
    expect(response.status).toBe(400);
  });

  it("201s an explicit entryDate of exactly today", async () => {
    const student = await createScratchStudent();
    await givePaymentCredit(student.id, 5_000_00);
    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${student.id}/refunds`)
      .set(auth(sunriseAdminToken))
      .send({ amountKobo: 1_00, method: "CASH", reference: "x", reason: "x", entryDate: schoolToday(), idempotencyKey: randomUUID() });
    expect(response.status).toBe(201);
  });

  it("400s an entryDate given as a full ISO timestamp, not a date-only string", async () => {
    const student = await createScratchStudent();
    await givePaymentCredit(student.id, 5_000_00);
    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${student.id}/refunds`)
      .set(auth(sunriseAdminToken))
      .send({ amountKobo: 1_00, method: "CASH", reference: "x", reason: "x", entryDate: `${schoolToday()}T00:00:00.000Z`, idempotencyKey: randomUUID() });
    expect(response.status).toBe(400);
  });

  it("400s a missing idempotencyKey, and a non-UUID idempotencyKey", async () => {
    const student = await createScratchStudent();
    await givePaymentCredit(student.id, 5_000_00);
    const missing = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${student.id}/refunds`)
      .set(auth(sunriseAdminToken))
      .send({ amountKobo: 1_00, method: "CASH", reference: "x", reason: "x" });
    expect(missing.status).toBe(400);

    const notUuid = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${student.id}/refunds`)
      .set(auth(sunriseAdminToken))
      .send({ amountKobo: 1_00, method: "CASH", reference: "x", reason: "x", idempotencyKey: "not-a-uuid" });
    expect(notUuid.status).toBe(400);
  });

  it("401s unauthenticated", async () => {
    const student = await createScratchStudent();
    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${student.id}/refunds`)
      .send({ amountKobo: 1_00, method: "CASH", reference: "x", reason: "x", idempotencyKey: randomUUID() });
    expect(response.status).toBe(401);
  });

  it("403s a BURSAR and a TEACHER — §5's table: refunds are Admin/Proprietor only, never Bursar", async () => {
    const student = await createScratchStudent();
    for (const token of [sunriseBursarToken, sunriseTeacherToken]) {
      const response = await request(app.getHttpServer())
        .post(`/api/v1/fees/students/${student.id}/refunds`)
        .set(auth(token))
        .send({ amountKobo: 1_00, method: "CASH", reference: "x", reason: "x", idempotencyKey: randomUUID() });
      expect(response.status).toBe(403);
    }
  });

  it("404s cross-tenant: Hillcrest's admin cannot refund a Sunrise student", async () => {
    const student = await createScratchStudent();
    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${student.id}/refunds`)
      .set(auth(hillcrestAdminToken))
      .send({ amountKobo: 1_00, method: "CASH", reference: "x", reason: "x", idempotencyKey: randomUUID() });
    expect(response.status).toBe(404);
  });

  it("404s a nonexistent student id", async () => {
    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${FAKE_ID}/refunds`)
      .set(auth(sunriseAdminToken))
      .send({ amountKobo: 1_00, method: "CASH", reference: "x", reason: "x", idempotencyKey: randomUUID() });
    expect(response.status).toBe(404);
  });

  describe("idempotency — the double-click guard", () => {
    it("the SAME key with the SAME body, called twice sequentially: both 201, the replay carries Idempotent-Replayed and writes no second audit_logs row", async () => {
      const student = await createScratchStudent();
      await givePaymentCredit(student.id, 5_000_00);
      const key = randomUUID();
      const body = { amountKobo: 1_000_00, method: "CASH" as const, reference: "x", reason: "x", idempotencyKey: key };

      const first = await request(app.getHttpServer()).post(`/api/v1/fees/students/${student.id}/refunds`).set(auth(sunriseAdminToken)).send(body);
      expect(first.status).toBe(201);
      expect(first.headers["idempotent-replayed"]).toBeUndefined();

      const auditRowsAfterFirst = await prisma.auditLog.count({
        where: { schoolId: sunriseId, entityType: "ledgerEntry", action: "ledgerEntry.refund", entityId: first.body.id },
      });
      expect(auditRowsAfterFirst).toBe(1);

      const second = await request(app.getHttpServer()).post(`/api/v1/fees/students/${student.id}/refunds`).set(auth(sunriseAdminToken)).send(body);
      expect(second.status).toBe(201);
      expect(second.headers["idempotent-replayed"]).toBe("true");
      expect(second.body.id).toBe(first.body.id);
      expect(second.body.refundNumber).toBe(first.body.refundNumber);

      const auditRowsAfterReplay = await prisma.auditLog.count({
        where: { schoolId: sunriseId, entityType: "ledgerEntry", action: "ledgerEntry.refund", entityId: first.body.id },
      });
      expect(auditRowsAfterReplay).toBe(1);
    });

    it("the SAME key with a DIFFERENT amount — second call 409s, nothing extra is created", async () => {
      const student = await createScratchStudent();
      await givePaymentCredit(student.id, 5_000_00);
      const key = randomUUID();
      const first = await request(app.getHttpServer())
        .post(`/api/v1/fees/students/${student.id}/refunds`)
        .set(auth(sunriseAdminToken))
        .send({ amountKobo: 1_000_00, method: "CASH", reference: "x", reason: "x", idempotencyKey: key });
      expect(first.status).toBe(201);

      const second = await request(app.getHttpServer())
        .post(`/api/v1/fees/students/${student.id}/refunds`)
        .set(auth(sunriseAdminToken))
        .send({ amountKobo: 2_000_00, method: "CASH", reference: "x", reason: "x", idempotencyKey: key });
      expect(second.status).toBe(409);

      const refundCount = await prisma.ledgerEntry.count({ where: { studentId: student.id, type: "REFUND" } });
      expect(refundCount).toBe(1);
    });

    // review round 2 (same finding as adjustments.e2e-spec.ts's own
    // identically-shaped test) — the REAL load-bearing case for the
    // in-lock pre-check's early return: the credit check runs AFTER the
    // pre-check (never re-checked on a replay) but is computed from an
    // aggregate that, on a SECOND call, already includes the FIRST
    // refund. If the first refund consumed the entire remaining credit,
    // a replay without the pre-check's early return would see
    // creditKobo = 0 and 400 instead of replaying — entirely
    // deterministic, no concurrency needed. Mutation-checked: disabling
    // the early return failed this test 3/3 (a 400, not a 201);
    // restored (byte-identical via `diff`), 4/4 passed. docs/
    // DECISIONS.md has the full writeup.
    it("the SAME key replays even when the first refund consumed the ENTIRE remaining credit: 201 + Idempotent-Replayed, never a 400 from the credit check", async () => {
      const student = await createScratchStudent();
      const creditKobo = 3_000_00;
      await givePaymentCredit(student.id, creditKobo);
      const key = randomUUID();
      const body = { amountKobo: creditKobo, method: "CASH" as const, reference: "x", reason: "Consumes all credit", idempotencyKey: key };

      const first = await request(app.getHttpServer()).post(`/api/v1/fees/students/${student.id}/refunds`).set(auth(sunriseAdminToken)).send(body);
      expect(first.status).toBe(201);

      const second = await request(app.getHttpServer()).post(`/api/v1/fees/students/${student.id}/refunds`).set(auth(sunriseAdminToken)).send(body);
      expect(second.status).toBe(201);
      expect(second.headers["idempotent-replayed"]).toBe("true");
      expect(second.body.id).toBe(first.body.id);

      const refundCount = await prisma.ledgerEntry.count({ where: { studentId: student.id, type: "REFUND" } });
      expect(refundCount).toBe(1);
    });

    // review item 3 — refund vs refund, SAME key, SAME student, concurrent.
    it("the SAME key and the SAME student, called truly concurrently: exactly one refund is created, the other replays", async () => {
      const student = await createScratchStudent();
      await givePaymentCredit(student.id, 5_000_00);
      const key = randomUUID();
      const body = { amountKobo: 750_00, method: "CASH" as const, reference: "x", reason: "x", idempotencyKey: key };

      const [first, second] = await Promise.all([
        request(app.getHttpServer()).post(`/api/v1/fees/students/${student.id}/refunds`).set(auth(sunriseAdminToken)).send(body),
        request(app.getHttpServer()).post(`/api/v1/fees/students/${student.id}/refunds`).set(auth(sunriseAdminToken)).send(body),
      ]);

      expect([first.status, second.status]).toEqual([201, 201]);
      expect(first.body.id).toBe(second.body.id);
      const replayedFlags = [first.headers["idempotent-replayed"], second.headers["idempotent-replayed"]];
      expect(replayedFlags.filter((flag) => flag === "true")).toHaveLength(1);

      const refundCount = await prisma.ledgerEntry.count({ where: { studentId: student.id, type: "REFUND" } });
      expect(refundCount).toBe(1);
    });

    // review item 3 — refund vs refund, SAME key, two DIFFERENT students.
    // 3a's own mutation check found this scenario genuinely racy (not
    // deterministically failing) without the partial unique index — not
    // re-run here (identical code shape, already proven); this is the
    // ordinary correctness test.
    it("the SAME key on TWO DIFFERENT students, called concurrently: one succeeds, the loser gets the different-body 409", async () => {
      const studentA = await createScratchStudent();
      const studentB = await createScratchStudent();
      await givePaymentCredit(studentA.id, 5_000_00);
      await givePaymentCredit(studentB.id, 5_000_00);
      const key = randomUUID();

      const [resA, resB] = await Promise.all([
        request(app.getHttpServer())
          .post(`/api/v1/fees/students/${studentA.id}/refunds`)
          .set(auth(sunriseAdminToken))
          .send({ amountKobo: 100_00, method: "CASH", reference: "x", reason: "x", idempotencyKey: key }),
        request(app.getHttpServer())
          .post(`/api/v1/fees/students/${studentB.id}/refunds`)
          .set(auth(sunriseAdminToken))
          .send({ amountKobo: 100_00, method: "CASH", reference: "x", reason: "x", idempotencyKey: key }),
      ]);

      const statuses = [resA.status, resB.status].sort();
      expect(statuses).toEqual([201, 409]);

      const totalRefunds = await prisma.ledgerEntry.count({ where: { studentId: { in: [studentA.id, studentB.id] }, type: "REFUND" } });
      expect(totalRefunds).toBe(1);
    });

    // review item 3 — cross-type key reuse: the idempotency_key column/
    // index is shared per-school across PAYMENT and REFUND. A key minted
    // for one must never be silently treated as a replay of the other.
    describe("cross-type key reuse", () => {
      it("a payment's idempotency key sent to the refund endpoint is 409, with no new refund row", async () => {
        const student = await createScratchStudent();
        const key = randomUUID();
        const payment = await request(app.getHttpServer())
          .post(`/api/v1/fees/students/${student.id}/payments`)
          .set(auth(sunriseAdminToken))
          .send({ amountKobo: 1_000_00, method: "CASH", idempotencyKey: key });
        expect(payment.status).toBe(201);

        const refund = await request(app.getHttpServer())
          .post(`/api/v1/fees/students/${student.id}/refunds`)
          .set(auth(sunriseAdminToken))
          .send({ amountKobo: 1_000_00, method: "CASH", reference: "x", reason: "x", idempotencyKey: key });
        expect(refund.status).toBe(409);

        const refundCount = await prisma.ledgerEntry.count({ where: { studentId: student.id, type: "REFUND" } });
        expect(refundCount).toBe(0);
      });

      it("a refund's idempotency key sent to the payment endpoint is 409, with no new payment row", async () => {
        const student = await createScratchStudent();
        await givePaymentCredit(student.id, 5_000_00);
        const key = randomUUID();
        const refund = await request(app.getHttpServer())
          .post(`/api/v1/fees/students/${student.id}/refunds`)
          .set(auth(sunriseAdminToken))
          .send({ amountKobo: 500_00, method: "CASH", reference: "x", reason: "x", idempotencyKey: key });
        expect(refund.status).toBe(201);

        const paymentCountBefore = await prisma.ledgerEntry.count({ where: { studentId: student.id, type: "PAYMENT" } });

        const payment = await request(app.getHttpServer())
          .post(`/api/v1/fees/students/${student.id}/payments`)
          .set(auth(sunriseAdminToken))
          .send({ amountKobo: 500_00, method: "CASH", idempotencyKey: key });
        expect(payment.status).toBe(409);

        const paymentCountAfter = await prisma.ledgerEntry.count({ where: { studentId: student.id, type: "PAYMENT" } });
        expect(paymentCountAfter).toBe(paymentCountBefore);
      });
    });

    // review item 3 — two refunds, DIFFERENT keys, same student, each
    // individually <= credit but their SUM exceeds it: exactly one must
    // succeed. Per 3a's own finding (BACKLOG.md, 2026-12-14), no DB
    // constraint backs this at all (there is no unique/check constraint
    // that could ever reject "amount too large for current credit" —
    // that is pure application logic) — the per-student advisory lock,
    // taken before the credit check runs, is the ONLY guarantee.
    // Mutation-checked separately (see the build report) by computing
    // credit before acquiring the student lock: the test fails.
    it("two refunds, DIFFERENT keys, same student, each within credit but the sum exceeding it: exactly one succeeds", async () => {
      const student = await createScratchStudent();
      await givePaymentCredit(student.id, 1_000_00);

      const [first, second] = await Promise.all([
        request(app.getHttpServer())
          .post(`/api/v1/fees/students/${student.id}/refunds`)
          .set(auth(sunriseAdminToken))
          .send({ amountKobo: 700_00, method: "CASH", reference: "x", reason: "x", idempotencyKey: randomUUID() }),
        request(app.getHttpServer())
          .post(`/api/v1/fees/students/${student.id}/refunds`)
          .set(auth(sunriseAdminToken))
          .send({ amountKobo: 700_00, method: "CASH", reference: "x", reason: "x", idempotencyKey: randomUUID() }),
      ]);

      const statuses = [first.status, second.status].sort();
      expect(statuses).toEqual([201, 400]);

      const totalRefunded = await prisma.ledgerEntry.aggregate({ where: { studentId: student.id, type: "REFUND" }, _sum: { amountKobo: true } });
      expect(totalRefunded._sum.amountKobo).toBe(700_00);
    });

    // Review 3b-fix item 1(a) — the test above proves the student lock
    // matters, but only probabilistically (it depends on both requests'
    // credit checks landing within the same narrow, unforced window). This
    // one forces that window open deterministically, reusing the EXISTING
    // testHookAfterIdempotencyPrecheck seam (no new hook needed, unlike
    // item 1(b) below): whichever request's transaction reaches the hook
    // FIRST waits (up to 1s) for a second arrival; whichever reaches it
    // SECOND signals the first to stop waiting immediately.
    //
    // With the student lock intact, the second request's transaction
    // cannot even REACH the hook until the first one's transaction has
    // fully committed (Postgres's pg_advisory_xact_lock blocks entry, not
    // just this hook) — so the first call's wait always exhausts its full
    // 1s timeout, the first refund commits alone, and only THEN does the
    // second reach the hook, now reading reduced credit, correctly 400ing.
    // With the lock removed, nothing stops the second request from
    // reaching the hook almost immediately — its signal resolves the
    // first's wait well under 1s, and both proceed to read the SAME
    // pre-commit credit and both succeed. The two outcomes are
    // distinguished by whether the first call's wait exhausts ~1s or
    // returns almost immediately, not by any OS/connection-pool timing
    // luck — mutation-checked at 10/10 runs (see the build report).
    it("[deterministic] two refunds, DIFFERENT keys, same student, each within credit but the sum exceeding it: the student lock serializes them so exactly one succeeds", async () => {
      const originalHook = FeesService.testHookAfterIdempotencyPrecheck;
      try {
        const student = await createScratchStudent();
        await givePaymentCredit(student.id, 1_000_00);

        let arrivals = 0;
        let releaseFirstWait: (() => void) | undefined;
        const secondArrived = new Promise<void>((resolve) => {
          releaseFirstWait = resolve;
        });

        FeesService.testHookAfterIdempotencyPrecheck = async () => {
          arrivals += 1;
          if (arrivals === 1) {
            await Promise.race([secondArrived, new Promise<void>((resolve) => setTimeout(resolve, 1000))]);
          } else {
            releaseFirstWait?.();
          }
        };

        const [first, second] = await Promise.all([
          request(app.getHttpServer())
            .post(`/api/v1/fees/students/${student.id}/refunds`)
            .set(auth(sunriseAdminToken))
            .send({ amountKobo: 700_00, method: "CASH", reference: "x", reason: "x", idempotencyKey: randomUUID() }),
          request(app.getHttpServer())
            .post(`/api/v1/fees/students/${student.id}/refunds`)
            .set(auth(sunriseAdminToken))
            .send({ amountKobo: 700_00, method: "CASH", reference: "x", reason: "x", idempotencyKey: randomUUID() }),
        ]);

        const statuses = [first.status, second.status].sort();
        expect(statuses).toEqual([201, 400]);

        const totalRefunded = await prisma.ledgerEntry.aggregate({ where: { studentId: student.id, type: "REFUND" }, _sum: { amountKobo: true } });
        expect(totalRefunded._sum.amountKobo).toBe(700_00);
      } finally {
        FeesService.testHookAfterIdempotencyPrecheck = originalHook;
      }
    });

    describe("deterministic P2002 recovery (test seam, not a race)", () => {
      let originalHook: typeof FeesService.testHookAfterIdempotencyPrecheck;

      beforeEach(() => {
        originalHook = FeesService.testHookAfterIdempotencyPrecheck;
      });

      afterEach(() => {
        FeesService.testHookAfterIdempotencyPrecheck = originalHook;
      });

      async function getLastRefundNumber(): Promise<number> {
        const rows = await prisma.$queryRaw<{ last_refund_number: number }[]>`SELECT last_refund_number FROM receipt_counters WHERE school_id = ${sunriseId}::uuid`;
        return rows[0]?.last_refund_number ?? 0;
      }

      it("matching body: replays 201 (with Idempotent-Replayed) carrying the winning row, and consumes no extra refund number", async () => {
        const student = await createScratchStudent();
        await givePaymentCredit(student.id, 5_000_00);
        const key = randomUUID();
        const body = { amountKobo: 321_00, method: "CASH" as const, reference: "x", reason: "x", entryDate: schoolToday() };

        const before = await getLastRefundNumber();
        let winningRefundNumber!: number;
        FeesService.testHookAfterIdempotencyPrecheck = async () => {
          syntheticRefundNumber += 1;
          winningRefundNumber = syntheticRefundNumber;
          await prisma.ledgerEntry.create({
            data: {
              schoolId: sunriseId,
              studentId: student.id,
              type: "REFUND",
              amountKobo: body.amountKobo,
              method: body.method,
              reference: body.reference,
              reason: body.reason,
              refundNumber: winningRefundNumber,
              entryDate: new Date(`${body.entryDate}T00:00:00Z`),
              recordedByUserId: sunriseAdminUserId,
              idempotencyKey: key,
            },
          });
        };

        const response = await request(app.getHttpServer())
          .post(`/api/v1/fees/students/${student.id}/refunds`)
          .set(auth(sunriseAdminToken))
          .send({ ...body, idempotencyKey: key });

        expect(response.status).toBe(201);
        expect(response.headers["idempotent-replayed"]).toBe("true");
        expect(response.body.refundNumber).toBe(winningRefundNumber);

        const after = await getLastRefundNumber();
        expect(after).toBe(before);
      });

      // review item 4 — resolveRefundReplay must compare `reason` too,
      // not just method/reference/amount/student/entryDate.
      it("same key, SAME everything except reason: 409, not a false replay", async () => {
        const student = await createScratchStudent();
        await givePaymentCredit(student.id, 5_000_00);
        const key = randomUUID();
        const body = { amountKobo: 321_00, method: "CASH" as const, reference: "x", entryDate: schoolToday() };

        FeesService.testHookAfterIdempotencyPrecheck = async () => {
          syntheticRefundNumber += 1;
          await prisma.ledgerEntry.create({
            data: {
              schoolId: sunriseId,
              studentId: student.id,
              type: "REFUND",
              amountKobo: body.amountKobo,
              method: body.method,
              reference: body.reference,
              reason: "Original reason",
              refundNumber: syntheticRefundNumber,
              entryDate: new Date(`${body.entryDate}T00:00:00Z`),
              recordedByUserId: sunriseAdminUserId,
              idempotencyKey: key,
            },
          });
        };

        const response = await request(app.getHttpServer())
          .post(`/api/v1/fees/students/${student.id}/refunds`)
          .set(auth(sunriseAdminToken))
          .send({ ...body, reason: "Different reason", idempotencyKey: key });

        expect(response.status).toBe(409);
      });
    });
  });

  describe("concurrency — refund-number numbering", () => {
    it("5 parallel refunds for the SAME student (distinct idempotency keys, each within credit) get 5 unique, gap-free refund numbers", async () => {
      const student = await createScratchStudent();
      await givePaymentCredit(student.id, 50_000_00);
      const responses = await Promise.all(
        Array.from({ length: 5 }, () =>
          request(app.getHttpServer())
            .post(`/api/v1/fees/students/${student.id}/refunds`)
            .set(auth(sunriseAdminToken))
            .send({ amountKobo: 100_00, method: "CASH", reference: "x", reason: "x", idempotencyKey: randomUUID() }),
        ),
      );
      for (const response of responses) {
        expect(response.status).toBe(201);
      }

      const numbers = responses.map((r) => r.body.refundNumber as number).sort((a, b) => a - b);
      expect(new Set(numbers).size).toBe(5);
      for (let i = 1; i < numbers.length; i++) {
        expect(numbers[i]).toBe(numbers[i - 1] + 1);
      }
    });

    it("5 parallel refunds across 5 DIFFERENT students (same school) get 5 unique, gap-free refund numbers", async () => {
      const students = await Promise.all(Array.from({ length: 5 }, () => createScratchStudent()));
      for (const student of students) {
        await givePaymentCredit(student.id, 1_000_00);
      }
      const responses = await Promise.all(
        students.map((student) =>
          request(app.getHttpServer())
            .post(`/api/v1/fees/students/${student.id}/refunds`)
            .set(auth(sunriseAdminToken))
            .send({ amountKobo: 100_00, method: "CASH", reference: "x", reason: "x", idempotencyKey: randomUUID() }),
        ),
      );
      for (const response of responses) {
        expect(response.status).toBe(201);
      }

      const numbers = responses.map((r) => r.body.refundNumber as number).sort((a, b) => a - b);
      expect(new Set(numbers).size).toBe(5);
      for (let i = 1; i < numbers.length; i++) {
        expect(numbers[i]).toBe(numbers[i - 1] + 1);
      }
    });
  });

  // review item 3(a) — the idempotency guard's actual backstop, proven
  // directly and deterministically, same style as payments.e2e-spec.ts's
  // own equivalent section.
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

    it("rejects a REFUND with no method", async () => {
      const student = await createScratchStudent();
      await expect(
        rawInsert({ studentId: student.id, type: "REFUND", amountKobo: 1_00, reference: "x", reason: "x", refundNumber: 970001 }),
      ).rejects.toThrow(/ledger_entries_type_shape_chk/);
    });

    it("rejects a REFUND with no reference", async () => {
      const student = await createScratchStudent();
      await expect(
        rawInsert({ studentId: student.id, type: "REFUND", amountKobo: 1_00, method: "CASH", reason: "x", refundNumber: 970002 }),
      ).rejects.toThrow(/ledger_entries_type_shape_chk/);
    });

    it("rejects a REFUND with no reason", async () => {
      const student = await createScratchStudent();
      await expect(
        rawInsert({ studentId: student.id, type: "REFUND", amountKobo: 1_00, method: "CASH", reference: "x", refundNumber: 970003 }),
      ).rejects.toThrow(/ledger_entries_type_shape_chk/);
    });

    it("rejects a REFUND with no refund_number", async () => {
      const student = await createScratchStudent();
      await expect(
        rawInsert({ studentId: student.id, type: "REFUND", amountKobo: 1_00, method: "CASH", reference: "x", reason: "x" }),
      ).rejects.toThrow(/ledger_entries_type_shape_chk/);
    });
  });
});
