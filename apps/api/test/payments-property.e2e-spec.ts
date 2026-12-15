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
//
// review round 3 — Math.random() made a failure irreproducible: the exact
// sequence that found a bug could never be replayed. Seeded with a tiny
// mulberry32 PRNG instead, from PAYMENTS_PROPERTY_SEED (falls back to a
// fixed default, logged either way) — every assertion inside the random
// walk reports the seed plus enough state to replay it exactly.

function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

const DEFAULT_SEED = 20261214;
const envSeed = process.env.PAYMENTS_PROPERTY_SEED;
const SEED = envSeed !== undefined ? Number(envSeed) : DEFAULT_SEED;
if (!Number.isFinite(SEED)) {
  throw new Error(`PAYMENTS_PROPERTY_SEED must be a finite number, got: ${JSON.stringify(envSeed)}`);
}
// eslint-disable-next-line no-console
console.log(`[payments-property] seed=${SEED} (rerun with PAYMENTS_PROPERTY_SEED=${SEED} to reproduce exactly; override to try a different sequence)`);
const random = mulberry32(SEED);

describe(`property (e2e): random payment/reversal sequences via the real API — SPEC_V0.10.md §4/§8 (seed=${SEED})`, () => {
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

  // review round 3 — a thin wrapper, not expect(), specifically so every
  // failure message carries the seed and enough state (iteration, step,
  // student id) to reproduce the exact sequence that failed. Used only
  // inside the randomized loop below; ordinary expect() still covers the
  // fixed setup/teardown assertions, where no seed context applies.
  function assertInSequence(condition: boolean, context: { iteration: number; step?: number; studentId?: string }, message: string): void {
    if (!condition) {
      const ctx = [`seed=${SEED}`, `iteration=${context.iteration}`, context.step !== undefined ? `step=${context.step}` : null, context.studentId ? `studentId=${context.studentId}` : null]
        .filter(Boolean)
        .join(", ");
      throw new Error(`${message} [${ctx}] — rerun with PAYMENTS_PROPERTY_SEED=${SEED} to reproduce exactly.`);
    }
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

  it(
    "20 random sequences: the API's own reported balance always matches an independent recomputation over its own returned entries",
    async () => {
      for (let iteration = 0; iteration < 20; iteration++) {
        const student = await createScratchStudent();
        const activePaymentIds: string[] = [];
        const steps = 3 + Math.floor(random() * 6);

        for (let step = 0; step < steps; step++) {
          const roll = random();
          if (roll < 0.65 || activePaymentIds.length === 0) {
            const amountKobo = 100_00 + Math.floor(random() * 10_000_00);
            const response = await request(app.getHttpServer())
              .post(`/api/v1/fees/students/${student.id}/payments`)
              .set(auth(adminToken))
              .send({ amountKobo, method: "CASH", idempotencyKey: randomUUID() });
            assertInSequence(response.status === 201, { iteration, step, studentId: student.id }, `payment creation expected 201, got ${response.status} (${JSON.stringify(response.body)})`);
            activePaymentIds.push(response.body.id);
          } else {
            const index = Math.floor(random() * activePaymentIds.length);
            const [targetId] = activePaymentIds.splice(index, 1);
            const response = await request(app.getHttpServer())
              .post(`/api/v1/fees/entries/${targetId}/reversal`)
              .set(auth(adminToken))
              .send({ reason: "Property test reversal" });
            assertInSequence(response.status === 201, { iteration, step, studentId: student.id }, `reversal expected 201, got ${response.status} (${JSON.stringify(response.body)})`);
          }
        }

        const ledger = await request(app.getHttpServer())
          .get(`/api/v1/fees/students/${student.id}/ledger`)
          .set(auth(adminToken))
          .query({ pageSize: 100 });
        assertInSequence(ledger.status === 200, { iteration, studentId: student.id }, `GET ledger expected 200, got ${ledger.status}`);

        const entries = ledger.body.entries.items as ApiLedgerEntry[];
        assertInSequence(entries.length === steps, { iteration, studentId: student.id }, `expected ${steps} ledger entries, got ${entries.length}`);

        const expectedBalance = independentBalanceFromEntries(entries);
        assertInSequence(
          ledger.body.balance.balanceKobo === expectedBalance,
          { iteration, studentId: student.id },
          `balance mismatch: API reported ${ledger.body.balance.balanceKobo}, independent oracle computed ${expectedBalance}`,
        );

        // Every active (unreversed) payment id must still be present and
        // genuinely un-reversed; every reversed one must show the reversal
        // on the ORIGINAL entry via reversedByEntryId.
        const reversalTargets = new Set(entries.filter((e) => e.type === "REVERSAL").map((e) => e.reversesEntryId));
        for (const entry of entries) {
          if (entry.type !== "PAYMENT") continue;
          const expectedReversed = reversalTargets.has(entry.id);
          const record = entries.find((e) => e.id === entry.id) as ApiLedgerEntry & { reversedByEntryId: string | null };
          assertInSequence(
            Boolean(record.reversedByEntryId) === expectedReversed,
            { iteration, studentId: student.id },
            `entry ${entry.id}: expected reversedByEntryId ${expectedReversed ? "set" : "null"}, got ${JSON.stringify(record.reversedByEntryId)}`,
          );
        }
      }
    },
    // Explicit, not jest-e2e.json's testTimeout (30000) left implicit —
    // this is a HANG guard, not a performance bound: the test itself
    // measured 626-678ms across 3 sequential local runs (caffeinate
    // -dims, no concurrent load), ~44x faster than this. Never set below
    // the config's own testTimeout; 30000 here is that same value,
    // stated explicitly rather than inherited.
    30_000,
  );
});
