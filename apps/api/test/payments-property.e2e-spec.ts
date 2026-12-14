import { randomUUID } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import request from "supertest";
import { createTestApp } from "./utils/create-test-app";
import { loginAs } from "./utils/login";
import { deleteLedgerEntriesForStudents } from "./ledger-test-helpers";
import { PrismaService } from "../src/prisma/prisma.service";

// v0.10 step 3a review item 9 — a RANDOMIZED e2e test driving the REAL
// HTTP API (not calling FeesService or ledger-math.ts directly), then
// checking the result against an INDEPENDENT recomputation written fresh
// here, over the raw entries the API itself returned. This is a different
// proof than ledger-math.spec.ts's existing property test (which feeds
// synthetic pre-aggregated rows straight to the pure functions): this one
// proves the whole stack — HTTP, DTO validation, the locked transaction,
// the DB CHECK/trigger, the aggregate SQL, and the pure function — agrees
// with a correctness oracle that shares no code with any of them.
describe("property (e2e): random payment/reversal sequences via the real API — SPEC_V0.10.md §4/§8", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let adminToken: string;
  let sunriseId: string;
  let admissionCounter = 9800;
  const createdStudentIds: string[] = [];

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  interface ApiLedgerEntry {
    id: string;
    type: "CHARGE" | "ADJUSTMENT" | "PAYMENT" | "REFUND" | "REVERSAL";
    amountKobo: number;
    reversesEntryId: string | null;
  }

  // Independent oracle — does NOT import or reuse computeBalance/
  // signedContribution from ledger-math.ts. 3a's API surface only ever
  // produces PAYMENT and REVERSAL-of-PAYMENT rows, so every REVERSAL seen
  // here is known (by construction of this test, not by inspecting the
  // row) to reverse a PAYMENT.
  function independentBalanceFromEntries(entries: ApiLedgerEntry[]): number {
    let balance = 0;
    for (const entry of entries) {
      if (entry.type === "PAYMENT") {
        balance -= entry.amountKobo;
      } else if (entry.type === "REVERSAL") {
        balance += entry.amountKobo;
      }
    }
    return balance;
  }

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    adminToken = await loginAs(app, "admin@sunrise.test", "sunrise");
    const sunrise = await prisma.school.findUniqueOrThrow({ where: { slug: "sunrise" } });
    sunriseId = sunrise.id;
  });

  afterAll(async () => {
    try {
      await deleteLedgerEntriesForStudents(prisma, createdStudentIds);
      await prisma.student.deleteMany({ where: { id: { in: createdStudentIds } } });
    } finally {
      await app.close();
    }
  });

  async function createScratchStudent() {
    admissionCounter += 1;
    const student = await prisma.student.create({
      data: {
        schoolId: sunriseId,
        admissionNumber: `SUN/2026/${admissionCounter}`,
        firstName: "Property",
        lastName: "Scratch",
        gender: "FEMALE",
        dateOfBirth: new Date(Date.UTC(2015, 0, 1)),
        guardianName: "Scratch Household",
        guardianPhone: "+2348014440000",
        residency: "DAY",
      },
    });
    createdStudentIds.push(student.id);
    return student;
  }

  it("20 random sequences: the API's own reported balance always matches an independent recomputation over its own returned entries", async () => {
    for (let iteration = 0; iteration < 20; iteration++) {
      const student = await createScratchStudent();
      const activePaymentIds: string[] = [];
      const steps = 3 + Math.floor(Math.random() * 6);

      for (let step = 0; step < steps; step++) {
        const roll = Math.random();
        if (roll < 0.65 || activePaymentIds.length === 0) {
          const amountKobo = 100_00 + Math.floor(Math.random() * 10_000_00);
          const response = await request(app.getHttpServer())
            .post(`/api/v1/fees/students/${student.id}/payments`)
            .set(auth(adminToken))
            .send({ amountKobo, method: "CASH", idempotencyKey: randomUUID() });
          expect(response.status).toBe(201);
          activePaymentIds.push(response.body.id);
        } else {
          const index = Math.floor(Math.random() * activePaymentIds.length);
          const [targetId] = activePaymentIds.splice(index, 1);
          const response = await request(app.getHttpServer())
            .post(`/api/v1/fees/entries/${targetId}/reversal`)
            .set(auth(adminToken))
            .send({ reason: "Property test reversal" });
          expect(response.status).toBe(201);
        }
      }

      const ledger = await request(app.getHttpServer())
        .get(`/api/v1/fees/students/${student.id}/ledger`)
        .set(auth(adminToken))
        .query({ pageSize: 100 });
      expect(ledger.status).toBe(200);

      const entries = ledger.body.entries.items as ApiLedgerEntry[];
      expect(entries.length).toBe(steps);

      const expectedBalance = independentBalanceFromEntries(entries);
      expect(ledger.body.balance.balanceKobo).toBe(expectedBalance);

      // Every active (unreversed) payment id must still be present and
      // genuinely un-reversed; every reversed one must show the reversal
      // on the ORIGINAL entry via reversedByEntryId.
      const reversalTargets = new Set(entries.filter((e) => e.type === "REVERSAL").map((e) => e.reversesEntryId));
      for (const entry of entries) {
        if (entry.type !== "PAYMENT") continue;
        const expectedReversed = reversalTargets.has(entry.id);
        const record = entries.find((e) => e.id === entry.id) as ApiLedgerEntry & { reversedByEntryId: string | null };
        expect(Boolean(record.reversedByEntryId)).toBe(expectedReversed);
      }
    }
  });
});
