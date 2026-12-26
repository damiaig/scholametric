import { randomUUID } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import request from "supertest";
import { MAX_PAYMENT_KOBO, schoolToday } from "@scholametric/shared";
import { createTestApp } from "./utils/create-test-app";
import { loginAs } from "./utils/login";
import { deleteLedgerEntriesForStudents } from "./ledger-test-helpers";
import { PrismaService } from "../src/prisma/prisma.service";
import { FeesService } from "../src/fees/fees.service";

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
  // Synthetic receipt numbers for the test-seam hook below — a plain
  // monotonic counter, not derived from receipt_counters.last_number
  // (which the hook deliberately bypasses): two hook calls computing the
  // same "+offset" from an UNCHANGED last_number would collide with each
  // other's own leftover row, exactly as this file's own 500-offset
  // literal did before this fix.
  let syntheticReceiptNumber = 900000;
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

  // review round 3 — the fuller reference-shape matrix: review item 1's
  // fix (PaymentReferenceShapeConstraint) is a single rule covering
  // "absent", "blank", "wrong type", and "too long", conditioned on
  // method — these are the cases the original @ValidateIf-guarded chain
  // silently let through for CASH/OTHER (mutation-checked below).
  describe("review round 3 — the fuller reference-shape matrix", () => {
    it("CASH with a whitespace-only reference — 201, reference stored as null", async () => {
      const student = await createScratchStudent();
      const response = await request(app.getHttpServer())
        .post(`/api/v1/fees/students/${student.id}/payments`)
        .set(auth(sunriseAdminToken))
        .send({ amountKobo: 1_00, method: "CASH", reference: "   ", idempotencyKey: randomUUID() });
      expect(response.status).toBe(201);
      expect(response.body.reference).toBeNull();
    });

    it("CASH with a 201-character reference — 400", async () => {
      const student = await createScratchStudent();
      const response = await request(app.getHttpServer())
        .post(`/api/v1/fees/students/${student.id}/payments`)
        .set(auth(sunriseAdminToken))
        .send({ amountKobo: 1_00, method: "CASH", reference: "x".repeat(201), idempotencyKey: randomUUID() });
      expect(response.status).toBe(400);
    });

    it("CASH with a reference sent as a number — 400", async () => {
      const student = await createScratchStudent();
      const response = await request(app.getHttpServer())
        .post(`/api/v1/fees/students/${student.id}/payments`)
        .set(auth(sunriseAdminToken))
        .send({ amountKobo: 1_00, method: "CASH", reference: 12345, idempotencyKey: randomUUID() });
      expect(response.status).toBe(400);
    });

    it("OTHER with a valid reference — 201, stored trimmed", async () => {
      const student = await createScratchStudent();
      const response = await request(app.getHttpServer())
        .post(`/api/v1/fees/students/${student.id}/payments`)
        .set(auth(sunriseAdminToken))
        .send({ amountKobo: 1_00, method: "OTHER", reference: "  Cheque #42  ", idempotencyKey: randomUUID() });
      expect(response.status).toBe(201);
      expect(response.body.reference).toBe("Cheque #42");
    });

    it("BANK_TRANSFER with a whitespace-only reference — 400", async () => {
      const student = await createScratchStudent();
      const response = await request(app.getHttpServer())
        .post(`/api/v1/fees/students/${student.id}/payments`)
        .set(auth(sunriseAdminToken))
        .send({ amountKobo: 1_00, method: "BANK_TRANSFER", reference: "   ", idempotencyKey: randomUUID() });
      expect(response.status).toBe(400);
    });

    it("POS with a 201-character reference — 400", async () => {
      const student = await createScratchStudent();
      const response = await request(app.getHttpServer())
        .post(`/api/v1/fees/students/${student.id}/payments`)
        .set(auth(sunriseAdminToken))
        .send({ amountKobo: 1_00, method: "POS", reference: "x".repeat(201), idempotencyKey: randomUUID() });
      expect(response.status).toBe(400);
    });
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
    it("the SAME key with the SAME body, called twice sequentially: both 201, the replay carries Idempotent-Replayed and writes no second audit_logs row", async () => {
      const student = await createScratchStudent();
      const key = randomUUID();
      const body = { amountKobo: 3_000_00, method: "CASH" as const, idempotencyKey: key };

      const first = await request(app.getHttpServer()).post(`/api/v1/fees/students/${student.id}/payments`).set(auth(sunriseAdminToken)).send(body);
      expect(first.status).toBe(201);
      expect(first.headers["idempotent-replayed"]).toBeUndefined();

      const auditRowsAfterFirst = await prisma.auditLog.count({
        where: { schoolId: sunriseId, entityType: "ledgerEntry", action: "ledgerEntry.payment", entityId: first.body.id },
      });
      expect(auditRowsAfterFirst).toBe(1);

      const second = await request(app.getHttpServer()).post(`/api/v1/fees/students/${student.id}/payments`).set(auth(sunriseAdminToken)).send(body);
      expect(second.status).toBe(201);
      expect(second.headers["idempotent-replayed"]).toBe("true");
      expect(second.body.id).toBe(first.body.id);
      expect(second.body.receiptNumber).toBe(first.body.receiptNumber);

      const auditRowsAfterReplay = await prisma.auditLog.count({
        where: { schoolId: sunriseId, entityType: "ledgerEntry", action: "ledgerEntry.payment", entityId: first.body.id },
      });
      expect(auditRowsAfterReplay).toBe(1);

      const paymentCount = await prisma.ledgerEntry.count({ where: { studentId: student.id, type: "PAYMENT" } });
      expect(paymentCount).toBe(1);
    });

    // part (c) — Idempotent-Replayed is a custom response header; without
    // exposedHeaders, a browser's cross-origin fetch() can't read it even
    // though it's on the response. supertest isn't a real browser and never
    // enforces header-visibility, so the only thing worth proving at this
    // layer is that the server actually SENDS the
    // Access-Control-Expose-Headers directive — that directive is what
    // genuinely controls real-browser JS visibility, so asserting its
    // presence (sent only when the request carries a matching Origin, same
    // as any other CORS header) is the complete, correct proof available
    // via supertest. Piggybacks on a real replay so both the header and the
    // flag it's meant to expose are proven on the SAME response.
    it("a replayed response carries Access-Control-Expose-Headers naming Idempotent-Replayed, when the request has a matching Origin", async () => {
      const student = await createScratchStudent();
      const key = randomUUID();
      const body = { amountKobo: 50_00, method: "CASH" as const, idempotencyKey: key };

      await request(app.getHttpServer())
        .post(`/api/v1/fees/students/${student.id}/payments`)
        .set(auth(sunriseAdminToken))
        .set("Origin", "http://localhost:5173")
        .send(body);

      const replay = await request(app.getHttpServer())
        .post(`/api/v1/fees/students/${student.id}/payments`)
        .set(auth(sunriseAdminToken))
        .set("Origin", "http://localhost:5173")
        .send(body);

      expect(replay.status).toBe(201);
      expect(replay.headers["idempotent-replayed"]).toBe("true");
      expect(replay.headers["access-control-expose-headers"]).toContain("Idempotent-Replayed");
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

      expect([first.status, second.status]).toEqual([201, 201]);
      expect(first.body.id).toBe(second.body.id);
      // Exactly one of the two carries the replay header — whichever lost the race.
      const replayedFlags = [first.headers["idempotent-replayed"], second.headers["idempotent-replayed"]];
      expect(replayedFlags.filter((flag) => flag === "true")).toHaveLength(1);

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

    // Review item 3(b) — the P2002 recovery branch only fires under a
    // genuine race (timing-dependent — see the two Promise.all tests
    // above). This forces it deterministically, every run, via
    // FeesService's own test-only seam (fees.service.ts's
    // testHookAfterIdempotencyPrecheck, a no-op in production): the hook
    // inserts a "winning" row directly, between THIS request's own
    // pre-check (which finds nothing) and its insert (which then hits
    // the now-real conflict) — simulating another request's commit
    // landing in exactly that window, without relying on real
    // concurrency or timing to produce it.
    describe("deterministic P2002 recovery (test seam, not a race)", () => {
      // FeesService is request-scoped (depends on request-scoped
      // TenantContext) — a NEW instance backs every HTTP call, so the
      // hook must be a STATIC property (see fees.service.ts's own
      // comment on it), never an instance grabbed via app.get()/resolve().
      let originalHook: typeof FeesService.testHookAfterIdempotencyPrecheck;

      beforeEach(() => {
        originalHook = FeesService.testHookAfterIdempotencyPrecheck;
      });

      afterEach(() => {
        FeesService.testHookAfterIdempotencyPrecheck = originalHook;
      });

      async function getLastNumber(): Promise<number> {
        const rows = await prisma.$queryRaw<{ last_number: number }[]>`SELECT last_number FROM receipt_counters WHERE school_id = ${sunriseId}::uuid`;
        return rows[0]?.last_number ?? 0;
      }

      it("matching body: replays 201 (with Idempotent-Replayed) carrying the winning row, and consumes no extra receipt number", async () => {
        const student = await createScratchStudent();
        const key = randomUUID();
        const body = { amountKobo: 321_00, method: "CASH" as const, reference: undefined, entryDate: schoolToday() };

        const before = await getLastNumber();
        let winningReceiptNumber!: number;
        FeesService.testHookAfterIdempotencyPrecheck = async () => {
          syntheticReceiptNumber += 1;
          winningReceiptNumber = syntheticReceiptNumber; // explicit, bypasses the counter entirely
          await prisma.ledgerEntry.create({
            data: {
              schoolId: sunriseId,
              studentId: student.id,
              type: "PAYMENT",
              amountKobo: body.amountKobo,
              method: body.method,
              receiptNumber: winningReceiptNumber,
              entryDate: new Date(`${body.entryDate}T00:00:00Z`),
              recordedByUserId: sunriseAdminUserId,
              idempotencyKey: key,
            },
          });
        };

        const response = await request(app.getHttpServer())
          .post(`/api/v1/fees/students/${student.id}/payments`)
          .set(auth(sunriseAdminToken))
          .send({ amountKobo: body.amountKobo, method: body.method, entryDate: body.entryDate, idempotencyKey: key });

        expect(response.status).toBe(201);
        expect(response.headers["idempotent-replayed"]).toBe("true");
        expect(response.body.receiptNumber).toBe(winningReceiptNumber);

        const after = await getLastNumber();
        expect(after).toBe(before); // the failed attempt's own increment was rolled back with its transaction

        const paymentCount = await prisma.ledgerEntry.count({ where: { studentId: student.id, type: "PAYMENT" } });
        expect(paymentCount).toBe(1);
      });

      it("different body (amount differs): 409s, and consumes no extra receipt number", async () => {
        const student = await createScratchStudent();
        const key = randomUUID();

        const before = await getLastNumber();
        FeesService.testHookAfterIdempotencyPrecheck = async () => {
          syntheticReceiptNumber += 1;
          const winningReceiptNumber = syntheticReceiptNumber;
          await prisma.ledgerEntry.create({
            data: {
              schoolId: sunriseId,
              studentId: student.id,
              type: "PAYMENT",
              amountKobo: 999_00, // deliberately different from the request body below
              method: "CASH",
              receiptNumber: winningReceiptNumber,
              entryDate: new Date(`${schoolToday()}T00:00:00Z`),
              recordedByUserId: sunriseAdminUserId,
              idempotencyKey: key,
            },
          });
        };

        const response = await request(app.getHttpServer())
          .post(`/api/v1/fees/students/${student.id}/payments`)
          .set(auth(sunriseAdminToken))
          .send({ amountKobo: 321_00, method: "CASH", idempotencyKey: key });

        expect(response.status).toBe(409);

        const after = await getLastNumber();
        expect(after).toBe(before);

        const paymentCount = await prisma.ledgerEntry.count({ where: { studentId: student.id, type: "PAYMENT" } });
        expect(paymentCount).toBe(1); // only the hook's own direct insert — the request's own attempt never committed
      });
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

    // Review item 2 — the test above only proves gap-free numbering under
    // the per-STUDENT lock, which already fully serializes same-student
    // requests regardless of the receipt-counter mechanism's own
    // correctness. receipt_counters is scoped per SCHOOL, not per
    // student, so the real cross-request contention this counter exists
    // for is BETWEEN different students. 5 different students, 5
    // different advisory locks — nothing else serializes them.
    it("5 parallel payments across 5 DIFFERENT students (same school) get 5 unique, gap-free receipt numbers", async () => {
      const students = await Promise.all(Array.from({ length: 5 }, () => createScratchStudent()));
      const responses = await Promise.all(
        students.map((student) =>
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

    // Review item 3(a) — the idempotency guard's actual backstop, proven
    // directly and deterministically (no HTTP layer, no timing), same
    // style as ledger-read.e2e-spec.ts's own index/trigger-existence
    // assertions.
    it("the idempotency_key partial unique index exists", async () => {
      const rows = await prisma.$queryRaw<{ exists: boolean }[]>`
        SELECT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'ledger_entries_idempotency_key_key') AS exists
      `;
      expect(rows[0].exists).toBe(true);
    });

    it("two direct inserts with the same (school_id, idempotency_key) — the second fails with a unique violation", async () => {
      const studentA = await createScratchStudent();
      const studentB = await createScratchStudent();
      const key = randomUUID();

      await rawInsert({ studentId: studentA.id, type: "PAYMENT", amountKobo: 1_00, method: "CASH", receiptNumber: 60001, idempotencyKey: key });

      await expect(
        rawInsert({ studentId: studentB.id, type: "PAYMENT", amountKobo: 2_00, method: "CASH", receiptNumber: 60002, idempotencyKey: key }),
      ).rejects.toThrow(/Unique constraint failed/);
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
