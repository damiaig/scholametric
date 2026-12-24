import { randomUUID } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import request from "supertest";
import { MAX_ADJUSTMENT_KOBO, schoolToday } from "@scholametric/shared";
import { createTestApp } from "./utils/create-test-app";
import { loginAs } from "./utils/login";
import { deleteLedgerEntriesForStudents } from "./ledger-test-helpers";
import { PrismaService } from "../src/prisma/prisma.service";
import { FeesService } from "../src/fees/fees.service";

// v0.10 step 2 (SPEC_V0.10.md §4/§5, review item 2) — POST
// /fees/students/:id/adjustments. termId required; amount capped at the
// NET charge still standing for that term (review item 3: net of any
// REVERSAL of an ADJUSTMENT, seeded directly via Prisma below since the
// reversal endpoint itself is Step 3); entryDate never in the future.
describe("POST /fees/students/:id/adjustments (e2e) — SPEC_V0.10.md §4/§5", () => {
  let app: INestApplication;
  let prisma: PrismaService;

  let sunriseAdminToken: string;
  let sunriseTeacherToken: string;
  let sunriseBursarToken: string;
  let hillcrestAdminToken: string;

  let sunriseId: string;
  let sunriseTermId: string;
  let jss3LevelId: string;
  let scratchLevelId: string;
  let sunriseAdminUserId: string;
  let scratchStudentId: string;
  let admissionCounter = 8300;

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
    sunriseTermId = (await prisma.term.findFirstOrThrow({ where: { sessionId: sunriseSession.id, name: "FIRST" } })).id;
    jss3LevelId = (await prisma.classLevel.findFirstOrThrow({ where: { schoolId: sunriseId, name: "JSS 3" } })).id;
    sunriseAdminUserId = (await prisma.user.findFirstOrThrow({ where: { schoolId: sunriseId, email: "admin@sunrise.test" } })).id;

    // v0.10 step 2 review round 4 PROVE (2026-12-11) — this file's own
    // schedule, previously created directly under the real jss3LevelId
    // with cleanup scoped to the same real level, is what this
    // beforeAll's own prisma.feeSchedule.create() below collided with
    // in CI (a DIFFERENT fixture had leaked a row into that exact
    // (school, term, class_level, residency) slot). A dedicated scratch
    // class level for the schedule removes this file's dependency on the
    // real JSS 3 level ever being clean. The class arm below stays on the
    // real jss3LevelId — this file never calls generate-charges, so
    // nothing resolves a schedule through the arm's own classLevelId; the
    // uniqueness collision risk lives entirely on the schedule.
    const scratchLevel = await prisma.classLevel.create({ data: { schoolId: sunriseId, name: "Adjustments Scratch Level", rank: 903 } });
    scratchLevelId = scratchLevel.id;

    const arm = await prisma.classArm.create({ data: { schoolId: sunriseId, classLevelId: jss3LevelId, name: "Adj Scratch" } });
    admissionCounter += 1;
    const student = await prisma.student.create({
      data: {
        schoolId: sunriseId,
        admissionNumber: `SUN/2026/${admissionCounter}`,
        firstName: "Scratch",
        lastName: "Adjustment",
        gender: "MALE",
        dateOfBirth: new Date(Date.UTC(2015, 0, 1)),
        guardianName: "Scratch Household",
        guardianPhone: "+2348011114444",
        residency: "DAY",
      },
    });
    scratchStudentId = student.id;
    await prisma.studentEnrollment.create({ data: { schoolId: sunriseId, studentId: student.id, classArmId: arm.id, sessionId: sunriseSession.id } });

    // A 10,000.00 CHARGE directly via Prisma — this file tests the
    // adjustment write path in isolation from charge generation.
    await prisma.ledgerEntry.create({
      data: {
        schoolId: sunriseId,
        studentId: scratchStudentId,
        termId: sunriseTermId,
        type: "CHARGE",
        amountKobo: 10_000_00,
        scheduleItemId: (
          await prisma.feeScheduleItem.create({
            data: {
              schoolId: sunriseId,
              scheduleId: (
                await prisma.feeSchedule.create({
                  data: { schoolId: sunriseId, termId: sunriseTermId, classLevelId: scratchLevelId, residency: "DAY" },
                })
              ).id,
              name: "Tuition",
              amountKobo: 10_000_00,
              position: 0,
            },
          })
        ).id,
        // PROVE finding: Prisma's client rejects a bare "YYYY-MM-DD"
        // string for a @db.Date field.
        entryDate: new Date("2026-01-01T00:00:00Z"),
        recordedByUserId: sunriseAdminUserId,
      },
    });
  });

  afterAll(async () => {
    // review round 5 — cleanup and the leak assertion below now run
    // inside try, with app.close() in finally: a thrown leak error
    // (deliberately, by design, when a prior round's bug recurs) must
    // never also leave the Nest app/DB pool connection open behind it.
    try {
      // Delete order: ledger entries first (unblocks the scheduleItem and
      // student FKs), then enrollments/students, then items, schedules,
      // the scratch class level, then the real-level arm.
      await deleteLedgerEntriesForStudents(prisma, [scratchStudentId]);
      await prisma.studentEnrollment.deleteMany({ where: { studentId: scratchStudentId } });
      await prisma.student.delete({ where: { id: scratchStudentId } });
      // Scoped to scratchLevelId, never jss3LevelId — this must never
      // sweep up (or hide a collision with) anything under the real JSS
      // 3 level.
      const schedules = await prisma.feeSchedule.findMany({ where: { schoolId: sunriseId, classLevelId: scratchLevelId } });
      await prisma.feeScheduleItem.deleteMany({ where: { scheduleId: { in: schedules.map((s) => s.id) } } });
      await prisma.feeSchedule.deleteMany({ where: { id: { in: schedules.map((s) => s.id) } } });
      await prisma.classLevel.delete({ where: { id: scratchLevelId } });
      await prisma.classArm.deleteMany({ where: { schoolId: sunriseId, classLevelId: jss3LevelId, name: "Adj Scratch" } });

      // v0.10 step 2 review round 4 PROVE (2026-12-11) — per-file leak
      // assertion: this file's own schedule now lives entirely on
      // scratchLevelId (just deleted above), so nothing here should ever
      // touch the real JSS 3 level. See also test/global-teardown.ts for
      // the whole-suite backstop.
      const leaked = await prisma.feeSchedule.findMany({ where: { schoolId: sunriseId, classLevelId: jss3LevelId } });
      if (leaked.length > 0) {
        throw new Error(
          `adjustments.e2e-spec.ts leaked fee_schedule row(s) under the real JSS 3 class level: ${leaked.map((s) => `${s.id} (term ${s.termId}, residency ${s.residency})`).join(", ")}`,
        );
      }
    } finally {
      await app.close();
    }
  });

  it("SCHOOL_ADMIN records a discount within the cap", async () => {
    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${scratchStudentId}/adjustments`)
      .set(auth(sunriseAdminToken))
      .send({ termId: sunriseTermId, amountKobo: 2_000_00, reason: "PTA discount", idempotencyKey: randomUUID() });
    expect(response.status).toBe(201);
    expect(response.body.type).toBe("ADJUSTMENT");
    expect(response.body.amountKobo).toBe(2_000_00);
    // PROVE finding, part (a) — entryDate comes back date-only, no
    // timestamp and no timezone shift (toLedgerEntryRecord's
    // entry.entryDate.toISOString().slice(0, 10), anchored to the
    // T00:00:00Z write at the other end).
    expect(response.body.entryDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(response.body.entryDate).toBe(schoolToday());
  });

  it("400s an amount over the remaining net charge for this term (the cap)", async () => {
    // 10,000 charged - 2,000 already adjusted (previous test) = 8,000 cap.
    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${scratchStudentId}/adjustments`)
      .set(auth(sunriseAdminToken))
      .send({ termId: sunriseTermId, amountKobo: 8_000_01, reason: "Too much", idempotencyKey: randomUUID() });
    expect(response.status).toBe(400);
    expect(response.body.message).toContain("exceeds");
  });

  it("400s an amount over MAX_ADJUSTMENT_KOBO regardless of the term cap", async () => {
    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${scratchStudentId}/adjustments`)
      .set(auth(sunriseAdminToken))
      .send({ termId: sunriseTermId, amountKobo: MAX_ADJUSTMENT_KOBO + 1, reason: "Too much", idempotencyKey: randomUUID() });
    expect(response.status).toBe(400);
  });

  it("400s a missing or blank reason", async () => {
    const missing = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${scratchStudentId}/adjustments`)
      .set(auth(sunriseAdminToken))
      .send({ termId: sunriseTermId, amountKobo: 1_00, idempotencyKey: randomUUID() });
    expect(missing.status).toBe(400);

    const blank = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${scratchStudentId}/adjustments`)
      .set(auth(sunriseAdminToken))
      .send({ termId: sunriseTermId, amountKobo: 1_00, reason: "   ", idempotencyKey: randomUUID() });
    expect(blank.status).toBe(400);
  });

  // v0.10 step 6a (part a) — same contract as payments/refunds: missing
  // or non-UUID idempotencyKey 400s before the service ever runs.
  it("400s a missing idempotencyKey, and a non-UUID idempotencyKey", async () => {
    const missing = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${scratchStudentId}/adjustments`)
      .set(auth(sunriseAdminToken))
      .send({ termId: sunriseTermId, amountKobo: 1_00, reason: "x" });
    expect(missing.status).toBe(400);

    const notUuid = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${scratchStudentId}/adjustments`)
      .set(auth(sunriseAdminToken))
      .send({ termId: sunriseTermId, amountKobo: 1_00, reason: "x", idempotencyKey: "not-a-uuid" });
    expect(notUuid.status).toBe(400);
  });

  it("400s an entryDate in the future", async () => {
    const future = new Date();
    future.setUTCFullYear(future.getUTCFullYear() + 1);
    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${scratchStudentId}/adjustments`)
      .set(auth(sunriseAdminToken))
      .send({ termId: sunriseTermId, amountKobo: 1_00, reason: "Future", entryDate: future.toISOString().slice(0, 10), idempotencyKey: randomUUID() });
    expect(response.status).toBe(400);
  });

  // review round 4 — the tight boundary, not just "a year from now": Africa/
  // Lagos has no DST, so adding exactly 24 hours in UTC always lands on the
  // next school-local calendar day, same injectable pattern schoolToday()
  // itself uses.
  it("400s an entryDate of tomorrow (school time)", async () => {
    const tomorrow = schoolToday(new Date(Date.now() + 24 * 60 * 60 * 1000));
    expect(tomorrow > schoolToday()).toBe(true);
    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${scratchStudentId}/adjustments`)
      .set(auth(sunriseAdminToken))
      .send({ termId: sunriseTermId, amountKobo: 1_00, reason: "Tomorrow", entryDate: tomorrow, idempotencyKey: randomUUID() });
    expect(response.status).toBe(400);
  });

  // review round 3 — @IsDateString({ strict: true }) alone still accepts a
  // full ISO timestamp; @Matches(/^\d{4}-\d{2}-\d{2}$/) on the DTO is what
  // actually rejects it, before the service's own future-date check ever runs.
  it("400s an entryDate given as a full ISO timestamp, not a date-only string", async () => {
    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${scratchStudentId}/adjustments`)
      .set(auth(sunriseAdminToken))
      .send({ termId: sunriseTermId, amountKobo: 1_00, reason: "Timestamp", entryDate: `${schoolToday()}T00:00:00.000Z`, idempotencyKey: randomUUID() });
    expect(response.status).toBe(400);
  });

  // Its own throwaway student/charge, not scratchStudentId — a successful
  // adjustment here would otherwise shift the net-adjustment total the
  // "review item 3" test below depends on for its own hand arithmetic.
  it("accepts an explicit entryDate of exactly today", async () => {
    admissionCounter += 1;
    const student = await prisma.student.create({
      data: {
        schoolId: sunriseId,
        admissionNumber: `SUN/2026/${admissionCounter}`,
        firstName: "Scratch",
        lastName: "EntryDateToday",
        gender: "MALE",
        dateOfBirth: new Date(Date.UTC(2015, 0, 1)),
        guardianName: "Scratch Household",
        guardianPhone: "+2348011115555",
        residency: "DAY",
      },
    });
    const tuitionItem = await prisma.feeScheduleItem.findFirstOrThrow({
      where: { schoolId: sunriseId, name: "Tuition", schedule: { classLevelId: scratchLevelId, residency: "DAY", termId: sunriseTermId } },
    });
    await prisma.ledgerEntry.create({
      data: {
        schoolId: sunriseId,
        studentId: student.id,
        termId: sunriseTermId,
        type: "CHARGE",
        amountKobo: 100_00,
        scheduleItemId: tuitionItem.id,
        entryDate: new Date("2026-01-01T00:00:00Z"),
        recordedByUserId: sunriseAdminUserId,
      },
    });

    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${student.id}/adjustments`)
      .set(auth(sunriseAdminToken))
      .send({ termId: sunriseTermId, amountKobo: 1_00, reason: "Explicit today", entryDate: schoolToday(), idempotencyKey: randomUUID() });
    expect(response.status).toBe(201);
    expect(response.body.entryDate).toBe(schoolToday());

    await deleteLedgerEntriesForStudents(prisma, [student.id]);
    await prisma.student.delete({ where: { id: student.id } });
  });

  it("400s a reason over 500 characters", async () => {
    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${scratchStudentId}/adjustments`)
      .set(auth(sunriseAdminToken))
      .send({ termId: sunriseTermId, amountKobo: 1_00, reason: "x".repeat(501), idempotencyKey: randomUUID() });
    expect(response.status).toBe(400);
  });

  it("401s unauthenticated", async () => {
    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${scratchStudentId}/adjustments`)
      .send({ termId: sunriseTermId, amountKobo: 1_00, reason: "x" });
    expect(response.status).toBe(401);
  });

  it("403s a TEACHER and a BURSAR — §5's table: adjustments are Admin/Proprietor only, never Bursar", async () => {
    for (const token of [sunriseTeacherToken, sunriseBursarToken]) {
      const response = await request(app.getHttpServer())
        .post(`/api/v1/fees/students/${scratchStudentId}/adjustments`)
        .set(auth(token))
        .send({ termId: sunriseTermId, amountKobo: 1_00, reason: "x" });
      expect(response.status).toBe(403);
    }
  });

  it("404s cross-tenant: Hillcrest's admin cannot adjust a Sunrise student", async () => {
    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${scratchStudentId}/adjustments`)
      .set(auth(hillcrestAdminToken))
      .send({ termId: sunriseTermId, amountKobo: 1_00, reason: "x", idempotencyKey: randomUUID() });
    expect(response.status).toBe(404);
  });

  it("review item 3 — a REVERSAL of an ADJUSTMENT (seeded directly; the reversal endpoint is Step 3) frees up the cap again", async () => {
    // State so far: 10,000 charged, 2,000 net-adjusted (from the first
    // test) -> cap is 8,000. Reverse that 2,000 adjustment directly.
    const existingAdjustment = await prisma.ledgerEntry.findFirstOrThrow({
      where: { studentId: scratchStudentId, type: "ADJUSTMENT" },
    });
    await prisma.ledgerEntry.create({
      data: {
        schoolId: sunriseId,
        studentId: scratchStudentId,
        type: "REVERSAL",
        amountKobo: existingAdjustment.amountKobo,
        reversesEntryId: existingAdjustment.id,
        reason: "Reversed for test",
        entryDate: new Date("2026-01-02T00:00:00Z"),
        recordedByUserId: sunriseAdminUserId,
      },
    });

    // Cap is back to the full 10,000 — an amount that would have been
    // rejected a moment ago (8,001) now succeeds.
    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${scratchStudentId}/adjustments`)
      .set(auth(sunriseAdminToken))
      .send({ termId: sunriseTermId, amountKobo: 9_000_00, reason: "Now within the restored cap", idempotencyKey: randomUUID() });
    expect(response.status).toBe(201);
  });

  // v0.10 step 6a (part a) — idempotency key, same shape as payments/
  // refunds. Its own scratch students+charges (via createThrowawayStudent
  // below), independent of scratchStudentId's own cumulative cap state,
  // so these tests never depend on file order.
  describe("idempotency — the double-click guard", () => {
    const throwawayStudentIds: string[] = [];

    async function createThrowawayStudent(chargeKobo: number): Promise<string> {
      admissionCounter += 1;
      const student = await prisma.student.create({
        data: {
          schoolId: sunriseId,
          admissionNumber: `SUN/2026/${admissionCounter}`,
          firstName: "Scratch",
          lastName: "AdjIdem",
          gender: "MALE",
          dateOfBirth: new Date(Date.UTC(2015, 0, 1)),
          guardianName: "Scratch Household",
          guardianPhone: `+23480111${admissionCounter}`.slice(0, 14),
          residency: "DAY",
        },
      });
      throwawayStudentIds.push(student.id);
      const tuitionItem = await prisma.feeScheduleItem.findFirstOrThrow({
        where: { schoolId: sunriseId, name: "Tuition", schedule: { classLevelId: scratchLevelId, residency: "DAY", termId: sunriseTermId } },
      });
      await prisma.ledgerEntry.create({
        data: {
          schoolId: sunriseId,
          studentId: student.id,
          termId: sunriseTermId,
          type: "CHARGE",
          amountKobo: chargeKobo,
          scheduleItemId: tuitionItem.id,
          entryDate: new Date("2026-01-01T00:00:00Z"),
          recordedByUserId: sunriseAdminUserId,
        },
      });
      return student.id;
    }

    afterAll(async () => {
      await deleteLedgerEntriesForStudents(prisma, throwawayStudentIds);
      await prisma.student.deleteMany({ where: { id: { in: throwawayStudentIds } } });
    });

    it("the SAME key with the SAME body, called twice sequentially: both 201, the replay carries Idempotent-Replayed and writes no second audit_logs row", async () => {
      const studentId = await createThrowawayStudent(10_000_00);
      const key = randomUUID();
      const body = { termId: sunriseTermId, amountKobo: 3_000_00, reason: "Sequential replay test", idempotencyKey: key };

      const first = await request(app.getHttpServer()).post(`/api/v1/fees/students/${studentId}/adjustments`).set(auth(sunriseAdminToken)).send(body);
      expect(first.status).toBe(201);
      expect(first.headers["idempotent-replayed"]).toBeUndefined();

      const auditRowsAfterFirst = await prisma.auditLog.count({
        where: { schoolId: sunriseId, entityType: "ledgerEntry", action: "ledgerEntry.adjustment", entityId: first.body.id },
      });
      expect(auditRowsAfterFirst).toBe(1);

      const second = await request(app.getHttpServer()).post(`/api/v1/fees/students/${studentId}/adjustments`).set(auth(sunriseAdminToken)).send(body);
      expect(second.status).toBe(201);
      expect(second.headers["idempotent-replayed"]).toBe("true");
      expect(second.body.id).toBe(first.body.id);

      const auditRowsAfterReplay = await prisma.auditLog.count({
        where: { schoolId: sunriseId, entityType: "ledgerEntry", action: "ledgerEntry.adjustment", entityId: first.body.id },
      });
      expect(auditRowsAfterReplay).toBe(1);

      const adjustmentCount = await prisma.ledgerEntry.count({ where: { studentId, type: "ADJUSTMENT" } });
      expect(adjustmentCount).toBe(1);
    });

    it("the SAME key with a DIFFERENT amount — second call 409s, nothing extra is created", async () => {
      const studentId = await createThrowawayStudent(10_000_00);
      const key = randomUUID();
      const first = await request(app.getHttpServer())
        .post(`/api/v1/fees/students/${studentId}/adjustments`)
        .set(auth(sunriseAdminToken))
        .send({ termId: sunriseTermId, amountKobo: 1_000_00, reason: "First", idempotencyKey: key });
      expect(first.status).toBe(201);

      const second = await request(app.getHttpServer())
        .post(`/api/v1/fees/students/${studentId}/adjustments`)
        .set(auth(sunriseAdminToken))
        .send({ termId: sunriseTermId, amountKobo: 2_000_00, reason: "First", idempotencyKey: key });
      expect(second.status).toBe(409);
      expect(second.body.message).toContain("already used for a different adjustment");

      const adjustmentCount = await prisma.ledgerEntry.count({ where: { studentId, type: "ADJUSTMENT" } });
      expect(adjustmentCount).toBe(1);
    });

    // review round 2 — the REAL load-bearing case for the in-lock
    // pre-check's early return: the cap check runs AFTER the pre-check
    // (never re-checked on a replay) but is computed from an aggregate
    // that, on a SECOND call, already includes the FIRST adjustment. If
    // the first adjustment consumed the entire remaining cap, a replay
    // without the pre-check's early return would see cap = 0 and 400
    // instead of replaying — entirely deterministic, no concurrency
    // needed to prove it (unlike the Promise.all tests above/below,
    // which this exact mutation does NOT reliably fail — see that test's
    // own comment). Mutation-checked: disabling the early return failed
    // this test 3/3 (a 400, not a 201); restored (byte-identical via
    // `diff`), 4/4 passed. docs/DECISIONS.md has the full writeup.
    it("the SAME key replays even when the first adjustment consumed the ENTIRE remaining cap: 201 + Idempotent-Replayed, never a 400 from the cap check", async () => {
      const chargeKobo = 5_000_00;
      const studentId = await createThrowawayStudent(chargeKobo);
      const key = randomUUID();
      const body = { termId: sunriseTermId, amountKobo: chargeKobo, reason: "Consumes the entire cap", idempotencyKey: key };

      const first = await request(app.getHttpServer()).post(`/api/v1/fees/students/${studentId}/adjustments`).set(auth(sunriseAdminToken)).send(body);
      expect(first.status).toBe(201);

      const second = await request(app.getHttpServer()).post(`/api/v1/fees/students/${studentId}/adjustments`).set(auth(sunriseAdminToken)).send(body);
      expect(second.status).toBe(201);
      expect(second.headers["idempotent-replayed"]).toBe("true");
      expect(second.body.id).toBe(first.body.id);

      const adjustmentCount = await prisma.ledgerEntry.count({ where: { studentId, type: "ADJUSTMENT" } });
      expect(adjustmentCount).toBe(1);
    });

    // Mutation-checked manually (see docs/DECISIONS.md, step 6a review
    // round): disabling the in-lock pre-check's early return alone
    // (unique index + P2002 catch left intact) does NOT make THIS test
    // fail — 3/3 fresh repeat runs all passed, because this test's
    // amount (750_00) is small relative to the 10,000_00 cap, so the
    // second call's cap check still passes even without the early
    // return, and the flow reaches insert -> P2002 -> replay regardless.
    // This does NOT mean the early return is merely a performance
    // optimization — see "the SAME key replays even when the first
    // adjustment consumed the ENTIRE remaining cap" below, which the
    // SAME mutation reliably fails (3/3), because that test's amount
    // exhausts the cap and the second call's cap check — which runs
    // BEFORE any insert attempt — rejects it outright. Separately,
    // removing the unique index alone (via a migration-file edit, since
    // globalSetup rebuilds scholametric_test fresh every run) failed
    // this test 3 times cleanly, restored 4/4 — that index + the outer
    // P2002 catch are the backstop for races ACROSS two different
    // students' locks, same reasoning payments.e2e-spec.ts's own
    // identically-shaped test and this file's "Deterministic idempotency
    // proof" precedent already establish.
    it("the SAME key and the SAME student, called truly concurrently: exactly one adjustment is created, the other replays", async () => {
      const studentId = await createThrowawayStudent(10_000_00);
      const key = randomUUID();
      const body = { termId: sunriseTermId, amountKobo: 750_00, reason: "Concurrent", idempotencyKey: key };

      const [first, second] = await Promise.all([
        request(app.getHttpServer()).post(`/api/v1/fees/students/${studentId}/adjustments`).set(auth(sunriseAdminToken)).send(body),
        request(app.getHttpServer()).post(`/api/v1/fees/students/${studentId}/adjustments`).set(auth(sunriseAdminToken)).send(body),
      ]);

      expect([first.status, second.status]).toEqual([201, 201]);
      expect(first.body.id).toBe(second.body.id);
      const replayedFlags = [first.headers["idempotent-replayed"], second.headers["idempotent-replayed"]];
      expect(replayedFlags.filter((flag) => flag === "true")).toHaveLength(1);

      const adjustmentCount = await prisma.ledgerEntry.count({ where: { studentId, type: "ADJUSTMENT" } });
      expect(adjustmentCount).toBe(1);
    });

    it("the SAME key on TWO DIFFERENT students, called concurrently: one succeeds, the loser gets the different-body 409", async () => {
      const studentA = await createThrowawayStudent(10_000_00);
      const studentB = await createThrowawayStudent(10_000_00);
      const key = randomUUID();

      const [resA, resB] = await Promise.all([
        request(app.getHttpServer())
          .post(`/api/v1/fees/students/${studentA}/adjustments`)
          .set(auth(sunriseAdminToken))
          .send({ termId: sunriseTermId, amountKobo: 100_00, reason: "Race", idempotencyKey: key }),
        request(app.getHttpServer())
          .post(`/api/v1/fees/students/${studentB}/adjustments`)
          .set(auth(sunriseAdminToken))
          .send({ termId: sunriseTermId, amountKobo: 100_00, reason: "Race", idempotencyKey: key }),
      ]);

      const statuses = [resA.status, resB.status].sort();
      expect(statuses).toEqual([201, 409]);

      const totalAdjustments = await prisma.ledgerEntry.count({ where: { studentId: { in: [studentA, studentB] }, type: "ADJUSTMENT" } });
      expect(totalAdjustments).toBe(1);
    });

    // review round — the SAME key reused across TWO DIFFERENT ledger
    // entry types for the SAME student: resolveAdjustmentReplay compares
    // `type` (review item 4's cross-type key-reuse case, same as
    // resolvePaymentReplay/resolveRefundReplay), so a key already bound
    // to a PAYMENT is a genuine conflict here, not a coincidence.
    it("the SAME key used for a PAYMENT first, then an ADJUSTMENT: the adjustment 409s and creates nothing", async () => {
      const studentId = await createThrowawayStudent(10_000_00);
      const key = randomUUID();

      const payment = await request(app.getHttpServer())
        .post(`/api/v1/fees/students/${studentId}/payments`)
        .set(auth(sunriseAdminToken))
        .send({ amountKobo: 500_00, method: "CASH", idempotencyKey: key });
      expect(payment.status).toBe(201);

      const adjustment = await request(app.getHttpServer())
        .post(`/api/v1/fees/students/${studentId}/adjustments`)
        .set(auth(sunriseAdminToken))
        .send({ termId: sunriseTermId, amountKobo: 500_00, reason: "Cross-type reuse", idempotencyKey: key });
      expect(adjustment.status).toBe(409);
      expect(adjustment.body.message).toContain("already used for a different adjustment");

      const adjustmentCount = await prisma.ledgerEntry.count({ where: { studentId, type: "ADJUSTMENT" } });
      expect(adjustmentCount).toBe(0);
    });

    // Forces the P2002 recovery branch deterministically, every run, via
    // the SAME shared test seam payments/refunds already use
    // (fees.service.ts's testHookAfterIdempotencyPrecheck) — never
    // relying on real concurrency/timing (see the two Promise.all tests
    // above for that).
    describe("deterministic P2002 recovery (test seam, not a race)", () => {
      let originalHook: typeof FeesService.testHookAfterIdempotencyPrecheck;

      beforeEach(() => {
        originalHook = FeesService.testHookAfterIdempotencyPrecheck;
      });

      afterEach(() => {
        FeesService.testHookAfterIdempotencyPrecheck = originalHook;
      });

      it("matching body: replays 201 (with Idempotent-Replayed) carrying the winning row", async () => {
        const studentId = await createThrowawayStudent(10_000_00);
        const key = randomUUID();
        const body = { termId: sunriseTermId, amountKobo: 321_00, reason: "Deterministic P2002", entryDate: schoolToday() };

        let winningId!: string;
        FeesService.testHookAfterIdempotencyPrecheck = async () => {
          const winning = await prisma.ledgerEntry.create({
            data: {
              schoolId: sunriseId,
              studentId,
              termId: body.termId,
              type: "ADJUSTMENT",
              amountKobo: body.amountKobo,
              reason: body.reason,
              entryDate: new Date(`${body.entryDate}T00:00:00Z`),
              recordedByUserId: sunriseAdminUserId,
              idempotencyKey: key,
            },
          });
          winningId = winning.id;
        };

        const response = await request(app.getHttpServer())
          .post(`/api/v1/fees/students/${studentId}/adjustments`)
          .set(auth(sunriseAdminToken))
          .send({ ...body, idempotencyKey: key });

        expect(response.status).toBe(201);
        expect(response.headers["idempotent-replayed"]).toBe("true");
        expect(response.body.id).toBe(winningId);

        const adjustmentCount = await prisma.ledgerEntry.count({ where: { studentId, type: "ADJUSTMENT" } });
        expect(adjustmentCount).toBe(1);
      });

      it("different body (amount differs): 409s", async () => {
        const studentId = await createThrowawayStudent(10_000_00);
        const key = randomUUID();

        FeesService.testHookAfterIdempotencyPrecheck = async () => {
          await prisma.ledgerEntry.create({
            data: {
              schoolId: sunriseId,
              studentId,
              termId: sunriseTermId,
              type: "ADJUSTMENT",
              amountKobo: 999_00, // deliberately different from the request body below
              reason: "Winning row",
              entryDate: new Date(`${schoolToday()}T00:00:00Z`),
              recordedByUserId: sunriseAdminUserId,
              idempotencyKey: key,
            },
          });
        };

        const response = await request(app.getHttpServer())
          .post(`/api/v1/fees/students/${studentId}/adjustments`)
          .set(auth(sunriseAdminToken))
          .send({ termId: sunriseTermId, amountKobo: 500_00, reason: "Losing request", idempotencyKey: key });

        expect(response.status).toBe(409);

        const adjustmentCount = await prisma.ledgerEntry.count({ where: { studentId, type: "ADJUSTMENT" } });
        expect(adjustmentCount).toBe(1);
      });
    });
  });

  // review item 5, second half — confirmed as a non-issue, not a fix: no
  // code path in this codebase ever hard-deletes or soft-deletes a users
  // row. "Removing" personnel is PersonnelService.update() setting
  // status: DISABLED (a plain column flip) — the row, and therefore
  // LedgerEntry.recordedByUserId's FK target, persists forever. This test
  // confirms that directly rather than asserting it from reading the code.
  describe("a user who has recorded ledger entries can still be deactivated via personnel", () => {
    it("200s — deactivating the recording admin never trips the recordedByUserId FK", async () => {
      const proprietorToken = await loginAs(app, "proprietor@sunrise.test", "sunrise");
      const response = await request(app.getHttpServer())
        .patch(`/api/v1/personnel/${sunriseAdminUserId}`)
        .set(auth(proprietorToken))
        .send({ status: "DISABLED" });
      expect(response.status).toBe(200);

      const entry = await prisma.ledgerEntry.findFirst({ where: { recordedByUserId: sunriseAdminUserId } });
      expect(entry).not.toBeNull();

      // Restore — this admin is a shared seeded fixture other spec files
      // also log in as.
      await prisma.user.update({ where: { id: sunriseAdminUserId }, data: { status: "ACTIVE" } });
    });
  });
});
