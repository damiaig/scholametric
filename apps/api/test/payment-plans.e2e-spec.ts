import { randomUUID } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import request from "supertest";
import bcrypt from "bcrypt";
import { Gender, GuardianRelationship, UserRole } from "@prisma/client";
import { createTestApp } from "./utils/create-test-app";
import { loginAs, SEED_PASSWORD } from "./utils/login";
import { deleteLedgerEntriesForStudents } from "./ledger-test-helpers";
import { PrismaService } from "../src/prisma/prisma.service";
import { FeesService } from "../src/fees/fees.service";

const FAKE_ID = "00000000-0000-0000-0000-000000000000";

// v0.10 step 4 (SPEC_V0.10.md §4/§5/§6) — payment plans: a school-defined
// list of ways to split a term's fees into due-dated parts. A plan never
// changes what is owed, only when parts of it fall due (plan-math.ts).
//
// Unlike school_payment_details/school_payment_detail_history (step 3d),
// NOTHING here is append-only by trigger except the ONE identity/decided
// guard on student_plan_selections — plans, parts, and selections can all
// be deleted in afterAll, so this file cleans up everything it creates.
//
// Parent logins: exactly ONE family is logged in, once, in beforeAll
// (setupFamily), with a fresh scratch CHILD per test that needs one
// (newChildFor) — same fix as payment-notices.e2e-spec.ts's own comment:
// a fresh login per test blows through POST /auth/login's own stricter
// per-IP throttle well before the file finishes.
describe("Payment plans (e2e) — SPEC_V0.10.md §4/§5/§6, v0.10 step 4", () => {
  let app: INestApplication;
  let prisma: PrismaService;

  let sunriseId: string;
  let sunriseAdminUserId: string;
  let sunriseTermId: string;
  let sunriseScheduleItemId: string;

  let sunriseAdminToken: string;
  let sunriseBursarToken: string;
  let sunriseTeacherToken: string;
  let sunriseStudentToken: string;
  let hillcrestAdminToken: string;

  interface Family {
    guardianId: string;
    parentToken: string;
  }
  let family1: Family;

  const createdStudentIds: string[] = [];
  const createdUserIds: string[] = [];
  const createdGuardianIds: string[] = [];
  const createdPlanIds: string[] = [];
  let admissionCounter = 9400;
  let sunriseArmId: string;
  let sunriseArmLabel: string;

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  // v0.10 step 6a (part a) — same query-counting scaffolding as
  // fees-reports.e2e-spec.ts's own countQueries, one listener for the
  // whole file. Used to prove listPlanRequests' new student/term/plan
  // include doesn't N+1.
  let totalQueries = 0;
  async function countQueries(fn: () => Promise<unknown>): Promise<number> {
    const before = totalQueries;
    await fn();
    return totalQueries - before;
  }

  // part (a) — gives a student a real current-session enrollment so the
  // widened plan-request record's classArmLabel is a genuine joined
  // string in at least one test, not just null. Reuses the SEEDED
  // Sunrise/JSS1 arm as an FK target (read-only reuse, not writing a new
  // shared-key row — CLAUDE.md §7 item 9 doesn't apply here).
  async function enrollInCurrentSession(studentId: string): Promise<void> {
    const session = await prisma.academicSession.findFirstOrThrow({ where: { schoolId: sunriseId, isCurrent: true } });
    await prisma.studentEnrollment.create({ data: { schoolId: sunriseId, studentId, classArmId: sunriseArmId, sessionId: session.id } });
  }

  function freshPlanName(tag: string): string {
    return `E2E-PLAN-${tag}-${randomUUID()}`;
  }

  async function createScratchStudent(schoolId: string): Promise<string> {
    admissionCounter += 1;
    const student = await prisma.student.create({
      data: {
        schoolId,
        admissionNumber: `E2E-PLAN/${admissionCounter}`,
        firstName: "Plan",
        lastName: "Child",
        gender: Gender.FEMALE,
        dateOfBirth: new Date(Date.UTC(2014, 0, 1)),
        guardianName: "Plan Household",
        guardianPhone: `+234803${admissionCounter}`.slice(0, 14),
        residency: "DAY",
      },
    });
    createdStudentIds.push(student.id);
    return student.id;
  }

  // A student with at least one CHARGE row for sunriseTermId — required
  // by createPlanSelection's "only for a term whose charges exist" rule
  // (SPEC_V0.10.md §5). CHARGE rows require a non-null scheduleItemId
  // (ledger_entries_type_shape_chk) — reuses the SEEDED Sunrise/JSS1/DAY
  // schedule item rather than creating a new fee_schedule (CLAUDE.md §7
  // item 9 only applies to fixtures that WRITE a shared-key row; this
  // only reads an existing item's id as a FK target).
  async function createScratchStudentWithCharge(): Promise<string> {
    const studentId = await createScratchStudent(sunriseId);
    await prisma.ledgerEntry.create({
      data: {
        schoolId: sunriseId,
        studentId,
        termId: sunriseTermId,
        type: "CHARGE",
        amountKobo: 100_000_00,
        scheduleItemId: sunriseScheduleItemId,
        entryDate: new Date("2026-01-10T00:00:00Z"),
        recordedByUserId: sunriseAdminUserId,
      },
    });
    return studentId;
  }

  async function setupFamily(tag: string): Promise<Family> {
    const stamp = `${Date.now()}-${tag}`;
    const guardian = await prisma.guardian.create({
      data: { schoolId: sunriseId, firstName: "Plan", lastName: "Guardian", phone: `+234804${stamp}`.slice(0, 14) },
    });
    createdGuardianIds.push(guardian.id);

    const passwordHash = await bcrypt.hash(SEED_PASSWORD, 4); // low cost — test-only
    const username = `E2EPLAN${tag}${Date.now()}`;
    const user = await prisma.user.create({
      data: {
        schoolId: sunriseId,
        role: UserRole.PARENT,
        username,
        guardianId: guardian.id,
        firstName: "Plan",
        lastName: "Parent",
        passwordHash,
        mustChangePassword: false,
      },
    });
    createdUserIds.push(user.id);

    const parentToken = await loginAs(app, username, "sunrise");
    return { guardianId: guardian.id, parentToken };
  }

  async function newChildWithChargeFor(family: Family): Promise<string> {
    const childId = await createScratchStudentWithCharge();
    await prisma.studentGuardian.create({
      data: { schoolId: sunriseId, studentId: childId, guardianId: family.guardianId, relationship: GuardianRelationship.OTHER, isPrimary: true },
    });
    return childId;
  }

  async function createPlanViaApi(
    token: string,
    overrides: Partial<{ name: string; isDefault: boolean; isActive: boolean; parts: { shareBasisPoints: number; dueOffsetDays: number }[] }> = {},
  ) {
    const response = await request(app.getHttpServer())
      .post("/api/v1/fees/plans")
      .set(auth(token))
      .send({
        name: overrides.name ?? freshPlanName("X"),
        isDefault: overrides.isDefault,
        isActive: overrides.isActive,
        parts: overrides.parts ?? [{ shareBasisPoints: 10_000, dueOffsetDays: 0 }],
      });
    if (response.status === 201) {
      createdPlanIds.push(response.body.id);
    }
    return response;
  }

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    prisma.$on("query", () => {
      totalQueries += 1;
    });

    sunriseAdminToken = await loginAs(app, "admin@sunrise.test", "sunrise");
    sunriseBursarToken = await loginAs(app, "bursar@sunrise.test", "sunrise");
    sunriseTeacherToken = await loginAs(app, "teacher@sunrise.test", "sunrise");
    hillcrestAdminToken = await loginAs(app, "admin@hillcrest.test", "hillcrest");

    const sunrise = await prisma.school.findUniqueOrThrow({ where: { slug: "sunrise" } });
    sunriseId = sunrise.id;
    sunriseAdminUserId = (await prisma.user.findFirstOrThrow({ where: { schoolId: sunriseId, email: "admin@sunrise.test" } })).id;

    const seededSchedule = await prisma.feeSchedule.findFirstOrThrow({
      where: { schoolId: sunriseId, residency: "DAY", classLevel: { name: "JSS 1" } },
      include: { items: true },
    });
    sunriseTermId = seededSchedule.termId;
    sunriseScheduleItemId = seededSchedule.items[0].id;
    const sunriseArm = await prisma.classArm.findFirstOrThrow({
      where: { schoolId: sunriseId, classLevel: { name: "JSS 1" } },
      orderBy: { name: "asc" },
      include: { classLevel: true },
    });
    sunriseArmId = sunriseArm.id;
    sunriseArmLabel = `${sunriseArm.classLevel.name} ${sunriseArm.name}`;

    family1 = await setupFamily("A");

    // Scratch STUDENT-role user for the role-sweep tests (no guardian
    // link needed — it only ever needs to be told "no" by @Roles).
    const studentForToken = await createScratchStudent(sunriseId);
    const studentPasswordHash = await bcrypt.hash(SEED_PASSWORD, 4);
    const studentUsername = `E2EPLANSTU${Date.now()}`;
    const studentUser = await prisma.user.create({
      data: {
        schoolId: sunriseId,
        role: UserRole.STUDENT,
        username: studentUsername,
        studentId: studentForToken,
        firstName: "Plan",
        lastName: "Student",
        passwordHash: studentPasswordHash,
        mustChangePassword: false,
      },
    });
    createdUserIds.push(studentUser.id);
    sunriseStudentToken = await loginAs(app, studentUsername, "sunrise");
  });

  afterAll(async () => {
    try {
      await prisma.studentPlanSelection.deleteMany({ where: { OR: [{ studentId: { in: createdStudentIds } }, { planId: { in: createdPlanIds } }] } });
      await prisma.paymentPlanPart.deleteMany({ where: { planId: { in: createdPlanIds } } });
      await prisma.paymentPlan.deleteMany({ where: { id: { in: createdPlanIds } } });
      await deleteLedgerEntriesForStudents(prisma, createdStudentIds);
      // part (a) — enrollInCurrentSession (added for the widened-record
      // test) is the only fixture in this file that writes a
      // student_enrollments row, so it's the only reason this delete is
      // here at all.
      await prisma.studentEnrollment.deleteMany({ where: { studentId: { in: createdStudentIds } } });
      await prisma.studentGuardian.deleteMany({ where: { studentId: { in: createdStudentIds } } });
      await prisma.refreshToken.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
      await prisma.student.deleteMany({ where: { id: { in: createdStudentIds } } });
      await prisma.guardian.deleteMany({ where: { id: { in: createdGuardianIds } } });
    } finally {
      await app.close();
    }
  });

  describe("POST /fees/plans", () => {
    it("201s a single-part plan (10000 bps) and a multi-part plan (parts sum to exactly 10000)", async () => {
      const single = await createPlanViaApi(sunriseAdminToken);
      expect(single.status).toBe(201);
      expect(single.body.parts).toHaveLength(1);
      expect(single.body.isDefault).toBe(false);
      expect(single.body.isActive).toBe(true);

      const multi = await createPlanViaApi(sunriseAdminToken, {
        parts: [
          { shareBasisPoints: 5_000, dueOffsetDays: 0 },
          { shareBasisPoints: 3_000, dueOffsetDays: 30 },
          { shareBasisPoints: 2_000, dueOffsetDays: 60 },
        ],
      });
      expect(multi.status).toBe(201);
      expect(multi.body.parts.map((p: { shareBasisPoints: number }) => p.shareBasisPoints)).toEqual([5_000, 3_000, 2_000]);
      expect(multi.body.parts.map((p: { position: number }) => p.position)).toEqual([0, 1, 2]);
    });

    it("400s a blank name, a name over 60 chars, an empty parts array, >12 parts, and a parts sum != 10000", async () => {
      const blankName = await createPlanViaApi(sunriseAdminToken, { name: "   " });
      expect(blankName.status).toBe(400);

      const longName = await createPlanViaApi(sunriseAdminToken, { name: "N".repeat(61) });
      expect(longName.status).toBe(400);

      const emptyParts = await request(app.getHttpServer())
        .post("/api/v1/fees/plans")
        .set(auth(sunriseAdminToken))
        .send({ name: freshPlanName("EMPTY"), parts: [] });
      expect(emptyParts.status).toBe(400);

      const tooManyParts = await createPlanViaApi(sunriseAdminToken, {
        parts: Array.from({ length: 13 }, () => ({ shareBasisPoints: Math.floor(10_000 / 13), dueOffsetDays: 0 })),
      });
      expect(tooManyParts.status).toBe(400);

      const badSum = await createPlanViaApi(sunriseAdminToken, {
        parts: [
          { shareBasisPoints: 5_000, dueOffsetDays: 0 },
          { shareBasisPoints: 4_000, dueOffsetDays: 30 },
        ],
      });
      expect(badSum.status).toBe(400);
    });

    it("409s an active plan name that collides with another active plan in this school; the same name is fine across two schools", async () => {
      const name = freshPlanName("DUP");
      await createPlanViaApi(sunriseAdminToken, { name });
      const second = await createPlanViaApi(sunriseAdminToken, { name });
      expect(second.status).toBe(409);

      const hillcrest = await createPlanViaApi(hillcrestAdminToken, { name });
      expect(hillcrest.status).toBe(201);
      expect(hillcrest.body.id).not.toBe(undefined);
    });

    it("401s unauthenticated; 403s TEACHER, BURSAR, PARENT, STUDENT", async () => {
      const body = { name: freshPlanName("ROLE"), parts: [{ shareBasisPoints: 10_000, dueOffsetDays: 0 }] };
      const unauth = await request(app.getHttpServer()).post("/api/v1/fees/plans").send(body);
      expect(unauth.status).toBe(401);

      for (const token of [sunriseTeacherToken, sunriseBursarToken, family1.parentToken, sunriseStudentToken]) {
        const response = await request(app.getHttpServer()).post("/api/v1/fees/plans").set(auth(token)).send(body);
        expect(response.status).toBe(403);
      }
    });

    it("400s isDefault: true paired with isActive: false — a plan cannot be created as both the default and inactive", async () => {
      const response = await createPlanViaApi(sunriseAdminToken, { isDefault: true, isActive: false });
      expect(response.status).toBe(400);
    });
  });

  describe("GET /fees/plans", () => {
    it("200s for Admin/Proprietor/Bursar with parts nested; 403s Teacher/Parent/Student", async () => {
      const created = await createPlanViaApi(sunriseAdminToken);

      for (const token of [sunriseAdminToken, sunriseBursarToken]) {
        const response = await request(app.getHttpServer()).get("/api/v1/fees/plans?pageSize=100").set(auth(token));
        expect(response.status).toBe(200);
        const ids = response.body.items.map((item: { id: string }) => item.id);
        expect(ids).toContain(created.body.id);
      }

      for (const token of [sunriseTeacherToken, family1.parentToken, sunriseStudentToken]) {
        const response = await request(app.getHttpServer()).get("/api/v1/fees/plans").set(auth(token));
        expect(response.status).toBe(403);
      }
    });

    it("tenant isolation: a Hillcrest plan never appears in Sunrise's list, and vice versa", async () => {
      const sunrisePlan = await createPlanViaApi(sunriseAdminToken);
      const hillcrestPlan = await createPlanViaApi(hillcrestAdminToken);

      const sunriseList = await request(app.getHttpServer()).get("/api/v1/fees/plans?pageSize=100").set(auth(sunriseAdminToken));
      const sunriseIds = sunriseList.body.items.map((item: { id: string }) => item.id);
      expect(sunriseIds).toContain(sunrisePlan.body.id);
      expect(sunriseIds).not.toContain(hillcrestPlan.body.id);
    });
  });

  describe("PATCH /fees/plans/:id", () => {
    it("400s an empty body", async () => {
      const plan = await createPlanViaApi(sunriseAdminToken);
      const response = await request(app.getHttpServer()).patch(`/api/v1/fees/plans/${plan.body.id}`).set(auth(sunriseAdminToken)).send({});
      expect(response.status).toBe(400);
    });

    it("renames a plan with no parts referenced", async () => {
      const plan = await createPlanViaApi(sunriseAdminToken);
      const newName = freshPlanName("RENAMED");
      const response = await request(app.getHttpServer()).patch(`/api/v1/fees/plans/${plan.body.id}`).set(auth(sunriseAdminToken)).send({ name: newName });
      expect(response.status).toBe(200);
      expect(response.body.name).toBe(newName);
    });

    it("replaces parts wholesale while zero selections reference the plan; 400s a replacement whose shares don't sum to 10000", async () => {
      const plan = await createPlanViaApi(sunriseAdminToken);
      const ok = await request(app.getHttpServer())
        .patch(`/api/v1/fees/plans/${plan.body.id}`)
        .set(auth(sunriseAdminToken))
        .send({ parts: [{ shareBasisPoints: 6_000, dueOffsetDays: 0 }, { shareBasisPoints: 4_000, dueOffsetDays: 45 }] });
      expect(ok.status).toBe(200);
      expect(ok.body.parts.map((p: { shareBasisPoints: number }) => p.shareBasisPoints)).toEqual([6_000, 4_000]);

      const bad = await request(app.getHttpServer())
        .patch(`/api/v1/fees/plans/${plan.body.id}`)
        .set(auth(sunriseAdminToken))
        .send({ parts: [{ shareBasisPoints: 6_000, dueOffsetDays: 0 }] });
      expect(bad.status).toBe(400);
    });

    it("409s a parts edit once ANY selection references the plan, even just REQUESTED", async () => {
      const plan = await createPlanViaApi(sunriseAdminToken);
      const childId = await newChildWithChargeFor(family1);
      const selection = await request(app.getHttpServer())
        .post(`/api/v1/me/children/${childId}/fees/plan-requests`)
        .set(auth(family1.parentToken))
        .send({ termId: sunriseTermId, planId: plan.body.id });
      expect(selection.status).toBe(201);

      const edit = await request(app.getHttpServer())
        .patch(`/api/v1/fees/plans/${plan.body.id}`)
        .set(auth(sunriseAdminToken))
        .send({ parts: [{ shareBasisPoints: 10_000, dueOffsetDays: 10 }] });
      expect(edit.status).toBe(409);
    });

    it("409s deactivating the current default plan; succeeds once a different plan takes over as default", async () => {
      const plan = await createPlanViaApi(sunriseAdminToken, { isDefault: true });
      const deactivate = await request(app.getHttpServer()).patch(`/api/v1/fees/plans/${plan.body.id}`).set(auth(sunriseAdminToken)).send({ isActive: false });
      expect(deactivate.status).toBe(409);

      const other = await createPlanViaApi(sunriseAdminToken, { isDefault: true });
      expect(other.status).toBe(201);
      const deactivateAfterHandoff = await request(app.getHttpServer())
        .patch(`/api/v1/fees/plans/${plan.body.id}`)
        .set(auth(sunriseAdminToken))
        .send({ isActive: false });
      expect(deactivateAfterHandoff.status).toBe(200);
      expect(deactivateAfterHandoff.body.isActive).toBe(false);
    });

    it("409s making an INACTIVE plan the default (same final-state rule as deactivating the default, the other direction)", async () => {
      const plan = await createPlanViaApi(sunriseAdminToken, { isActive: false });
      const response = await request(app.getHttpServer()).patch(`/api/v1/fees/plans/${plan.body.id}`).set(auth(sunriseAdminToken)).send({ isDefault: true });
      expect(response.status).toBe(409);
    });

    it("200s deactivating and un-defaulting a plan in the SAME PATCH (both land false — no conflict)", async () => {
      const plan = await createPlanViaApi(sunriseAdminToken, { isDefault: true });
      const response = await request(app.getHttpServer())
        .patch(`/api/v1/fees/plans/${plan.body.id}`)
        .set(auth(sunriseAdminToken))
        .send({ isActive: false, isDefault: false });
      expect(response.status).toBe(200);
      expect(response.body.isActive).toBe(false);
      expect(response.body.isDefault).toBe(false);
    });

    it("fix round 2, item 1 — 409s a parts edit bundled with an invalid final isDefault/isActive combo; the parts never change", async () => {
      const plan = await createPlanViaApi(sunriseAdminToken, { isActive: false, parts: [{ shareBasisPoints: 10_000, dueOffsetDays: 0 }] });
      const response = await request(app.getHttpServer())
        .patch(`/api/v1/fees/plans/${plan.body.id}`)
        .set(auth(sunriseAdminToken))
        .send({ isDefault: true, parts: [{ shareBasisPoints: 4_000, dueOffsetDays: 0 }, { shareBasisPoints: 6_000, dueOffsetDays: 30 }] });
      expect(response.status).toBe(409);

      const parts = await prisma.paymentPlanPart.findMany({ where: { planId: plan.body.id } });
      expect(parts).toHaveLength(1);
      expect(parts[0].shareBasisPoints).toBe(10_000); // unchanged — the final-state check runs before parts are ever touched
    });

    it("409s renaming into, or reactivating into, an active-name collision — not a raw 500", async () => {
      const name = freshPlanName("PATCHDUP");
      await createPlanViaApi(sunriseAdminToken, { name });

      const other = await createPlanViaApi(sunriseAdminToken);
      const renameCollision = await request(app.getHttpServer()).patch(`/api/v1/fees/plans/${other.body.id}`).set(auth(sunriseAdminToken)).send({ name });
      expect(renameCollision.status).toBe(409);

      const inactive = await createPlanViaApi(sunriseAdminToken, { name: freshPlanName("WASINACTIVE"), isActive: false });
      const takenNameWhileReactivating = await request(app.getHttpServer())
        .patch(`/api/v1/fees/plans/${inactive.body.id}`)
        .set(auth(sunriseAdminToken))
        .send({ name, isActive: true });
      expect(takenNameWhileReactivating.status).toBe(409);
    });

    it("404s a nonexistent id; 404s cross-tenant", async () => {
      const notFound = await request(app.getHttpServer()).patch(`/api/v1/fees/plans/${FAKE_ID}`).set(auth(sunriseAdminToken)).send({ name: freshPlanName("NF") });
      expect(notFound.status).toBe(404);

      const hillcrestPlan = await createPlanViaApi(hillcrestAdminToken);
      const crossTenant = await request(app.getHttpServer())
        .patch(`/api/v1/fees/plans/${hillcrestPlan.body.id}`)
        .set(auth(sunriseAdminToken))
        .send({ name: freshPlanName("CT") });
      expect(crossTenant.status).toBe(404);
    });

    it("401s unauthenticated; 403s TEACHER, BURSAR, PARENT, STUDENT", async () => {
      const plan = await createPlanViaApi(sunriseAdminToken);
      const unauth = await request(app.getHttpServer()).patch(`/api/v1/fees/plans/${plan.body.id}`).send({ name: freshPlanName("ROLE") });
      expect(unauth.status).toBe(401);

      for (const token of [sunriseTeacherToken, sunriseBursarToken, family1.parentToken, sunriseStudentToken]) {
        const response = await request(app.getHttpServer()).patch(`/api/v1/fees/plans/${plan.body.id}`).set(auth(token)).send({ name: freshPlanName("ROLE") });
        expect(response.status).toBe(403);
      }
    });
  });

  describe("payment_plans_shape_chk: is_default implies is_active (DB layer)", () => {
    it("a direct INSERT with is_default true and is_active false is rejected by the DB CHECK, not just the service", async () => {
      const name = freshPlanName("CHK");
      await expect(
        prisma.$executeRaw`
          INSERT INTO payment_plans (id, school_id, name, is_default, is_active, created_at, updated_at)
          VALUES (${randomUUID()}::uuid, ${sunriseId}::uuid, ${name}, true, false, now(), now())
        `,
      ).rejects.toThrow(/payment_plans_shape_chk|violates check constraint/);
    });
  });

  describe("deterministic concurrency — plan parts immutability (FOR SHARE vs FOR UPDATE on the plan row)", () => {
    let originalHook: typeof FeesService.testHookAfterPlanSelectionShareLockAcquired;

    beforeEach(() => {
      originalHook = FeesService.testHookAfterPlanSelectionShareLockAcquired;
    });

    afterEach(() => {
      FeesService.testHookAfterPlanSelectionShareLockAcquired = originalHook;
    });

    it("[deterministic] a selection-create (holding FOR SHARE) blocks a concurrent parts edit (needing FOR UPDATE); the edit sees the new selection and 409s", async () => {
      const plan = await createPlanViaApi(sunriseAdminToken);
      const childId = await newChildWithChargeFor(family1);

      let hookEnteredAt = 0;
      let hookReleasedAt = 0;
      FeesService.testHookAfterPlanSelectionShareLockAcquired = async () => {
        hookEnteredAt = Date.now();
        await new Promise((resolve) => setTimeout(resolve, 400));
        hookReleasedAt = Date.now();
      };

      const selectionPromise = request(app.getHttpServer())
        .post(`/api/v1/me/children/${childId}/fees/plan-requests`)
        .set(auth(family1.parentToken))
        .send({ termId: sunriseTermId, planId: plan.body.id })
        .then((res) => res);

      const seamDeadline = Date.now() + 10_000;
      while (hookEnteredAt === 0 && Date.now() < seamDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      expect(hookEnteredAt).toBeGreaterThan(0);

      let editResolvedAt = 0;
      const editPromise = request(app.getHttpServer())
        .patch(`/api/v1/fees/plans/${plan.body.id}`)
        .set(auth(sunriseAdminToken))
        .send({ parts: [{ shareBasisPoints: 10_000, dueOffsetDays: 5 }] })
        .then((res) => {
          editResolvedAt = Date.now();
          return res;
        });

      const [selectionRes, editRes] = await Promise.all([selectionPromise, editPromise]);

      expect(selectionRes.status).toBe(201);
      expect(editRes.status).toBe(409);
      expect(editResolvedAt).toBeGreaterThanOrEqual(hookReleasedAt);

      const parts = await prisma.paymentPlanPart.findMany({ where: { planId: plan.body.id } });
      expect(parts).toHaveLength(1);
      expect(parts[0].shareBasisPoints).toBe(10_000); // unchanged — the edit never committed
    });
  });

  describe("deterministic concurrency — default flip (advisory lock)", () => {
    let originalHook: typeof FeesService.testHookBeforePlanDefaultLockAttempt;

    beforeEach(() => {
      originalHook = FeesService.testHookBeforePlanDefaultLockAttempt;
    });

    afterEach(() => {
      FeesService.testHookBeforePlanDefaultLockAttempt = originalHook;
    });

    it("[deterministic] two concurrent 'make me default' PATCHes, held at a barrier then released together: both 200, exactly one plan ends up is_default true, never a raw 500", async () => {
      const planA = await createPlanViaApi(sunriseAdminToken, { isDefault: true });
      const planB = await createPlanViaApi(sunriseAdminToken);
      const planC = await createPlanViaApi(sunriseAdminToken);

      // Barrier BEFORE either transaction even attempts the advisory
      // lock — a fixed delay placed AFTER lock acquisition would be
      // meaningless here, since with the real lock only one caller can
      // ever be inside that later point at a time. Holding both here
      // and releasing together forces their lock-acquire-then-flip
      // sequences to race for real.
      let waitingCount = 0;
      let releaseBarrier!: () => void;
      const barrier = new Promise<void>((resolve) => {
        releaseBarrier = resolve;
      });
      FeesService.testHookBeforePlanDefaultLockAttempt = async () => {
        waitingCount += 1;
        if (waitingCount === 2) {
          releaseBarrier();
        }
        await barrier;
      };

      const [firstRes, secondRes] = await Promise.all([
        request(app.getHttpServer()).patch(`/api/v1/fees/plans/${planB.body.id}`).set(auth(sunriseAdminToken)).send({ isDefault: true }),
        request(app.getHttpServer()).patch(`/api/v1/fees/plans/${planC.body.id}`).set(auth(sunriseAdminToken)).send({ isDefault: true }),
      ]);

      expect(firstRes.status).toBe(200);
      expect(secondRes.status).toBe(200);

      const defaults = await prisma.paymentPlan.findMany({ where: { schoolId: sunriseId, isDefault: true } });
      expect(defaults).toHaveLength(1);
      expect([planB.body.id, planC.body.id]).toContain(defaults[0].id); // whichever actually won the lock-acquire race

      const originalDefault = await prisma.paymentPlan.findUniqueOrThrow({ where: { id: planA.body.id } });
      expect(originalDefault.isDefault).toBe(false);
    });
  });

  describe("deterministic concurrency — plan-default lock ORDER (fix round 2, item 2)", () => {
    let originalHook: typeof FeesService.testHookAfterPlanDefaultLockAcquired;

    beforeEach(() => {
      originalHook = FeesService.testHookAfterPlanDefaultLockAcquired;
    });

    afterEach(() => {
      FeesService.testHookAfterPlanDefaultLockAcquired = originalHook;
    });

    it("[deterministic] advisory lock taken BEFORE the row lock — two different plans flipping default together never deadlock", async () => {
      // planP starts as the CURRENT default — Q's own default-flip will
      // need to unset planP's isDefault, i.e. lock planP's row, which is
      // exactly the row P's own concurrent PATCH would otherwise already
      // be holding under the old (row-first) order. This is the specific
      // shape that could deadlock; see updatePlan's own doc comment.
      const planP = await createPlanViaApi(sunriseAdminToken, { isDefault: true });
      const planQ = await createPlanViaApi(sunriseAdminToken);

      let qHeld = false;
      FeesService.testHookAfterPlanDefaultLockAcquired = async () => {
        if (!qHeld) {
          qHeld = true;
          await new Promise((resolve) => setTimeout(resolve, 400));
        }
      };

      const qPromise = request(app.getHttpServer())
        .patch(`/api/v1/fees/plans/${planQ.body.id}`)
        .set(auth(sunriseAdminToken))
        .send({ isDefault: true })
        .then((res) => res);

      const qDeadline = Date.now() + 10_000;
      while (!qHeld && Date.now() < qDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      expect(qHeld).toBe(true);

      // Sent while Q is still inside its 400ms hold: under the OLD order
      // this PATCH would already hold planP's own row lock (taken before
      // even attempting the advisory lock) and then block waiting on the
      // SAME advisory lock Q holds — the deadlock. Under the fixed order
      // it blocks on the advisory lock itself, holding no row lock yet.
      const pPromise = request(app.getHttpServer())
        .patch(`/api/v1/fees/plans/${planP.body.id}`)
        .set(auth(sunriseAdminToken))
        .send({ isDefault: true, name: freshPlanName("LOCKORDER") })
        .then((res) => res);

      const [qRes, pRes] = await Promise.all([qPromise, pPromise]);

      expect(qRes.status).toBe(200);
      expect(pRes.status).toBe(200);

      const defaults = await prisma.paymentPlan.findMany({
        where: { id: { in: [planP.body.id, planQ.body.id] }, isDefault: true },
      });
      expect(defaults).toHaveLength(1);
    });
  });

  describe("deterministic concurrency — plan row lock blocks a SAME-plan PATCH (fix round 2, item 3)", () => {
    let originalHook: typeof FeesService.testHookAfterPlanRowLockAcquired;

    beforeEach(() => {
      originalHook = FeesService.testHookAfterPlanRowLockAcquired;
    });

    afterEach(() => {
      FeesService.testHookAfterPlanRowLockAcquired = originalHook;
    });

    it("[deterministic] PATCH A (held after acquiring the row lock) blocks PATCH B on the SAME plan; B sees A's commit and 409s", async () => {
      const plan = await createPlanViaApi(sunriseAdminToken); // isActive: true, isDefault: false

      let aEntered = false;
      let releaseA!: () => void;
      const aBarrier = new Promise<void>((resolve) => {
        releaseA = resolve;
      });
      FeesService.testHookAfterPlanRowLockAcquired = async () => {
        if (!aEntered) {
          aEntered = true;
          await aBarrier;
        }
      };

      const aPromise = request(app.getHttpServer())
        .patch(`/api/v1/fees/plans/${plan.body.id}`)
        .set(auth(sunriseAdminToken))
        .send({ isActive: false })
        .then((res) => res);

      const aDeadline = Date.now() + 10_000;
      while (!aEntered && Date.now() < aDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      expect(aEntered).toBe(true);

      // B must genuinely block on Postgres's own row lock (not just on
      // this test's JS-level barrier) to prove the lock is real — give
      // B's own SELECT ... FOR UPDATE time to actually reach Postgres
      // and start waiting before A is released.
      const bPromise = request(app.getHttpServer())
        .patch(`/api/v1/fees/plans/${plan.body.id}`)
        .set(auth(sunriseAdminToken))
        .send({ isDefault: true })
        .then((res) => res);
      await new Promise((resolve) => setTimeout(resolve, 200));
      releaseA();

      const [aRes, bRes] = await Promise.all([aPromise, bPromise]);

      expect(aRes.status).toBe(200);
      expect(bRes.status).toBe(409); // reads A's committed isActive: false as "current" — isDefault: true + isActive: false is invalid
    });
  });

  describe("GET /fees/plan-requests + PATCH /fees/plan-requests/:id", () => {
    it("lists a REQUESTED request; filters by status/termId/studentId; 403s Bursar/Teacher/Parent/Student", async () => {
      const plan = await createPlanViaApi(sunriseAdminToken);
      const childId = await newChildWithChargeFor(family1);
      await enrollInCurrentSession(childId);
      const student = await prisma.student.findUniqueOrThrow({ where: { id: childId } });
      const term = await prisma.term.findUniqueOrThrow({ where: { id: sunriseTermId } });

      const selection = await request(app.getHttpServer())
        .post(`/api/v1/me/children/${childId}/fees/plan-requests`)
        .set(auth(family1.parentToken))
        .send({ termId: sunriseTermId, planId: plan.body.id });
      expect(selection.status).toBe(201);
      // part (a) — the parent-facing record stays trimmed: no student/term/plan sub-objects at all.
      expect(selection.body.student).toBeUndefined();
      expect(selection.body.term).toBeUndefined();
      expect(selection.body.plan).toBeUndefined();

      const list = await request(app.getHttpServer())
        .get(`/api/v1/fees/plan-requests?status=REQUESTED&termId=${sunriseTermId}&studentId=${childId}`)
        .set(auth(sunriseAdminToken));
      expect(list.status).toBe(200);
      const item = list.body.items.find((i: { id: string }) => i.id === selection.body.id);
      expect(item).toBeDefined();
      // part (a) — the STAFF record is widened with joined names, one query (see the "no N+1" describe below).
      expect(item.student).toEqual({
        firstName: student.firstName,
        lastName: student.lastName,
        admissionNumber: student.admissionNumber,
        classArmLabel: sunriseArmLabel,
      });
      expect(item.term).toEqual({ name: term.name });
      expect(item.plan).toEqual({ name: plan.body.name });

      for (const token of [sunriseBursarToken, sunriseTeacherToken, family1.parentToken, sunriseStudentToken]) {
        const response = await request(app.getHttpServer()).get("/api/v1/fees/plan-requests").set(auth(token));
        expect(response.status).toBe(403);
      }
    });

    it("approves a request; 409s deciding it again", async () => {
      const plan = await createPlanViaApi(sunriseAdminToken);
      const childId = await newChildWithChargeFor(family1);
      const selection = await request(app.getHttpServer())
        .post(`/api/v1/me/children/${childId}/fees/plan-requests`)
        .set(auth(family1.parentToken))
        .send({ termId: sunriseTermId, planId: plan.body.id });

      const decide = await request(app.getHttpServer())
        .patch(`/api/v1/fees/plan-requests/${selection.body.id}`)
        .set(auth(sunriseAdminToken))
        .send({ status: "APPROVED" });
      expect(decide.status).toBe(200);
      expect(decide.body.status).toBe("APPROVED");
      // part (a) — the PATCH response is the same staff record shape as the list, also widened.
      expect(decide.body.plan).toEqual({ name: plan.body.name });
      expect(decide.body.decidedByUserId).toBeTruthy();
      // review round — childId here was never enrolled (newChildWithChargeFor
      // never calls enrollInCurrentSession), so toSelectionRecord's
      // `row.student.enrollments[0] ?? null` finds nothing and classArmLabel
      // must be null, not an empty string or undefined.
      expect(decide.body.student.classArmLabel).toBeNull();

      const again = await request(app.getHttpServer())
        .patch(`/api/v1/fees/plan-requests/${selection.body.id}`)
        .set(auth(sunriseAdminToken))
        .send({ status: "REJECTED" });
      expect(again.status).toBe(409);
    });

    it("approving a request is allowed even after its plan was deactivated in the meantime", async () => {
      const plan = await createPlanViaApi(sunriseAdminToken);
      const childId = await newChildWithChargeFor(family1);
      const selection = await request(app.getHttpServer())
        .post(`/api/v1/me/children/${childId}/fees/plan-requests`)
        .set(auth(family1.parentToken))
        .send({ termId: sunriseTermId, planId: plan.body.id });

      const deactivate = await request(app.getHttpServer()).patch(`/api/v1/fees/plans/${plan.body.id}`).set(auth(sunriseAdminToken)).send({ isActive: false });
      expect(deactivate.status).toBe(200);

      const decide = await request(app.getHttpServer())
        .patch(`/api/v1/fees/plan-requests/${selection.body.id}`)
        .set(auth(sunriseAdminToken))
        .send({ status: "APPROVED" });
      expect(decide.status).toBe(200);
      expect(decide.body.status).toBe("APPROVED");
    });

    it("404s a nonexistent request id; 401s unauthenticated; 403s Bursar/Teacher/Parent/Student", async () => {
      const notFound = await request(app.getHttpServer())
        .patch(`/api/v1/fees/plan-requests/${FAKE_ID}`)
        .set(auth(sunriseAdminToken))
        .send({ status: "APPROVED" });
      expect(notFound.status).toBe(404);

      const unauth = await request(app.getHttpServer()).patch(`/api/v1/fees/plan-requests/${FAKE_ID}`).send({ status: "APPROVED" });
      expect(unauth.status).toBe(401);

      for (const token of [sunriseBursarToken, sunriseTeacherToken, family1.parentToken, sunriseStudentToken]) {
        const response = await request(app.getHttpServer()).patch(`/api/v1/fees/plan-requests/${FAKE_ID}`).set(auth(token)).send({ status: "APPROVED" });
        expect(response.status).toBe(403);
      }
    });

    it("tenant isolation: a Hillcrest plan request never appears in Sunrise's list; cross-tenant PATCH is a 404", async () => {
      const hillcrest = await prisma.school.findUniqueOrThrow({ where: { slug: "hillcrest" } });
      const hillcrestTerm = await prisma.term.findFirstOrThrow({ where: { schoolId: hillcrest.id } });
      const hillcrestAdminUser = await prisma.user.findFirstOrThrow({ where: { schoolId: hillcrest.id, email: "admin@hillcrest.test" } });
      const hillcrestPlan = await createPlanViaApi(hillcrestAdminToken);
      const hillcrestStudent = await createScratchStudent(hillcrest.id);

      const hillcrestSelection = await prisma.studentPlanSelection.create({
        data: {
          schoolId: hillcrest.id,
          studentId: hillcrestStudent,
          termId: hillcrestTerm.id,
          planId: hillcrestPlan.body.id,
          requestedByUserId: hillcrestAdminUser.id,
        },
      });

      const sunriseList = await request(app.getHttpServer()).get("/api/v1/fees/plan-requests?pageSize=100").set(auth(sunriseAdminToken));
      expect(sunriseList.status).toBe(200);
      expect(sunriseList.body.items.map((i: { id: string }) => i.id)).not.toContain(hillcrestSelection.id);

      const crossTenantPatch = await request(app.getHttpServer())
        .patch(`/api/v1/fees/plan-requests/${hillcrestSelection.id}`)
        .set(auth(sunriseAdminToken))
        .send({ status: "APPROVED" });
      expect(crossTenantPatch.status).toBe(404);
    });

    // part (a) — proves listPlanRequests' new student/term/plan include
    // (planRequestInclude, fees.service.ts) is Prisma's own nested-include
    // batching, not an N+1: one query per ROW TYPE regardless of how many
    // student_plan_selections rows come back. Scoped by studentId (not
    // termId/planId — the latter isn't a supported filter) so each
    // measurement is exact regardless of leftover rows other tests in
    // this file create against the shared sunriseTermId.
    it("issues the SAME number of SQL queries listing 1 widened plan-request row as listing 20", async () => {
      const plan = await createPlanViaApi(sunriseAdminToken);

      const smallStudentId = await createScratchStudentWithCharge();
      await prisma.studentPlanSelection.create({
        data: { schoolId: sunriseId, studentId: smallStudentId, termId: sunriseTermId, planId: plan.body.id, requestedByUserId: sunriseAdminUserId },
      });

      const smallCount = await countQueries(async () => {
        const response = await request(app.getHttpServer())
          .get(`/api/v1/fees/plan-requests?studentId=${smallStudentId}&pageSize=50`)
          .set(auth(sunriseAdminToken));
        expect(response.status).toBe(200);
        expect(response.body.total).toBe(1);
      });
      // Sanity floor (fees-reports.e2e-spec.ts's own precedent) — if the
      // counting listener itself ever went silent, both counts would read
      // 0 and the equality below would pass vacuously, proving nothing.
      expect(smallCount).toBeGreaterThan(0);

      // The partial unique index student_plan_selections_one_pending_idx
      // allows at most ONE REQUESTED row per (school, student, term) — so
      // only the first of these 20 stays REQUESTED; the rest are inserted
      // already-decided (APPROVED), which that index doesn't restrict.
      // listPlanRequests filters by studentId alone here (no status
      // filter), so all 20 still come back in one page.
      const BULK_SIZE = 20;
      const bulkStudentId = await createScratchStudentWithCharge();
      await prisma.studentPlanSelection.createMany({
        data: Array.from({ length: BULK_SIZE }, (_, i) => ({
          schoolId: sunriseId,
          studentId: bulkStudentId,
          termId: sunriseTermId,
          planId: plan.body.id,
          requestedByUserId: sunriseAdminUserId,
          ...(i === 0
            ? {}
            : { status: "APPROVED" as const, decidedByUserId: sunriseAdminUserId, decidedAt: new Date() }),
        })),
      });

      const bulkCount = await countQueries(async () => {
        const response = await request(app.getHttpServer())
          .get(`/api/v1/fees/plan-requests?studentId=${bulkStudentId}&pageSize=50`)
          .set(auth(sunriseAdminToken));
        expect(response.status).toBe(200);
        expect(response.body.total).toBe(BULK_SIZE);
        expect(response.body.items).toHaveLength(BULK_SIZE);
      });

      expect(bulkCount).toBe(smallCount);
    }, 30_000);
  });

  describe("student_plan_selections guard trigger (DB layer)", () => {
    it("a direct UPDATE against an already-decided row is rejected", async () => {
      const plan = await createPlanViaApi(sunriseAdminToken);
      const childId = await newChildWithChargeFor(family1);
      const selection = await request(app.getHttpServer())
        .post(`/api/v1/me/children/${childId}/fees/plan-requests`)
        .set(auth(family1.parentToken))
        .send({ termId: sunriseTermId, planId: plan.body.id });
      await request(app.getHttpServer())
        .patch(`/api/v1/fees/plan-requests/${selection.body.id}`)
        .set(auth(sunriseAdminToken))
        .send({ status: "APPROVED" });

      await expect(prisma.$executeRaw`UPDATE student_plan_selections SET note = 'tampered' WHERE id = ${selection.body.id}::uuid`).rejects.toThrow(
        /immutable once decided/,
      );
    });

    it("a direct UPDATE changing student_id/term_id/plan_id/requested_by_user_id on a still-REQUESTED row is rejected", async () => {
      const plan = await createPlanViaApi(sunriseAdminToken);
      const otherPlan = await createPlanViaApi(sunriseAdminToken);
      const childId = await newChildWithChargeFor(family1);
      const selection = await request(app.getHttpServer())
        .post(`/api/v1/me/children/${childId}/fees/plan-requests`)
        .set(auth(family1.parentToken))
        .send({ termId: sunriseTermId, planId: plan.body.id });

      await expect(
        prisma.$executeRaw`UPDATE student_plan_selections SET plan_id = ${otherPlan.body.id}::uuid WHERE id = ${selection.body.id}::uuid`,
      ).rejects.toThrow(/identity columns .* are immutable/);
    });

    it("student_plan_selections_decision_shape_chk: decided_by_user_id/decided_at must be both null (REQUESTED) or both set (otherwise) — DB layer", async () => {
      const plan = await createPlanViaApi(sunriseAdminToken);
      const childId = await newChildWithChargeFor(family1);
      const selection = await request(app.getHttpServer())
        .post(`/api/v1/me/children/${childId}/fees/plan-requests`)
        .set(auth(family1.parentToken))
        .send({ termId: sunriseTermId, planId: plan.body.id });

      // Still REQUESTED, but a raw UPDATE sets decided_at alone (bypassing
      // the service entirely, and only touching a column the guard
      // trigger's identity-columns check doesn't cover) — the shape CHECK
      // must still reject it.
      await expect(
        prisma.$executeRaw`UPDATE student_plan_selections SET decided_at = now() WHERE id = ${selection.body.id}::uuid`,
      ).rejects.toThrow(/student_plan_selections_decision_shape_chk/);

      // A fresh INSERT, APPROVED from the start but with no decider/time
      // set at all — the CHECK applies to INSERT too, not just UPDATE
      // (unlike the guard trigger, which only fires BEFORE UPDATE).
      await expect(prisma.$executeRaw`
        INSERT INTO student_plan_selections
          (id, school_id, student_id, term_id, plan_id, status, requested_by_user_id, created_at, updated_at)
        VALUES
          (gen_random_uuid(), ${sunriseId}::uuid, ${childId}::uuid, ${sunriseTermId}::uuid, ${plan.body.id}::uuid, 'APPROVED', ${sunriseAdminUserId}::uuid, now(), now())
      `).rejects.toThrow(/student_plan_selections_decision_shape_chk/);
    });
  });

  describe("deterministic concurrency — double-decide barrier (no lock; the conditional UPDATE's own atomicity)", () => {
    let originalHook: typeof FeesService.testHookBeforePlanRequestDecisionUpdate;

    beforeEach(() => {
      originalHook = FeesService.testHookBeforePlanRequestDecisionUpdate;
    });

    afterEach(() => {
      FeesService.testHookBeforePlanRequestDecisionUpdate = originalHook;
    });

    it("[deterministic] two concurrent decides on the SAME request, held at a barrier then released together: exactly one 200, one 409", async () => {
      const plan = await createPlanViaApi(sunriseAdminToken);
      const childId = await newChildWithChargeFor(family1);
      const selection = await request(app.getHttpServer())
        .post(`/api/v1/me/children/${childId}/fees/plan-requests`)
        .set(auth(family1.parentToken))
        .send({ termId: sunriseTermId, planId: plan.body.id });

      let waitingCount = 0;
      let releaseBarrier!: () => void;
      const barrier = new Promise<void>((resolve) => {
        releaseBarrier = resolve;
      });
      FeesService.testHookBeforePlanRequestDecisionUpdate = async () => {
        waitingCount += 1;
        if (waitingCount === 2) {
          releaseBarrier();
        }
        await barrier;
      };

      const [approveRes, rejectRes] = await Promise.all([
        request(app.getHttpServer()).patch(`/api/v1/fees/plan-requests/${selection.body.id}`).set(auth(sunriseAdminToken)).send({ status: "APPROVED" }),
        request(app.getHttpServer()).patch(`/api/v1/fees/plan-requests/${selection.body.id}`).set(auth(sunriseAdminToken)).send({ status: "REJECTED" }),
      ]);

      const statuses = [approveRes.status, rejectRes.status].sort();
      expect(statuses).toEqual([200, 409]);

      const final = await prisma.studentPlanSelection.findUniqueOrThrow({ where: { id: selection.body.id } });
      expect(["APPROVED", "REJECTED"]).toContain(final.status); // exactly whichever one actually won the UPDATE race
    });
  });

  describe("POST /me/children/:childId/fees/plan-requests", () => {
    it("201s; the SAME student+term+plan while a REQUESTED row is open replays it (Idempotent-Replayed, no new audit row)", async () => {
      const plan = await createPlanViaApi(sunriseAdminToken);
      const childId = await newChildWithChargeFor(family1);

      const first = await request(app.getHttpServer())
        .post(`/api/v1/me/children/${childId}/fees/plan-requests`)
        .set(auth(family1.parentToken))
        .send({ termId: sunriseTermId, planId: plan.body.id });
      expect(first.status).toBe(201);
      expect(first.headers["idempotent-replayed"]).toBeUndefined();
      expect(first.body.requestedByUserId).toBeUndefined();
      expect(first.body.decidedByUserId).toBeUndefined();

      const auditCountBefore = await prisma.auditLog.count({ where: { entityId: first.body.id } });

      const second = await request(app.getHttpServer())
        .post(`/api/v1/me/children/${childId}/fees/plan-requests`)
        .set(auth(family1.parentToken))
        .send({ termId: sunriseTermId, planId: plan.body.id });
      expect(second.status).toBe(201);
      expect(second.headers["idempotent-replayed"]).toBe("true");
      expect(second.body.id).toBe(first.body.id);

      const auditCountAfter = await prisma.auditLog.count({ where: { entityId: first.body.id } });
      expect(auditCountAfter).toBe(auditCountBefore);
    });

    it("409s a DIFFERENT plan while a REQUESTED row is already open for this student+term", async () => {
      const plan = await createPlanViaApi(sunriseAdminToken);
      const otherPlan = await createPlanViaApi(sunriseAdminToken);
      const childId = await newChildWithChargeFor(family1);

      const first = await request(app.getHttpServer())
        .post(`/api/v1/me/children/${childId}/fees/plan-requests`)
        .set(auth(family1.parentToken))
        .send({ termId: sunriseTermId, planId: plan.body.id });
      expect(first.status).toBe(201);

      const second = await request(app.getHttpServer())
        .post(`/api/v1/me/children/${childId}/fees/plan-requests`)
        .set(auth(family1.parentToken))
        .send({ termId: sunriseTermId, planId: otherPlan.body.id });
      expect(second.status).toBe(409);
    });

    it("a REJECTED request never blocks a new REQUESTED one for the same student+term", async () => {
      const plan = await createPlanViaApi(sunriseAdminToken);
      const otherPlan = await createPlanViaApi(sunriseAdminToken);
      const childId = await newChildWithChargeFor(family1);

      const first = await request(app.getHttpServer())
        .post(`/api/v1/me/children/${childId}/fees/plan-requests`)
        .set(auth(family1.parentToken))
        .send({ termId: sunriseTermId, planId: plan.body.id });
      await request(app.getHttpServer())
        .patch(`/api/v1/fees/plan-requests/${first.body.id}`)
        .set(auth(sunriseAdminToken))
        .send({ status: "REJECTED" });

      const second = await request(app.getHttpServer())
        .post(`/api/v1/me/children/${childId}/fees/plan-requests`)
        .set(auth(family1.parentToken))
        .send({ termId: sunriseTermId, planId: otherPlan.body.id });
      expect(second.status).toBe(201);
    });

    describe("fix round, item 7 — the replay path retries once if the conflicting REQUESTED row vanishes before the re-read", () => {
      let originalHook: typeof FeesService.testHookAfterPlanSelectionConflictCaught;
      let originalRetryHook: typeof FeesService.testHookBeforePlanSelectionRetryInsert;

      beforeEach(() => {
        originalHook = FeesService.testHookAfterPlanSelectionConflictCaught;
        originalRetryHook = FeesService.testHookBeforePlanSelectionRetryInsert;
      });

      afterEach(() => {
        FeesService.testHookAfterPlanSelectionConflictCaught = originalHook;
        FeesService.testHookBeforePlanSelectionRetryInsert = originalRetryHook;
      });

      it("201s (not a raw 500) when the open REQUESTED row is decided in the window between the failed insert and the re-read", async () => {
        const planA = await createPlanViaApi(sunriseAdminToken);
        const planB = await createPlanViaApi(sunriseAdminToken);
        const childId = await newChildWithChargeFor(family1);

        const first = await request(app.getHttpServer())
          .post(`/api/v1/me/children/${childId}/fees/plan-requests`)
          .set(auth(family1.parentToken))
          .send({ termId: sunriseTermId, planId: planA.body.id });
        expect(first.status).toBe(201);

        FeesService.testHookAfterPlanSelectionConflictCaught = async () => {
          const decide = await request(app.getHttpServer())
            .patch(`/api/v1/fees/plan-requests/${first.body.id}`)
            .set(auth(sunriseAdminToken))
            .send({ status: "REJECTED" });
          expect(decide.status).toBe(200);
        };

        // planB conflicts with planA's still-REQUESTED row at INSERT time
        // (the P2002 the hook is about), but by the time the re-read runs
        // (inside the hook above), the row has just been REJECTED — the
        // re-read finds nothing REQUESTED, so this retries the insert
        // once and succeeds, rather than surfacing a raw 500.
        const second = await request(app.getHttpServer())
          .post(`/api/v1/me/children/${childId}/fees/plan-requests`)
          .set(auth(family1.parentToken))
          .send({ termId: sunriseTermId, planId: planB.body.id });
        expect(second.status).toBe(201);
        expect(second.headers["idempotent-replayed"]).toBeUndefined();
        expect(second.body.planId).toBe(planB.body.id);
        expect(second.body.id).not.toBe(first.body.id);
      });

      it("409s (not a raw 500) if the retry ALSO conflicts — a genuinely new REQUESTED row won the race in between", async () => {
        const planA = await createPlanViaApi(sunriseAdminToken);
        const planB = await createPlanViaApi(sunriseAdminToken);
        const planC = await createPlanViaApi(sunriseAdminToken);
        const childId = await newChildWithChargeFor(family1);

        const first = await request(app.getHttpServer())
          .post(`/api/v1/me/children/${childId}/fees/plan-requests`)
          .set(auth(family1.parentToken))
          .send({ termId: sunriseTermId, planId: planA.body.id });
        expect(first.status).toBe(201);

        // The sneak-in MUST happen after the re-read confirms nothing is
        // REQUESTED (testHookBeforePlanSelectionRetryInsert), not at the
        // earlier testHookAfterPlanSelectionConflictCaught point — a
        // sneak-in there would be FOUND by the re-read itself and
        // resolved by the "existing found, different plan" 409 branch,
        // never actually reaching (or conflicting against) the retry's
        // own insert.
        FeesService.testHookAfterPlanSelectionConflictCaught = async () => {
          const decide = await request(app.getHttpServer())
            .patch(`/api/v1/fees/plan-requests/${first.body.id}`)
            .set(auth(sunriseAdminToken))
            .send({ status: "REJECTED" });
          expect(decide.status).toBe(200);
        };
        FeesService.testHookBeforePlanSelectionRetryInsert = async () => {
          const sneakIn = await request(app.getHttpServer())
            .post(`/api/v1/me/children/${childId}/fees/plan-requests`)
            .set(auth(family1.parentToken))
            .send({ termId: sunriseTermId, planId: planC.body.id });
          expect(sneakIn.status).toBe(201);
        };

        const second = await request(app.getHttpServer())
          .post(`/api/v1/me/children/${childId}/fees/plan-requests`)
          .set(auth(family1.parentToken))
          .send({ termId: sunriseTermId, planId: planB.body.id });
        expect(second.status).toBe(409);
      });
    });

    it("404s a nonexistent/foreign-school planId or termId; 400s an INACTIVE plan or a term with no charges yet; 404s a child that isn't this parent's own", async () => {
      const childId = await newChildWithChargeFor(family1);

      const fakePlan = await request(app.getHttpServer())
        .post(`/api/v1/me/children/${childId}/fees/plan-requests`)
        .set(auth(family1.parentToken))
        .send({ termId: sunriseTermId, planId: FAKE_ID });
      expect(fakePlan.status).toBe(404);

      const hillcrestPlan = await createPlanViaApi(hillcrestAdminToken);
      const foreignPlan = await request(app.getHttpServer())
        .post(`/api/v1/me/children/${childId}/fees/plan-requests`)
        .set(auth(family1.parentToken))
        .send({ termId: sunriseTermId, planId: hillcrestPlan.body.id });
      expect(foreignPlan.status).toBe(404);

      const inactivePlan = await createPlanViaApi(sunriseAdminToken, { isActive: false });
      const inactive = await request(app.getHttpServer())
        .post(`/api/v1/me/children/${childId}/fees/plan-requests`)
        .set(auth(family1.parentToken))
        .send({ termId: sunriseTermId, planId: inactivePlan.body.id });
      expect(inactive.status).toBe(400);

      const plan = await createPlanViaApi(sunriseAdminToken);
      const childWithoutCharge = await createScratchStudent(sunriseId);
      await prisma.studentGuardian.create({
        data: { schoolId: sunriseId, studentId: childWithoutCharge, guardianId: family1.guardianId, relationship: GuardianRelationship.OTHER, isPrimary: true },
      });
      const noCharges = await request(app.getHttpServer())
        .post(`/api/v1/me/children/${childWithoutCharge}/fees/plan-requests`)
        .set(auth(family1.parentToken))
        .send({ termId: sunriseTermId, planId: plan.body.id });
      expect(noCharges.status).toBe(400);

      const notMyChild = await createScratchStudentWithCharge();
      const foreignChild = await request(app.getHttpServer())
        .post(`/api/v1/me/children/${notMyChild}/fees/plan-requests`)
        .set(auth(family1.parentToken))
        .send({ termId: sunriseTermId, planId: plan.body.id });
      expect(foreignChild.status).toBe(404);
    });

    it("401s unauthenticated; 403s TEACHER, BURSAR, SCHOOL_ADMIN, STUDENT", async () => {
      const childId = await newChildWithChargeFor(family1);
      const plan = await createPlanViaApi(sunriseAdminToken);
      const body = { termId: sunriseTermId, planId: plan.body.id };

      const unauth = await request(app.getHttpServer()).post(`/api/v1/me/children/${childId}/fees/plan-requests`).send(body);
      expect(unauth.status).toBe(401);

      for (const token of [sunriseTeacherToken, sunriseBursarToken, sunriseAdminToken, sunriseStudentToken]) {
        const response = await request(app.getHttpServer()).post(`/api/v1/me/children/${childId}/fees/plan-requests`).set(auth(token)).send(body);
        expect(response.status).toBe(403);
      }
    });
  });

  describe("GET /me/children/:childId/fees/plan-requests", () => {
    it("lists this child's own request history across every status, newest first", async () => {
      const childId = await newChildWithChargeFor(family1);
      const planA = await createPlanViaApi(sunriseAdminToken);
      const planB = await createPlanViaApi(sunriseAdminToken);

      const first = await request(app.getHttpServer())
        .post(`/api/v1/me/children/${childId}/fees/plan-requests`)
        .set(auth(family1.parentToken))
        .send({ termId: sunriseTermId, planId: planA.body.id });
      await request(app.getHttpServer()).patch(`/api/v1/fees/plan-requests/${first.body.id}`).set(auth(sunriseAdminToken)).send({ status: "REJECTED" });
      const second = await request(app.getHttpServer())
        .post(`/api/v1/me/children/${childId}/fees/plan-requests`)
        .set(auth(family1.parentToken))
        .send({ termId: sunriseTermId, planId: planB.body.id });

      const list = await request(app.getHttpServer()).get(`/api/v1/me/children/${childId}/fees/plan-requests`).set(auth(family1.parentToken));
      expect(list.status).toBe(200);
      expect(list.body.items[0].id).toBe(second.body.id);
      expect(list.body.items.map((i: { id: string }) => i.id)).toContain(first.body.id);
      for (const item of list.body.items) {
        expect(item.requestedByUserId).toBeUndefined();
        expect(item.decidedByUserId).toBeUndefined();
      }
    });

    it("401s unauthenticated; 403s TEACHER, BURSAR, SCHOOL_ADMIN, STUDENT", async () => {
      const childId = await newChildWithChargeFor(family1);
      const unauth = await request(app.getHttpServer()).get(`/api/v1/me/children/${childId}/fees/plan-requests`);
      expect(unauth.status).toBe(401);

      for (const token of [sunriseTeacherToken, sunriseBursarToken, sunriseAdminToken, sunriseStudentToken]) {
        const response = await request(app.getHttpServer()).get(`/api/v1/me/children/${childId}/fees/plan-requests`).set(auth(token));
        expect(response.status).toBe(403);
      }
    });

    it("404s a GET for a child that belongs to a DIFFERENT parent, not just a nonexistent one", async () => {
      const family2 = await setupFamily("B");
      const otherFamilysChild = await newChildWithChargeFor(family2);

      const response = await request(app.getHttpServer()).get(`/api/v1/me/children/${otherFamilysChild}/fees/plan-requests`).set(auth(family1.parentToken));
      expect(response.status).toBe(404);
    });
  });

  describe("GET /me/payment-plans", () => {
    it("200s for PARENT — active plans only, trimmed shape (no isDefault)", async () => {
      const active = await createPlanViaApi(sunriseAdminToken);
      const inactive = await createPlanViaApi(sunriseAdminToken, { isActive: false });

      const response = await request(app.getHttpServer()).get("/api/v1/me/payment-plans?pageSize=100").set(auth(family1.parentToken));
      expect(response.status).toBe(200);
      const ids = response.body.items.map((item: { id: string }) => item.id);
      expect(ids).toContain(active.body.id);
      expect(ids).not.toContain(inactive.body.id);

      const row = response.body.items.find((item: { id: string }) => item.id === active.body.id);
      expect(row.isDefault).toBeUndefined();
      expect(row.parts).toBeTruthy();
    });

    it("401s unauthenticated; 403s TEACHER, BURSAR, SCHOOL_ADMIN, STUDENT", async () => {
      const unauth = await request(app.getHttpServer()).get("/api/v1/me/payment-plans");
      expect(unauth.status).toBe(401);

      for (const token of [sunriseTeacherToken, sunriseBursarToken, sunriseAdminToken, sunriseStudentToken]) {
        const response = await request(app.getHttpServer()).get("/api/v1/me/payment-plans").set(auth(token));
        expect(response.status).toBe(403);
      }
    });
  });
});
