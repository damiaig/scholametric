import { randomUUID } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import request from "supertest";
import bcrypt from "bcrypt";
import { Gender, UserRole } from "@prisma/client";
import { createTestApp } from "./utils/create-test-app";
import { loginAs, SEED_PASSWORD } from "./utils/login";
import { PrismaService } from "../src/prisma/prisma.service";
import { FeesService } from "../src/fees/fees.service";

const FAKE_ID = "00000000-0000-0000-0000-000000000000";

// v0.10 step 3d (SPEC_V0.10.md §4/§5/§6) — the school's bank account(s)
// for parent transfers: label + bank name/account name/account number +
// free-text instructions, with a full audit trail of every edit.
//
// school_payment_details/school_payment_detail_history have NO delete
// path anywhere, by design (Q2 — "no delete, ever"), and the history
// table's own triggers (migration 20261220075756) block UPDATE/DELETE/
// TRUNCATE on it unconditionally, even from cleanup code. This means a
// detail that was ever PATCHed can never be removed again (its history
// row's FK is onDelete: Restrict back to the detail, and the history
// row itself cannot be deleted at all) — so, deliberately, this file's
// afterAll does NOT attempt to delete any school_payment_details/
// school_payment_detail_history rows it creates; every label used here
// is a fresh randomUUID(), so no row ever collides with another run's.
// See docs/BACKLOG.md for the resulting (CI-safe, local-only, very
// slow-building) list-pagination caveat.
describe("School payment details (e2e) — SPEC_V0.10.md §4/§5/§6, v0.10 step 3d", () => {
  let app: INestApplication;
  let prisma: PrismaService;

  let sunriseId: string;

  let sunriseAdminToken: string;
  let sunriseBursarToken: string;
  let sunriseTeacherToken: string;
  let sunriseParentToken: string;
  let sunriseStudentToken: string;
  let hillcrestAdminToken: string;

  const createdUserIds: string[] = [];
  const createdGuardianIds: string[] = [];
  const createdStudentIds: string[] = [];

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  function freshLabel(tag: string): string {
    return `E2E-${tag}-${randomUUID()}`;
  }

  async function createDetailViaApi(
    token: string,
    overrides: Partial<{ label: string; bankName: string; accountName: string; accountNumber: string; instructions: string; isActive: boolean }> = {},
  ) {
    const response = await request(app.getHttpServer())
      .post("/api/v1/fees/payment-details")
      .set(auth(token))
      .send({
        label: overrides.label ?? freshLabel("DETAIL"),
        bankName: overrides.bankName ?? "GTBank",
        accountName: overrides.accountName ?? "Sunrise Schools Ltd",
        accountNumber: overrides.accountNumber ?? "0123456789",
        ...(overrides.instructions !== undefined ? { instructions: overrides.instructions } : {}),
        ...(overrides.isActive !== undefined ? { isActive: overrides.isActive } : {}),
      });
    if (response.status !== 201) {
      throw new Error(`createDetailViaApi failed: ${response.status} ${JSON.stringify(response.body)}`);
    }
    return response.body as { id: string; label: string; bankName: string; accountNumber: string; isActive: boolean };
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

    // One scratch PARENT (CHECK requires guardianId set, studentId null)
    // and one scratch STUDENT (studentId set, guardianId null) — same
    // "exactly one of the two" shape payment-notices.e2e-spec.ts's own
    // setup already relies on. Neither needs a real guardian<->student
    // link: GET /me/payment-details is school-wide, not per-child.
    const stamp = Date.now();
    const guardian = await prisma.guardian.create({
      data: { schoolId: sunriseId, firstName: "Detail", lastName: "Guardian", phone: `+234803${stamp}`.slice(0, 14) },
    });
    createdGuardianIds.push(guardian.id);
    const parentPasswordHash = await bcrypt.hash(SEED_PASSWORD, 4); // low cost — test-only
    const parentUsername = `E2EDETAILPARENT${stamp}`;
    const parentUser = await prisma.user.create({
      data: {
        schoolId: sunriseId,
        role: UserRole.PARENT,
        username: parentUsername,
        guardianId: guardian.id,
        firstName: "Detail",
        lastName: "Parent",
        passwordHash: parentPasswordHash,
        mustChangePassword: false,
      },
    });
    createdUserIds.push(parentUser.id);
    sunriseParentToken = await loginAs(app, parentUsername, "sunrise");

    const student = await prisma.student.create({
      data: {
        schoolId: sunriseId,
        admissionNumber: `E2E-DETAIL/${stamp}`,
        firstName: "Detail",
        lastName: "Student",
        gender: Gender.MALE,
        dateOfBirth: new Date(Date.UTC(2013, 0, 1)),
        guardianName: "Detail Household",
        guardianPhone: `+234804${stamp}`.slice(0, 14),
        residency: "DAY",
      },
    });
    createdStudentIds.push(student.id);
    const studentPasswordHash = await bcrypt.hash(SEED_PASSWORD, 4);
    const studentUsername = `E2EDETAILSTU${stamp}`;
    const studentUser = await prisma.user.create({
      data: {
        schoolId: sunriseId,
        role: UserRole.STUDENT,
        username: studentUsername,
        studentId: student.id,
        firstName: "Detail",
        lastName: "StudentUser",
        passwordHash: studentPasswordHash,
        mustChangePassword: false,
      },
    });
    createdUserIds.push(studentUser.id);
    sunriseStudentToken = await loginAs(app, studentUsername, "sunrise");
  });

  afterAll(async () => {
    try {
      await prisma.refreshToken.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
      await prisma.student.deleteMany({ where: { id: { in: createdStudentIds } } });
      await prisma.guardian.deleteMany({ where: { id: { in: createdGuardianIds } } });
    } finally {
      await app.close();
    }
  });

  describe("POST /fees/payment-details", () => {
    it("201s — isActive defaults true", async () => {
      const detail = await createDetailViaApi(sunriseAdminToken);
      expect(detail.isActive).toBe(true);
    });

    it("isActive: false 'publishes' hidden — an account can be prepared before its first real use", async () => {
      const detail = await createDetailViaApi(sunriseAdminToken, { isActive: false });
      expect(detail.isActive).toBe(false);
    });

    it("400s a blank label, a too-long bankName, and a malformed accountNumber", async () => {
      const blankLabel = await request(app.getHttpServer())
        .post("/api/v1/fees/payment-details")
        .set(auth(sunriseAdminToken))
        .send({ label: "   ", bankName: "GTBank", accountName: "Sunrise", accountNumber: "0123456789" });
      expect(blankLabel.status).toBe(400);

      const longBankName = await request(app.getHttpServer())
        .post("/api/v1/fees/payment-details")
        .set(auth(sunriseAdminToken))
        .send({ label: freshLabel("X"), bankName: "B".repeat(101), accountName: "Sunrise", accountNumber: "0123456789" });
      expect(longBankName.status).toBe(400);

      const badAccountNumber = await request(app.getHttpServer())
        .post("/api/v1/fees/payment-details")
        .set(auth(sunriseAdminToken))
        .send({ label: freshLabel("X"), bankName: "GTBank", accountName: "Sunrise", accountNumber: "ab" }); // too short
      expect(badAccountNumber.status).toBe(400);

      const badCharset = await request(app.getHttpServer())
        .post("/api/v1/fees/payment-details")
        .set(auth(sunriseAdminToken))
        .send({ label: freshLabel("X"), bankName: "GTBank", accountName: "Sunrise", accountNumber: "012345678@" });
      expect(badCharset.status).toBe(400);
    });

    it("400s an accountNumber that passes the charset/length check but has fewer than 6 alphanumeric characters", async () => {
      // Fix round, 2026-12-20: "------" and "- - - - -" are both 6-9
      // chars of only [A-Za-z0-9 -], so they satisfied the original
      // regex, but contain zero actual digits/letters.
      for (const accountNumber of ["------", "- - - - -"]) {
        const response = await request(app.getHttpServer())
          .post("/api/v1/fees/payment-details")
          .set(auth(sunriseAdminToken))
          .send({ label: freshLabel("X"), bankName: "GTBank", accountName: "Sunrise", accountNumber });
        expect(response.status).toBe(400);
      }
    });

    it("400s instructions over 1000 characters", async () => {
      const response = await request(app.getHttpServer())
        .post("/api/v1/fees/payment-details")
        .set(auth(sunriseAdminToken))
        .send({ label: freshLabel("X"), bankName: "GTBank", accountName: "Sunrise", accountNumber: "0123456789", instructions: "a".repeat(1001) });
      expect(response.status).toBe(400);
    });

    it("409s a label that collides with an existing ACTIVE row for this school", async () => {
      const label = freshLabel("DUP");
      await createDetailViaApi(sunriseAdminToken, { label });
      const second = await request(app.getHttpServer())
        .post("/api/v1/fees/payment-details")
        .set(auth(sunriseAdminToken))
        .send({ label, bankName: "Access Bank", accountName: "Sunrise", accountNumber: "9876543210" });
      expect(second.status).toBe(409);
    });

    it("the SAME label is fine across two different schools (tenant-scoped uniqueness)", async () => {
      const label = freshLabel("CROSS");
      const sunrise = await createDetailViaApi(sunriseAdminToken, { label });
      const hillcrest = await request(app.getHttpServer())
        .post("/api/v1/fees/payment-details")
        .set(auth(hillcrestAdminToken))
        .send({ label, bankName: "Zenith Bank", accountName: "Hillcrest", accountNumber: "1122334455" });
      expect(hillcrest.status).toBe(201);
      expect(hillcrest.body.id).not.toBe(sunrise.id);
    });

    it("401s unauthenticated; 403s TEACHER, BURSAR, PARENT, STUDENT", async () => {
      const body = { label: freshLabel("ROLE"), bankName: "GTBank", accountName: "Sunrise", accountNumber: "0123456789" };
      const unauth = await request(app.getHttpServer()).post("/api/v1/fees/payment-details").send(body);
      expect(unauth.status).toBe(401);

      for (const token of [sunriseTeacherToken, sunriseBursarToken, sunriseParentToken, sunriseStudentToken]) {
        const response = await request(app.getHttpServer()).post("/api/v1/fees/payment-details").set(auth(token)).send(body);
        expect(response.status).toBe(403);
      }
    });
  });

  describe("GET /fees/payment-details (staff list)", () => {
    it("200s for Admin/Proprietor/Bursar; includes an ACTIVE and an INACTIVE row; 403s Teacher/Parent/Student", async () => {
      const active = await createDetailViaApi(sunriseAdminToken);
      const inactive = await createDetailViaApi(sunriseAdminToken, { isActive: false });

      for (const token of [sunriseAdminToken, sunriseBursarToken]) {
        const response = await request(app.getHttpServer()).get("/api/v1/fees/payment-details?pageSize=100").set(auth(token));
        expect(response.status).toBe(200);
        const ids = response.body.items.map((item: { id: string }) => item.id);
        expect(ids).toContain(active.id);
        expect(ids).toContain(inactive.id);
      }

      for (const token of [sunriseTeacherToken, sunriseParentToken, sunriseStudentToken]) {
        const response = await request(app.getHttpServer()).get("/api/v1/fees/payment-details").set(auth(token));
        expect(response.status).toBe(403);
      }
    });

    it("tenant isolation: a Hillcrest detail never appears in Sunrise's list, and vice versa", async () => {
      const sunriseDetail = await createDetailViaApi(sunriseAdminToken);
      const hillcrestDetail = await request(app.getHttpServer())
        .post("/api/v1/fees/payment-details")
        .set(auth(hillcrestAdminToken))
        .send({ label: freshLabel("HILL"), bankName: "Zenith Bank", accountName: "Hillcrest", accountNumber: "1122334455" });
      expect(hillcrestDetail.status).toBe(201);

      const sunriseList = await request(app.getHttpServer()).get("/api/v1/fees/payment-details?pageSize=100").set(auth(sunriseAdminToken));
      const sunriseIds = sunriseList.body.items.map((item: { id: string }) => item.id);
      expect(sunriseIds).toContain(sunriseDetail.id);
      expect(sunriseIds).not.toContain(hillcrestDetail.body.id);

      const hillcrestList = await request(app.getHttpServer()).get("/api/v1/fees/payment-details?pageSize=100").set(auth(hillcrestAdminToken));
      const hillcrestIds = hillcrestList.body.items.map((item: { id: string }) => item.id);
      expect(hillcrestIds).toContain(hillcrestDetail.body.id);
      expect(hillcrestIds).not.toContain(sunriseDetail.id);
    });
  });

  describe("PATCH /fees/payment-details/:id", () => {
    it("200s a real change — bankName updated, a history row snapshots the OLD value", async () => {
      const detail = await createDetailViaApi(sunriseAdminToken, { bankName: "GTBank" });
      const response = await request(app.getHttpServer())
        .patch(`/api/v1/fees/payment-details/${detail.id}`)
        .set(auth(sunriseAdminToken))
        .send({ bankName: "Access Bank" });
      expect(response.status).toBe(200);
      expect(response.body.bankName).toBe("Access Bank");
      expect(response.headers["idempotent-replayed"]).toBeUndefined();

      const history = await request(app.getHttpServer())
        .get(`/api/v1/fees/payment-details/${detail.id}/history`)
        .set(auth(sunriseAdminToken));
      expect(history.status).toBe(200);
      expect(history.body.items).toHaveLength(1);
      expect(history.body.items[0].bankName).toBe("GTBank"); // the OLD value
      expect(history.body.items[0].supersededByUserId).toBeTruthy();
      expect(history.body.items[0].supersededAt).toBeTruthy();
    });

    it("a no-op PATCH (same values) 200s with Idempotent-Replayed, writes no history row and no audit_logs row", async () => {
      const detail = await createDetailViaApi(sunriseAdminToken, { bankName: "GTBank" });
      const auditCountBefore = await prisma.auditLog.count({ where: { entityId: detail.id } });

      const response = await request(app.getHttpServer())
        .patch(`/api/v1/fees/payment-details/${detail.id}`)
        .set(auth(sunriseAdminToken))
        .send({ bankName: "GTBank" }); // identical to current
      expect(response.status).toBe(200);
      expect(response.headers["idempotent-replayed"]).toBe("true");

      const history = await request(app.getHttpServer())
        .get(`/api/v1/fees/payment-details/${detail.id}/history`)
        .set(auth(sunriseAdminToken));
      expect(history.body.items).toHaveLength(0);

      const auditCountAfter = await prisma.auditLog.count({ where: { entityId: detail.id } });
      expect(auditCountAfter).toBe(auditCountBefore);
    });

    it("400s an empty body", async () => {
      const detail = await createDetailViaApi(sunriseAdminToken);
      const response = await request(app.getHttpServer()).patch(`/api/v1/fees/payment-details/${detail.id}`).set(auth(sunriseAdminToken)).send({});
      expect(response.status).toBe(400);
    });

    it("400s an accountNumber of '------' or '- - - - -' on PATCH too, not just POST", async () => {
      // v0.10 step 4 prep (2026-12-21) — the create-path test for this rule
      // (payment-detail-account-number.validator.ts, shared by both DTOs)
      // existed; this is the matching PATCH coverage that was missing.
      const detail = await createDetailViaApi(sunriseAdminToken);
      for (const accountNumber of ["------", "- - - - -"]) {
        const response = await request(app.getHttpServer())
          .patch(`/api/v1/fees/payment-details/${detail.id}`)
          .set(auth(sunriseAdminToken))
          .send({ accountNumber });
        expect(response.status).toBe(400);
      }
    });

    it("409s a label change that collides with another ACTIVE row; leaves NO history row behind", async () => {
      const takenLabel = freshLabel("TAKEN");
      await createDetailViaApi(sunriseAdminToken, { label: takenLabel });
      const detail = await createDetailViaApi(sunriseAdminToken);

      const response = await request(app.getHttpServer())
        .patch(`/api/v1/fees/payment-details/${detail.id}`)
        .set(auth(sunriseAdminToken))
        .send({ label: takenLabel });
      expect(response.status).toBe(409);

      const history = await request(app.getHttpServer())
        .get(`/api/v1/fees/payment-details/${detail.id}/history`)
        .set(auth(sunriseAdminToken));
      expect(history.body.items).toHaveLength(0);

      // The row itself is untouched too, not just history-free.
      const fresh = await prisma.schoolPaymentDetail.findUniqueOrThrow({ where: { id: detail.id } });
      expect(fresh.label).not.toBe(takenLabel);
    });

    it("reactivating an INACTIVE row into a label an ACTIVE row already holds is also a 409 (the same partial unique index)", async () => {
      const activeLabel = freshLabel("ACTIVE");
      await createDetailViaApi(sunriseAdminToken, { label: activeLabel, isActive: true });
      const inactive = await createDetailViaApi(sunriseAdminToken, { label: freshLabel("INACTIVE"), isActive: false });

      const response = await request(app.getHttpServer())
        .patch(`/api/v1/fees/payment-details/${inactive.id}`)
        .set(auth(sunriseAdminToken))
        .send({ label: activeLabel, isActive: true });
      expect(response.status).toBe(409);
    });

    it("clearing instructions: null explicitly clears it; omitting the key leaves it unchanged", async () => {
      const detail = await createDetailViaApi(sunriseAdminToken, { instructions: "Pay before the 5th of the month." });

      const unrelatedPatch = await request(app.getHttpServer())
        .patch(`/api/v1/fees/payment-details/${detail.id}`)
        .set(auth(sunriseAdminToken))
        .send({ accountName: "Sunrise Schools Limited" });
      expect(unrelatedPatch.status).toBe(200);
      expect(unrelatedPatch.body.instructions).toBe("Pay before the 5th of the month."); // unchanged

      const clearPatch = await request(app.getHttpServer())
        .patch(`/api/v1/fees/payment-details/${detail.id}`)
        .set(auth(sunriseAdminToken))
        .send({ instructions: null });
      expect(clearPatch.status).toBe(200);
      expect(clearPatch.body.instructions).toBeNull();
    });

    it("404s a nonexistent id; 404s cross-tenant", async () => {
      const notFound = await request(app.getHttpServer())
        .patch(`/api/v1/fees/payment-details/${FAKE_ID}`)
        .set(auth(sunriseAdminToken))
        .send({ bankName: "Access Bank" });
      expect(notFound.status).toBe(404);

      const detail = await createDetailViaApi(sunriseAdminToken);
      const crossTenant = await request(app.getHttpServer())
        .patch(`/api/v1/fees/payment-details/${detail.id}`)
        .set(auth(hillcrestAdminToken))
        .send({ bankName: "Access Bank" });
      expect(crossTenant.status).toBe(404);
    });

    it("401s unauthenticated; 403s TEACHER, BURSAR, PARENT, STUDENT", async () => {
      const detail = await createDetailViaApi(sunriseAdminToken);
      const unauth = await request(app.getHttpServer()).patch(`/api/v1/fees/payment-details/${detail.id}`).send({ bankName: "x" });
      expect(unauth.status).toBe(401);

      for (const token of [sunriseTeacherToken, sunriseBursarToken, sunriseParentToken, sunriseStudentToken]) {
        const response = await request(app.getHttpServer()).patch(`/api/v1/fees/payment-details/${detail.id}`).set(auth(token)).send({ bankName: "x" });
        expect(response.status).toBe(403);
      }
    });
  });

  describe("GET /fees/payment-details/:id/history", () => {
    it("newest change first; 404 nonexistent id; 404 cross-tenant; 403 Bursar/Teacher/Parent/Student", async () => {
      const detail = await createDetailViaApi(sunriseAdminToken, { bankName: "First Bank" });
      await request(app.getHttpServer()).patch(`/api/v1/fees/payment-details/${detail.id}`).set(auth(sunriseAdminToken)).send({ bankName: "GTBank" });
      await request(app.getHttpServer()).patch(`/api/v1/fees/payment-details/${detail.id}`).set(auth(sunriseAdminToken)).send({ bankName: "Access Bank" });

      const history = await request(app.getHttpServer()).get(`/api/v1/fees/payment-details/${detail.id}/history`).set(auth(sunriseAdminToken));
      expect(history.status).toBe(200);
      expect(history.body.items).toHaveLength(2);
      expect(history.body.items[0].bankName).toBe("GTBank"); // most recent supersession first
      expect(history.body.items[1].bankName).toBe("First Bank");

      const notFound = await request(app.getHttpServer()).get(`/api/v1/fees/payment-details/${FAKE_ID}/history`).set(auth(sunriseAdminToken));
      expect(notFound.status).toBe(404);

      const crossTenant = await request(app.getHttpServer()).get(`/api/v1/fees/payment-details/${detail.id}/history`).set(auth(hillcrestAdminToken));
      expect(crossTenant.status).toBe(404);

      for (const token of [sunriseBursarToken, sunriseTeacherToken, sunriseParentToken, sunriseStudentToken]) {
        const response = await request(app.getHttpServer()).get(`/api/v1/fees/payment-details/${detail.id}/history`).set(auth(token));
        expect(response.status).toBe(403);
      }
    });

    it("two history rows with the SAME supersededAt break the tie by id desc (fix round, 2026-12-20)", async () => {
      // The PATCH flow can never itself produce two history rows with an
      // identical supersededAt (each PATCH re-reads `new Date()` under its
      // own lock), so to exercise the id-desc tiebreak at all we have to
      // insert two tied rows directly — INSERT is allowed on this table,
      // only UPDATE/DELETE/TRUNCATE are trigger-blocked.
      const detail = await createDetailViaApi(sunriseAdminToken, { bankName: "First Bank" });
      const admin = await prisma.user.findFirstOrThrow({ where: { schoolId: sunriseId, role: UserRole.SCHOOL_ADMIN } });
      const tiedAt = new Date();
      const [lowerId, higherId] = [randomUUID(), randomUUID()].sort();

      for (const id of [lowerId, higherId]) {
        await prisma.$executeRaw`
          INSERT INTO school_payment_detail_history
            (id, school_id, payment_detail_id, label, bank_name, account_name, account_number, is_active, superseded_by_user_id, superseded_at, created_at, updated_at)
          VALUES
            (${id}::uuid, ${sunriseId}::uuid, ${detail.id}::uuid, ${detail.label}, 'First Bank', 'Sunrise', '0123456789', true, ${admin.id}::uuid, ${tiedAt}, now(), now())
        `;
      }

      const history = await request(app.getHttpServer())
        .get(`/api/v1/fees/payment-details/${detail.id}/history?pageSize=100`)
        .set(auth(sunriseAdminToken));
      expect(history.status).toBe(200);
      const ids = history.body.items.map((item: { id: string }) => item.id);
      expect(ids.indexOf(higherId)).toBeLessThan(ids.indexOf(lowerId));
    });
  });

  describe("GET /me/payment-details (parent)", () => {
    it("200s for PARENT — active rows only, trimmed shape (no isActive/createdByUserId/updatedByUserId)", async () => {
      const active = await createDetailViaApi(sunriseAdminToken);
      const inactive = await createDetailViaApi(sunriseAdminToken, { isActive: false });

      const response = await request(app.getHttpServer()).get("/api/v1/me/payment-details?pageSize=100").set(auth(sunriseParentToken));
      expect(response.status).toBe(200);
      const ids = response.body.items.map((item: { id: string }) => item.id);
      expect(ids).toContain(active.id);
      expect(ids).not.toContain(inactive.id);

      const row = response.body.items.find((item: { id: string }) => item.id === active.id);
      expect(row.isActive).toBeUndefined();
      expect(row.createdByUserId).toBeUndefined();
      expect(row.updatedByUserId).toBeUndefined();
      expect(row.bankName).toBeTruthy();
      expect(row.accountNumber).toBeTruthy();
    });

    it("tenant isolation: a Sunrise parent never sees a Hillcrest detail", async () => {
      const hillcrestDetail = await request(app.getHttpServer())
        .post("/api/v1/fees/payment-details")
        .set(auth(hillcrestAdminToken))
        .send({ label: freshLabel("HILLME"), bankName: "Zenith Bank", accountName: "Hillcrest", accountNumber: "1122334455" });
      expect(hillcrestDetail.status).toBe(201);

      const response = await request(app.getHttpServer()).get("/api/v1/me/payment-details?pageSize=100").set(auth(sunriseParentToken));
      const ids = response.body.items.map((item: { id: string }) => item.id);
      expect(ids).not.toContain(hillcrestDetail.body.id);
    });

    it("401s unauthenticated; 403s STUDENT and every staff role", async () => {
      const unauth = await request(app.getHttpServer()).get("/api/v1/me/payment-details");
      expect(unauth.status).toBe(401);

      for (const token of [sunriseStudentToken, sunriseTeacherToken, sunriseBursarToken, sunriseAdminToken]) {
        const response = await request(app.getHttpServer()).get("/api/v1/me/payment-details").set(auth(token));
        expect(response.status).toBe(403);
      }
    });
  });

  describe("school_payment_detail_history is append-only (DB triggers)", () => {
    it("a direct UPDATE against the history table is rejected by the DB", async () => {
      const detail = await createDetailViaApi(sunriseAdminToken, { bankName: "First Bank" });
      await request(app.getHttpServer()).patch(`/api/v1/fees/payment-details/${detail.id}`).set(auth(sunriseAdminToken)).send({ bankName: "GTBank" });
      const [row] = await prisma.$queryRaw<{ id: string }[]>`SELECT id FROM school_payment_detail_history WHERE payment_detail_id = ${detail.id}::uuid`;
      expect(row).toBeTruthy();

      await expect(prisma.$executeRaw`UPDATE school_payment_detail_history SET bank_name = 'Tampered' WHERE id = ${row.id}::uuid`).rejects.toThrow(
        /append-only/,
      );
    });

    it("a direct DELETE against the history table is rejected by the DB", async () => {
      const detail = await createDetailViaApi(sunriseAdminToken, { bankName: "First Bank" });
      await request(app.getHttpServer()).patch(`/api/v1/fees/payment-details/${detail.id}`).set(auth(sunriseAdminToken)).send({ bankName: "GTBank" });
      const [row] = await prisma.$queryRaw<{ id: string }[]>`SELECT id FROM school_payment_detail_history WHERE payment_detail_id = ${detail.id}::uuid`;
      expect(row).toBeTruthy();

      await expect(prisma.$executeRaw`DELETE FROM school_payment_detail_history WHERE id = ${row.id}::uuid`).rejects.toThrow(/append-only/);
    });
  });

  describe("school_payment_details_shape_chk rejects a non-alphanumeric accountNumber at the DB layer (fix round, migration 20261220082124)", () => {
    it("a direct INSERT with accountNumber '------' or '- - - - -' is rejected by the DB CHECK, not just the DTO", async () => {
      const admin = await prisma.user.findFirstOrThrow({ where: { schoolId: sunriseId, role: UserRole.SCHOOL_ADMIN } });

      for (const accountNumber of ["------", "- - - - -"]) {
        await expect(
          prisma.$executeRaw`
            INSERT INTO school_payment_details
              (id, school_id, label, bank_name, account_name, account_number, is_active, created_by_user_id, updated_by_user_id, created_at, updated_at)
            VALUES
              (${randomUUID()}::uuid, ${sunriseId}::uuid, ${freshLabel("CHK")}, 'GTBank', 'Sunrise', ${accountNumber}, true, ${admin.id}::uuid, ${admin.id}::uuid, now(), now())
          `,
        ).rejects.toThrow(/school_payment_details_shape_chk|violates check constraint/);
      }
    });
  });

  // Plan item 6 — deterministic, mutation-checked lock test for the row
  // lock in updatePaymentDetail (a plain SELECT ... FOR UPDATE, same
  // mechanism confirmPaymentNotice's own notice-row lock uses). PATCH A
  // is paused, via testHookAfterPaymentDetailLockAcquired, WHILE it
  // still holds the row lock; PATCH B (same row) must block until A
  // commits, then read A's fresh, committed values as ITS OWN
  // "current" — proving exactly two history rows are written (A's own
  // snapshot of the ORIGINAL row, B's snapshot of A's new values) and
  // no update is lost. Mutation-checked manually (see the build
  // report): removing the row lock (i.e. a plain SELECT instead of
  // SELECT ... FOR UPDATE) makes this fail.
  describe("deterministic concurrency — the payment-detail row lock", () => {
    let originalHook: typeof FeesService.testHookAfterPaymentDetailLockAcquired;

    beforeEach(() => {
      originalHook = FeesService.testHookAfterPaymentDetailLockAcquired;
    });

    afterEach(() => {
      FeesService.testHookAfterPaymentDetailLockAcquired = originalHook;
    });

    it("[deterministic] PATCH A (held after acquiring the row lock) blocks PATCH B; B sees A's commit; exactly two history rows, no lost update", async () => {
      const detail = await createDetailViaApi(sunriseAdminToken, { bankName: "First Bank" });

      let hookEnteredAt = 0;
      let hookReleasedAt = 0;
      FeesService.testHookAfterPaymentDetailLockAcquired = async () => {
        hookEnteredAt = Date.now();
        await new Promise((resolve) => setTimeout(resolve, 400));
        hookReleasedAt = Date.now();
      };

      const patchAPromise = request(app.getHttpServer())
        .patch(`/api/v1/fees/payment-details/${detail.id}`)
        .set(auth(sunriseAdminToken))
        .send({ bankName: "GTBank" })
        .then((res) => res);

      const seamDeadline = Date.now() + 10_000;
      while (hookEnteredAt === 0 && Date.now() < seamDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      expect(hookEnteredAt).toBeGreaterThan(0);

      let patchBResolvedAt = 0;
      const patchBPromise = request(app.getHttpServer())
        .patch(`/api/v1/fees/payment-details/${detail.id}`)
        .set(auth(sunriseAdminToken))
        .send({ bankName: "Access Bank" })
        .then((res) => {
          patchBResolvedAt = Date.now();
          return res;
        });

      const [resA, resB] = await Promise.all([patchAPromise, patchBPromise]);

      expect(resA.status).toBe(200);
      expect(resB.status).toBe(200);
      expect(patchBResolvedAt).toBeGreaterThanOrEqual(hookReleasedAt);

      const fresh = await prisma.schoolPaymentDetail.findUniqueOrThrow({ where: { id: detail.id } });
      expect(fresh.bankName).toBe("Access Bank"); // B, the second writer, wins — last-writer-wins (Q4)

      const history = await prisma.schoolPaymentDetailHistory.findMany({ where: { paymentDetailId: detail.id }, orderBy: { supersededAt: "asc" } });
      expect(history).toHaveLength(2);
      expect(history[0].bankName).toBe("First Bank"); // A's snapshot of the ORIGINAL row
      expect(history[1].bankName).toBe("GTBank"); // B's snapshot of A's committed value — no lost update
    });
  });
});
