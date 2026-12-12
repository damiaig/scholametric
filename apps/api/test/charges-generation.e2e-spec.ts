import { INestApplication } from "@nestjs/common";
import request from "supertest";
import { createTestApp } from "./utils/create-test-app";
import { loginAs } from "./utils/login";
import { deleteLedgerEntriesForStudents } from "./ledger-test-helpers";
import { PrismaService } from "../src/prisma/prisma.service";

// v0.10 step 2 (SPEC_V0.10.md §5/§6) — POST /fees/charges/generate. Every
// sub-describe below builds and tears down its own scratch class arm
// under JSS 3 (free after fee-schedules.e2e-spec.ts's own JSS 3 use,
// which cleans up after itself) so none of these collide with the real
// seeded roster or with each other.
describe("POST /fees/charges/generate (e2e) — SPEC_V0.10.md §5/§6", () => {
  let app: INestApplication;
  let prisma: PrismaService;

  let sunriseAdminToken: string;
  let sunriseProprietorToken: string;
  let sunriseTeacherToken: string;
  let sunriseBursarToken: string;
  let hillcrestAdminToken: string;

  let sunriseId: string;
  let sunriseSessionId: string;
  let sunriseTermId: string;
  let jss3LevelId: string;
  let sunriseAdminUserId: string;

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  let admissionCounter = 8100;
  function nextAdmissionNumber(): string {
    admissionCounter += 1;
    return `SUN/2026/${admissionCounter}`;
  }

  async function createScratchStudent(classArmId: string, residency: "DAY" | "BOARDING", status: "ACTIVE" | "WITHDRAWN" = "ACTIVE") {
    const admissionNumber = nextAdmissionNumber();
    const student = await prisma.student.create({
      data: {
        schoolId: sunriseId,
        admissionNumber,
        firstName: "Scratch",
        lastName: `Gen${admissionCounter}`,
        gender: "MALE",
        dateOfBirth: new Date(Date.UTC(2015, 0, 1)),
        guardianName: "Scratch Household",
        guardianPhone: "+2348011112222",
        residency,
        status,
      },
    });
    await prisma.studentEnrollment.create({
      data: { schoolId: sunriseId, studentId: student.id, classArmId, sessionId: sunriseSessionId },
    });
    return student;
  }

  async function createScratchArm(name: string) {
    return prisma.classArm.create({ data: { schoolId: sunriseId, classLevelId: jss3LevelId, name } });
  }

  async function createScratchSchedule(classArmId: string, residency: "DAY" | "BOARDING", items: { name: string; amountKobo: number }[]) {
    const schedule = await prisma.feeSchedule.create({
      data: { schoolId: sunriseId, termId: sunriseTermId, classLevelId: jss3LevelId, residency },
    });
    await prisma.feeScheduleItem.createMany({
      data: items.map((item, index) => ({ schoolId: sunriseId, scheduleId: schedule.id, name: item.name, amountKobo: item.amountKobo, position: index })),
    });
    // Not used for matching directly (schedules are matched by classLevelId,
    // not classArmId) — classArmId is accepted only to keep callers honest
    // about which arm a schedule is meant to back in this file's fixtures.
    void classArmId;
    return schedule;
  }

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);

    sunriseAdminToken = await loginAs(app, "admin@sunrise.test", "sunrise");
    sunriseProprietorToken = await loginAs(app, "proprietor@sunrise.test", "sunrise");
    sunriseTeacherToken = await loginAs(app, "teacher@sunrise.test", "sunrise");
    sunriseBursarToken = await loginAs(app, "bursar@sunrise.test", "sunrise");
    hillcrestAdminToken = await loginAs(app, "admin@hillcrest.test", "hillcrest");

    const sunrise = await prisma.school.findUniqueOrThrow({ where: { slug: "sunrise" } });
    sunriseId = sunrise.id;
    await prisma.school.update({ where: { id: sunriseId }, data: { hasBoarding: true } });

    const sunriseSession = await prisma.academicSession.findFirstOrThrow({ where: { schoolId: sunriseId, isCurrent: true } });
    sunriseSessionId = sunriseSession.id;
    sunriseTermId = (await prisma.term.findFirstOrThrow({ where: { sessionId: sunriseSession.id, name: "FIRST" } })).id;
    jss3LevelId = (await prisma.classLevel.findFirstOrThrow({ where: { schoolId: sunriseId, name: "JSS 3" } })).id;
    sunriseAdminUserId = (await prisma.user.findFirstOrThrow({ where: { schoolId: sunriseId, email: "admin@sunrise.test" } })).id;
  });

  afterAll(async () => {
    // review round 5 — the leak assertion below now runs inside try,
    // with app.close() in finally: a thrown leak error must never also
    // leave the Nest app/DB pool connection open behind it.
    try {
      // v0.10 step 2 review round 4 PROVE (2026-12-11) — per-file leak
      // assertion: every describe above that uses the real jss3LevelId
      // (via createScratchSchedule/cleanupFixture) has its own guaranteed
      // afterAll cleanup, and the "genuinely unexpected per-student error"
      // fixture now uses its own scratch level entirely — so by the time
      // this outer afterAll runs (after every nested describe's own), zero
      // fee_schedule rows should remain under the real JSS 3 level. See
      // also test/global-teardown.ts for the whole-suite backstop.
      const leaked = await prisma.feeSchedule.findMany({ where: { schoolId: sunriseId, classLevelId: jss3LevelId } });
      if (leaked.length > 0) {
        throw new Error(
          `charges-generation.e2e-spec.ts leaked fee_schedule row(s) under the real JSS 3 class level: ${leaked.map((s) => `${s.id} (term ${s.termId}, residency ${s.residency})`).join(", ")}`,
        );
      }
    } finally {
      await app.close();
    }
  });

  // Cleans up a (arm, schedules, students, enrollments, ledger entries)
  // fixture fully — ledger_entries goes through the test-only
  // session_replication_role helper (review item 5), BEFORE the students
  // it references are deleted (their FK would otherwise block the delete).
  async function cleanupFixture(armId: string, studentIds: string[]) {
    await deleteLedgerEntriesForStudents(prisma, studentIds);
    await prisma.studentEnrollment.deleteMany({ where: { studentId: { in: studentIds } } });
    await prisma.student.deleteMany({ where: { id: { in: studentIds } } });
    const schedules = await prisma.feeSchedule.findMany({ where: { schoolId: sunriseId, classLevelId: jss3LevelId } });
    const scheduleIds = schedules.map((s) => s.id);
    await prisma.feeScheduleItem.deleteMany({ where: { scheduleId: { in: scheduleIds } } });
    await prisma.feeSchedule.deleteMany({ where: { id: { in: scheduleIds } } });
    await prisma.classArm.delete({ where: { id: armId } });
  }

  describe("single-student calls", () => {
    let armId: string;
    let dayItemIds: string[];
    let dayStudent: { id: string };
    let bursarGenStudent: { id: string };
    let noEnrollmentStudent: { id: string };
    let withdrawnStudent: { id: string };

    beforeAll(async () => {
      const arm = await createScratchArm("Gen Single");
      armId = arm.id;
      const daySchedule = await createScratchSchedule(armId, "DAY", [
        { name: "Tuition", amountKobo: 5_000_00 },
        { name: "Books", amountKobo: 1_000_00 },
      ]);
      dayItemIds = (await prisma.feeScheduleItem.findMany({ where: { scheduleId: daySchedule.id } })).map((i) => i.id);
      // A BOARDING schedule too (different items from DAY's), so the
      // scheduleChanged test below actually exercises "switched to a
      // DIFFERENT schedule that exists," not "switched to a residency
      // with no schedule at all" (that's the unmatched case, via
      // noEnrollmentStudent, which never reaches the schedule lookup).
      await createScratchSchedule(armId, "BOARDING", [{ name: "Boarding fee", amountKobo: 10_000_00 }]);

      dayStudent = await createScratchStudent(armId, "DAY");
      bursarGenStudent = await createScratchStudent(armId, "DAY");
      withdrawnStudent = await createScratchStudent(armId, "DAY", "WITHDRAWN");
      // Never enrolled anywhere — created directly, no studentEnrollment row.
      const admissionNumber = nextAdmissionNumber();
      noEnrollmentStudent = await prisma.student.create({
        data: {
          schoolId: sunriseId,
          admissionNumber,
          firstName: "Scratch",
          lastName: "NoEnrollment",
          gender: "FEMALE",
          dateOfBirth: new Date(Date.UTC(2015, 0, 1)),
          guardianName: "Scratch Household",
          guardianPhone: "+2348011113333",
          residency: "DAY",
        },
      });
    });

    afterAll(async () => {
      await cleanupFixture(armId, [dayStudent.id, bursarGenStudent.id, withdrawnStudent.id, noEnrollmentStudent.id]);
    });

    it("201s for a BURSAR — generation is Bursar/Admin/Proprietor, per §5's table (unlike adjustments)", async () => {
      const response = await request(app.getHttpServer())
        .post("/api/v1/fees/charges/generate")
        .set(auth(sunriseBursarToken))
        .send({ termId: sunriseTermId, studentId: bursarGenStudent.id });
      expect(response.status).toBe(201);
    });

    it("201s and charges every item on the happy path", async () => {
      const response = await request(app.getHttpServer())
        .post("/api/v1/fees/charges/generate")
        .set(auth(sunriseAdminToken))
        .send({ termId: sunriseTermId, studentId: dayStudent.id });
      expect(response.status).toBe(201);
      expect(response.body.id).toBe(dayStudent.id);
      expect(response.body.created).toEqual([{ studentId: dayStudent.id, count: 2 }]);

      const charges = await prisma.ledgerEntry.findMany({ where: { studentId: dayStudent.id, type: "CHARGE" } });
      expect(charges).toHaveLength(2);
      expect(charges.map((c) => c.scheduleItemId).sort()).toEqual([...dayItemIds].sort());
    });

    it("409s a double-click resubmit (alreadyComplete) — no duplicate charges created", async () => {
      const response = await request(app.getHttpServer())
        .post("/api/v1/fees/charges/generate")
        .set(auth(sunriseAdminToken))
        .send({ termId: sunriseTermId, studentId: dayStudent.id });
      expect(response.status).toBe(409);
      expect(response.body.message).toContain("already charged");

      const charges = await prisma.ledgerEntry.count({ where: { studentId: dayStudent.id, type: "CHARGE" } });
      expect(charges).toBe(2);
    });

    it("409s scheduleChanged once the student's residency switches away from the schedule they were charged under — issued charges are untouched", async () => {
      await request(app.getHttpServer())
        .patch(`/api/v1/students/${dayStudent.id}/residency`)
        .set(auth(sunriseAdminToken))
        .send({ residency: "BOARDING" });

      const response = await request(app.getHttpServer())
        .post("/api/v1/fees/charges/generate")
        .set(auth(sunriseAdminToken))
        .send({ termId: sunriseTermId, studentId: dayStudent.id });
      expect(response.status).toBe(409);
      expect(response.body.message).toContain("changed after charges were generated");

      // The original DAY charges stand, untouched. A BOARDING schedule
      // DOES exist in this arm (added above specifically so this test
      // exercises "switched to a different real schedule," not
      // "switched to a residency with no schedule at all") — the point
      // is that generate still creates nothing from it, because charges
      // already exist for this term under a different schedule.
      const charges = await prisma.ledgerEntry.findMany({ where: { studentId: dayStudent.id, type: "CHARGE" } });
      expect(charges).toHaveLength(2);
      expect(charges.map((c) => c.scheduleItemId).sort()).toEqual([...dayItemIds].sort());

      await request(app.getHttpServer())
        .patch(`/api/v1/students/${dayStudent.id}/residency`)
        .set(auth(sunriseAdminToken))
        .send({ residency: "DAY" });
    });

    it("400s unmatched — no schedule for this residency in this class level/term", async () => {
      const response = await request(app.getHttpServer())
        .post("/api/v1/fees/charges/generate")
        .set(auth(sunriseAdminToken))
        .send({ termId: sunriseTermId, studentId: noEnrollmentStudent.id });
      expect(response.status).toBe(400);
      expect(response.body.message).toContain("No fee schedule matches");
    });

    it("400s skippedInactive — a WITHDRAWN student cannot be charged", async () => {
      const response = await request(app.getHttpServer())
        .post("/api/v1/fees/charges/generate")
        .set(auth(sunriseAdminToken))
        .send({ termId: sunriseTermId, studentId: withdrawnStudent.id });
      expect(response.status).toBe(400);
      expect(response.body.message).toContain("not active");
    });

    it("401s unauthenticated", async () => {
      const response = await request(app.getHttpServer())
        .post("/api/v1/fees/charges/generate")
        .send({ termId: sunriseTermId, studentId: dayStudent.id });
      expect(response.status).toBe(401);
    });

    it("403s a TEACHER", async () => {
      const response = await request(app.getHttpServer())
        .post("/api/v1/fees/charges/generate")
        .set(auth(sunriseTeacherToken))
        .send({ termId: sunriseTermId, studentId: dayStudent.id });
      expect(response.status).toBe(403);
    });

    it("404s cross-tenant: Hillcrest's admin cannot generate against Sunrise's term/student", async () => {
      const response = await request(app.getHttpServer())
        .post("/api/v1/fees/charges/generate")
        .set(auth(hillcrestAdminToken))
        .send({ termId: sunriseTermId, studentId: dayStudent.id });
      expect(response.status).toBe(404);
    });

    it("400s a payload with both classArmId and studentId, or neither", async () => {
      const both = await request(app.getHttpServer())
        .post("/api/v1/fees/charges/generate")
        .set(auth(sunriseAdminToken))
        .send({ termId: sunriseTermId, studentId: dayStudent.id, classArmId: armId });
      expect(both.status).toBe(400);

      const neither = await request(app.getHttpServer())
        .post("/api/v1/fees/charges/generate")
        .set(auth(sunriseAdminToken))
        .send({ termId: sunriseTermId });
      expect(neither.status).toBe(400);
    });
  });

  describe("class-arm (batch) calls — a report, never a single error for the whole batch", () => {
    let armId: string;
    let dayStudent: { id: string };
    let boardingStudent: { id: string };
    let withdrawnStudent: { id: string };

    beforeAll(async () => {
      const arm = await createScratchArm("Gen Batch");
      armId = arm.id;
      await createScratchSchedule(armId, "DAY", [{ name: "Tuition", amountKobo: 3_000_00 }]);
      // Deliberately no BOARDING schedule — the boarding student below is
      // the unmatched case.

      dayStudent = await createScratchStudent(armId, "DAY");
      boardingStudent = await createScratchStudent(armId, "BOARDING");
      withdrawnStudent = await createScratchStudent(armId, "DAY", "WITHDRAWN");
    });

    afterAll(async () => {
      await cleanupFixture(armId, [dayStudent.id, boardingStudent.id, withdrawnStudent.id]);
    });

    it("reports created/unmatched/skippedInactive in one call, HTTP success regardless of mix", async () => {
      const response = await request(app.getHttpServer())
        .post("/api/v1/fees/charges/generate")
        .set(auth(sunriseProprietorToken))
        .send({ termId: sunriseTermId, classArmId: armId });

      expect(response.status).toBe(201);
      expect(response.body.id).toBe(armId);
      expect(response.body.created).toEqual([{ studentId: dayStudent.id, count: 1 }]);
      expect(response.body.unmatched).toEqual([boardingStudent.id]);
      expect(response.body.skippedInactive).toEqual([withdrawnStudent.id]);
      expect(response.body.scheduleChanged).toEqual([]);
      expect(response.body.failed).toEqual([]);
    });

    it("a second call for the same arm moves the already-charged student into alreadyComplete, never erroring the batch", async () => {
      const response = await request(app.getHttpServer())
        .post("/api/v1/fees/charges/generate")
        .set(auth(sunriseProprietorToken))
        .send({ termId: sunriseTermId, classArmId: armId });

      expect(response.status).toBe(201);
      expect(response.body.created).toEqual([]);
      expect(response.body.alreadyComplete).toEqual([dayStudent.id]);
    });

    it("an audit_logs row is written keyed by the class arm's own id, not a fabricated one", async () => {
      const auditRow = await prisma.auditLog.findFirst({
        where: { schoolId: sunriseId, entityType: "ledgerEntry", action: "ledgerEntry.generate", entityId: armId },
        orderBy: { createdAt: "desc" },
      });
      expect(auditRow).not.toBeNull();
    });
  });

  // v0.10 step 2 review — a TRUE double-click: two simultaneous requests
  // for the SAME student, not two sequential ones (the "409s a
  // double-click resubmit" test above only proves the second of two
  // SEQUENTIAL calls is refused). The per-student advisory lock
  // (studentLockKey, acquired as the FIRST statement in
  // generateChargesForOneStudent) must serialize these two concurrent
  // transactions rather than let them race past each other's reads.
  describe("concurrency — two simultaneous generate calls for the SAME student never double-charge", () => {
    let armId: string;
    let itemIds: string[];
    let student: { id: string };

    beforeAll(async () => {
      const arm = await createScratchArm("Gen Double-Click");
      armId = arm.id;
      const schedule = await createScratchSchedule(armId, "DAY", [
        { name: "Tuition", amountKobo: 4_000_00 },
        { name: "Levy", amountKobo: 500_00 },
      ]);
      itemIds = (await prisma.feeScheduleItem.findMany({ where: { scheduleId: schedule.id } })).map((i) => i.id);
      student = await createScratchStudent(armId, "DAY");
    });

    afterAll(async () => {
      await cleanupFixture(armId, [student.id]);
    });

    it("exactly one set of charges exists afterward, and the two responses are never both 201", async () => {
      const [first, second] = await Promise.all([
        request(app.getHttpServer())
          .post("/api/v1/fees/charges/generate")
          .set(auth(sunriseAdminToken))
          .send({ termId: sunriseTermId, studentId: student.id }),
        request(app.getHttpServer())
          .post("/api/v1/fees/charges/generate")
          .set(auth(sunriseAdminToken))
          .send({ termId: sunriseTermId, studentId: student.id }),
      ]);

      // The lock serializes the two transactions — whichever runs second
      // sees the first's committed charges and lands in alreadyComplete
      // (409), never a second "created" (201). Both landing on 201 would
      // mean the lock failed to serialize them at all.
      const statuses = [first.status, second.status].sort();
      expect(statuses).toEqual([201, 409]);

      const charges = await prisma.ledgerEntry.findMany({ where: { studentId: student.id, type: "CHARGE" } });
      expect(charges).toHaveLength(2);
      expect(charges.map((c) => c.scheduleItemId).sort()).toEqual([...itemIds].sort());
    });
  });

  describe("concurrency — a schedule item delete waits on a generation reading it FOR KEY SHARE, then gets a clean 409", () => {
    let armId: string;
    let scheduleId: string;
    let keepItemId: string;
    let targetItemId: string;
    let student: { id: string };

    beforeAll(async () => {
      const arm = await createScratchArm("Gen FK Race");
      armId = arm.id;
      const schedule = await createScratchSchedule(armId, "DAY", [
        { name: "Keep", amountKobo: 1_000_00 },
        { name: "Target", amountKobo: 2_000_00 },
      ]);
      scheduleId = schedule.id;
      const items = await prisma.feeScheduleItem.findMany({ where: { scheduleId }, orderBy: { position: "asc" } });
      keepItemId = items[0].id;
      targetItemId = items[1].id;
      student = await createScratchStudent(armId, "DAY");
    });

    afterAll(async () => {
      await cleanupFixture(armId, [student.id]);
    });

    it("never produces a 500 on either side; the delete either succeeds cleanly or 409s once a charge exists", async () => {
      // Deterministic simulation of the real race: hold the SAME
      // FOR KEY SHARE lock generateChargesForOneStudent takes, open across
      // an await boundary, then fire the real PATCH deleting the item
      // while the lock is held — proving the DB-level mechanism the
      // production code relies on (not just asserting it by code review).
      let releaseHold!: () => void;
      const heldUntilReleased = new Promise<void>((resolve) => {
        releaseHold = resolve;
      });

      const holdPromise = prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM fee_schedule_items WHERE id = ${targetItemId}::uuid FOR KEY SHARE`;
        await heldUntilReleased;
        await tx.ledgerEntry.create({
          data: {
            schoolId: sunriseId,
            studentId: student.id,
            termId: sunriseTermId,
            type: "CHARGE",
            amountKobo: 2_000_00,
            scheduleItemId: targetItemId,
            entryDate: new Date("2026-01-01T00:00:00Z"),
            recordedByUserId: sunriseAdminUserId,
          },
        });
      });

      // Give the hold a moment to actually acquire the lock before the
      // delete fires.
      await new Promise((resolve) => setTimeout(resolve, 50));

      const deletePromise = request(app.getHttpServer())
        .patch(`/api/v1/fees/schedules/${scheduleId}`)
        .set(auth(sunriseAdminToken))
        .send({ items: [{ id: keepItemId, name: "Keep", amountKobo: 1_000_00 }] }); // omits targetItemId -> delete

      // The delete should still be blocked right now, waiting on the lock.
      await new Promise((resolve) => setTimeout(resolve, 150));

      releaseHold();
      await holdPromise;
      const deleteResponse = await deletePromise;

      expect(deleteResponse.status).toBe(409);
      expect(deleteResponse.body.message).toContain("charges against it");

      const itemStillExists = await prisma.feeScheduleItem.findUnique({ where: { id: targetItemId } });
      expect(itemStillExists).not.toBeNull();
      const charge = await prisma.ledgerEntry.findFirst({ where: { scheduleItemId: targetItemId, studentId: student.id } });
      expect(charge).not.toBeNull();
    });
  });

  // review item 6 / review round 3's extra test — the student's CURRENT
  // enrollment (JSS 3, this file's usual arms) must NOT be what resolves
  // their class level when generating charges for a term that belongs to
  // an EARLIER, non-current session. If the service used the current
  // enrollment regardless of which session the target term is in, this
  // would resolve to JSS 3 + the earlier term (no such schedule exists)
  // and 400 as unmatched; using the student's enrollment in the TERM'S
  // OWN session (JSS 2, correctly) finds the real schedule instead.
  describe("charge generation resolves class level via the TERM'S OWN session enrollment, not the student's current one", () => {
    let earlierSessionId: string;
    let earlierTermId: string;
    let earlierArmId: string;
    let currentArmId: string;
    let earlierItemIds: string[];
    let student: { id: string };
    const createdSessionIds: string[] = [];

    beforeAll(async () => {
      const jss2LevelId = (await prisma.classLevel.findFirstOrThrow({ where: { schoolId: sunriseId, name: "JSS 2" } })).id;

      const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const earlierSession = await prisma.academicSession.create({
        data: { schoolId: sunriseId, name: `E2E-GenEarlier-${stamp}`, startsOn: new Date("2024-09-01"), endsOn: new Date("2024-12-01"), isCurrent: false },
      });
      earlierSessionId = earlierSession.id;
      createdSessionIds.push(earlierSessionId);
      const earlierTerm = await prisma.term.create({
        data: { schoolId: sunriseId, sessionId: earlierSessionId, name: "FIRST", startsOn: earlierSession.startsOn, endsOn: earlierSession.endsOn },
      });
      earlierTermId = earlierTerm.id;

      const earlierArm = await prisma.classArm.create({ data: { schoolId: sunriseId, classLevelId: jss2LevelId, name: "Gen Earlier Session" } });
      earlierArmId = earlierArm.id;
      const earlierSchedule = await prisma.feeSchedule.create({
        data: { schoolId: sunriseId, termId: earlierTermId, classLevelId: jss2LevelId, residency: "DAY" },
      });
      await prisma.feeScheduleItem.createMany({
        data: [{ name: "JSS2 Tuition", amountKobo: 2_000_00, position: 0 }].map((item) => ({ ...item, schoolId: sunriseId, scheduleId: earlierSchedule.id })),
      });
      earlierItemIds = (await prisma.feeScheduleItem.findMany({ where: { scheduleId: earlierSchedule.id } })).map((i) => i.id);

      // The student's CURRENT enrollment: the usual JSS 3 "Gen Single"-
      // style arm, under the CURRENT session — a different class level
      // from the earlier arm above, so a wrong lookup is immediately
      // visible (unmatched) rather than coincidentally still correct.
      const currentArm = await createScratchArm("Gen Current For Earlier Test");
      currentArmId = currentArm.id;

      student = await createScratchStudent(currentArmId, "DAY"); // enrolls into the CURRENT session via currentArmId
      // A SECOND enrollment for the SAME student, in the EARLIER session,
      // via the earlier arm — StudentEnrollment is unique per (student,
      // session), so this does not conflict with the current-session one.
      await prisma.studentEnrollment.create({
        data: { schoolId: sunriseId, studentId: student.id, classArmId: earlierArmId, sessionId: earlierSessionId },
      });
    });

    afterAll(async () => {
      await deleteLedgerEntriesForStudents(prisma, [student.id]);
      await prisma.studentEnrollment.deleteMany({ where: { studentId: student.id } });
      await prisma.student.delete({ where: { id: student.id } });
      await prisma.classArm.delete({ where: { id: currentArmId } });
      await prisma.feeScheduleItem.deleteMany({ where: { scheduleId: { in: await prisma.feeSchedule.findMany({ where: { termId: earlierTermId } }).then((s) => s.map((x) => x.id)) } } });
      await prisma.feeSchedule.deleteMany({ where: { termId: earlierTermId } });
      await prisma.classArm.delete({ where: { id: earlierArmId } });
      await prisma.term.delete({ where: { id: earlierTermId } });
      await prisma.academicSession.deleteMany({ where: { id: { in: createdSessionIds } } });
    });

    it("201s and charges under the EARLIER session's class level, not the student's current one", async () => {
      const response = await request(app.getHttpServer())
        .post("/api/v1/fees/charges/generate")
        .set(auth(sunriseAdminToken))
        .send({ termId: earlierTermId, studentId: student.id });
      expect(response.status).toBe(201);
      expect(response.body.created).toEqual([{ studentId: student.id, count: 1 }]);

      const charges = await prisma.ledgerEntry.findMany({ where: { studentId: student.id, termId: earlierTermId, type: "CHARGE" } });
      expect(charges).toHaveLength(1);
      expect(charges[0].scheduleItemId).toBe(earlierItemIds[0]);
    });
  });

  // review round 3's other extra test — an unexpected (non-lock) failure
  // for ONE student in a class-arm batch must not abort the whole batch:
  // the OTHER student in the same call still gets charged. Forced via a
  // fee_schedule_item with amount_kobo = 0, seeded directly via Prisma
  // (bypassing the DTO's @IsPositive, which the real create/update
  // endpoints always enforce) so the CHARGE insert for that one student
  // trips the ledger_entries_type_shape_chk CHECK constraint (amount_kobo
  // > 0) — a genuine DB error that is not a lock-contention shape, so
  // FeesService's catch logs it and buckets it as "failed" rather than
  // rethrowing and aborting dayStudent's own charge in the same call.
  describe("a genuinely unexpected per-student error during batch generation does not abort the rest of the batch", () => {
    let scratchLevelId: string;
    let armId: string;
    let dayStudent: { id: string };
    let boardingStudent: { id: string };

    // v0.10 step 2 review round 4 PROVE (2026-12-11) — this fixture calls
    // POST /fees/charges/generate, which resolves a schedule via
    // enrollment.classArm.classLevelId — so, unlike every OTHER fixture
    // touched this round, its class ARM must also live on the scratch
    // level, not just its schedules. Does not reuse the shared
    // createScratchArm/createScratchSchedule/cleanupFixture helpers
    // above, since those hardcode the real jss3LevelId.
    beforeAll(async () => {
      const level = await prisma.classLevel.create({ data: { schoolId: sunriseId, name: "Gen Partial Failure Scratch Level", rank: 904 } });
      scratchLevelId = level.id;

      const arm = await prisma.classArm.create({ data: { schoolId: sunriseId, classLevelId: scratchLevelId, name: "Gen Partial Failure" } });
      armId = arm.id;

      const daySchedule = await prisma.feeSchedule.create({
        data: { schoolId: sunriseId, termId: sunriseTermId, classLevelId: scratchLevelId, residency: "DAY" },
      });
      await prisma.feeScheduleItem.create({
        data: { schoolId: sunriseId, scheduleId: daySchedule.id, name: "Tuition", amountKobo: 3_000_00, position: 0 },
      });

      const corruptSchedule = await prisma.feeSchedule.create({
        data: { schoolId: sunriseId, termId: sunriseTermId, classLevelId: scratchLevelId, residency: "BOARDING" },
      });
      await prisma.feeScheduleItem.create({
        data: { schoolId: sunriseId, scheduleId: corruptSchedule.id, name: "Corrupt (zero amount)", amountKobo: 0, position: 0 },
      });

      dayStudent = await createScratchStudent(armId, "DAY");
      boardingStudent = await createScratchStudent(armId, "BOARDING");
    });

    afterAll(async () => {
      // Delete order: ledger entries first (unblocks the scheduleItem and
      // student FKs), then enrollments/students, items, schedules, the
      // arm, and finally the scratch class level itself.
      const studentIds = [dayStudent.id, boardingStudent.id];
      await deleteLedgerEntriesForStudents(prisma, studentIds);
      await prisma.studentEnrollment.deleteMany({ where: { studentId: { in: studentIds } } });
      await prisma.student.deleteMany({ where: { id: { in: studentIds } } });
      const schedules = await prisma.feeSchedule.findMany({ where: { schoolId: sunriseId, classLevelId: scratchLevelId } });
      await prisma.feeScheduleItem.deleteMany({ where: { scheduleId: { in: schedules.map((s) => s.id) } } });
      await prisma.feeSchedule.deleteMany({ where: { id: { in: schedules.map((s) => s.id) } } });
      await prisma.classArm.delete({ where: { id: armId } });
      await prisma.classLevel.delete({ where: { id: scratchLevelId } });
    });

    it("buckets the broken student as failed, charges the healthy one, and the call never 500s", async () => {
      const response = await request(app.getHttpServer())
        .post("/api/v1/fees/charges/generate")
        .set(auth(sunriseProprietorToken))
        .send({ termId: sunriseTermId, classArmId: armId });

      expect(response.status).toBe(201);
      expect(response.body.created).toEqual([{ studentId: dayStudent.id, count: 1 }]);
      expect(response.body.failed).toEqual([boardingStudent.id]);

      const dayCharge = await prisma.ledgerEntry.findFirst({ where: { studentId: dayStudent.id, type: "CHARGE" } });
      expect(dayCharge).not.toBeNull();
      const boardingCharge = await prisma.ledgerEntry.findFirst({ where: { studentId: boardingStudent.id, type: "CHARGE" } });
      expect(boardingCharge).toBeNull();
    });
  });
});
