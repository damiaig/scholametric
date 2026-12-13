import { INestApplication } from "@nestjs/common";
import request from "supertest";
import { createTestApp } from "./utils/create-test-app";
import { loginAs } from "./utils/login";
import { PrismaService } from "../src/prisma/prisma.service";

// v0.10 step 1 (SPEC_V0.10.md §4/§5) — schedule CRUD, residency, and
// hasBoarding. Uses JSS 2 for every mutation test (not JSS 1, which
// prisma/seed.ts already seeds a DAY + BOARDING schedule for) so this
// file's created rows never collide with the seeded ones another file
// might read.
describe("Fee schedules + residency + hasBoarding (e2e) — SPEC_V0.10.md §4/§5", () => {
  let app: INestApplication;
  let prisma: PrismaService;

  let sunriseAdminToken: string;
  let sunriseProprietorToken: string;
  let sunriseTeacherToken: string;
  let sunriseBursarToken: string;
  let hillcrestAdminToken: string;

  let sunriseId: string;
  let sunriseTermId: string;
  let jss2LevelId: string;
  let scratchStudentId: string;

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
    const sunriseSession = await prisma.academicSession.findFirstOrThrow({ where: { schoolId: sunriseId, isCurrent: true } });
    sunriseTermId = (await prisma.term.findFirstOrThrow({ where: { sessionId: sunriseSession.id, name: "FIRST" } })).id;
    jss2LevelId = (await prisma.classLevel.findFirstOrThrow({ where: { schoolId: sunriseId, name: "JSS 2" } })).id;
    // Explicitly a DAY student — prisma/seed.ts already seeds 3 BOARDING
    // students at Sunrise, so a bare findFirst here could land on one of
    // those and throw off this file's own "exactly 1 boarding student"
    // counts below.
    scratchStudentId = (await prisma.student.findFirstOrThrow({ where: { schoolId: sunriseId, residency: "DAY" } })).id;
  });

  afterAll(async () => {
    // review round 5 — cleanup and the leak assertion below now run
    // inside try, with app.close() in finally: a thrown leak error must
    // never also leave the Nest app/DB pool connection open behind it.
    try {
      // Undo this file's own residency/hasBoarding writes on the shared
      // scratch student and school — same reasoning as grade-boundaries.
      // e2e-spec.ts's own afterAll restoring the seeded WAEC set.
      await prisma.student.update({ where: { id: scratchStudentId }, data: { residency: "DAY" } });
      await prisma.school.update({ where: { id: sunriseId }, data: { hasBoarding: true } });
      const schedules = await prisma.feeSchedule.findMany({ where: { schoolId: sunriseId, classLevelId: jss2LevelId } });
      await prisma.feeScheduleItem.deleteMany({ where: { scheduleId: { in: schedules.map((s) => s.id) } } });
      await prisma.feeSchedule.deleteMany({ where: { id: { in: schedules.map((s) => s.id) } } });

      // v0.10 step 2 review round 4 PROVE (2026-12-11) — per-file leak
      // assertion: nothing in this file should ever create a fee_schedule
      // under the real JSS 3 class level ("404s an item id..." above and
      // "DTO bounds and cross-item validation" below both now use their own
      // scratch levels / clean up every test via afterEach). See also
      // test/global-teardown.ts for the whole-suite backstop.
      const realJss3LevelId = (await prisma.classLevel.findFirstOrThrow({ where: { schoolId: sunriseId, name: "JSS 3" } })).id;
      const leaked = await prisma.feeSchedule.findMany({ where: { schoolId: sunriseId, classLevelId: realJss3LevelId } });
      if (leaked.length > 0) {
        throw new Error(
          `fee-schedules.e2e-spec.ts leaked fee_schedule row(s) under the real JSS 3 class level: ${leaked.map((s) => `${s.id} (term ${s.termId}, residency ${s.residency})`).join(", ")}`,
        );
      }
    } finally {
      await app.close();
    }
  });

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  describe("POST /fees/schedules", () => {
    it("SCHOOL_ADMIN creates a DAY schedule with items", async () => {
      const response = await request(app.getHttpServer())
        .post("/api/v1/fees/schedules")
        .set(auth(sunriseAdminToken))
        .send({
          termId: sunriseTermId,
          classLevelId: jss2LevelId,
          residency: "DAY",
          items: [
            { name: "Tuition", amountKobo: 10_000_00 },
            { name: "PTA levy", amountKobo: 500_00 },
          ],
        });

      expect(response.status).toBe(201);
      expect(response.body.items).toHaveLength(2);
      expect(response.body.items[0]).toMatchObject({ name: "Tuition", amountKobo: 10_000_00, position: 0 });
    });

    it("400s on a non-positive amount", async () => {
      const response = await request(app.getHttpServer())
        .post("/api/v1/fees/schedules")
        .set(auth(sunriseAdminToken))
        .send({ termId: sunriseTermId, classLevelId: jss2LevelId, residency: "BOARDING", items: [{ name: "Tuition", amountKobo: 0 }] });
      expect(response.status).toBe(400);
    });

    it("400s on an amount over MAX_FEE_ITEM_KOBO", async () => {
      const response = await request(app.getHttpServer())
        .post("/api/v1/fees/schedules")
        .set(auth(sunriseAdminToken))
        .send({ termId: sunriseTermId, classLevelId: jss2LevelId, residency: "BOARDING", items: [{ name: "Tuition", amountKobo: 1_000_000_01 }] });
      expect(response.status).toBe(400);
    });

    it("401s unauthenticated", async () => {
      const response = await request(app.getHttpServer())
        .post("/api/v1/fees/schedules")
        .send({ termId: sunriseTermId, classLevelId: jss2LevelId, residency: "DAY", items: [{ name: "Tuition", amountKobo: 1000 }] });
      expect(response.status).toBe(401);
    });

    it("403s a TEACHER and a BURSAR (write is Admin/Proprietor only)", async () => {
      for (const token of [sunriseTeacherToken, sunriseBursarToken]) {
        const response = await request(app.getHttpServer())
          .post("/api/v1/fees/schedules")
          .set(auth(token))
          .send({ termId: sunriseTermId, classLevelId: jss2LevelId, residency: "DAY", items: [{ name: "Tuition", amountKobo: 1000 }] });
        expect(response.status).toBe(403);
      }
    });

    it("404s cross-tenant: Hillcrest's admin cannot create a schedule against Sunrise's term/class level", async () => {
      const response = await request(app.getHttpServer())
        .post("/api/v1/fees/schedules")
        .set(auth(hillcrestAdminToken))
        .send({ termId: sunriseTermId, classLevelId: jss2LevelId, residency: "DAY", items: [{ name: "Tuition", amountKobo: 1000 }] });
      expect(response.status).toBe(404);
    });

    it("409s a duplicate (school, term, class level, residency)", async () => {
      const body = { termId: sunriseTermId, classLevelId: jss2LevelId, residency: "DAY", items: [{ name: "Tuition", amountKobo: 1000 }] };
      const first = await request(app.getHttpServer()).post("/api/v1/fees/schedules").set(auth(sunriseProprietorToken)).send(body);
      expect(first.status).toBe(409); // the earlier test already created the DAY schedule for this level
    });

    it("400s a BOARDING schedule while the school's hasBoarding flag is off", async () => {
      await prisma.school.update({ where: { id: sunriseId }, data: { hasBoarding: false } });
      const response = await request(app.getHttpServer())
        .post("/api/v1/fees/schedules")
        .set(auth(sunriseProprietorToken))
        .send({ termId: sunriseTermId, classLevelId: jss2LevelId, residency: "BOARDING", items: [{ name: "Boarding", amountKobo: 1000 }] });
      expect(response.status).toBe(400);
      await prisma.school.update({ where: { id: sunriseId }, data: { hasBoarding: true } });
    });
  });

  describe("PATCH /fees/schedules/:id — stable item ids", () => {
    it("updates an existing item in place, inserts a new one, and deletes a removed one — never delete-and-recreate the whole set", async () => {
      const schedule = await prisma.feeSchedule.findFirstOrThrow({
        where: { schoolId: sunriseId, classLevelId: jss2LevelId, residency: "DAY" },
        include: { items: { orderBy: { position: "asc" } } },
      });
      const [tuition, ptaLevy] = schedule.items;

      const response = await request(app.getHttpServer())
        .patch(`/api/v1/fees/schedules/${schedule.id}`)
        .set(auth(sunriseAdminToken))
        .send({
          items: [
            { id: tuition.id, name: "Tuition", amountKobo: 12_000_00 }, // updated in place
            { name: "Books", amountKobo: 1_000_00 }, // new, no id
            // ptaLevy omitted entirely -> deleted
          ],
        });

      expect(response.status).toBe(200);
      expect(response.body.items).toHaveLength(2);
      const returnedIds = response.body.items.map((item: { id: string }) => item.id);
      expect(returnedIds).toContain(tuition.id); // same row, not a new id
      expect(returnedIds).not.toContain(ptaLevy.id);
      expect(response.body.items.find((item: { id: string }) => item.id === tuition.id)).toMatchObject({ amountKobo: 12_000_00 });

      const remaining = await prisma.feeScheduleItem.findMany({ where: { scheduleId: schedule.id } });
      expect(remaining.map((item) => item.id).sort()).toEqual(returnedIds.sort());
    });

    it("404s cross-tenant: Hillcrest's admin cannot GET a Sunrise schedule", async () => {
      const schedule = await prisma.feeSchedule.findFirstOrThrow({
        where: { schoolId: sunriseId, classLevelId: jss2LevelId, residency: "DAY" },
      });
      const response = await request(app.getHttpServer())
        .get(`/api/v1/fees/schedules/${schedule.id}`)
        .set(auth(hillcrestAdminToken));
      expect(response.status).toBe(404);
    });

    it("404s cross-tenant: Hillcrest's admin cannot PATCH a Sunrise schedule", async () => {
      const schedule = await prisma.feeSchedule.findFirstOrThrow({
        where: { schoolId: sunriseId, classLevelId: jss2LevelId, residency: "DAY" },
        include: { items: true },
      });
      const response = await request(app.getHttpServer())
        .patch(`/api/v1/fees/schedules/${schedule.id}`)
        .set(auth(hillcrestAdminToken))
        .send({ items: [{ id: schedule.items[0].id, name: schedule.items[0].name, amountKobo: schedule.items[0].amountKobo }] });
      expect(response.status).toBe(404);
    });

    it("404s an item id from a different schedule", async () => {
      const daySchedule = await prisma.feeSchedule.findFirstOrThrow({
        where: { schoolId: sunriseId, classLevelId: jss2LevelId, residency: "DAY" },
      });
      // Built directly via Prisma (not the API) so this test owns both
      // schedules explicitly, rather than depending on what earlier tests
      // in this file happened to leave behind.
      //
      // v0.10 step 2 review round 4 PROVE (2026-12-11) — a dedicated
      // scratch class level, not the real JSS 3 (that's what leaked a row
      // into adjustments.e2e-spec.ts's beforeAll in CI — a DIFFERENT
      // fixture used the real level the same way this one used to), and
      // cleanup now lives in `finally` so it runs even if the assertion
      // below throws.
      // review round 5 — creation moved INSIDE the try too: if the level
      // or schedule create itself had thrown while still outside, the
      // finally never ran at all and whatever one of them that DID
      // succeed would leak with zero cleanup. Each delete below is
      // guarded by its own variable being set, so a failure partway
      // through setup cleans up only what actually exists instead of
      // throwing a second, masking error on a row that was never created.
      let scratchLevel: { id: string } | undefined;
      let otherSchedule: { id: string } | undefined;
      try {
        scratchLevel = await prisma.classLevel.create({ data: { schoolId: sunriseId, name: "Other Schedule Scratch Level", rank: 900 } });
        otherSchedule = await prisma.feeSchedule.create({
          data: { schoolId: sunriseId, termId: sunriseTermId, classLevelId: scratchLevel.id, residency: "DAY" },
        });
        const otherItem = await prisma.feeScheduleItem.create({
          data: { schoolId: sunriseId, scheduleId: otherSchedule.id, name: "Belongs elsewhere", amountKobo: 1000, position: 0 },
        });

        const response = await request(app.getHttpServer())
          .patch(`/api/v1/fees/schedules/${daySchedule.id}`)
          .set(auth(sunriseAdminToken))
          .send({ items: [{ id: otherItem.id, name: "Wrong schedule", amountKobo: 1000 }] });
        expect(response.status).toBe(404);
      } finally {
        // Delete order: items, then the schedule, then the scratch level
        // (no ledger entries ever reference this fixture's item).
        if (otherSchedule) {
          await prisma.feeScheduleItem.deleteMany({ where: { scheduleId: otherSchedule.id } });
          await prisma.feeSchedule.delete({ where: { id: otherSchedule.id } });
        }
        if (scratchLevel) {
          await prisma.classLevel.delete({ where: { id: scratchLevel.id } });
        }
      }
    });
  });

  // SPEC_V0.10.md §4 — only the Admin/Proprietor sets it; refused while the
  // school's hasBoarding flag is off.
  describe("PATCH /students/:id/residency", () => {
    it("SCHOOL_ADMIN sets BOARDING while hasBoarding is on", async () => {
      const response = await request(app.getHttpServer())
        .patch(`/api/v1/students/${scratchStudentId}/residency`)
        .set(auth(sunriseAdminToken))
        .send({ residency: "BOARDING" });
      expect(response.status).toBe(200);
      expect(response.body.residency).toBe("BOARDING");
    });

    it("400s BOARDING while the school's hasBoarding flag is off", async () => {
      await prisma.school.update({ where: { id: sunriseId }, data: { hasBoarding: false } });
      const response = await request(app.getHttpServer())
        .patch(`/api/v1/students/${scratchStudentId}/residency`)
        .set(auth(sunriseAdminToken))
        .send({ residency: "BOARDING" });
      expect(response.status).toBe(400);
      await prisma.school.update({ where: { id: sunriseId }, data: { hasBoarding: true } });
    });

    it("403s a TEACHER and a BURSAR", async () => {
      for (const token of [sunriseTeacherToken, sunriseBursarToken]) {
        const response = await request(app.getHttpServer())
          .patch(`/api/v1/students/${scratchStudentId}/residency`)
          .set(auth(token))
          .send({ residency: "DAY" });
        expect(response.status).toBe(403);
      }
    });

    it("404s cross-tenant: Hillcrest's admin cannot set a Sunrise student's residency", async () => {
      const response = await request(app.getHttpServer())
        .patch(`/api/v1/students/${scratchStudentId}/residency`)
        .set(auth(hillcrestAdminToken))
        .send({ residency: "DAY" });
      expect(response.status).toBe(404);
    });
  });

  // SPEC_V0.10.md §4 — refused (409) while any student is still BOARDING.
  // prisma/seed.ts already seeds 3 BOARDING students at Sunrise, so these
  // tests work WITH that real state (counting/clearing all of them)
  // rather than assuming a specific count — truer to how an admin would
  // actually hit this rule, and not dependent on exactly which students
  // the seed happens to mark.
  describe("PATCH /schools/:id/has-boarding", () => {
    it("409s turning off boarding while a student is still marked BOARDING, naming the real count", async () => {
      await prisma.student.update({ where: { id: scratchStudentId }, data: { residency: "BOARDING" } });
      const boardingCount = await prisma.student.count({ where: { schoolId: sunriseId, residency: "BOARDING", deletedAt: null } });
      expect(boardingCount).toBeGreaterThan(0);

      const response = await request(app.getHttpServer())
        .patch(`/api/v1/schools/${sunriseId}/has-boarding`)
        .set(auth(sunriseAdminToken))
        .send({ hasBoarding: false });
      expect(response.status).toBe(409);
      expect(response.body.message).toContain(`${boardingCount} student`);
    });

    it("succeeds once no student is BOARDING, then can be turned back on", async () => {
      const boardingStudents = await prisma.student.findMany({ where: { schoolId: sunriseId, residency: "BOARDING" } });
      await prisma.student.updateMany({ where: { schoolId: sunriseId, residency: "BOARDING" }, data: { residency: "DAY" } });

      const off = await request(app.getHttpServer())
        .patch(`/api/v1/schools/${sunriseId}/has-boarding`)
        .set(auth(sunriseAdminToken))
        .send({ hasBoarding: false });
      expect(off.status).toBe(200);
      expect(off.body.hasBoarding).toBe(false);

      const on = await request(app.getHttpServer())
        .patch(`/api/v1/schools/${sunriseId}/has-boarding`)
        .set(auth(sunriseProprietorToken))
        .send({ hasBoarding: true });
      expect(on.status).toBe(200);
      expect(on.body.hasBoarding).toBe(true);

      // Restore the seeded boarding students this test flipped to DAY —
      // prisma/seed.ts's own fixture, not this file's to permanently alter.
      for (const student of boardingStudents) {
        await prisma.student.update({ where: { id: student.id }, data: { residency: "BOARDING" } });
      }
    });

    it("403s a BURSAR (Admin/Proprietor only, never SUPER_ADMIN, never Bursar)", async () => {
      const response = await request(app.getHttpServer())
        .patch(`/api/v1/schools/${sunriseId}/has-boarding`)
        .set(auth(sunriseBursarToken))
        .send({ hasBoarding: false });
      expect(response.status).toBe(403);
    });
  });

  // v0.10 step 1 review, item 6 — DTO bounds and cross-item validation.
  // Uses JSS 3 (free after the "different schedule" test above cleans up
  // its own JSS 3 row) so these don't collide with the JSS 2 schedule the
  // POST/PATCH blocks above already created and mutated.
  describe("DTO bounds and cross-item validation", () => {
    let jss3LevelId: string;

    beforeAll(async () => {
      jss3LevelId = (await prisma.classLevel.findFirstOrThrow({ where: { schoolId: sunriseId, name: "JSS 3" } })).id;
    });

    afterEach(async () => {
      const schedules = await prisma.feeSchedule.findMany({ where: { schoolId: sunriseId, classLevelId: jss3LevelId } });
      await prisma.feeScheduleItem.deleteMany({ where: { scheduleId: { in: schedules.map((s) => s.id) } } });
      await prisma.feeSchedule.deleteMany({ where: { id: { in: schedules.map((s) => s.id) } } });
    });

    it("400s a schedule with more than MAX_FEE_SCHEDULE_ITEMS (50) items", async () => {
      const items = Array.from({ length: 51 }, (_, index) => ({ name: `Item ${index}`, amountKobo: 1000 }));
      const response = await request(app.getHttpServer())
        .post("/api/v1/fees/schedules")
        .set(auth(sunriseAdminToken))
        .send({ termId: sunriseTermId, classLevelId: jss3LevelId, residency: "DAY", items });
      expect(response.status).toBe(400);
    });

    it("400s an item name over 100 characters (after trimming)", async () => {
      const response = await request(app.getHttpServer())
        .post("/api/v1/fees/schedules")
        .set(auth(sunriseAdminToken))
        .send({
          termId: sunriseTermId,
          classLevelId: jss3LevelId,
          residency: "DAY",
          items: [{ name: `  ${"A".repeat(101)}  `, amountKobo: 1000 }],
        });
      expect(response.status).toBe(400);
    });

    it("trims surrounding whitespace from item names", async () => {
      const response = await request(app.getHttpServer())
        .post("/api/v1/fees/schedules")
        .set(auth(sunriseAdminToken))
        .send({
          termId: sunriseTermId,
          classLevelId: jss3LevelId,
          residency: "DAY",
          items: [{ name: "  Tuition  ", amountKobo: 1000 }],
        });
      expect(response.status).toBe(201);
      expect(response.body.items[0].name).toBe("Tuition");
    });

    it("400s duplicate names within one schedule, case-insensitively (post-trim)", async () => {
      const response = await request(app.getHttpServer())
        .post("/api/v1/fees/schedules")
        .set(auth(sunriseAdminToken))
        .send({
          termId: sunriseTermId,
          classLevelId: jss3LevelId,
          residency: "DAY",
          items: [
            { name: "Tuition", amountKobo: 1000 },
            { name: "  TUITION  ", amountKobo: 2000 },
          ],
        });
      expect(response.status).toBe(400);
    });

    it("400s duplicate item ids within one PATCH", async () => {
      const created = await request(app.getHttpServer())
        .post("/api/v1/fees/schedules")
        .set(auth(sunriseAdminToken))
        .send({
          termId: sunriseTermId,
          classLevelId: jss3LevelId,
          residency: "DAY",
          items: [{ name: "Tuition", amountKobo: 1000 }],
        });
      expect(created.status).toBe(201);
      const itemId = created.body.items[0].id;

      const response = await request(app.getHttpServer())
        .patch(`/api/v1/fees/schedules/${created.body.id}`)
        .set(auth(sunriseAdminToken))
        .send({
          items: [
            { id: itemId, name: "Tuition A", amountKobo: 1000 },
            { id: itemId, name: "Tuition B", amountKobo: 2000 },
          ],
        });
      expect(response.status).toBe(400);
    });
  });

  // v0.10 step 1 review, item 5 — setHasBoarding and setResidency each
  // lock the SAME school row (SELECT ... FOR NO KEY UPDATE) before their
  // own check-then-write, so they serialize against each other regardless
  // of which request wins the race. Run 10 times: a missing/broken lock
  // wouldn't fail every iteration (depends on exact timing), so a single
  // pass proves little either way — 10 gives a real chance to catch a
  // regression while staying fast.
  //
  // v0.10 step 2 PROVE mutation check (2026-12-07) — this test used to
  // reset only scratchStudentId's own residency between iterations, never
  // the 3 OTHER students prisma/seed.ts marks BOARDING at Sunrise. That
  // left setHasBoarding's own boardingCount check seeing 3 (not 0) EVERY
  // iteration regardless of the race outcome, so it 409'd unconditionally
  // for a reason that had nothing to do with the lock — the test passed
  // even with both FOR NO KEY UPDATE lines deliberately deleted (confirmed
  // directly: logged both calls' real bodies and watched hasBoarding 409
  // with "3 students are still marked boarding" every time). Fixed by
  // clearing EVERY boarding student at the school before each iteration,
  // not just the scratch one, and restoring the real seeded set once at
  // the end — same restore shape as "succeeds once no student is
  // BOARDING..." below. Re-verified after the fix: lock removed -> fails
  // (both succeed) within a few iterations; lock restored -> passes. See
  // docs/DECISIONS.md.
  describe("concurrency — setHasBoarding and setResidency never both win", () => {
    it("never leaves a BOARDING student at a school with hasBoarding: false", async () => {
      const originallyBoardingIds = (
        await prisma.student.findMany({ where: { schoolId: sunriseId, residency: "BOARDING" } })
      ).map((s) => s.id);

      for (let i = 0; i < 10; i++) {
        await prisma.student.updateMany({ where: { schoolId: sunriseId, residency: "BOARDING" }, data: { residency: "DAY" } });
        await prisma.school.update({ where: { id: sunriseId }, data: { hasBoarding: true } });

        const [residencyResponse, hasBoardingResponse] = await Promise.all([
          request(app.getHttpServer())
            .patch(`/api/v1/students/${scratchStudentId}/residency`)
            .set(auth(sunriseAdminToken))
            .send({ residency: "BOARDING" }),
          request(app.getHttpServer())
            .patch(`/api/v1/schools/${sunriseId}/has-boarding`)
            .set(auth(sunriseProprietorToken))
            .send({ hasBoarding: false }),
        ]);

        // Both endpoints are allowed to win or lose this race — what must
        // NEVER happen is both succeeding, since that's the exact
        // contradictory state the lock exists to prevent.
        const bothSucceeded = residencyResponse.status === 200 && hasBoardingResponse.status === 200;
        expect(bothSucceeded).toBe(false);

        const student = await prisma.student.findUniqueOrThrow({ where: { id: scratchStudentId } });
        const school = await prisma.school.findUniqueOrThrow({ where: { id: sunriseId } });
        // The actual invariant, checked against the database directly,
        // not just the two response statuses above.
        expect(student.residency === "BOARDING" && school.hasBoarding === false).toBe(false);
      }

      await prisma.student.update({ where: { id: scratchStudentId }, data: { residency: "DAY" } });
      await prisma.school.update({ where: { id: sunriseId }, data: { hasBoarding: true } });
      await prisma.student.updateMany({ where: { id: { in: originallyBoardingIds } }, data: { residency: "BOARDING" } });
    });
  });

  // SPEC_V0.10.md §3/§6, CLAUDE.md §5 — every amount path is an integer,
  // and a school-wide SUM can exceed 32-bit range in kobo even though no
  // single row can; the aggregate must be computed in the database, not
  // by summing fetched rows in JS.
  describe("money correctness — aggregates above 2^31 kobo", () => {
    it("Prisma's _sum aggregate returns the exact total even when it exceeds a 32-bit integer", async () => {
      const bigSchedule = await prisma.feeSchedule.create({
        data: { schoolId: sunriseId, termId: sunriseTermId, classLevelId: jss2LevelId, residency: "BOARDING" },
      });
      // 30 items at the per-item ceiling: 30 * 1_000_000_00 = 3,000,000,000
      // kobo — comfortably past Int32's 2,147,483,647 ceiling, while every
      // individual row stays at exactly the allowed maximum.
      const itemCount = 30;
      const perItemKobo = 1_000_000_00;
      await prisma.feeScheduleItem.createMany({
        data: Array.from({ length: itemCount }, (_, index) => ({
          schoolId: sunriseId,
          scheduleId: bigSchedule.id,
          name: `Item ${index}`,
          amountKobo: perItemKobo,
          position: index,
        })),
      });

      const aggregate = await prisma.feeScheduleItem.aggregate({
        where: { scheduleId: bigSchedule.id },
        _sum: { amountKobo: true },
      });

      const expectedTotal = itemCount * perItemKobo;
      expect(expectedTotal).toBeGreaterThan(2 ** 31);
      expect(aggregate._sum.amountKobo).toBe(expectedTotal);

      await prisma.feeScheduleItem.deleteMany({ where: { scheduleId: bigSchedule.id } });
      await prisma.feeSchedule.delete({ where: { id: bigSchedule.id } });
    });
  });
});
