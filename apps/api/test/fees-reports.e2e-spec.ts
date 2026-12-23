import { randomUUID } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import request from "supertest";
import bcrypt from "bcrypt";
import { Gender, UserRole } from "@prisma/client";
import { schoolToday } from "@scholametric/shared";
import { createTestApp } from "./utils/create-test-app";
import { loginAs, SEED_PASSWORD } from "./utils/login";
import { deleteLedgerEntriesForStudents } from "./ledger-test-helpers";
import { PrismaService } from "../src/prisma/prisma.service";

// Same seeded mulberry32 PRNG as payments-property.e2e-spec.ts — a tiny,
// deterministic generator so a failure's exact sequence can be replayed
// (FEES_REPORTS_PROPERTY_SEED env override, falls back to a fixed
// default, logged either way).
function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}
const DEFAULT_SEED = 20261221;
const envSeed = process.env.FEES_REPORTS_PROPERTY_SEED;
const SEED = envSeed !== undefined ? Number(envSeed) : DEFAULT_SEED;
if (!Number.isFinite(SEED)) {
  throw new Error(`FEES_REPORTS_PROPERTY_SEED must be a finite number, got: ${JSON.stringify(envSeed)}`);
}
// eslint-disable-next-line no-console
console.log(`[fees-reports property] seed=${SEED} (rerun with FEES_REPORTS_PROPERTY_SEED=${SEED} to reproduce exactly)`);

