import { INestApplication } from "@nestjs/common";
import request from "supertest";
import { MAX_ADJUSTMENT_KOBO, schoolToday } from "@scholametric/shared";
import { createTestApp } from "./utils/create-test-app";
import { loginAs } from "./utils/login";
import { deleteLedgerEntriesForStudents } from "./ledger-test-helpers";
import { PrismaService } from "../src/prisma/prisma.service";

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
      .send({ termId: sunriseTermId, amountKobo: 2_000_00, reason: "PTA discount" });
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
      .send({ termId: sunriseTermId, amountKobo: 8_000_01, reason: "Too much" });
    expect(response.status).toBe(400);
    expect(response.body.message).toContain("exceeds");
  });

  it("400s an amount over MAX_ADJUSTMENT_KOBO regardless of the term cap", async () => {
    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${scratchStudentId}/adjustments`)
      .set(auth(sunriseAdminToken))
      .send({ termId: sunriseTermId, amountKobo: MAX_ADJUSTMENT_KOBO + 1, reason: "Too much" });
    expect(response.status).toBe(400);
  });

  it("400s a missing or blank reason", async () => {
    const missing = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${scratchStudentId}/adjustments`)
      .set(auth(sunriseAdminToken))
      .send({ termId: sunriseTermId, amountKobo: 1_00 });
    expect(missing.status).toBe(400);

    const blank = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${scratchStudentId}/adjustments`)
      .set(auth(sunriseAdminToken))
      .send({ termId: sunriseTermId, amountKobo: 1_00, reason: "   " });
    expect(blank.status).toBe(400);
  });

  it("400s an entryDate in the future", async () => {
    const future = new Date();
    future.setUTCFullYear(future.getUTCFullYear() + 1);
    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${scratchStudentId}/adjustments`)
      .set(auth(sunriseAdminToken))
      .send({ termId: sunriseTermId, amountKobo: 1_00, reason: "Future", entryDate: future.toISOString().slice(0, 10) });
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
      .send({ termId: sunriseTermId, amountKobo: 1_00, reason: "Tomorrow", entryDate: tomorrow });
    expect(response.status).toBe(400);
  });

  // review round 3 — @IsDateString({ strict: true }) alone still accepts a
  // full ISO timestamp; @Matches(/^\d{4}-\d{2}-\d{2}$/) on the DTO is what
  // actually rejects it, before the service's own future-date check ever runs.
  it("400s an entryDate given as a full ISO timestamp, not a date-only string", async () => {
    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${scratchStudentId}/adjustments`)
      .set(auth(sunriseAdminToken))
      .send({ termId: sunriseTermId, amountKobo: 1_00, reason: "Timestamp", entryDate: `${schoolToday()}T00:00:00.000Z` });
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
      .send({ termId: sunriseTermId, amountKobo: 1_00, reason: "Explicit today", entryDate: schoolToday() });
    expect(response.status).toBe(201);
    expect(response.body.entryDate).toBe(schoolToday());

    await deleteLedgerEntriesForStudents(prisma, [student.id]);
    await prisma.student.delete({ where: { id: student.id } });
  });

  it("400s a reason over 500 characters", async () => {
    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${scratchStudentId}/adjustments`)
      .set(auth(sunriseAdminToken))
      .send({ termId: sunriseTermId, amountKobo: 1_00, reason: "x".repeat(501) });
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
      .send({ termId: sunriseTermId, amountKobo: 1_00, reason: "x" });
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
      .send({ termId: sunriseTermId, amountKobo: 9_000_00, reason: "Now within the restored cap" });
    expect(response.status).toBe(201);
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
