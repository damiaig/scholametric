import { randomUUID } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import request from "supertest";
import { createTestApp } from "./utils/create-test-app";
import { loginAs } from "./utils/login";
import { deleteLedgerEntriesForStudents } from "./ledger-test-helpers";
import { PrismaService } from "../src/prisma/prisma.service";
import { FeesService } from "../src/fees/fees.service";

const FAKE_ID = "00000000-0000-0000-0000-000000000000";

// v0.10 step 3a/3b (SPEC_V0.10.md §4/§5) — POST /fees/entries/:id/reversal.
// Whitelist is PAYMENT, ADJUSTMENT, and (3b) REFUND. Admin/Proprietor
// only, never Bursar (§5's table).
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

  async function createRefundViaApi(studentId: string, amountKobo: number) {
    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${studentId}/refunds`)
      .set(auth(sunriseAdminToken))
      .send({ amountKobo, method: "CASH", reference: "x", reason: "x", idempotencyKey: randomUUID() });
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

  // v0.10 step 3b — REFUND joins the whitelist.
  it("ADMIN reverses a REFUND — 201, balance restored (the refunded money is no longer gone)", async () => {
    const student = await createScratchStudent();
    const payment = await createPaymentViaApi(student.id, 2_000_00);
    const refund = await createRefundViaApi(student.id, 500_00);

    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/entries/${refund.id}/reversal`)
      .set(auth(sunriseAdminToken))
      .send({ reason: "Refund issued in error" });

    expect(response.status).toBe(201);
    expect(response.body.reversesEntryId).toBe(refund.id);

    const ledger = await request(app.getHttpServer()).get(`/api/v1/fees/students/${student.id}/ledger`).set(auth(sunriseAdminToken));
    // 2,000 paid, 500 refunded then un-refunded -> credit is back to 2,000 (balance -2,000).
    expect(ledger.body.balance.balanceKobo).toBe(-payment.amountKobo);
  });

  // v0.10 step 3b (SPEC_V0.10.md §5, DECISIONS.md 2026-12-15) — the
  // dependent-refund guard, PAYMENT side. The headline case: a refund
  // genuinely depends on this payment, so reversing the payment first
  // must be refused; reversing the refund first, THEN the payment, must
  // succeed.
  describe("dependent-refund guard — reversing a PAYMENT that a REFUND depends on", () => {
    it("409s reversing the payment while the refund stands", async () => {
      const student = await createScratchStudent();
      const payment = await createPaymentViaApi(student.id, 2_000_00);
      await createRefundViaApi(student.id, 500_00);

      const response = await request(app.getHttpServer())
        .post(`/api/v1/fees/entries/${payment.id}/reversal`)
        .set(auth(sunriseAdminToken))
        .send({ reason: "Attempted" });
      expect(response.status).toBe(409);
      // part (b) — this is the DIFFERENT 409 (dependent-refund guard), not
      // the already-reversed one; it must not carry that code.
      expect(response.body.code).toBeUndefined();

      const reversalCount = await prisma.ledgerEntry.count({ where: { reversesEntryId: payment.id } });
      expect(reversalCount).toBe(0);
    });

    it("reversing the refund FIRST frees the guard — the payment can then be reversed", async () => {
      const student = await createScratchStudent();
      const payment = await createPaymentViaApi(student.id, 2_000_00);
      const refund = await createRefundViaApi(student.id, 500_00);

      const reverseRefund = await request(app.getHttpServer())
        .post(`/api/v1/fees/entries/${refund.id}/reversal`)
        .set(auth(sunriseAdminToken))
        .send({ reason: "Undo refund first" });
      expect(reverseRefund.status).toBe(201);

      const reversePayment = await request(app.getHttpServer())
        .post(`/api/v1/fees/entries/${payment.id}/reversal`)
        .set(auth(sunriseAdminToken))
        .send({ reason: "Now safe" });
      expect(reversePayment.status).toBe(201);
    });
  });

  // review item 2 — the SAME guard applies to ADJUSTMENT: restoring a
  // discount increases debt exactly like undoing a payment does. Needs a
  // real CHARGE (so the discount's cap has something to discount), which
  // needs a schedule item — its own scratch class level, same pattern as
  // the "400s reversing a CHARGE" describe above (CLAUDE.md §7 item 9).
  describe("dependent-refund guard — reversing an ADJUSTMENT that a REFUND depends on", () => {
    let scratchLevelId: string;
    let scratchScheduleId: string;
    let scratchItemId: string;
    let adjustmentGuardStudentId: string;
    const localStudentIds: string[] = [];

    // A fresh CHARGE under the shared scratch item, for a NEW student —
    // each test in this describe gets its own independent student so
    // they never interfere with each other's ledger state.
    async function createChargedStudent() {
      const student = await createScratchStudent();
      localStudentIds.push(student.id);
      await prisma.ledgerEntry.create({
        data: {
          schoolId: sunriseId,
          studentId: student.id,
          termId: sunriseTermId,
          type: "CHARGE",
          amountKobo: 10_000_00,
          scheduleItemId: scratchItemId,
          entryDate: new Date("2026-01-01T00:00:00Z"),
          recordedByUserId: sunriseAdminUserId,
        },
      });
      return student.id;
    }

    beforeAll(async () => {
      const level = await prisma.classLevel.create({ data: { schoolId: sunriseId, name: "Reversals Adjustment-Guard Scratch Level", rank: 906 } });
      scratchLevelId = level.id;
      const schedule = await prisma.feeSchedule.create({ data: { schoolId: sunriseId, termId: sunriseTermId, classLevelId: scratchLevelId, residency: "DAY" } });
      scratchScheduleId = schedule.id;
      const item = await prisma.feeScheduleItem.create({ data: { schoolId: sunriseId, scheduleId: scratchScheduleId, name: "Tuition", amountKobo: 10_000_00, position: 0 } });
      scratchItemId = item.id;

      // 10,000 charged, 4,000 discounted (6,000 effective), 8,000 paid
      // (2,000 credit), 2,000 refunded (0 credit left). Reversing the
      // 4,000 adjustment restores the full 10,000 charge -> overdraw.
      adjustmentGuardStudentId = await createChargedStudent();
    });

    afterAll(async () => {
      await deleteLedgerEntriesForStudents(prisma, localStudentIds);
      await prisma.feeScheduleItem.deleteMany({ where: { scheduleId: scratchScheduleId } });
      await prisma.feeSchedule.delete({ where: { id: scratchScheduleId } });
      await prisma.classLevel.delete({ where: { id: scratchLevelId } });
    });

    it("409s reversing the adjustment while the refund stands", async () => {
      const adjustment = await createAdjustmentDirectly(adjustmentGuardStudentId, 4_000_00);
      await createPaymentViaApi(adjustmentGuardStudentId, 8_000_00);
      await createRefundViaApi(adjustmentGuardStudentId, 2_000_00);

      const response = await request(app.getHttpServer())
        .post(`/api/v1/fees/entries/${adjustment.id}/reversal`)
        .set(auth(sunriseAdminToken))
        .send({ reason: "Attempted" });
      expect(response.status).toBe(409);
      // part (b) — same distinct-409 check as the PAYMENT-side guard test.
      expect(response.body.code).toBeUndefined();
    });

    // review item 3 — "refund vs ADJUSTMENT reversal," same shape as the
    // headline refund-vs-payment-reversal race below: concurrently, (a)
    // a refund for the full credit an adjustment provides, (b) reversing
    // that same adjustment. The per-student lock (shared by createRefund
    // and reverseEntry) serializes them; exactly one succeeds, and
    // whichever loses is correctly rejected by a FRESH check, never a
    // stale one.
    it("concurrency — refund vs. ADJUSTMENT-reversal race: exactly one succeeds, never both, never a silent overdraw", async () => {
      const studentId = await createChargedStudent();
      const adjustment = await createAdjustmentDirectly(studentId, 10_000_00); // fully discounts the 10,000 charge -> 0 effective, 0 paid needed
      // Pay nothing against the (now-zero) charge; instead give credit
      // via a plain payment so there's something for the refund to draw
      // on, exactly mirroring the payment-reversal race's own shape.
      await createPaymentViaApi(studentId, 2_000_00);

      const [refundRes, reversalRes] = await Promise.all([
        request(app.getHttpServer())
          .post(`/api/v1/fees/students/${studentId}/refunds`)
          .set(auth(sunriseAdminToken))
          .send({ amountKobo: 2_000_00, method: "CASH", reference: "x", reason: "x", idempotencyKey: randomUUID() }),
        request(app.getHttpServer()).post(`/api/v1/fees/entries/${adjustment.id}/reversal`).set(auth(sunriseAdminToken)).send({ reason: "Race" }),
      ]);

      const refundSucceeded = refundRes.status === 201;
      const reversalSucceeded = reversalRes.status === 201;
      expect(refundSucceeded && reversalSucceeded).toBe(false);
      expect(refundSucceeded || reversalSucceeded).toBe(true);
      if (refundSucceeded) {
        // Refund won: the reversal's fresh check now sees activeRefundsNet
        // 2,000 and correctly refuses to restore the 10,000 charge out
        // from under it.
        expect(reversalRes.status).toBe(409);
      } else {
        // Reversal won: the charge is restored, the 2,000 payment is now
        // fully absorbed by it (creditKobo back to 0) — the refund's own
        // fresh credit check correctly rejects it as insufficient credit,
        // not some other error.
        expect(reversalRes.status).toBe(201);
        expect(refundRes.status).toBe(400);
      }
    });
  });

  it("409s a second reversal of the same entry; the balance stays at its post-first-reversal value", async () => {
    const student = await createScratchStudent();
    const payment = await createPaymentViaApi(student.id, 800_00);

    const first = await request(app.getHttpServer()).post(`/api/v1/fees/entries/${payment.id}/reversal`).set(auth(sunriseAdminToken)).send({ reason: "First" });
    expect(first.status).toBe(201);

    const second = await request(app.getHttpServer()).post(`/api/v1/fees/entries/${payment.id}/reversal`).set(auth(sunriseAdminToken)).send({ reason: "Second" });
    expect(second.status).toBe(409);
    // part (b) — the already-reversed 409 carries a stable code.
    expect(second.body.code).toBe("ENTRY_ALREADY_REVERSED");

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
    // part (b) — whichever of the two lost the race, its 409 carries the
    // stable code (it is "already reversed" by the time it checks, whether
    // caught by the in-lock pre-check or the unique-index backstop).
    const loser = first.status === 409 ? first : second;
    expect(loser.body.code).toBe("ENTRY_ALREADY_REVERSED");

    const reversalCount = await prisma.ledgerEntry.count({ where: { reversesEntryId: payment.id } });
    expect(reversalCount).toBe(1);
  });

  // v0.10 step 3b — THE headline concurrency case, novel to this step:
  // two DIFFERENT operations (createRefund, reverseEntry) contending on
  // the SAME student's credit, not the same operation racing itself.
  // Both take the per-student lock first — the refund's credit check and
  // the reversal's dependent-refund check both run under that SAME lock
  // — so they're serialized by construction, regardless of which one the
  // HTTP layer happens to dispatch first. Mutation-checked separately
  // (see the build report): removing the guard, or computing credit
  // before the lock, makes this fail (both succeed together, an actual
  // overdraw).
  it("concurrency — refund vs. payment-reversal race: exactly one succeeds, never both, never a silent overdraw", async () => {
    const student = await createScratchStudent();
    const payment = await createPaymentViaApi(student.id, 2_000_00);

    const [refundRes, reversalRes] = await Promise.all([
      request(app.getHttpServer())
        .post(`/api/v1/fees/students/${student.id}/refunds`)
        .set(auth(sunriseAdminToken))
        .send({ amountKobo: 2_000_00, method: "CASH", reference: "x", reason: "x", idempotencyKey: randomUUID() }),
      request(app.getHttpServer()).post(`/api/v1/fees/entries/${payment.id}/reversal`).set(auth(sunriseAdminToken)).send({ reason: "Race" }),
    ]);

    const refundSucceeded = refundRes.status === 201;
    const reversalSucceeded = reversalRes.status === 201;
    expect(refundSucceeded && reversalSucceeded).toBe(false);
    expect(refundSucceeded || reversalSucceeded).toBe(true);
    if (refundSucceeded) {
      // Refund won: reversing the payment now would leave the 2,000
      // refund with nothing behind it — correctly refused.
      expect(reversalRes.status).toBe(409);
    } else {
      // Reversal won: the payment (and the credit it provided) is gone
      // before the refund's own fresh check runs — correctly rejected
      // as insufficient credit, not some other error.
      expect(reversalRes.status).toBe(201);
      expect(refundRes.status).toBe(400);
    }
  });

  // Review 3b-fix item 1(b) — the race above proves the student lock
  // matters, but only probabilistically: it depends on the HTTP layer
  // happening to dispatch both requests closely enough together that
  // their advisory-lock attempts actually overlap. This one forces the
  // overlap deterministically with a NEW seam (testHookAfterReversalGuardCheck,
  // fees.service.ts), placed AFTER the dependent-refund guard — NOT
  // instead of it. That placement is deliberate: it isolates the STUDENT
  // LOCK's own contribution. The guard's own correctness (does it refuse
  // when it should) is a SEPARATE, already-deterministic property, proven
  // by the plain sequential "409s reversing the payment/adjustment while
  // the refund stands" tests above with no seam involved at all — see
  // item 1(c) in the build report for the re-verification of that claim.
  //
  // Sequence: the reversal is sent first and its own hook flips
  // `reversalReachedSeam` the instant it's entered (synchronously, before
  // any wait) — the test polls for that flag before ever sending the
  // refund, so the guard is guaranteed to have already run against
  // pre-refund state, removing any ordering ambiguity between the two
  // requests. Once the refund is sent, the hook polls (up to 1s) for the
  // refund's OWN response to settle.
  //
  // With the student lock intact, the refund's transaction cannot even
  // acquire the (still-held) advisory lock until the reversal's
  // transaction commits — so `refundSettled` can never flip true inside
  // the 1s window, the poll always exhausts it, the reversal commits
  // alone, and only THEN does the refund proceed, now correctly reading
  // zero credit (the payment it depended on is gone) and 400ing. With the
  // lock removed, nothing stops the refund's transaction from running (and
  // committing) while the reversal is paused mid-transaction — it reads
  // the STILL-active payment, succeeds well under 1s, flips
  // `refundSettled` quickly, the reversal's poll returns early, and the
  // reversal proceeds to insert regardless (there is no re-check after the
  // pause) — both succeed, an actual overdraw. Mutation-checked at 10/10
  // runs (see the build report).
  it("[deterministic] concurrency — refund vs. payment-reversal race: the student lock serializes them so exactly one succeeds", async () => {
    const originalHook = FeesService.testHookAfterReversalGuardCheck;
    try {
      const student = await createScratchStudent();
      const payment = await createPaymentViaApi(student.id, 2_000_00);

      let reversalReachedSeam = false;
      let refundSettled = false;

      FeesService.testHookAfterReversalGuardCheck = async () => {
        reversalReachedSeam = true;
        const deadline = Date.now() + 1000;
        while (!refundSettled && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      };

      // supertest's Test object is lazy: superagent only actually dispatches
      // the request on the FIRST .then()/.catch()/await call (request-base.js's
      // `then` memoizes `_fullfilledPromise` and calls `self.end()` only then
      // — a second .then() later just reuses that same memoized promise, so
      // this is safe, not a double-send). Without this immediate .then(),
      // the reversal would sit completely undispatched for the entire poll
      // below, since nothing touches `reversalPromise` until the final
      // Promise.all further down — the poll would then time out every time,
      // for a reason that has nothing to do with the lock.
      const reversalPromise = request(app.getHttpServer())
        .post(`/api/v1/fees/entries/${payment.id}/reversal`)
        .set(auth(sunriseAdminToken))
        .send({ reason: "Race" })
        .then((res) => res);

      // Generous: in every measured run the hook fired within single-digit
      // milliseconds once the request was actually dispatched (this is NOT
      // a performance bound — it's a "did the request even arrive"
      // visibility window). Costs nothing in the normal case, since the
      // loop exits the instant the flag flips.
      const seamDeadline = Date.now() + 10_000;
      while (!reversalReachedSeam && Date.now() < seamDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      expect(reversalReachedSeam).toBe(true);

      const refundPromise = request(app.getHttpServer())
        .post(`/api/v1/fees/students/${student.id}/refunds`)
        .set(auth(sunriseAdminToken))
        .send({ amountKobo: 2_000_00, method: "CASH", reference: "x", reason: "x", idempotencyKey: randomUUID() })
        .then((res) => {
          refundSettled = true;
          return res;
        });

      const [reversalRes, refundRes] = await Promise.all([reversalPromise, refundPromise]);

      const refundSucceeded = refundRes.status === 201;
      const reversalSucceeded = reversalRes.status === 201;
      expect(refundSucceeded && reversalSucceeded).toBe(false);
      expect(reversalSucceeded).toBe(true);
      expect(refundSucceeded).toBe(false);
      expect(refundRes.status).toBe(400);
    } finally {
      FeesService.testHookAfterReversalGuardCheck = originalHook;
    }
  });
});