// v0.10 step 5 (SPEC_V0.10.md §5/§6/§7) — three read-only reports:
// GET /fees/reports/debtors, GET /fees/overview, GET /fees/reports/collections.
//
// A key difference from every earlier fees e2e file: debtors/overview can
// be scoped with classArmId to a SCRATCH class arm this file owns
// exclusively, so an exact-value assertion ("this list has exactly these
// 3 rows") is safe even under a full-suite run where other files' own
// scratch students exist in the same school at the same time. Collections
// and the classArmId-less overview/debtors calls CANNOT be scoped that
// way (collections has no student filter at all; overview sums the whole
// school) — every assertion against THOSE is written as a delta (before
// vs after this file's own fixture), never an absolute total, so it is
// correct regardless of what else is in the database when it runs.
describe("Fees reports (e2e) — SPEC_V0.10.md §5/§6/§7, v0.10 step 5", () => {
  let app: INestApplication;
  let prisma: PrismaService;

  let sunriseId: string;
  let sunriseAdminUserId: string;
  let sunriseScheduleItemId: string;
  let termFirstId: string; // isCurrent: true (seeded)
  let termSecondId: string;

  let hillcrestId: string;
  let hillcrestTermId: string;
  let hillcrestClassArmId: string;

  let sunriseAdminToken: string;
  let sunriseProprietorToken: string;
  let sunriseBursarToken: string;
  let sunriseTeacherToken: string;
  let sunriseParentToken: string;
  let sunriseStudentToken: string;
  let hillcrestAdminToken: string;

  let armMainId: string;
  let armBulkId: string;

  const createdStudentIds: string[] = [];
  const createdUserIds: string[] = [];
  const createdClassArmIds: string[] = [];
  const createdGuardianIds: string[] = [];
  let admissionCounter = 9900;

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  // One persistent listener for the whole file (CLAUDE.md §7 item 8's own
  // "the check itself is never committed" rule doesn't apply here — this
  // IS the production scaffolding `prisma.service.ts` already ships for
  // exactly this purpose, not a throwaway probe). Reset the baseline
  // immediately before each measured call; read the delta immediately
  // after, before anything else can run on the same connection.
  let totalQueries = 0;

  async function countQueries(fn: () => Promise<unknown>): Promise<number> {
    const before = totalQueries;
    await fn();
    return totalQueries - before;
  }

  async function createScratchStudent(
    classArmId: string,
    overrides: Partial<{ lastName: string; status: "ACTIVE" | "WITHDRAWN"; deletedAt: Date | null }> = {},
  ): Promise<string> {
    admissionCounter += 1;
    const student = await prisma.student.create({
      data: {
        schoolId: sunriseId,
        admissionNumber: `E2E-RPT/${admissionCounter}`,
        firstName: "Report",
        lastName: overrides.lastName ?? "Scratch",
        gender: Gender.FEMALE,
        dateOfBirth: new Date(Date.UTC(2014, 0, 1)),
        guardianName: "Report Household",
        guardianPhone: `+234805${admissionCounter}`.slice(0, 14),
        residency: "DAY",
        status: overrides.status ?? "ACTIVE",
        deletedAt: overrides.deletedAt ?? null,
      },
    });
    createdStudentIds.push(student.id);
    const session = await prisma.academicSession.findFirstOrThrow({ where: { schoolId: sunriseId, isCurrent: true } });
    await prisma.studentEnrollment.create({
      data: { schoolId: sunriseId, studentId: student.id, classArmId, sessionId: session.id },
    });
    return student.id;
  }

  async function createCharge(studentId: string, termId: string, amountKobo: number, entryDate: string): Promise<string> {
    const entry = await prisma.ledgerEntry.create({
      data: {
        schoolId: sunriseId,
        studentId,
        termId,
        type: "CHARGE",
        amountKobo,
        scheduleItemId: sunriseScheduleItemId,
        entryDate: new Date(`${entryDate}T00:00:00Z`),
        recordedByUserId: sunriseAdminUserId,
      },
    });
    return entry.id;
  }

  async function payViaApi(studentId: string, amountKobo: number, entryDate?: string, token: string = sunriseBursarToken) {
    return request(app.getHttpServer())
      .post(`/api/v1/fees/students/${studentId}/payments`)
      .set(auth(token))
      .send({ amountKobo, method: "CASH", idempotencyKey: randomUUID(), ...(entryDate ? { entryDate } : {}) });
  }

  async function refundViaApi(studentId: string, amountKobo: number, entryDate?: string) {
    return request(app.getHttpServer())
      .post(`/api/v1/fees/students/${studentId}/refunds`)
      .set(auth(sunriseAdminToken))
      .send({
        amountKobo,
        method: "CASH",
        reference: "E2E-RPT-REFUND",
        reason: "E2E reports test refund",
        idempotencyKey: randomUUID(),
        ...(entryDate ? { entryDate } : {}),
      });
  }

  async function adjustmentViaApi(studentId: string, termId: string, amountKobo: number, entryDate?: string) {
    return request(app.getHttpServer())
      .post(`/api/v1/fees/students/${studentId}/adjustments`)
      .set(auth(sunriseAdminToken))
      .send({ termId, amountKobo, reason: "E2E reports test adjustment", idempotencyKey: randomUUID(), ...(entryDate ? { entryDate } : {}) });
  }

  async function reverseViaApi(entryId: string) {
    return request(app.getHttpServer())
      .post(`/api/v1/fees/entries/${entryId}/reversal`)
      .set(auth(sunriseAdminToken))
      .send({ reason: "E2E reports test reversal" });
  }

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    prisma.$on("query", () => {
      totalQueries += 1;
    });

    sunriseAdminToken = await loginAs(app, "admin@sunrise.test", "sunrise");
    sunriseProprietorToken = await loginAs(app, "proprietor@sunrise.test", "sunrise");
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
    sunriseScheduleItemId = seededSchedule.items[0].id;

    const terms = await prisma.term.findMany({ where: { schoolId: sunriseId }, orderBy: { startsOn: "asc" } });
    termFirstId = terms[0].id;
    termSecondId = terms[1].id;
    if (!(await prisma.term.findFirst({ where: { id: termFirstId, isCurrent: true } }))) {
      throw new Error("Expected the seeded FIRST term to be isCurrent — this file never flips that flag, only reads it.");
    }

    const hillcrest = await prisma.school.findUniqueOrThrow({ where: { slug: "hillcrest" } });
    hillcrestId = hillcrest.id;
    const hillcrestTerm = await prisma.term.findFirstOrThrow({ where: { schoolId: hillcrestId } });
    hillcrestTermId = hillcrestTerm.id;
    const hillcrestArm = await prisma.classArm.findFirstOrThrow({ where: { schoolId: hillcrestId } });
    hillcrestClassArmId = hillcrestArm.id;

    const jss1Level = await prisma.classLevel.findFirstOrThrow({ where: { schoolId: sunriseId, name: "JSS 1" } });
    const armMain = await prisma.classArm.create({ data: { schoolId: sunriseId, classLevelId: jss1Level.id, name: `E2E-RPT-Main-${Date.now()}` } });
    armMainId = armMain.id;
    createdClassArmIds.push(armMain.id);
    const armBulk = await prisma.classArm.create({ data: { schoolId: sunriseId, classLevelId: jss1Level.id, name: `E2E-RPT-Bulk-${Date.now()}` } });
    armBulkId = armBulk.id;
    createdClassArmIds.push(armBulk.id);

    // Scratch PARENT/STUDENT role tokens, same pattern as payment-plans.e2e-spec.ts.
    const parentStudentId = await createScratchStudent(armMainId, { lastName: "RoleParent" });
    const guardian = await prisma.guardian.create({ data: { schoolId: sunriseId, firstName: "Report", lastName: "Guardian", phone: "+2348059990000" } });
    createdGuardianIds.push(guardian.id);
    const parentPasswordHash = await bcrypt.hash(SEED_PASSWORD, 4);
    const parentUsername = `E2ERPTPARENT${Date.now()}`;
    const parentUser = await prisma.user.create({
      data: {
        schoolId: sunriseId,
        role: UserRole.PARENT,
        username: parentUsername,
        guardianId: guardian.id,
        firstName: "Report",
        lastName: "Parent",
        passwordHash: parentPasswordHash,
        mustChangePassword: false,
      },
    });
    createdUserIds.push(parentUser.id);
    sunriseParentToken = await loginAs(app, parentUsername, "sunrise");

    const studentForToken = await createScratchStudent(armMainId, { lastName: "RoleStudent" });
    const studentPasswordHash = await bcrypt.hash(SEED_PASSWORD, 4);
    const studentUsername = `E2ERPTSTU${Date.now()}`;
    const studentUser = await prisma.user.create({
      data: {
        schoolId: sunriseId,
        role: UserRole.STUDENT,
        username: studentUsername,
        studentId: studentForToken,
        firstName: "Report",
        lastName: "Student",
        passwordHash: studentPasswordHash,
        mustChangePassword: false,
      },
    });
    createdUserIds.push(studentUser.id);
    sunriseStudentToken = await loginAs(app, studentUsername, "sunrise");
    // Clean up the throwaway guardian link for parentStudentId right away — not used by any other test below.
    await prisma.studentGuardian.deleteMany({ where: { studentId: parentStudentId } });
  }, 60_000);

  afterAll(async () => {
    try {
      await deleteLedgerEntriesForStudents(prisma, createdStudentIds);
      await prisma.studentEnrollment.deleteMany({ where: { studentId: { in: createdStudentIds } } });
      await prisma.refreshToken.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
      await prisma.student.deleteMany({ where: { id: { in: createdStudentIds } } });
      await prisma.classArm.deleteMany({ where: { id: { in: createdClassArmIds } } });
      await prisma.guardian.deleteMany({ where: { id: { in: createdGuardianIds } } });
    } finally {
      await app.close();
    }
  }, 60_000);

  // ---------------------------------------------------------------------
  describe("role matrix", () => {
    const ROUTES = ["/api/v1/fees/reports/debtors", "/api/v1/fees/overview", "/api/v1/fees/reports/collections?from=2026-01-01&to=2026-01-31"];

    it.each(ROUTES)("GET %s is 401 unauthenticated; 403 for Teacher/Parent/Student", async (path) => {
      const unauth = await request(app.getHttpServer()).get(path);
      expect(unauth.status).toBe(401);

      for (const token of [sunriseTeacherToken, sunriseParentToken, sunriseStudentToken]) {
        const response = await request(app.getHttpServer()).get(path).set(auth(token));
        expect(response.status).toBe(403);
      }
    });

    it.each(ROUTES)("GET %s is 200 for Admin, Proprietor, and Bursar", async (path) => {
      for (const token of [sunriseAdminToken, sunriseProprietorToken, sunriseBursarToken]) {
        const response = await request(app.getHttpServer()).get(path).set(auth(token));
        expect(response.status).toBe(200);
      }
    });
  });

  // ---------------------------------------------------------------------
  describe("tenant isolation and term/classArm 404s", () => {
    it("debtors: termId from another school is 404; classArmId from another school is 404", async () => {
      const badTerm = await request(app.getHttpServer()).get(`/api/v1/fees/reports/debtors?termId=${hillcrestTermId}`).set(auth(sunriseAdminToken));
      expect(badTerm.status).toBe(404);

      const badArm = await request(app.getHttpServer())
        .get(`/api/v1/fees/reports/debtors?termId=${termFirstId}&classArmId=${hillcrestClassArmId}`)
        .set(auth(sunriseAdminToken));
      expect(badArm.status).toBe(404);
    });

    it("a Hillcrest token cannot read a Sunrise classArmId either (404 both directions)", async () => {
      const response = await request(app.getHttpServer())
        .get(`/api/v1/fees/reports/debtors?termId=${hillcrestTermId}&classArmId=${armMainId}`)
        .set(auth(hillcrestAdminToken));
      expect(response.status).toBe(404);
    });

    it("overview: termId from another school is 404", async () => {
      const response = await request(app.getHttpServer()).get(`/api/v1/fees/overview?termId=${hillcrestTermId}`).set(auth(sunriseAdminToken));
      expect(response.status).toBe(404);
    });

    it("collections: termId from another school is 404", async () => {
      const response = await request(app.getHttpServer()).get(`/api/v1/fees/reports/collections?termId=${hillcrestTermId}`).set(auth(sunriseAdminToken));
      expect(response.status).toBe(404);
    });

    it("debtors/overview default to the school's current term when termId is omitted", async () => {
      const debtors = await request(app.getHttpServer()).get(`/api/v1/fees/reports/debtors?classArmId=${armMainId}`).set(auth(sunriseAdminToken));
      expect(debtors.status).toBe(200);
      const overview = await request(app.getHttpServer()).get("/api/v1/fees/overview").set(auth(sunriseAdminToken));
      expect(overview.status).toBe(200);
      expect(overview.body.termId).toBe(termFirstId);
    });

    // v0.10 step 5 DECISIONS item 1's defense-in-depth claim, proven
    // directly: a ledger_entries row that belongs to ANOTHER school but
    // happens to reference THIS school's term id (something the app
    // itself never produces — inserted here only to test the SQL
    // filter's own hygiene, same technique as getLedger's own
    // "review round 3" schoolId-on-every-lookup comment) must NOT move
    // this school's overview figures. This is also exactly the fixture
    // mutation check (a) ("tenant filter removed") is run against.
    it("overview is unaffected by a cross-school ledger row that references this school's own term id", async () => {
      const before = await request(app.getHttpServer()).get(`/api/v1/fees/overview?termId=${termFirstId}`).set(auth(sunriseAdminToken));
      expect(before.status).toBe(200);

      const hillcrestAdminUserId = (await prisma.user.findFirstOrThrow({ where: { schoolId: hillcrestId, email: "admin@hillcrest.test" } })).id;
      const hillcrestStudent = await prisma.student.create({
        data: {
          schoolId: hillcrestId,
          admissionNumber: `E2E-RPT-CROSS/${admissionCounter + 1}`,
          firstName: "Cross",
          lastName: "School",
          gender: Gender.MALE,
          dateOfBirth: new Date(Date.UTC(2014, 0, 1)),
          guardianName: "Cross Household",
          guardianPhone: "+2348059991111",
          residency: "DAY",
        },
      });
      try {
        await prisma.ledgerEntry.create({
          data: {
            schoolId: hillcrestId,
            studentId: hillcrestStudent.id,
            termId: termFirstId, // Sunrise's own current term id, deliberately
            type: "CHARGE",
            amountKobo: 999_999_00,
            scheduleItemId: sunriseScheduleItemId,
            entryDate: new Date(`${schoolToday()}T00:00:00Z`),
            recordedByUserId: hillcrestAdminUserId,
          },
        });

        const after = await request(app.getHttpServer()).get(`/api/v1/fees/overview?termId=${termFirstId}`).set(auth(sunriseAdminToken));
        expect(after.status).toBe(200);
        expect(after.body.chargedKobo).toBe(before.body.chargedKobo);
        expect(after.body.outstandingKobo).toBe(before.body.outstandingKobo);
      } finally {
        await deleteLedgerEntriesForStudents(prisma, [hillcrestStudent.id]);
        await prisma.student.delete({ where: { id: hillcrestStudent.id } });
      }
    });

    // Fix round 1, item 1 — collections has no classArmId/student scope
    // at all to fall back on; this is the direct defense-in-depth proof
    // for its own schoolId filter, same spirit as the overview test just
    // above. Also the mutation-check (collections tenant filter removed)
    // target.
    it("a Hillcrest payment dated today does not move Sunrise's today-window collections", async () => {
      const today = schoolToday();
      const before = await request(app.getHttpServer()).get(`/api/v1/fees/reports/collections?from=${today}&to=${today}`).set(auth(sunriseAdminToken));
      expect(before.status).toBe(200);

      const hillcrestStudent = await prisma.student.create({
        data: {
          schoolId: hillcrestId,
          admissionNumber: `E2E-RPT-CROSS-COLL/${admissionCounter + 1}`,
          firstName: "Cross",
          lastName: "Collections",
          gender: Gender.MALE,
          dateOfBirth: new Date(Date.UTC(2014, 0, 1)),
          guardianName: "Cross Household",
          guardianPhone: "+2348059992222",
          residency: "DAY",
        },
      });
      try {
        const hillcrestAdminUserId = (await prisma.user.findFirstOrThrow({ where: { schoolId: hillcrestId, email: "admin@hillcrest.test" } })).id;
        await prisma.ledgerEntry.create({
          data: {
            schoolId: hillcrestId,
            studentId: hillcrestStudent.id,
            type: "PAYMENT",
            amountKobo: 777_777_00,
            method: "CASH",
            receiptNumber: 900_000_00 + admissionCounter,
            entryDate: new Date(`${today}T00:00:00Z`),
            recordedByUserId: hillcrestAdminUserId,
          },
        });

        const after = await request(app.getHttpServer()).get(`/api/v1/fees/reports/collections?from=${today}&to=${today}`).set(auth(sunriseAdminToken));
        expect(after.status).toBe(200);
        expect(after.body.collectedKobo).toBe(before.body.collectedKobo);
      } finally {
        await deleteLedgerEntriesForStudents(prisma, [hillcrestStudent.id]);
        await prisma.student.delete({ where: { id: hillcrestStudent.id } });
      }
    });
  });

  // ---------------------------------------------------------------------
  describe("debtors", () => {
    it("only outstanding > 0 appears; sorted outstanding desc, then lastName, firstName, id; status is surfaced", async () => {
      const highId = await createScratchStudent(armMainId, { lastName: "Zzz-High" });
      await createCharge(highId, termFirstId, 100_000_00, schoolToday());

      const lowId = await createScratchStudent(armMainId, { lastName: "Aaa-Low" });
      await createCharge(lowId, termFirstId, 10_000_00, schoolToday());

      const paidId = await createScratchStudent(armMainId, { lastName: "Paid-Off" });
      const chargeEntryId = await createCharge(paidId, termFirstId, 5_000_00, schoolToday());
      void chargeEntryId;
      const payRes = await payViaApi(paidId, 5_000_00, schoolToday());
      expect(payRes.status).toBe(201);

      const response = await request(app.getHttpServer())
        .get(`/api/v1/fees/reports/debtors?termId=${termFirstId}&classArmId=${armMainId}&pageSize=100`)
        .set(auth(sunriseAdminToken));
      expect(response.status).toBe(200);

      const ids = response.body.items.map((d: { id: string }) => d.id);
      expect(ids).toContain(highId);
      expect(ids).toContain(lowId);
      expect(ids).not.toContain(paidId); // outstanding is exactly 0 — never listed

      const highIndex = ids.indexOf(highId);
      const lowIndex = ids.indexOf(lowId);
      expect(highIndex).toBeLessThan(lowIndex); // outstanding desc

      const highRow = response.body.items.find((d: { id: string }) => d.id === highId);
      expect(highRow.outstandingKobo).toBe(100_000_00);
      expect(highRow.status).toBe("ACTIVE");
      expect(highRow.admissionNumber).toEqual(expect.any(String));
    });

    it("401/403/200 reconfirmed with classArmId; classArmId from this school but with zero debtors returns an empty, valid page", async () => {
      const emptyArm = await prisma.classArm.create({
        data: { schoolId: sunriseId, classLevelId: (await prisma.classLevel.findFirstOrThrow({ where: { schoolId: sunriseId, name: "JSS 1" } })).id, name: `E2E-RPT-Empty-${Date.now()}` },
      });
      createdClassArmIds.push(emptyArm.id);
      const response = await request(app.getHttpServer())
        .get(`/api/v1/fees/reports/debtors?termId=${termFirstId}&classArmId=${emptyArm.id}`)
        .set(auth(sunriseAdminToken));
      expect(response.status).toBe(200);
      expect(response.body.items).toEqual([]);
      expect(response.body.total).toBe(0);
    });

    it("cross-term FIFO: an older term's unpaid charge is settled before a newer requested term's (mutation-check (b) target)", async () => {
      const studentId = await createScratchStudent(armMainId, { lastName: "Fifo-CrossTerm" });
      await createCharge(studentId, termFirstId, 50_000_00, "2026-09-05"); // older term (FIRST)
      await createCharge(studentId, termSecondId, 30_000_00, "2026-09-05"); // newer/requested term (SECOND)
      const payRes = await payViaApi(studentId, 60_000_00, "2026-09-05");
      expect(payRes.status).toBe(201);

      const secondTermView = await request(app.getHttpServer())
        .get(`/api/v1/fees/reports/debtors?termId=${termSecondId}&classArmId=${armMainId}&pageSize=100`)
        .set(auth(sunriseAdminToken));
      const secondRow = secondTermView.body.items.find((d: { id: string }) => d.id === studentId);
      // 60,000 paid - 50,000 (FIRST, fully settled) = 10,000 leftover applied to SECOND's 30,000 charge.
      expect(secondRow?.outstandingKobo).toBe(20_000_00);

      const firstTermView = await request(app.getHttpServer())
        .get(`/api/v1/fees/reports/debtors?termId=${termFirstId}&classArmId=${armMainId}&pageSize=100`)
        .set(auth(sunriseAdminToken));
      const firstRow = firstTermView.body.items.find((d: { id: string }) => d.id === studentId);
      expect(firstRow).toBeUndefined(); // FIRST is fully settled — outstanding 0, never listed
    });

    it("cross-check: a debtor row's outstandingKobo matches GET .../ledger's own perTerm figure for the same student+term", async () => {
      const studentId = await createScratchStudent(armMainId, { lastName: "CrossCheck" });
      await createCharge(studentId, termFirstId, 77_000_00, schoolToday());
      const payRes = await payViaApi(studentId, 25_000_00, schoolToday());
      expect(payRes.status).toBe(201);

      const debtorsRes = await request(app.getHttpServer())
        .get(`/api/v1/fees/reports/debtors?termId=${termFirstId}&classArmId=${armMainId}&pageSize=100`)
        .set(auth(sunriseAdminToken));
      const row = debtorsRes.body.items.find((d: { id: string }) => d.id === studentId);
      expect(row).toBeDefined();

      const ledgerRes = await request(app.getHttpServer()).get(`/api/v1/fees/students/${studentId}/ledger`).set(auth(sunriseAdminToken));
      const ledgerTerm = ledgerRes.body.balance.perTerm.find((t: { termId: string }) => t.termId === termFirstId);
      expect(row.outstandingKobo).toBe(ledgerTerm.outstandingKobo);
      expect(row.outstandingKobo).toBe(52_000_00);
    });

    // Fix round 1, item 3 — every entry type the ledger has, in one
    // sequence, cross-checked across all three read surfaces. Note on
    // why outstanding ends up 0 here rather than positive: ledger-math's
    // FIFO pool is monotonic — once ANY term's effective charge is fully
    // covered and money is left over, that leftover becomes creditKobo
    // (refundable); if instead a term were left with outstanding > 0,
    // the pool would already be exhausted and there could be no leftover
    // to refund from. A single-term scenario genuinely cannot exhibit
    // "outstanding > 0" and "something to refund" at once — so this test
    // proves cross-surface agreement at outstanding === 0 (the student is
    // correctly ABSENT from the debtors list), not the already-covered
    // "appears in the list" case (see the tests above).
    it("cross-check with every entry type at once (charge, adjustment, payment, reversal, refund): debtors, ledger, and the overview delta all agree", async () => {
      // Snapshot BEFORE any of this test's entries exist — the delta
      // below must capture everything this test adds, not just the part
      // after some arbitrary later point.
      const overviewBefore = await request(app.getHttpServer()).get(`/api/v1/fees/overview?termId=${termFirstId}`).set(auth(sunriseAdminToken));

      const studentId = await createScratchStudent(armMainId, { lastName: "AllTypes" });
      await createCharge(studentId, termFirstId, 100_000_00, schoolToday());
      const adjRes = await adjustmentViaApi(studentId, termFirstId, 20_000_00, schoolToday());
      expect(adjRes.status).toBe(201);

      const paymentARes = await payViaApi(studentId, 60_000_00, schoolToday()); // reversed below
      expect(paymentARes.status).toBe(201);
      const paymentBRes = await payViaApi(studentId, 90_000_00, schoolToday()); // kept
      expect(paymentBRes.status).toBe(201);
      const reversalRes = await reverseViaApi(paymentARes.body.id);
      expect(reversalRes.status).toBe(201);
      // Net paid so far: 90,000 (A cancelled by its own reversal). Effective
      // charge: 100,000 - 20,000 = 80,000. Pool after applying: 10,000
      // leftover credit — enough room for a small refund.
      const refundRes = await refundViaApi(studentId, 4_000_00, schoolToday());
      expect(refundRes.status).toBe(201);

      // debtors: outstanding is exactly 0 (80,000 effective charge fully
      // covered by the 90,000 net payment even after the 4,000 refund
      // eats into the leftover credit) — so this student is ABSENT.
      const debtorsRes = await request(app.getHttpServer())
        .get(`/api/v1/fees/reports/debtors?termId=${termFirstId}&classArmId=${armMainId}&pageSize=100`)
        .set(auth(sunriseAdminToken));
      expect(debtorsRes.body.items.find((d: { id: string }) => d.id === studentId)).toBeUndefined();

      // ledger: raw chargedKobo/adjustedKobo, net = 80,000, outstanding 0.
      const ledgerRes = await request(app.getHttpServer()).get(`/api/v1/fees/students/${studentId}/ledger`).set(auth(sunriseAdminToken));
      const ledgerTerm = ledgerRes.body.balance.perTerm.find((t: { termId: string }) => t.termId === termFirstId);
      expect(ledgerTerm.chargedKobo).toBe(100_000_00);
      expect(ledgerTerm.adjustedKobo).toBe(20_000_00);
      expect(ledgerTerm.outstandingKobo).toBe(0);
      const ledgerNetCharged = ledgerTerm.chargedKobo - ledgerTerm.adjustedKobo;
      expect(ledgerNetCharged).toBe(80_000_00);

      // overview delta: chargedKobo(net) +80,000, outstandingKobo +0,
      // collectedKobo +80,000 — all three surfaces agree, and the refund
      // (which only ever touches leftover credit, never a term's
      // outstanding) moves none of them.
      const overviewAfter = await request(app.getHttpServer()).get(`/api/v1/fees/overview?termId=${termFirstId}`).set(auth(sunriseAdminToken));
      expect(overviewAfter.body.chargedKobo - overviewBefore.body.chargedKobo).toBe(80_000_00);
      expect(overviewAfter.body.outstandingKobo - overviewBefore.body.outstandingKobo).toBe(0);
      expect(overviewAfter.body.collectedKobo - overviewBefore.body.collectedKobo).toBe(80_000_00);
      expect(overviewAfter.body.chargedKobo - overviewBefore.body.chargedKobo).toBe(ledgerNetCharged);
    });

    // Fix round 2 — the test above can't actually catch a reversal bug:
    // payment B alone (90,000) already covers the 80,000 effective
    // charge even if every reversal were silently ignored, so outstanding
    // stays 0 either way. This scenario ends with outstanding > 0, so the
    // number itself is sensitive to how reversals are handled: an
    // ADJUSTMENT reversal attributed to the wrong (NULL) term instead of
    // the adjustment's own term would give 50,000; a PAYMENT reversal not
    // netted out at all would give 10,000. Only correctly handling both
    // gives 70,000.
    //
    // Mutation-check target: NOT the aggregate's
    // COALESCE(le.term_id, reversed.term_id) — reverseEntry (fees.service.ts)
    // already copies termId from the reversed entry onto every REVERSAL
    // row at creation, so le.term_id alone already equals what the
    // COALESCE's fallback would supply; that fallback branch can never
    // actually fire today (see docs/DECISIONS.md, 2026-12-23). The live
    // surface this test DOES catch is `reversed.type AS reversed_type` in
    // the same aggregate — blinding that (e.g. to a literal NULL) stops
    // reversals from being classified as reversing an ADJUSTMENT vs a
    // PAYMENT at all, which this test catches immediately (the student
    // vanishes from the debtors list entirely, confirmed 3/3 failing).
    it("cross-check with reversals of BOTH an adjustment and a payment (outstanding > 0): debtors, ledger, and the overview delta all agree", async () => {
      const overviewBefore = await request(app.getHttpServer()).get(`/api/v1/fees/overview?termId=${termFirstId}`).set(auth(sunriseAdminToken));

      const studentId = await createScratchStudent(armMainId, { lastName: "ReversalMix" });
      await createCharge(studentId, termFirstId, 100_000_00, schoolToday());

      const adjRes = await adjustmentViaApi(studentId, termFirstId, 20_000_00, schoolToday());
      expect(adjRes.status).toBe(201);
      const adjReversalRes = await reverseViaApi(adjRes.body.id);
      expect(adjReversalRes.status).toBe(201);

      const paymentARes = await payViaApi(studentId, 60_000_00, schoolToday()); // reversed below
      expect(paymentARes.status).toBe(201);
      const paymentAReversalRes = await reverseViaApi(paymentARes.body.id);
      expect(paymentAReversalRes.status).toBe(201);

      const paymentBRes = await payViaApi(studentId, 30_000_00, schoolToday()); // kept
      expect(paymentBRes.status).toBe(201);

      // Effective charge: 100,000 - 20,000 + 20,000 (adjustment reversed,
      // correctly attributed back to this term) = 100,000. Net paid:
      // 60,000 - 60,000 (payment A reversed) + 30,000 = 30,000.
      // Outstanding: 100,000 - 30,000 = 70,000.
      const debtorsRes = await request(app.getHttpServer())
        .get(`/api/v1/fees/reports/debtors?termId=${termFirstId}&classArmId=${armMainId}&pageSize=100`)
        .set(auth(sunriseAdminToken));
      const debtorRow = debtorsRes.body.items.find((d: { id: string }) => d.id === studentId);
      expect(debtorRow).toBeDefined(); // outstanding > 0 this time — must appear
      expect(debtorRow.outstandingKobo).toBe(70_000_00);

      const ledgerRes = await request(app.getHttpServer()).get(`/api/v1/fees/students/${studentId}/ledger`).set(auth(sunriseAdminToken));
      const ledgerTerm = ledgerRes.body.balance.perTerm.find((t: { termId: string }) => t.termId === termFirstId);
      expect(ledgerTerm.outstandingKobo).toBe(70_000_00);

      const overviewAfter = await request(app.getHttpServer()).get(`/api/v1/fees/overview?termId=${termFirstId}`).set(auth(sunriseAdminToken));
      expect(overviewAfter.body.chargedKobo - overviewBefore.body.chargedKobo).toBe(100_000_00);
      expect(overviewAfter.body.collectedKobo - overviewBefore.body.collectedKobo).toBe(30_000_00);
      expect(overviewAfter.body.outstandingKobo - overviewBefore.body.outstandingKobo).toBe(70_000_00);
    });

    // Fix round 1, item 6 — forSchool() is a plain `{...where, schoolId}`
    // merge with no implicit deletedAt/status filtering anywhere in the
    // codebase (no Prisma $use/$extends middleware exists), so a WITHDRAWN
    // or soft-deleted student who still owes money is expected to appear
    // here exactly like an ACTIVE one. This test is expected to PASS as
    // written, confirming code and docs already agree; if it fails because
    // forSchool (or some other layer) is filtering deletedAt after all,
    // that is a real discrepancy to report back before changing anything.
    it("a WITHDRAWN student and a soft-deleted student who owe money both appear in debtors, and the overview identity still holds", async () => {
      const withdrawnId = await createScratchStudent(armMainId, { lastName: "Withdrawn-Owes", status: "WITHDRAWN" });
      await createCharge(withdrawnId, termFirstId, 33_000_00, schoolToday());

      const softDeletedId = await createScratchStudent(armMainId, { lastName: "SoftDeleted-Owes", deletedAt: new Date() });
      await createCharge(softDeletedId, termFirstId, 44_000_00, schoolToday());

      const debtorsRes = await request(app.getHttpServer())
        .get(`/api/v1/fees/reports/debtors?termId=${termFirstId}&classArmId=${armMainId}&pageSize=100`)
        .set(auth(sunriseAdminToken));
      expect(debtorsRes.status).toBe(200);

      const withdrawnRow = debtorsRes.body.items.find((d: { id: string }) => d.id === withdrawnId);
      expect(withdrawnRow).toBeDefined();
      expect(withdrawnRow.outstandingKobo).toBe(33_000_00);
      expect(withdrawnRow.status).toBe("WITHDRAWN");

      const softDeletedRow = debtorsRes.body.items.find((d: { id: string }) => d.id === softDeletedId);
      expect(softDeletedRow).toBeDefined();
      expect(softDeletedRow.outstandingKobo).toBe(44_000_00);

      // overview has no classArmId scope, but it shares the same
      // school-wide aggregate as debtors — the identity test elsewhere in
      // this file already proves the two sum to the same total; here we
      // only need chargedKobo === collectedKobo + outstandingKobo to still
      // hold with these two students' unpaid charges mixed in.
      const overviewRes = await request(app.getHttpServer()).get(`/api/v1/fees/overview?termId=${termFirstId}`).set(auth(sunriseAdminToken));
      expect(overviewRes.body.chargedKobo).toBe(overviewRes.body.collectedKobo + overviewRes.body.outstandingKobo);
    });
  });

  // ---------------------------------------------------------------------
  describe("overview", () => {
    // Fix round 1, item 4 — the null-vs-zero rounding rule itself is now
    // unit-tested directly against the pure function in reports-math.spec.ts
    // (0 charged, 1/3, 100%, >100%), so the weak conditional e2e version
    // of this test (which could only assert the null branch when some
    // OTHER test's leftover state happened to leave chargedKobo at 0) has
    // been removed along with its now-unused empty scratch arm.

    // Fix round 1, item 5 — a direct, deterministic delta on the three
    // headline figures, isolated from whatever other fixtures in this
    // file have already touched the term's totals.
    it("delta: charging a scratch student 100,000 then paying 40,000 moves charged/collected/outstanding by exactly that much", async () => {
      const before = await request(app.getHttpServer()).get(`/api/v1/fees/overview?termId=${termFirstId}`).set(auth(sunriseAdminToken));
      expect(before.status).toBe(200);

      const studentId = await createScratchStudent(armMainId, { lastName: "OverviewDelta" });
      await createCharge(studentId, termFirstId, 100_000_00, schoolToday());
      const payRes = await payViaApi(studentId, 40_000_00, schoolToday());
      expect(payRes.status).toBe(201);

      const after = await request(app.getHttpServer()).get(`/api/v1/fees/overview?termId=${termFirstId}`).set(auth(sunriseAdminToken));
      expect(after.status).toBe(200);

      expect(after.body.chargedKobo - before.body.chargedKobo).toBe(100_000_00);
      expect(after.body.collectedKobo - before.body.collectedKobo).toBe(40_000_00);
      expect(after.body.outstandingKobo - before.body.outstandingKobo).toBe(60_000_00);
    });

    it("identity: overview.outstandingKobo equals the sum of every debtors row for the same term (no classArmId filter on either side)", async () => {
      const studentId = await createScratchStudent(armMainId, { lastName: "Identity" });
      await createCharge(studentId, termFirstId, 61_000_00, schoolToday());
      const payRes = await payViaApi(studentId, 20_000_00, schoolToday());
      expect(payRes.status).toBe(201);

      const overviewRes = await request(app.getHttpServer()).get(`/api/v1/fees/overview?termId=${termFirstId}`).set(auth(sunriseAdminToken));
      expect(overviewRes.status).toBe(200);

      let total = 0;
      let page = 1;
      let sumOutstanding = 0;
      // Walk every page of the UNFILTERED debtors list — matches overview's own scope exactly.
      for (;;) {
        const debtorsRes = await request(app.getHttpServer())
          .get(`/api/v1/fees/reports/debtors?termId=${termFirstId}&page=${page}&pageSize=100`)
          .set(auth(sunriseAdminToken));
        expect(debtorsRes.status).toBe(200);
        total = debtorsRes.body.total;
        for (const row of debtorsRes.body.items as { outstandingKobo: number }[]) {
          sumOutstanding += row.outstandingKobo;
        }
        if (page * 100 >= total) break;
        page += 1;
      }

      expect(overviewRes.body.outstandingKobo).toBe(sumOutstanding);
    });

    it("identity: chargedKobo === collectedKobo + outstandingKobo, always", async () => {
      const response = await request(app.getHttpServer()).get(`/api/v1/fees/overview?termId=${termFirstId}`).set(auth(sunriseAdminToken));
      expect(response.body.chargedKobo).toBe(response.body.collectedKobo + response.body.outstandingKobo);
    });
  });

  // ---------------------------------------------------------------------
  describe("collections", () => {
    it("400s: from without to, to without from, both termId and a range, and neither", async () => {
      const fromOnly = await request(app.getHttpServer()).get("/api/v1/fees/reports/collections?from=2026-01-01").set(auth(sunriseAdminToken));
      expect(fromOnly.status).toBe(400);

      const toOnly = await request(app.getHttpServer()).get("/api/v1/fees/reports/collections?to=2026-01-31").set(auth(sunriseAdminToken));
      expect(toOnly.status).toBe(400);

      const both = await request(app.getHttpServer())
        .get(`/api/v1/fees/reports/collections?termId=${termFirstId}&from=2026-01-01&to=2026-01-31`)
        .set(auth(sunriseAdminToken));
      expect(both.status).toBe(400);

      const neither = await request(app.getHttpServer()).get("/api/v1/fees/reports/collections").set(auth(sunriseAdminToken));
      expect(neither.status).toBe(400);
    });

    it("400s: from after to, and a range over 366 days", async () => {
      const reversed = await request(app.getHttpServer()).get("/api/v1/fees/reports/collections?from=2026-02-01&to=2026-01-01").set(auth(sunriseAdminToken));
      expect(reversed.status).toBe(400);

      const tooLong = await request(app.getHttpServer()).get("/api/v1/fees/reports/collections?from=2026-01-01&to=2027-01-05").set(auth(sunriseAdminToken));
      expect(tooLong.status).toBe(400);
    });

    it("400s a non-existent calendar date (2026-02-30)", async () => {
      const response = await request(app.getHttpServer()).get("/api/v1/fees/reports/collections?from=2026-02-30&to=2026-03-01").set(auth(sunriseAdminToken));
      expect(response.status).toBe(400);
    });

    it("term mode resolves to the term's own startsOn/endsOn as the range", async () => {
      const term = await prisma.term.findUniqueOrThrow({ where: { id: termFirstId } });
      const response = await request(app.getHttpServer()).get(`/api/v1/fees/reports/collections?termId=${termFirstId}`).set(auth(sunriseAdminToken));
      expect(response.status).toBe(200);
      expect(response.body.termId).toBe(termFirstId);
      expect(response.body.from).toBe(term.startsOn.toISOString().slice(0, 10));
      expect(response.body.to).toBe(term.endsOn.toISOString().slice(0, 10));
    });

    it("date-range mode: termId is null in the response", async () => {
      const response = await request(app.getHttpServer()).get("/api/v1/fees/reports/collections?from=2026-01-01&to=2026-01-31").set(auth(sunriseAdminToken));
      expect(response.status).toBe(200);
      expect(response.body.termId).toBeNull();
    });

    // Mutation-check (c) target: reversals not subtracted. Also proves the
    // business-date rule — the payment is backdated to January while its
    // OWN createdAt is "now"; the reversal is always recorded on
    // schoolToday() by the API (reverseEntry never accepts a caller-given
    // date). If collections used created_at instead of entry_date, the
    // January-window query below would show 0, not the full payment.
    it("business date is entry_date, not created_at; a reversal reduces collected on ITS OWN date, not the original payment's", async () => {
      const studentId = await createScratchStudent(armMainId, { lastName: "BizDate" });
      const paymentRes = await payViaApi(studentId, 40_000_00, "2026-01-05");
      expect(paymentRes.status).toBe(201);

      const januaryWindow = await request(app.getHttpServer())
        .get("/api/v1/fees/reports/collections?from=2026-01-01&to=2026-01-31")
        .set(auth(sunriseAdminToken));
      const januaryBefore = januaryWindow.body.collectedKobo;

      const today = schoolToday();
      const todayWindowBefore = await request(app.getHttpServer())
        .get(`/api/v1/fees/reports/collections?from=${today}&to=${today}`)
        .set(auth(sunriseAdminToken));
      const todayBefore = todayWindowBefore.body.collectedKobo;

      const reversalRes = await reverseViaApi(paymentRes.body.id);
      expect(reversalRes.status).toBe(201);

      const januaryAfter = await request(app.getHttpServer())
        .get("/api/v1/fees/reports/collections?from=2026-01-01&to=2026-01-31")
        .set(auth(sunriseAdminToken));
      expect(januaryAfter.body.collectedKobo).toBe(januaryBefore); // unchanged — the reversal is NOT dated in January

      const todayWindowAfter = await request(app.getHttpServer())
        .get(`/api/v1/fees/reports/collections?from=${today}&to=${today}`)
        .set(auth(sunriseAdminToken));
      // Only the reversal (dated today) falls in this window — the
      // original payment does not (it's dated in January) — so the delta
      // is exactly -40,000, proving the reversal is counted on its OWN date.
      expect(todayWindowAfter.body.collectedKobo - todayBefore).toBe(-40_000_00);
    });

    it("refundKobo is a separate, subtracted-out line, never merged into collectedKobo", async () => {
      const studentId = await createScratchStudent(armMainId, { lastName: "RefundLine" });
      const today = schoolToday();

      const before = await request(app.getHttpServer()).get(`/api/v1/fees/reports/collections?from=${today}&to=${today}`).set(auth(sunriseAdminToken));

      const paymentRes = await payViaApi(studentId, 10_000_00, today);
      expect(paymentRes.status).toBe(201);
      const refundRes = await refundViaApi(studentId, 3_000_00, today);
      expect(refundRes.status).toBe(201);

      const after = await request(app.getHttpServer()).get(`/api/v1/fees/reports/collections?from=${today}&to=${today}`).set(auth(sunriseAdminToken));

      expect(after.body.collectedKobo - before.body.collectedKobo).toBe(10_000_00); // unaffected by the refund
      expect(after.body.refundKobo - before.body.refundKobo).toBe(3_000_00);
      expect(after.body.netKobo - before.body.netKobo).toBe(7_000_00);
    });
  });

  // ---------------------------------------------------------------------
  // CLAUDE.md §7 item 12's battery/AC-power check must be re-run before
  // THIS describe block specifically if it is ever run as its own
  // isolated invocation — seeding 300 students directly is cheap, but the
  // file as a whole should still only ever run one-at-a-time per the
  // standing battery rule.
  describe("scale: query count is constant regardless of student count", () => {
    it("debtors issues the SAME number of SQL queries for 5 students (armMain) as for 300 (armBulk)", async () => {
      // Diagnosed (not just a "cold first request" guess): debtors() has
      // an early-return branch when debtorIds is empty, which skips the
      // roster/enrollments/classArm/classLevel queries entirely (4 queries
      // instead of 8). Whether armMain already has a debtor at this point
      // depends on whether EARLIER tests in this file happened to run
      // first and charge one of armMain's students — true for the full
      // file, false when this test is run alone via `-t`. A plain repeat
      // HTTP call does nothing about that (confirmed by trying it: it
      // early-returns too, since it doesn't change debtorIds). The actual
      // fix is to guarantee armMain has at least one debtor from THIS
      // test's own fixture, so smallCount always takes the SAME code path
      // as bulkCount regardless of test order or isolation.
      const warmupDebtorId = await createScratchStudent(armMainId, { lastName: "ScaleWarmup" });
      await createCharge(warmupDebtorId, termFirstId, 1_00, schoolToday());

      const smallCount = await countQueries(async () => {
        const response = await request(app.getHttpServer())
          .get(`/api/v1/fees/reports/debtors?termId=${termFirstId}&classArmId=${armMainId}&pageSize=20`)
          .set(auth(sunriseAdminToken));
        expect(response.status).toBe(200);
      });
      // Fix round 1, item 2 — a sanity floor: if the counting mechanism
      // itself were ever broken (e.g. the listener never firing), both
      // smallCount and bulkCount would read 0 and the equality assertion
      // below would pass VACUOUSLY, proving nothing. This also doubles as
      // the mutation-check (N+1 in debtors()) target: an N+1 bug makes
      // bulkCount scale with student count while smallCount stays fixed,
      // so the final equality assertion is what actually catches it — this
      // line only guards against the counter itself going silent.
      expect(smallCount).toBeGreaterThan(0);

      const BULK_SIZE = 300;
      const bulkStudents = await prisma.student.createMany({
        data: Array.from({ length: BULK_SIZE }, (_, i) => {
          admissionCounter += 1;
          return {
            schoolId: sunriseId,
            admissionNumber: `E2E-RPT-BULK/${admissionCounter}`,
            firstName: "Bulk",
            lastName: `Scale${String(i).padStart(4, "0")}`,
            gender: Gender.MALE as Gender,
            dateOfBirth: new Date(Date.UTC(2014, 0, 1)),
            guardianName: "Bulk Household",
            guardianPhone: `+234806${admissionCounter}`.slice(0, 14),
            residency: "DAY" as const,
          };
        }),
      });
      expect(bulkStudents.count).toBe(BULK_SIZE);

      const bulkIds = (await prisma.student.findMany({ where: { schoolId: sunriseId, admissionNumber: { startsWith: "E2E-RPT-BULK/" } }, select: { id: true } })).map((s) => s.id);
      createdStudentIds.push(...bulkIds);

      const session = await prisma.academicSession.findFirstOrThrow({ where: { schoolId: sunriseId, isCurrent: true } });
      await prisma.studentEnrollment.createMany({
        data: bulkIds.map((studentId) => ({ schoolId: sunriseId, studentId, classArmId: armBulkId, sessionId: session.id })),
      });
      await prisma.ledgerEntry.createMany({
        data: bulkIds.map((studentId) => ({
          schoolId: sunriseId,
          studentId,
          termId: termFirstId,
          type: "CHARGE" as const,
          amountKobo: 50_000_00,
          scheduleItemId: sunriseScheduleItemId,
          entryDate: new Date(`${schoolToday()}T00:00:00Z`),
          recordedByUserId: sunriseAdminUserId,
        })),
      });

      const bulkCount = await countQueries(async () => {
        const response = await request(app.getHttpServer())
          .get(`/api/v1/fees/reports/debtors?termId=${termFirstId}&classArmId=${armBulkId}&pageSize=20`)
          .set(auth(sunriseAdminToken));
        expect(response.status).toBe(200);
        expect(response.body.total).toBe(BULK_SIZE);
        expect(response.body.items).toHaveLength(20);
      });

      expect(bulkCount).toBe(smallCount);
    }, 30_000);

    // Fix round 1, item 8 nit — self-contained: this test used to rely on
    // the PRIOR test (above) having already seeded armBulkId with 300
    // students as a side effect. It now creates its own scratch class arm
    // and its own bulk of debtors, so it can run alone (or in any order)
    // and still prove the pagination contract.
    it("100+ debtors paginate correctly: deterministic sort, no overlap or gaps across pages", async () => {
      const PAGINATE_SIZE = 120;
      const jss1Level = await prisma.classLevel.findFirstOrThrow({ where: { schoolId: sunriseId, name: "JSS 1" } });
      const armPaginate = await prisma.classArm.create({ data: { schoolId: sunriseId, classLevelId: jss1Level.id, name: `E2E-RPT-Paginate-${Date.now()}` } });
      createdClassArmIds.push(armPaginate.id);

      const students = await prisma.student.createMany({
        data: Array.from({ length: PAGINATE_SIZE }, (_, i) => {
          admissionCounter += 1;
          return {
            schoolId: sunriseId,
            admissionNumber: `E2E-RPT-PAGINATE/${admissionCounter}`,
            firstName: "Paginate",
            lastName: `Scale${String(i).padStart(4, "0")}`,
            gender: Gender.MALE as Gender,
            dateOfBirth: new Date(Date.UTC(2014, 0, 1)),
            guardianName: "Paginate Household",
            guardianPhone: `+234807${admissionCounter}`.slice(0, 14),
            residency: "DAY" as const,
          };
        }),
      });
      expect(students.count).toBe(PAGINATE_SIZE);

      const studentIds = (await prisma.student.findMany({ where: { schoolId: sunriseId, admissionNumber: { startsWith: "E2E-RPT-PAGINATE/" } }, select: { id: true } })).map((s) => s.id);
      createdStudentIds.push(...studentIds);

      const session = await prisma.academicSession.findFirstOrThrow({ where: { schoolId: sunriseId, isCurrent: true } });
      await prisma.studentEnrollment.createMany({
        data: studentIds.map((studentId) => ({ schoolId: sunriseId, studentId, classArmId: armPaginate.id, sessionId: session.id })),
      });
      await prisma.ledgerEntry.createMany({
        data: studentIds.map((studentId) => ({
          schoolId: sunriseId,
          studentId,
          termId: termFirstId,
          type: "CHARGE" as const,
          amountKobo: 50_000_00,
          scheduleItemId: sunriseScheduleItemId,
          entryDate: new Date(`${schoolToday()}T00:00:00Z`),
          recordedByUserId: sunriseAdminUserId,
        })),
      });

      const pageSize = 25;
      const seenIds = new Set<string>();
      let total = 0;
      for (let page = 1; ; page += 1) {
        const response = await request(app.getHttpServer())
          .get(`/api/v1/fees/reports/debtors?termId=${termFirstId}&classArmId=${armPaginate.id}&page=${page}&pageSize=${pageSize}`)
          .set(auth(sunriseAdminToken));
        expect(response.status).toBe(200);
        total = response.body.total;
        for (const row of response.body.items as { id: string }[]) {
          expect(seenIds.has(row.id)).toBe(false); // no duplicate across pages
          seenIds.add(row.id);
        }
        if (page * pageSize >= total) break;
      }
      expect(total).toBe(PAGINATE_SIZE);
      expect(seenIds.size).toBe(PAGINATE_SIZE);
    }, 30_000);
  });

  // ---------------------------------------------------------------------
  // Independent-reference property test: a FRESH, hand-written FIFO
  // simulation (does not call ledger-math.ts's computeFifoTermBreakdown
  // or computeBalance) checked against the REAL debtors endpoint through
  // the real HTTP API and a real DB — same "share no code with the
  // production math" bar as payments-property.e2e-spec.ts's own oracle.
  describe(`property (e2e): random multi-term charge/payment sequences vs an independent reference (seed=${SEED})`, () => {
    it("debtors' outstandingKobo matches a from-scratch FIFO simulation for 15 random students", async () => {
      const random = mulberry32(SEED);
      const orderedTermIds = [termFirstId, termSecondId];

      for (let iteration = 0; iteration < 15; iteration++) {
        const studentId = await createScratchStudent(armMainId, { lastName: `Prop${iteration}` });

        // Build a small random sequence of CHARGE (either term) and a
        // single PAYMENT, independently tracking expected outstanding
        // per term with plain arrays/loops — a different shape from
        // ledger-math.ts's Map/reduce implementation, computed fresh.
        //
        // Amounts are accumulated per term FIRST, then written as exactly
        // one CHARGE row per term actually touched — ledger_entries has a
        // real UNIQUE(school_id, student_id, term_id, schedule_item_id)
        // (the charge-idempotency index): two random steps landing on the
        // SAME term would otherwise try to insert a second CHARGE row for
        // the same student/term/schedule-item and fail on that constraint.
        // This only changes how the fixture is WRITTEN, not the random
        // walk's distribution or the amounts it produces.
        const chargedByTermIndex = [0, 0];
        const steps = 1 + Math.floor(random() * 3);
        for (let s = 0; s < steps; s++) {
          const termIndex = random() < 0.5 ? 0 : 1;
          const amountKobo = 1_000_00 + Math.floor(random() * 50) * 1_000_00;
          chargedByTermIndex[termIndex] += amountKobo;
        }
        for (let t = 0; t < 2; t++) {
          if (chargedByTermIndex[t] > 0) {
            await createCharge(studentId, orderedTermIds[t], chargedByTermIndex[t], "2026-09-10");
          }
        }
        const paymentKobo = Math.floor(random() * 120) * 1_000_00;
        if (paymentKobo > 0) {
          const payRes = await payViaApi(studentId, paymentKobo, "2026-09-10");
          expect(payRes.status).toBe(201);
        }

        // Independent reference: distribute the payment oldest-term-first.
        let pool = paymentKobo;
        const expectedOutstanding = [0, 0];
        for (let t = 0; t < 2; t++) {
          const charge = chargedByTermIndex[t];
          const applied = Math.min(pool, charge);
          pool -= applied;
          expectedOutstanding[t] = charge - applied;
        }

        for (let t = 0; t < 2; t++) {
          const response = await request(app.getHttpServer())
            .get(`/api/v1/fees/reports/debtors?termId=${orderedTermIds[t]}&classArmId=${armMainId}&pageSize=100`)
            .set(auth(sunriseAdminToken));
          const row = response.body.items.find((d: { id: string }) => d.id === studentId);
          if (expectedOutstanding[t] > 0) {
            expect(row?.outstandingKobo).toBe(expectedOutstanding[t]);
          } else {
            expect(row).toBeUndefined();
          }
        }
      }
    }, 60_000);
  });
});
