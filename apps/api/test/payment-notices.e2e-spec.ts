import { randomUUID } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import request from "supertest";
import bcrypt from "bcrypt";
import { Gender, GuardianRelationship, UserRole } from "@prisma/client";
import { schoolToday } from "@scholametric/shared";
import { createTestApp } from "./utils/create-test-app";
import { loginAs, SEED_PASSWORD } from "./utils/login";
import { deleteLedgerEntriesForStudents } from "./ledger-test-helpers";
import { PrismaService } from "../src/prisma/prisma.service";
import { FeesService } from "../src/fees/fees.service";

const FAKE_ID = "00000000-0000-0000-0000-000000000000";

// v0.10 step 3c (SPEC_V0.10.md §4/§5/§6) — payment notices: a parent's
// "I have paid" claim, reviewed by staff into a real PAYMENT (confirm)
// or turned away (reject).
//
// POST /auth/login has its OWN, much stricter throttle than the general
// 100/min (AuthController: 10/60s, tracked per-IP via AppThrottlerGuard
// — an anonymous request has no user id to track by). Logging in a
// BRAND NEW parent per test (as an earlier draft of this file did) blew
// through that in well under half the file. Fixed here by logging in
// exactly TWO parents ONCE each in beforeAll (family1, family2) and
// giving each test its own fresh scratch CHILD under one of them
// (newChildFor) instead of a fresh LOGIN — a 10-PENDING-notice cap or a
// decided notice in one test still never leaks into another's, since
// the child is always new, only the parent identity is shared.
describe("Payment notices (e2e) — SPEC_V0.10.md §4/§5/§6, v0.10 step 3c", () => {
  let app: INestApplication;
  let prisma: PrismaService;

  let sunriseId: string;
  let hillcrestId: string;
  let hillcrestStudentId: string;

  let sunriseAdminToken: string;
  let sunriseBursarToken: string;
  let sunriseTeacherToken: string;
  let sunriseStudentToken: string;
  let hillcrestAdminToken: string;

  let family1: Family;
  let family2: Family;

  const createdStudentIds: string[] = [];
  const createdUserIds: string[] = [];
  const createdGuardianIds: string[] = [];
  let familyCounter = 0;

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function createScratchStudent(schoolId: string): Promise<string> {
    const stamp = `${Date.now()}-${++familyCounter}`;
    const student = await prisma.student.create({
      data: {
        schoolId,
        admissionNumber: `E2E-NOTICE/${stamp}`,
        firstName: "Notice",
        lastName: "Child",
        gender: Gender.FEMALE,
        dateOfBirth: new Date(Date.UTC(2014, 0, 1)),
        guardianName: "Notice Household",
        guardianPhone: `+234801${stamp}`.slice(0, 14),
        residency: "DAY",
      },
    });
    createdStudentIds.push(student.id);
    return student.id;
  }

  interface Family {
    guardianId: string;
    parentToken: string;
  }

  // Logs in ONCE — see the describe()'s own comment on why this is never
  // called more than twice in the whole file.
  async function setupFamily(tag: string): Promise<Family> {
    const stamp = `${Date.now()}-${tag}`;
    const guardian = await prisma.guardian.create({
      data: { schoolId: sunriseId, firstName: "Notice", lastName: "Guardian", phone: `+234802${stamp}`.slice(0, 14) },
    });
    createdGuardianIds.push(guardian.id);

    const passwordHash = await bcrypt.hash(SEED_PASSWORD, 4); // low cost — test-only
    const username = `E2ENOTICE${tag}${Date.now()}`;
    const user = await prisma.user.create({
      data: {
        schoolId: sunriseId,
        role: UserRole.PARENT,
        username,
        guardianId: guardian.id,
        firstName: "Notice",
        lastName: "Parent",
        passwordHash,
        mustChangePassword: false,
      },
    });
    createdUserIds.push(user.id);

    const parentToken = await loginAs(app, username, "sunrise");
    return { guardianId: guardian.id, parentToken };
  }

  // A fresh scratch child under an EXISTING family — no new login. Every
  // test that needs "a parent and one of their children" calls this
  // instead of setupFamily, so a cap/decision in one test can never leak
  // into another's (the child is always new; only the parent identity,
  // and the login it cost, is shared).
  async function newChildFor(family: Family): Promise<string> {
    const childId = await createScratchStudent(sunriseId);
    await prisma.studentGuardian.create({
      data: { schoolId: sunriseId, studentId: childId, guardianId: family.guardianId, relationship: GuardianRelationship.OTHER, isPrimary: true },
    });
    return childId;
  }

  async function createNoticeViaApi(
    parentToken: string,
    childId: string,
    overrides: Partial<{ amountKobo: number; transferDate: string; bankReference: string }> = {},
  ) {
    const response = await request(app.getHttpServer())
      .post(`/api/v1/me/children/${childId}/fees/payment-notices`)
      .set(auth(parentToken))
      .send({
        amountKobo: overrides.amountKobo ?? 1_500_00,
        transferDate: overrides.transferDate ?? schoolToday(),
        bankReference: overrides.bankReference ?? randomUUID(),
      });
    if (response.status !== 201) {
      throw new Error(`createNoticeViaApi failed: ${response.status} ${JSON.stringify(response.body)}`);
    }
    return response.body as { id: string; amountKobo: number; bankReference: string; status: string };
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
    const hillcrest = await prisma.school.findUniqueOrThrow({ where: { slug: "hillcrest" } });
    hillcrestId = hillcrest.id;

    // Only TWO parent logins for the whole file — see the describe()'s
    // own comment on /auth/login's own 10/60s throttle.
    family1 = await setupFamily("F1");
    family2 = await setupFamily("F2");

    // Fix round item 4 — a STUDENT token, for the role matrix below
    // (PARENT and STUDENT are both 403 on every staff-only route). One
    // more /auth/login call (7 total for the whole file), still well
    // under the 10/60s throttle.
    const studentForTokenId = await createScratchStudent(sunriseId);
    const studentPasswordHash = await bcrypt.hash(SEED_PASSWORD, 4);
    const studentUsername = `E2ENOTICESTU${Date.now()}`;
    const studentUser = await prisma.user.create({
      data: {
        schoolId: sunriseId,
        role: UserRole.STUDENT,
        username: studentUsername,
        studentId: studentForTokenId,
        firstName: "Notice",
        lastName: "Student",
        passwordHash: studentPasswordHash,
        mustChangePassword: false,
      },
    });
    createdUserIds.push(studentUser.id);
    sunriseStudentToken = await loginAs(app, studentUsername, "sunrise");

    const hillcrestStudent = await prisma.student.create({
      data: {
        schoolId: hillcrestId,
        admissionNumber: `E2E-NOTICE-HILL/${Date.now()}`,
        firstName: "Hillcrest",
        lastName: "Student",
        gender: Gender.MALE,
        dateOfBirth: new Date("2013-06-01"),
        guardianName: "E2E Guardian",
        guardianPhone: "+2348040000099",
      },
    });
    hillcrestStudentId = hillcrestStudent.id;
  });

  afterAll(async () => {
    try {
      // payment_notices.ledger_entry_id is onDelete: Restrict — must go
      // before ledger_entries are deleted. hillcrestStudentId included —
      // the Hillcrest tenant-isolation test (fix round item 3) creates a
      // notice directly against it, which would otherwise block
      // student.deleteMany below (payment_notices.student_id is also
      // onDelete: Restrict).
      await prisma.paymentNotice.deleteMany({ where: { studentId: { in: [...createdStudentIds, hillcrestStudentId] } } });
      await deleteLedgerEntriesForStudents(prisma, createdStudentIds);
      await prisma.refreshToken.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
      await prisma.studentGuardian.deleteMany({ where: { studentId: { in: createdStudentIds } } });
      await prisma.student.deleteMany({ where: { id: { in: [...createdStudentIds, hillcrestStudentId] } } });
      await prisma.guardian.deleteMany({ where: { id: { in: createdGuardianIds } } });
    } finally {
      await app.close();
    }
  });

  describe("POST /me/children/:id/fees/payment-notices (parent sends)", () => {
    it("201s — PENDING, visible immediately on the parent's own list", async () => {
      const parentToken = family1.parentToken;
      const childId = await newChildFor(family1);
      const notice = await createNoticeViaApi(parentToken, childId, { amountKobo: 2_000_00, bankReference: "  GTB-NOTICE-001  " });
      expect(notice.status).toBe("PENDING");
      expect(notice.amountKobo).toBe(2_000_00);
      expect(notice.bankReference).toBe("GTB-NOTICE-001"); // trimmed, not normalized-uppercased

      const list = await request(app.getHttpServer()).get(`/api/v1/me/children/${childId}/fees/payment-notices`).set(auth(parentToken));
      expect(list.status).toBe(200);
      expect(list.body.items).toHaveLength(1);
      expect(list.body.items[0].id).toBe(notice.id);
      // Parent view hides the decider entirely (SPEC_V0.10.md §5).
      expect(list.body.items[0].decidedByUserId).toBeUndefined();
      expect(list.body.items[0].sentByUserId).toBeUndefined();
      expect(list.body.items[0].ledgerEntryId).toBeUndefined();
      expect(list.body.items[0].receiptNumber).toBeNull(); // still PENDING
    });

    // Fix round item 3 — createPaymentNotice has no idempotencyKey field
    // (unchanged); a double-click/retry is instead deduped by content
    // against this child's existing PENDING notices.
    it("a retry with the SAME amount/transferDate/normalized reference against an existing PENDING notice replays it, not a second row", async () => {
      const parentToken = family1.parentToken;
      const childId = await newChildFor(family1);
      const reference = `  gtb-${randomUUID()}  `;

      const first = await request(app.getHttpServer())
        .post(`/api/v1/me/children/${childId}/fees/payment-notices`)
        .set(auth(parentToken))
        .send({ amountKobo: 1_500_00, transferDate: schoolToday(), bankReference: reference });
      expect(first.status).toBe(201);
      expect(first.headers["idempotent-replayed"]).toBeUndefined();

      // Same claim, different case/whitespace on the reference — still
      // the same normalized reference.
      const second = await request(app.getHttpServer())
        .post(`/api/v1/me/children/${childId}/fees/payment-notices`)
        .set(auth(parentToken))
        .send({ amountKobo: 1_500_00, transferDate: schoolToday(), bankReference: reference.trim().toUpperCase() });
      expect(second.status).toBe(201);
      expect(second.headers["idempotent-replayed"]).toBe("true");
      expect(second.body.id).toBe(first.body.id);

      const count = await prisma.paymentNotice.count({ where: { studentId: childId } });
      expect(count).toBe(1);
    });

    it("400s a transferDate in the future, a non-positive amount, and a blank bankReference", async () => {
      const parentToken = family1.parentToken;
      const childId = await newChildFor(family1);
      const tomorrow = schoolToday(new Date(Date.now() + 24 * 60 * 60 * 1000));

      const future = await request(app.getHttpServer())
        .post(`/api/v1/me/children/${childId}/fees/payment-notices`)
        .set(auth(parentToken))
        .send({ amountKobo: 1_00, transferDate: tomorrow, bankReference: "x" });
      expect(future.status).toBe(400);

      const zero = await request(app.getHttpServer())
        .post(`/api/v1/me/children/${childId}/fees/payment-notices`)
        .set(auth(parentToken))
        .send({ amountKobo: 0, transferDate: schoolToday(), bankReference: "x" });
      expect(zero.status).toBe(400);

      const blank = await request(app.getHttpServer())
        .post(`/api/v1/me/children/${childId}/fees/payment-notices`)
        .set(auth(parentToken))
        .send({ amountKobo: 1_00, transferDate: schoolToday(), bankReference: "   " });
      expect(blank.status).toBe(400);
    });

    it("401s unauthenticated; 403s a non-PARENT role (Bursar, holding the fees module's OWN write role, is still not a parent)", async () => {
      const childId = await newChildFor(family1);
      const unauth = await request(app.getHttpServer())
        .post(`/api/v1/me/children/${childId}/fees/payment-notices`)
        .send({ amountKobo: 1_00, transferDate: schoolToday(), bankReference: "x" });
      expect(unauth.status).toBe(401);

      const asBursar = await request(app.getHttpServer())
        .post(`/api/v1/me/children/${FAKE_ID}/fees/payment-notices`)
        .set(auth(sunriseBursarToken))
        .send({ amountKobo: 1_00, transferDate: schoolToday(), bankReference: "x" });
      expect(asBursar.status).toBe(403);
    });

    it("404s cross-family: a parent cannot send a notice for a real child outside their own family", async () => {
      const otherChildId = await newChildFor(family2);
      const response = await request(app.getHttpServer())
        .post(`/api/v1/me/children/${otherChildId}/fees/payment-notices`)
        .set(auth(family1.parentToken))
        .send({ amountKobo: 1_00, transferDate: schoolToday(), bankReference: "x" });
      expect(response.status).toBe(404);
    });

    // Fix round item 4 — the same cross-family 404, but on the parent's
    // OWN list (not just the POST above): a real child outside this
    // parent's family must 404 there too, never leak existence via 200.
    it("404s cross-family on the parent's OWN list too", async () => {
      const otherChildId = await newChildFor(family2);
      const response = await request(app.getHttpServer())
        .get(`/api/v1/me/children/${otherChildId}/fees/payment-notices`)
        .set(auth(family1.parentToken));
      expect(response.status).toBe(404);
    });

    it("404s cross-tenant: a Sunrise parent cannot send a notice for a real Hillcrest student id", async () => {
      const parentToken = family1.parentToken;
      const response = await request(app.getHttpServer())
        .post(`/api/v1/me/children/${hillcrestStudentId}/fees/payment-notices`)
        .set(auth(parentToken))
        .send({ amountKobo: 1_00, transferDate: schoolToday(), bankReference: "x" });
      expect(response.status).toBe(404);
    });

    it("caps PENDING notices per child at 10 — the 11th is 409", async () => {
      const parentToken = family1.parentToken;
      const childId = await newChildFor(family1);
      for (let i = 0; i < 10; i++) {
        const notice = await createNoticeViaApi(parentToken, childId);
        expect(notice.status).toBe("PENDING");
      }
      const eleventh = await request(app.getHttpServer())
        .post(`/api/v1/me/children/${childId}/fees/payment-notices`)
        .set(auth(parentToken))
        .send({ amountKobo: 1_00, transferDate: schoolToday(), bankReference: randomUUID() });
      expect(eleventh.status).toBe(409);

      const pendingCount = await prisma.paymentNotice.count({ where: { studentId: childId, status: "PENDING" } });
      expect(pendingCount).toBe(10);
    });

    // Fix round item 2 (2026-12-19 review) — the content-replay check
    // (item 3 of the PRIOR fix round) runs BEFORE the 10-PENDING cap, so
    // a child already AT the cap can still re-send (double-click/retry)
    // one of their own 10 existing notices: 201 + Idempotent-Replayed,
    // never the cap's own 409.
    it("a child already AT the 10-PENDING cap can still re-send one of those 10 — 201 + Idempotent-Replayed, not 409", async () => {
      const parentToken = family1.parentToken;
      const childId = await newChildFor(family1);
      const notices = [];
      for (let i = 0; i < 10; i++) {
        notices.push(await createNoticeViaApi(parentToken, childId));
      }
      const pendingCount = await prisma.paymentNotice.count({ where: { studentId: childId, status: "PENDING" } });
      expect(pendingCount).toBe(10);

      const target = notices[3];
      const fresh = await prisma.paymentNotice.findUniqueOrThrow({ where: { id: target.id } });
      const replay = await request(app.getHttpServer())
        .post(`/api/v1/me/children/${childId}/fees/payment-notices`)
        .set(auth(parentToken))
        .send({
          amountKobo: fresh.amountKobo,
          transferDate: fresh.transferDate.toISOString().slice(0, 10),
          bankReference: fresh.bankReference,
        });
      expect(replay.status).toBe(201);
      expect(replay.headers["idempotent-replayed"]).toBe("true");
      expect(replay.body.id).toBe(target.id);

      const pendingCountAfter = await prisma.paymentNotice.count({ where: { studentId: childId, status: "PENDING" } });
      expect(pendingCountAfter).toBe(10);
    });
  });

  describe("GET /fees/payment-notices (staff queue)", () => {
    it("lists oldest-first, with the student's name/admission number/class, and filters by status", async () => {
      const parentToken = family1.parentToken;
      const childId = await newChildFor(family1);
      const first = await createNoticeViaApi(parentToken, childId);
      const second = await createNoticeViaApi(parentToken, childId);

      const confirmed = await request(app.getHttpServer())
        .post(`/api/v1/fees/payment-notices/${first.id}/confirm`)
        .set(auth(sunriseBursarToken))
        .send({ amountKobo: first.amountKobo, idempotencyKey: randomUUID() });
      expect(confirmed.status).toBe(201);

      const all = await request(app.getHttpServer())
        .get("/api/v1/fees/payment-notices")
        .query({ pageSize: 100 })
        .set(auth(sunriseBursarToken));
      expect(all.status).toBe(200);
      const ids = all.body.items.map((item: { id: string }) => item.id);
      expect(ids.indexOf(first.id)).toBeLessThan(ids.indexOf(second.id)); // oldest-first

      const studentEntry = all.body.items.find((item: { id: string }) => item.id === second.id);
      expect(studentEntry.student.firstName).toBe("Notice");
      expect(studentEntry.student.admissionNumber).toMatch(/^E2E-NOTICE\//);

      const pendingOnly = await request(app.getHttpServer())
        .get("/api/v1/fees/payment-notices")
        .query({ status: "PENDING", pageSize: 100 })
        .set(auth(sunriseBursarToken));
      expect(pendingOnly.body.items.map((item: { id: string }) => item.id)).toContain(second.id);
      expect(pendingOnly.body.items.map((item: { id: string }) => item.id)).not.toContain(first.id);
    });

    it("401s unauthenticated; 403s a TEACHER", async () => {
      const unauth = await request(app.getHttpServer()).get("/api/v1/fees/payment-notices");
      expect(unauth.status).toBe(401);
      const asTeacher = await request(app.getHttpServer()).get("/api/v1/fees/payment-notices").set(auth(sunriseTeacherToken));
      expect(asTeacher.status).toBe(403);
    });

    // Fix round item 3 (2026-12-19 review) — the ORIGINAL version of this
    // test only ever asserted a NEGATIVE ("Hillcrest's list has no
    // Sunrise notices"), which passes vacuously if the Hillcrest list is
    // just empty (e.g. tenant filtering silently broken AND nothing to
    // filter). Now creates a REAL Hillcrest notice first and asserts
    // BOTH directions: it shows up in Hillcrest's own list, and a
    // Sunrise notice created in the same test never shows up in either.
    it("tenant isolation: a Hillcrest notice appears in Hillcrest's list, never Sunrise's; a Sunrise notice appears in Sunrise's, never Hillcrest's", async () => {
      const sunriseChildId = await newChildFor(family1);
      const sunriseNotice = await createNoticeViaApi(family1.parentToken, sunriseChildId);

      const hillcrestAdminUser = await prisma.user.findFirstOrThrow({ where: { schoolId: hillcrestId, email: "admin@hillcrest.test" } });
      const hillcrestNotice = await prisma.paymentNotice.create({
        data: {
          schoolId: hillcrestId,
          studentId: hillcrestStudentId,
          sentByUserId: hillcrestAdminUser.id,
          amountKobo: 3_000_00,
          transferDate: new Date(`${schoolToday()}T00:00:00Z`),
          bankReference: `HILLCREST-${randomUUID()}`,
        },
      });

      const hillcrestList = await request(app.getHttpServer())
        .get("/api/v1/fees/payment-notices")
        .query({ pageSize: 100 })
        .set(auth(hillcrestAdminToken));
      expect(hillcrestList.status).toBe(200);
      const hillcrestIds = hillcrestList.body.items.map((item: { id: string }) => item.id);
      expect(hillcrestIds).toContain(hillcrestNotice.id);
      expect(hillcrestIds).not.toContain(sunriseNotice.id);

      const sunriseList = await request(app.getHttpServer())
        .get("/api/v1/fees/payment-notices")
        .query({ pageSize: 100 })
        .set(auth(sunriseBursarToken));
      expect(sunriseList.status).toBe(200);
      const sunriseIds = sunriseList.body.items.map((item: { id: string }) => item.id);
      expect(sunriseIds).toContain(sunriseNotice.id);
      expect(sunriseIds).not.toContain(hillcrestNotice.id);
    });
  });

  // Fix round item 4 — the role matrix for all 5 routes, enforced in
  // BOTH directions: a parent-only account must never reach a staff-only
  // route, and a staff account (however senior) must never reach a
  // parent-only one. Additional to, not a replacement for, the scattered
  // single-role 403 checks already in each route's own describe block
  // above/below (never loosen a negative sweep — add to it).
  describe("role matrix — SPEC_V0.10.md §5's table enforced in both directions", () => {
    it("PARENT and STUDENT tokens are 403 on every staff-only route", async () => {
      const childId = await newChildFor(family1);
      const notice = await createNoticeViaApi(family1.parentToken, childId);

      for (const token of [family1.parentToken, sunriseStudentToken]) {
        const list = await request(app.getHttpServer()).get("/api/v1/fees/payment-notices").set(auth(token));
        expect(list.status).toBe(403);

        const confirm = await request(app.getHttpServer())
          .post(`/api/v1/fees/payment-notices/${notice.id}/confirm`)
          .set(auth(token))
          .send({ amountKobo: notice.amountKobo, idempotencyKey: randomUUID() });
        expect(confirm.status).toBe(403);

        const reject = await request(app.getHttpServer())
          .post(`/api/v1/fees/payment-notices/${notice.id}/reject`)
          .set(auth(token))
          .send({ reason: "x" });
        expect(reject.status).toBe(403);
      }
    });

    it("TEACHER, SCHOOL_ADMIN, and BURSAR tokens are 403 on both parent-only routes", async () => {
      const childId = await newChildFor(family1);

      for (const token of [sunriseTeacherToken, sunriseAdminToken, sunriseBursarToken]) {
        const post = await request(app.getHttpServer())
          .post(`/api/v1/me/children/${childId}/fees/payment-notices`)
          .set(auth(token))
          .send({ amountKobo: 1_00, transferDate: schoolToday(), bankReference: "x" });
        expect(post.status).toBe(403);

        const get = await request(app.getHttpServer()).get(`/api/v1/me/children/${childId}/fees/payment-notices`).set(auth(token));
        expect(get.status).toBe(403);
      }
    });
  });

  describe("POST /fees/payment-notices/:id/confirm", () => {
    it("201s — creates a BANK_TRANSFER PAYMENT whose entryDate is the notice's transferDate, not today; both the claimed and confirmed amounts stay on record", async () => {
      const parentToken = family1.parentToken;
      const childId = await newChildFor(family1);
      const yesterday = schoolToday(new Date(Date.now() - 24 * 60 * 60 * 1000));
      const notice = await createNoticeViaApi(parentToken, childId, { amountKobo: 1_000_00, transferDate: yesterday, bankReference: randomUUID() });

      const response = await request(app.getHttpServer())
        .post(`/api/v1/fees/payment-notices/${notice.id}/confirm`)
        .set(auth(sunriseBursarToken))
        .send({ amountKobo: 950_00, idempotencyKey: randomUUID() }); // bank statement shows less than claimed

      expect(response.status).toBe(201);
      expect(response.body.status).toBe("CONFIRMED");
      expect(response.body.amountKobo).toBe(1_000_00); // the notice's own claim, untouched
      expect(response.body.decidedByUserId).toBeTruthy();
      expect(response.body.decidedAt).toBeTruthy();
      expect(response.body.ledgerEntryId).toBeTruthy();
      expect(typeof response.body.receiptNumber).toBe("number");

      const entry = await prisma.ledgerEntry.findUniqueOrThrow({ where: { id: response.body.ledgerEntryId } });
      expect(entry.type).toBe("PAYMENT");
      expect(entry.method).toBe("BANK_TRANSFER");
      expect(entry.amountKobo).toBe(950_00); // the bank-confirmed amount, which may differ from the claim
      expect(entry.entryDate.toISOString().slice(0, 10)).toBe(yesterday);
      expect(entry.reference).toBe(notice.bankReference);
    });

    it("404s a nonexistent notice id; 404s cross-tenant (Hillcrest admin against a Sunrise notice)", async () => {
      const notFound = await request(app.getHttpServer())
        .post(`/api/v1/fees/payment-notices/${FAKE_ID}/confirm`)
        .set(auth(sunriseBursarToken))
        .send({ amountKobo: 1_00, idempotencyKey: randomUUID() });
      expect(notFound.status).toBe(404);

      const parentToken = family1.parentToken;
      const childId = await newChildFor(family1);
      const notice = await createNoticeViaApi(parentToken, childId);
      const crossTenant = await request(app.getHttpServer())
        .post(`/api/v1/fees/payment-notices/${notice.id}/confirm`)
        .set(auth(hillcrestAdminToken))
        .send({ amountKobo: notice.amountKobo, idempotencyKey: randomUUID() });
      expect(crossTenant.status).toBe(404);
    });

    it("401s unauthenticated; 403s a TEACHER", async () => {
      const parentToken = family1.parentToken;
      const childId = await newChildFor(family1);
      const notice = await createNoticeViaApi(parentToken, childId);

      const unauth = await request(app.getHttpServer())
        .post(`/api/v1/fees/payment-notices/${notice.id}/confirm`)
        .send({ amountKobo: notice.amountKobo, idempotencyKey: randomUUID() });
      expect(unauth.status).toBe(401);

      const asTeacher = await request(app.getHttpServer())
        .post(`/api/v1/fees/payment-notices/${notice.id}/confirm`)
        .set(auth(sunriseTeacherToken))
        .send({ amountKobo: notice.amountKobo, idempotencyKey: randomUUID() });
      expect(asTeacher.status).toBe(403);
    });

    it("409s confirming an already-REJECTED notice", async () => {
      const parentToken = family1.parentToken;
      const childId = await newChildFor(family1);
      const notice = await createNoticeViaApi(parentToken, childId);
      const rejected = await request(app.getHttpServer())
        .post(`/api/v1/fees/payment-notices/${notice.id}/reject`)
        .set(auth(sunriseAdminToken))
        .send({ reason: "Could not find this transfer on the statement." });
      expect(rejected.status).toBe(200);

      const confirmAttempt = await request(app.getHttpServer())
        .post(`/api/v1/fees/payment-notices/${notice.id}/confirm`)
        .set(auth(sunriseBursarToken))
        .send({ amountKobo: notice.amountKobo, idempotencyKey: randomUUID() });
      expect(confirmAttempt.status).toBe(409);

      const paymentCount = await prisma.ledgerEntry.count({ where: { studentId: childId, type: "PAYMENT" } });
      expect(paymentCount).toBe(0);
    });

    // Plan item 2 — the double-click guard, same shape as createPayment's own.
    describe("idempotency — retry after CONFIRMED", () => {
      it("the SAME idempotencyKey replays: 201 + Idempotent-Replayed, no second payment", async () => {
        const parentToken = family1.parentToken;
        const childId = await newChildFor(family1);
        const notice = await createNoticeViaApi(parentToken, childId);
        const key = randomUUID();

        const first = await request(app.getHttpServer())
          .post(`/api/v1/fees/payment-notices/${notice.id}/confirm`)
          .set(auth(sunriseBursarToken))
          .send({ amountKobo: notice.amountKobo, idempotencyKey: key });
        expect(first.status).toBe(201);
        expect(first.headers["idempotent-replayed"]).toBeUndefined();

        const second = await request(app.getHttpServer())
          .post(`/api/v1/fees/payment-notices/${notice.id}/confirm`)
          .set(auth(sunriseBursarToken))
          .send({ amountKobo: notice.amountKobo, idempotencyKey: key });
        expect(second.status).toBe(201);
        expect(second.headers["idempotent-replayed"]).toBe("true");
        expect(second.body.ledgerEntryId).toBe(first.body.ledgerEntryId);

        const paymentCount = await prisma.ledgerEntry.count({ where: { studentId: childId, type: "PAYMENT" } });
        expect(paymentCount).toBe(1);
      });

      // Fix round item 2(a) — the replay above writes no second
      // audit_logs row: nothing new actually happened (SKIP_AUDIT, same
      // convention as createPayment's own replay).
      it("a replayed confirm writes no second audit_logs row", async () => {
        const parentToken = family1.parentToken;
        const childId = await newChildFor(family1);
        const notice = await createNoticeViaApi(parentToken, childId);
        const key = randomUUID();

        const first = await request(app.getHttpServer())
          .post(`/api/v1/fees/payment-notices/${notice.id}/confirm`)
          .set(auth(sunriseBursarToken))
          .send({ amountKobo: notice.amountKobo, idempotencyKey: key });
        expect(first.status).toBe(201);

        const auditAfterFirst = await prisma.auditLog.count({
          where: { schoolId: sunriseId, entityType: "paymentNotice", action: "paymentNotice.confirm", entityId: notice.id },
        });
        expect(auditAfterFirst).toBe(1);

        const second = await request(app.getHttpServer())
          .post(`/api/v1/fees/payment-notices/${notice.id}/confirm`)
          .set(auth(sunriseBursarToken))
          .send({ amountKobo: notice.amountKobo, idempotencyKey: key });
        expect(second.status).toBe(201);
        expect(second.headers["idempotent-replayed"]).toBe("true");

        const auditAfterReplay = await prisma.auditLog.count({
          where: { schoolId: sunriseId, entityType: "paymentNotice", action: "paymentNotice.confirm", entityId: notice.id },
        });
        expect(auditAfterReplay).toBe(1);
      });

      // Fix round item 2(b) — the key matching alone is not enough: a
      // retry with the SAME key but a DIFFERENT amountKobo against an
      // already-CONFIRMED notice must still 409, same contract as
      // resolvePaymentReplay's own body comparison for createPayment.
      it("the SAME idempotencyKey with a DIFFERENT amountKobo against an already-CONFIRMED notice — 409, not a replay", async () => {
        const parentToken = family1.parentToken;
        const childId = await newChildFor(family1);
        const notice = await createNoticeViaApi(parentToken, childId);
        const key = randomUUID();

        const first = await request(app.getHttpServer())
          .post(`/api/v1/fees/payment-notices/${notice.id}/confirm`)
          .set(auth(sunriseBursarToken))
          .send({ amountKobo: notice.amountKobo, idempotencyKey: key });
        expect(first.status).toBe(201);

        const second = await request(app.getHttpServer())
          .post(`/api/v1/fees/payment-notices/${notice.id}/confirm`)
          .set(auth(sunriseBursarToken))
          .send({ amountKobo: notice.amountKobo + 1_00, idempotencyKey: key });
        expect(second.status).toBe(409);

        const paymentCount = await prisma.ledgerEntry.count({ where: { studentId: childId, type: "PAYMENT" } });
        expect(paymentCount).toBe(1);
      });

      it("a DIFFERENT idempotencyKey against an already-CONFIRMED notice ('double-submit' with no matching key) — 409, not a replay", async () => {
        const parentToken = family1.parentToken;
        const childId = await newChildFor(family1);
        const notice = await createNoticeViaApi(parentToken, childId);

        const first = await request(app.getHttpServer())
          .post(`/api/v1/fees/payment-notices/${notice.id}/confirm`)
          .set(auth(sunriseBursarToken))
          .send({ amountKobo: notice.amountKobo, idempotencyKey: randomUUID() });
        expect(first.status).toBe(201);

        const second = await request(app.getHttpServer())
          .post(`/api/v1/fees/payment-notices/${notice.id}/confirm`)
          .set(auth(sunriseBursarToken))
          .send({ amountKobo: notice.amountKobo, idempotencyKey: randomUUID() });
        expect(second.status).toBe(409);

        const paymentCount = await prisma.ledgerEntry.count({ where: { studentId: childId, type: "PAYMENT" } });
        expect(paymentCount).toBe(1);
      });

      // Plan item 2's "key used elsewhere" case — and plan item 7's "a
      // failed payment leaves the notice PENDING". The key collides with
      // an UNRELATED payment (a different student, created directly),
      // so createLockedPaymentEntry's own pre-check finds it and this
      // confirm must roll back entirely: the notice is never confirmed
      // against someone else's payment.
      it("an idempotencyKey already used by an unrelated payment — 409, and the notice is left PENDING, not partially confirmed", async () => {
        const parentToken = family1.parentToken;
        const childId = await newChildFor(family1);
        const notice = await createNoticeViaApi(parentToken, childId);

        const unrelatedStudentId = await createScratchStudent(sunriseId);
        const collidingKey = randomUUID();
        const unrelatedPayment = await request(app.getHttpServer())
          .post(`/api/v1/fees/students/${unrelatedStudentId}/payments`)
          .set(auth(sunriseAdminToken))
          .send({ amountKobo: 1_00, method: "CASH", idempotencyKey: collidingKey });
        expect(unrelatedPayment.status).toBe(201);

        const response = await request(app.getHttpServer())
          .post(`/api/v1/fees/payment-notices/${notice.id}/confirm`)
          .set(auth(sunriseBursarToken))
          .send({ amountKobo: notice.amountKobo, idempotencyKey: collidingKey });
        expect(response.status).toBe(409);

        const fresh = await prisma.paymentNotice.findUniqueOrThrow({ where: { id: notice.id } });
        expect(fresh.status).toBe("PENDING");
        expect(fresh.ledgerEntryId).toBeNull();

        const paymentCount = await prisma.ledgerEntry.count({ where: { studentId: childId, type: "PAYMENT" } });
        expect(paymentCount).toBe(0);
      });
    });

    // Plan item 3 — BACKLOG.md: createPayment itself has no equivalent guard.
    describe("duplicate-transfer guard", () => {
      it("409s confirming a second notice under the SAME normalized bank reference as an already-confirmed one; the message names the existing receipt", async () => {
        const childA = await newChildFor(family1);
        const childB = await newChildFor(family2);
        const reference = `TRX-${randomUUID()}`;

        const noticeA = await createNoticeViaApi(family1.parentToken, childA, { bankReference: reference });
        const confirmA = await request(app.getHttpServer())
          .post(`/api/v1/fees/payment-notices/${noticeA.id}/confirm`)
          .set(auth(sunriseBursarToken))
          .send({ amountKobo: noticeA.amountKobo, idempotencyKey: randomUUID() });
        expect(confirmA.status).toBe(201);
        const receiptNumber = confirmA.body.receiptNumber as number;

        // Same reference, different case and surrounding whitespace.
        const noticeB = await createNoticeViaApi(family2.parentToken, childB, { bankReference: `  ${reference.toLowerCase()}  ` });
        const confirmB = await request(app.getHttpServer())
          .post(`/api/v1/fees/payment-notices/${noticeB.id}/confirm`)
          .set(auth(sunriseBursarToken))
          .send({ amountKobo: noticeB.amountKobo, idempotencyKey: randomUUID() });
        expect(confirmB.status).toBe(409);
        expect(confirmB.body.message).toContain(`receipt #${receiptNumber}`);

        const freshB = await prisma.paymentNotice.findUniqueOrThrow({ where: { id: noticeB.id } });
        expect(freshB.status).toBe("PENDING");
      });

      it("does NOT 409 against a REVERSED payment under the same reference — the guard only sees ACTIVE payments", async () => {
        const childA = await newChildFor(family1);
        const childB = await newChildFor(family2);
        const reference = `TRX-${randomUUID()}`;

        const noticeA = await createNoticeViaApi(family1.parentToken, childA, { bankReference: reference });
        const confirmA = await request(app.getHttpServer())
          .post(`/api/v1/fees/payment-notices/${noticeA.id}/confirm`)
          .set(auth(sunriseBursarToken))
          .send({ amountKobo: noticeA.amountKobo, idempotencyKey: randomUUID() });
        expect(confirmA.status).toBe(201);

        const reversal = await request(app.getHttpServer())
          .post(`/api/v1/fees/entries/${confirmA.body.ledgerEntryId}/reversal`)
          .set(auth(sunriseAdminToken))
          .send({ reason: "Bank statement correction." });
        expect(reversal.status).toBe(201);

        const noticeB = await createNoticeViaApi(family2.parentToken, childB, { bankReference: reference });
        const confirmB = await request(app.getHttpServer())
          .post(`/api/v1/fees/payment-notices/${noticeB.id}/confirm`)
          .set(auth(sunriseBursarToken))
          .send({ amountKobo: noticeB.amountKobo, idempotencyKey: randomUUID() });
        expect(confirmB.status).toBe(201);
      });
    });

    // Plan item 1 — deterministic, mutation-checked lock tests. Both use
    // the notice's row lock (FOR UPDATE, confirmPaymentNotice) via the
    // new testHookAfterNoticeLockAcquired seam: a confirm is paused for a
    // fixed window WHILE it still holds the lock, and a second decision
    // is sent into that window. If it resolves before the window ends,
    // the lock isn't doing its job. Mutation-checked manually (see the
    // build report): removing the FOR UPDATE clause makes both fail.
    describe("deterministic concurrency — the notice row lock", () => {
      let originalHook: typeof FeesService.testHookAfterNoticeLockAcquired;

      beforeEach(() => {
        originalHook = FeesService.testHookAfterNoticeLockAcquired;
      });

      afterEach(() => {
        FeesService.testHookAfterNoticeLockAcquired = originalHook;
      });

      it("[deterministic] confirm-vs-reject: reject blocks on the locked row and only resolves (409) after the confirm commits", async () => {
        const parentToken = family1.parentToken;
        const childId = await newChildFor(family1);
        const notice = await createNoticeViaApi(parentToken, childId);

        let hookEnteredAt = 0;
        let hookReleasedAt = 0;
        FeesService.testHookAfterNoticeLockAcquired = async () => {
          hookEnteredAt = Date.now();
          await new Promise((resolve) => setTimeout(resolve, 400));
          hookReleasedAt = Date.now();
        };

        const confirmPromise = request(app.getHttpServer())
          .post(`/api/v1/fees/payment-notices/${notice.id}/confirm`)
          .set(auth(sunriseBursarToken))
          .send({ amountKobo: notice.amountKobo, idempotencyKey: randomUUID() })
          .then((res) => res);

        const seamDeadline = Date.now() + 10_000;
        while (hookEnteredAt === 0 && Date.now() < seamDeadline) {
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
        expect(hookEnteredAt).toBeGreaterThan(0);

        let rejectResolvedAt = 0;
        const rejectPromise = request(app.getHttpServer())
          .post(`/api/v1/fees/payment-notices/${notice.id}/reject`)
          .set(auth(sunriseAdminToken))
          .send({ reason: "Racing the confirm" })
          .then((res) => {
            rejectResolvedAt = Date.now();
            return res;
          });

        const [confirmRes, rejectRes] = await Promise.all([confirmPromise, rejectPromise]);

        expect(confirmRes.status).toBe(201);
        expect(rejectRes.status).toBe(409);
        expect(rejectResolvedAt).toBeGreaterThanOrEqual(hookReleasedAt);

        const final = await prisma.paymentNotice.findUniqueOrThrow({ where: { id: notice.id } });
        expect(final.status).toBe("CONFIRMED");

        const paymentCount = await prisma.ledgerEntry.count({ where: { studentId: childId, type: "PAYMENT" } });
        expect(paymentCount).toBe(1);
      });

      it("[deterministic] confirm-vs-confirm: the second confirm blocks on the locked row and only resolves (409) after the first commits", async () => {
        const parentToken = family1.parentToken;
        const childId = await newChildFor(family1);
        const notice = await createNoticeViaApi(parentToken, childId);

        let hookEnteredAt = 0;
        let hookReleasedAt = 0;
        FeesService.testHookAfterNoticeLockAcquired = async () => {
          hookEnteredAt = Date.now();
          await new Promise((resolve) => setTimeout(resolve, 400));
          hookReleasedAt = Date.now();
        };

        const firstPromise = request(app.getHttpServer())
          .post(`/api/v1/fees/payment-notices/${notice.id}/confirm`)
          .set(auth(sunriseBursarToken))
          .send({ amountKobo: notice.amountKobo, idempotencyKey: randomUUID() })
          .then((res) => res);

        const seamDeadline = Date.now() + 10_000;
        while (hookEnteredAt === 0 && Date.now() < seamDeadline) {
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
        expect(hookEnteredAt).toBeGreaterThan(0);

        let secondResolvedAt = 0;
        const secondPromise = request(app.getHttpServer())
          .post(`/api/v1/fees/payment-notices/${notice.id}/confirm`)
          .set(auth(sunriseAdminToken))
          .send({ amountKobo: notice.amountKobo, idempotencyKey: randomUUID() })
          .then((res) => {
            secondResolvedAt = Date.now();
            return res;
          });

        const [firstRes, secondRes] = await Promise.all([firstPromise, secondPromise]);

        expect(firstRes.status).toBe(201);
        expect(secondRes.status).toBe(409);
        // Specifically the ALREADY-DECIDED path (the second confirm's own
        // locked re-read sees CONFIRMED), not merely "409 for some other
        // reason" — without the row lock, the second confirm instead
        // races the duplicate-transfer guard (or the no-redecision
        // trigger) into a DIFFERENT 409/500, which this message would not
        // match. See the build report's mutation check.
        expect(secondRes.body.message).toMatch(/already been confirmed/);
        expect(secondResolvedAt).toBeGreaterThanOrEqual(hookReleasedAt);

        const paymentCount = await prisma.ledgerEntry.count({ where: { studentId: childId, type: "PAYMENT" } });
        expect(paymentCount).toBe(1);
      });
    });

    // Fix round item 1 — deterministic, mutation-checked lock test for
    // the NEW paymentReferenceLockKey advisory lock (lock-keys.ts),
    // closing the race the row lock above does NOT cover: two DIFFERENT
    // notices (different rows, different students) under the SAME bank
    // reference. Confirm A is paused, via testHookAfterDuplicateTransferCheck,
    // AFTER its own duplicate-transfer check has already found nothing —
    // exactly the gap where a second confirm could otherwise race in and
    // create a second payment under the same reference. Mutation-checked
    // manually (see the build report): removing the reference lock's
    // acquisition makes this fail.
    describe("deterministic concurrency — the duplicate-transfer reference lock", () => {
      let originalHook: typeof FeesService.testHookAfterDuplicateTransferCheck;

      beforeEach(() => {
        originalHook = FeesService.testHookAfterDuplicateTransferCheck;
      });

      afterEach(() => {
        FeesService.testHookAfterDuplicateTransferCheck = originalHook;
      });

      it("[deterministic] confirm A (held after its own duplicate-transfer check) blocks confirm B under the same reference; B sees A's commit and 409s", async () => {
        const childA = await newChildFor(family1);
        const childB = await newChildFor(family2);
        const reference = `TRX-${randomUUID()}`;
        const noticeA = await createNoticeViaApi(family1.parentToken, childA, { bankReference: reference });
        const noticeB = await createNoticeViaApi(family2.parentToken, childB, { bankReference: reference });

        let hookEnteredAt = 0;
        let hookReleasedAt = 0;
        FeesService.testHookAfterDuplicateTransferCheck = async () => {
          hookEnteredAt = Date.now();
          await new Promise((resolve) => setTimeout(resolve, 400));
          hookReleasedAt = Date.now();
        };

        const confirmAPromise = request(app.getHttpServer())
          .post(`/api/v1/fees/payment-notices/${noticeA.id}/confirm`)
          .set(auth(sunriseBursarToken))
          .send({ amountKobo: noticeA.amountKobo, idempotencyKey: randomUUID() })
          .then((res) => res);

        const seamDeadline = Date.now() + 10_000;
        while (hookEnteredAt === 0 && Date.now() < seamDeadline) {
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
        expect(hookEnteredAt).toBeGreaterThan(0);

        let confirmBResolvedAt = 0;
        const confirmBPromise = request(app.getHttpServer())
          .post(`/api/v1/fees/payment-notices/${noticeB.id}/confirm`)
          .set(auth(sunriseAdminToken))
          .send({ amountKobo: noticeB.amountKobo, idempotencyKey: randomUUID() })
          .then((res) => {
            confirmBResolvedAt = Date.now();
            return res;
          });

        const [resA, resB] = await Promise.all([confirmAPromise, confirmBPromise]);

        expect(resA.status).toBe(201);
        expect(resB.status).toBe(409);
        expect(resB.body.message).toContain(`receipt #${resA.body.receiptNumber}`);
        expect(confirmBResolvedAt).toBeGreaterThanOrEqual(hookReleasedAt);

        const freshB = await prisma.paymentNotice.findUniqueOrThrow({ where: { id: noticeB.id } });
        expect(freshB.status).toBe("PENDING");

        const paymentCountForReference = await prisma.ledgerEntry.count({
          where: { reference: reference, type: "PAYMENT", method: "BANK_TRANSFER" },
        });
        expect(paymentCountForReference).toBe(1);
      });
    });
  });

  describe("POST /fees/payment-notices/:id/reject", () => {
    it("200s (not 201 — no new row is created) — REJECTED, with reason, decider and timestamp set, never a ledgerEntryId", async () => {
      const parentToken = family1.parentToken;
      const childId = await newChildFor(family1);
      const notice = await createNoticeViaApi(parentToken, childId);

      const response = await request(app.getHttpServer())
        .post(`/api/v1/fees/payment-notices/${notice.id}/reject`)
        .set(auth(sunriseBursarToken))
        .send({ reason: "No matching transfer on this week's statement." });

      expect(response.status).toBe(200);
      expect(response.body.status).toBe("REJECTED");
      expect(response.body.reason).toBe("No matching transfer on this week's statement.");
      expect(response.body.decidedByUserId).toBeTruthy();
      expect(response.body.decidedAt).toBeTruthy();
      expect(response.body.ledgerEntryId).toBeNull();

      const parentList = await request(app.getHttpServer()).get(`/api/v1/me/children/${childId}/fees/payment-notices`).set(auth(parentToken));
      expect(parentList.body.items[0].status).toBe("REJECTED");
      expect(parentList.body.items[0].reason).toBe("No matching transfer on this week's statement.");
    });

    it("400s a missing or blank reason", async () => {
      const parentToken = family1.parentToken;
      const childId = await newChildFor(family1);
      const notice = await createNoticeViaApi(parentToken, childId);
      const missing = await request(app.getHttpServer())
        .post(`/api/v1/fees/payment-notices/${notice.id}/reject`)
        .set(auth(sunriseBursarToken))
        .send({});
      expect(missing.status).toBe(400);

      const blank = await request(app.getHttpServer())
        .post(`/api/v1/fees/payment-notices/${notice.id}/reject`)
        .set(auth(sunriseBursarToken))
        .send({ reason: "   " });
      expect(blank.status).toBe(400);
    });

    it("404s a nonexistent notice id; 404s cross-tenant", async () => {
      const notFound = await request(app.getHttpServer())
        .post(`/api/v1/fees/payment-notices/${FAKE_ID}/reject`)
        .set(auth(sunriseBursarToken))
        .send({ reason: "x" });
      expect(notFound.status).toBe(404);

      const parentToken = family1.parentToken;
      const childId = await newChildFor(family1);
      const notice = await createNoticeViaApi(parentToken, childId);
      const crossTenant = await request(app.getHttpServer())
        .post(`/api/v1/fees/payment-notices/${notice.id}/reject`)
        .set(auth(hillcrestAdminToken))
        .send({ reason: "x" });
      expect(crossTenant.status).toBe(404);
    });

    it("401s unauthenticated; 403s a TEACHER", async () => {
      const parentToken = family1.parentToken;
      const childId = await newChildFor(family1);
      const notice = await createNoticeViaApi(parentToken, childId);

      const unauth = await request(app.getHttpServer()).post(`/api/v1/fees/payment-notices/${notice.id}/reject`).send({ reason: "x" });
      expect(unauth.status).toBe(401);

      const asTeacher = await request(app.getHttpServer())
        .post(`/api/v1/fees/payment-notices/${notice.id}/reject`)
        .set(auth(sunriseTeacherToken))
        .send({ reason: "x" });
      expect(asTeacher.status).toBe(403);
    });

    it("409s rejecting an already-CONFIRMED notice; 409s rejecting an already-REJECTED notice", async () => {
      const parentToken = family1.parentToken;
      const childId = await newChildFor(family1);
      const confirmedNotice = await createNoticeViaApi(parentToken, childId);
      const confirmed = await request(app.getHttpServer())
        .post(`/api/v1/fees/payment-notices/${confirmedNotice.id}/confirm`)
        .set(auth(sunriseBursarToken))
        .send({ amountKobo: confirmedNotice.amountKobo, idempotencyKey: randomUUID() });
      expect(confirmed.status).toBe(201);

      const rejectConfirmed = await request(app.getHttpServer())
        .post(`/api/v1/fees/payment-notices/${confirmedNotice.id}/reject`)
        .set(auth(sunriseAdminToken))
        .send({ reason: "Too late" });
      expect(rejectConfirmed.status).toBe(409);

      const rejectedNotice = await createNoticeViaApi(parentToken, childId);
      const firstReject = await request(app.getHttpServer())
        .post(`/api/v1/fees/payment-notices/${rejectedNotice.id}/reject`)
        .set(auth(sunriseAdminToken))
        .send({ reason: "First reject" });
      expect(firstReject.status).toBe(200);

      const secondReject = await request(app.getHttpServer())
        .post(`/api/v1/fees/payment-notices/${rejectedNotice.id}/reject`)
        .set(auth(sunriseAdminToken))
        .send({ reason: "Second reject" });
      expect(secondReject.status).toBe(409);
    });
  });
});
