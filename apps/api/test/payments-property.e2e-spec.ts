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
  // The refund-and-reversal walk below uses its OWN login (a different
  // userId), not adminToken — both tests in this file share one Nest
  // app instance (and therefore one in-memory ThrottlerGuard counter,
  // CLAUDE.md §5's 100 req/min-per-user global limit), so a second
  // large batch of requests under the SAME token as the first test
  // could push their COMBINED count over the limit. A separate token
  // tracks under a separate key.
  //
  // Even so, the extended walk's own per-token volume (20 iterations x
  // up to ~20 requests each) sits close to that 100/min limit by itself —
  // if a seed ever 429s, split it across a second login too.
  let proprietorToken: string;
  let sunriseId: string;
  let sunriseTermId: string;
  let sunriseAdminUserId: string;
  let admissionCounter = 9800;
  const createdStudentIds: string[] = [];

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  interface ApiLedgerEntry {
    id: string;
    type: "CHARGE" | "ADJUSTMENT" | "PAYMENT" | "REFUND" | "REVERSAL";
    amountKobo: number;
    reversesEntryId: string | null;
    reversedByEntryId: string | null;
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
    proprietorToken = await loginAs(app, "proprietor@sunrise.test", "sunrise");
    const sunrise = await prisma.school.findUniqueOrThrow({ where: { slug: "sunrise" } });
    sunriseId = sunrise.id;
    const sunriseSession = await prisma.academicSession.findFirstOrThrow({ where: { schoolId: sunriseId, isCurrent: true } });
    sunriseTermId = (await prisma.term.findFirstOrThrow({ where: { sessionId: sunriseSession.id, name: "FIRST" } })).id;
    sunriseAdminUserId = (await prisma.user.findFirstOrThrow({ where: { schoolId: sunriseId, email: "admin@sunrise.test" } })).id;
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

  // v0.10 step 3b item 5 — extends the random walk to REFUND and
  // ADJUSTMENT-reversal, with an independent oracle for item 2's
  // dependent-refund invariant specifically (NOT the full FIFO
  // balance==outstanding-credit identity ledger-math.spec.ts's own
  // property test already covers): the TWO per-iteration ADJUSTMENT rows
  // below are still seeded directly, with no backing CHARGE of their OWN
  // (getLedger's own FIFO credit calculation treats that as having zero
  // effect — effectiveCharge clamps to 0 when there is no charge,
  // regardless of adjustedKobo) — a real but intentionally ungrounded
  // state that would break the FIFO identity test if asserted here, but
  // is exactly right for isolating the dependent-refund guard, which uses
  // only the flat computeBalance, never FIFO/creditKobo (DECISIONS.md,
  // 2026-12-15).
  //
  // Review 3b-fix item 2 — the STUDENT itself does now carry a real,
  // separate, small backing CHARGE (see the describe block below): the
  // first draft of this test picked refund amounts from a locally
  // tracked `estimatedCredit` variable, which both drifted from the
  // server's real state (a self-found bug, DECISIONS.md 2026-12-15) and
  // had nothing real for `creditKobo` to FIFO against anyway. Refund
  // amounts now come from the ledger API's OWN reported `creditKobo` on
  // every refund step, never a local estimate.
  function resolvedReversedType(entry: ApiLedgerEntry, allEntries: ApiLedgerEntry[]): ApiLedgerEntry["type"] | null {
    if (entry.type !== "REVERSAL" || !entry.reversesEntryId) return null;
    return allEntries.find((e) => e.id === entry.reversesEntryId)?.type ?? null;
  }

  function independentBalanceFromEntriesGeneric(entries: ApiLedgerEntry[]): number {
    let balance = 0;
    for (const entry of entries) {
      const effectiveType = entry.type === "REVERSAL" ? resolvedReversedType(entry, entries) : entry.type;
      const baseIsPositive = effectiveType === "CHARGE" || effectiveType === "REFUND";
      let sign = baseIsPositive ? 1 : -1;
      if (entry.type === "REVERSAL") sign = -sign;
      balance += sign * entry.amountKobo;
    }
    return balance;
  }

  function independentActiveRefundsNet(entries: ApiLedgerEntry[]): number {
    let net = 0;
    for (const entry of entries) {
      if (entry.type === "REFUND") {
        net += entry.amountKobo;
      } else if (entry.type === "REVERSAL" && resolvedReversedType(entry, entries) === "REFUND") {
        net -= entry.amountKobo;
      }
    }
    return net;
  }

  // Same formula as DECISIONS.md (2026-12-15) / wouldReversalOverdrawRefunds,
  // re-derived independently (no import from ledger-math.ts): the
  // invariant must hold for the CURRENT, already-settled state (no
  // hypothetical reversal pending), so reversedAmountKobo is 0 here.
  function independentInvariantHolds(entries: ApiLedgerEntry[]): boolean {
    const balance = independentBalanceFromEntriesGeneric(entries);
    const activeRefundsNet = independentActiveRefundsNet(entries);
    const balanceWithoutRefunds = balance - activeRefundsNet;
    const cap = balanceWithoutRefunds < 0 ? -balanceWithoutRefunds : 0;
    return activeRefundsNet <= cap;
  }

  describe("extended random walk: refunds, adjustment reversals, creditKobo-sourced amounts", () => {
    // Review 3b-fix item 2 — a real, separate backing CHARGE per student,
    // so `GET .../ledger`'s `creditKobo` (FIFO-based) is a meaningful
    // figure to source refund amounts from. Own scratch class-level/
    // schedule/item, own beforeAll/afterAll (CLAUDE.md §7 item 9) — never
    // the real JSS 3.
    //
    // Review 3b-fix round 2 (creditKobo-went-negative finding) — the
    // FIRST draft of this describe seeded its two per-iteration
    // ADJUSTMENTs directly via Prisma, sized independently of the charge
    // (up to 5,000_00 kobo each, against a mere 50_00 kobo charge): their
    // sum (up to 10,000_00 kobo) could be 200x the charge, a state
    // createAdjustment's own cap (chargedKobo - netAdjustedKobo, fees.
    // service.ts) rejects at the API layer every time — confirmed by a
    // throwaway verification against the real endpoint with the EXACT
    // sizes that produced the negative-creditKobo failure (415180 and
    // 195510 against a 5000 charge): all three orderings 400 with
    // "Amount exceeds the ... kobo still charged for this term after
    // existing adjustments." (see adjustments.e2e-spec.ts's own "400s an
    // amount over the remaining net charge for this term (the cap)" for
    // the same check). That over-discounted state was never reachable
    // through the API — a test-seeding artifact, not a guard bug (see
    // DECISIONS.md, 2026-12-16, for the full soundness argument). Fixed
    // by creating adjustments through the REAL `POST .../adjustments`
    // endpoint below, sized to a small fraction of a now much larger
    // charge, so their sum can never approach the cap.
    const CHARGE_AMOUNT_KOBO = 20_000_00;
    let scratchLevelId: string;
    let scratchScheduleId: string;
    let scratchItemId: string;

    beforeAll(async () => {
      const level = await prisma.classLevel.create({ data: { schoolId: sunriseId, name: "Payments-Property Scratch Level", rank: 907 } });
      scratchLevelId = level.id;
      const schedule = await prisma.feeSchedule.create({ data: { schoolId: sunriseId, termId: sunriseTermId, classLevelId: scratchLevelId, residency: "DAY" } });
      scratchScheduleId = schedule.id;
      const item = await prisma.feeScheduleItem.create({ data: { schoolId: sunriseId, scheduleId: scratchScheduleId, name: "Tuition", amountKobo: CHARGE_AMOUNT_KOBO, position: 0 } });
      scratchItemId = item.id;
    });

    afterAll(async () => {
      // Jest tears down inner describes before outer ones, so the
      // file-level afterAll's own deleteLedgerEntriesForStudents call
      // hasn't run yet at this point — the CHARGE rows this describe's
      // students created (via scratchItemId) still exist and must be
      // cleared here first, or feeScheduleItem's delete below 23514s on
      // ledger_entries_schedule_item_id_fkey. Safe to call again from the
      // file-level afterAll afterward; nothing is left for it to delete.
      await deleteLedgerEntriesForStudents(prisma, createdStudentIds);
      await prisma.feeScheduleItem.deleteMany({ where: { scheduleId: scratchScheduleId } });
      await prisma.feeSchedule.delete({ where: { id: scratchScheduleId } });
      await prisma.classLevel.delete({ where: { id: scratchLevelId } });
    });

    async function createChargedStudent() {
      const student = await createScratchStudent();
      await prisma.ledgerEntry.create({
        data: {
          schoolId: sunriseId,
          studentId: student.id,
          termId: sunriseTermId,
          type: "CHARGE",
          amountKobo: CHARGE_AMOUNT_KOBO,
          scheduleItemId: scratchItemId,
          entryDate: new Date("2026-01-01T00:00:00Z"),
          recordedByUserId: sunriseAdminUserId,
        },
      });
      return student;
    }

    async function getCreditKobo(studentId: string, iteration: number): Promise<number> {
      const ledger = await request(app.getHttpServer())
        .get(`/api/v1/fees/students/${studentId}/ledger`)
        .set(auth(proprietorToken))
        .query({ pageSize: 100 });
      assertInSequence(ledger.status === 200, { iteration, studentId }, `GET ledger (credit check) expected 200, got ${ledger.status}`);
      return ledger.body.balance.creditKobo as number;
    }

    it(
      "20 random sequences including refunds and adjustment reversals: the dependent-refund invariant always holds, and creditKobo never goes negative",
      async () => {
        for (let iteration = 0; iteration < 20; iteration++) {
          const student = await createChargedStudent();
          const activePayments: { id: string; amountKobo: number }[] = [];
          const activeRefunds: { id: string; amountKobo: number }[] = [];
          const activeAdjustmentIds: string[] = [];

          // Review 3b-fix round 2 — two REAL adjustments per iteration,
          // created through POST .../adjustments (not seeded directly),
          // so createAdjustment's own per-term cap (chargedKobo -
          // netAdjustedKobo) is the thing enforcing "never more than the
          // charge," not an assumption of this test's. Sized small
          // (100_00-2_100_00 kobo, sum never above ~4,200_00) against a
          // 20,000_00-kobo charge — nowhere near the cap, so this never
          // flakes on the cap rejection by construction, not by luck.
          // Reversing one is part of the random walk below.
          for (let i = 0; i < 2; i++) {
            const amountKobo = 100_00 + Math.floor(random() * 2_000_00);
            const adjustment = await request(app.getHttpServer())
              .post(`/api/v1/fees/students/${student.id}/adjustments`)
              .set(auth(proprietorToken))
              .send({ termId: sunriseTermId, amountKobo, reason: "Property test adjustment", idempotencyKey: randomUUID() });
            assertInSequence(adjustment.status === 201, { iteration, studentId: student.id }, `seed adjustment expected 201, got ${adjustment.status} (${JSON.stringify(adjustment.body)})`);
            activeAdjustmentIds.push(adjustment.body.id);
          }

          // Review 3b-fix item 2 — every iteration starts with a genuine
          // payment AND a genuine refund already on the books, not just
          // something the random walk MIGHT produce. Sized to exceed
          // CHARGE_AMOUNT_KOBO outright (the full, UN-discounted charge)
          // plus a random excess: clears the charge regardless of how
          // much the two adjustments above discounted it, so the excess
          // is ALWAYS real, positive credit by construction — not
          // something that has to work out from independently-random
          // ranges lining up.
          const seedExcessKobo = 500_00 + Math.floor(random() * 5_000_00);
          const seedAmountKobo = CHARGE_AMOUNT_KOBO + seedExcessKobo;
          const seedPayment = await request(app.getHttpServer())
            .post(`/api/v1/fees/students/${student.id}/payments`)
            .set(auth(proprietorToken))
            .send({ amountKobo: seedAmountKobo, method: "CASH", idempotencyKey: randomUUID() });
          assertInSequence(seedPayment.status === 201, { iteration, studentId: student.id }, `seed payment expected 201, got ${seedPayment.status}`);
          activePayments.push({ id: seedPayment.body.id, amountKobo: seedAmountKobo });

          const seedCreditKobo = await getCreditKobo(student.id, iteration);
          assertInSequence(
            seedCreditKobo > 0,
            { iteration, studentId: student.id },
            `seed credit expected positive after a ${seedAmountKobo}-kobo payment against a ${CHARGE_AMOUNT_KOBO}-kobo charge, got ${seedCreditKobo}`,
          );
          const seedRefundAmountKobo = 1 + Math.floor(random() * seedCreditKobo);
          const seedRefund = await request(app.getHttpServer())
            .post(`/api/v1/fees/students/${student.id}/refunds`)
            .set(auth(proprietorToken))
            .send({ amountKobo: seedRefundAmountKobo, method: "CASH", reference: "x", reason: "x", idempotencyKey: randomUUID() });
          assertInSequence(seedRefund.status === 201, { iteration, studentId: student.id }, `seed refund expected 201, got ${seedRefund.status}`);
          activeRefunds.push({ id: seedRefund.body.id, amountKobo: seedRefundAmountKobo });

          const steps = 4 + Math.floor(random() * 8);
          for (let step = 0; step < steps; step++) {
            const roll = random();

            if (roll < 0.4) {
              // payment
              const amountKobo = 100_00 + Math.floor(random() * 10_000_00);
              const response = await request(app.getHttpServer())
                .post(`/api/v1/fees/students/${student.id}/payments`)
                .set(auth(proprietorToken))
                .send({ amountKobo, method: "CASH", idempotencyKey: randomUUID() });
              assertInSequence(response.status === 201, { iteration, step, studentId: student.id }, `payment creation expected 201, got ${response.status} (${JSON.stringify(response.body)})`);
              activePayments.push({ id: response.body.id, amountKobo });
            } else if (roll < 0.6) {
              // refund — sourced from the API's OWN reported creditKobo
              // on THIS step, never a locally tracked estimate (review
              // 3b-fix item 2). Occasionally request slightly more than
              // available (or, if there is none, anything at all) to
              // also exercise the 400 path.
              const creditKobo = await getCreditKobo(student.id, iteration);
              const overRequest = random() < 0.15 || creditKobo <= 0;
              const amountKobo = overRequest ? Math.max(creditKobo, 0) + 100_00 + Math.floor(random() * 1_000_00) : 1 + Math.floor(random() * creditKobo);
              const response = await request(app.getHttpServer())
                .post(`/api/v1/fees/students/${student.id}/refunds`)
                .set(auth(proprietorToken))
                .send({ amountKobo, method: "CASH", reference: "x", reason: "x", idempotencyKey: randomUUID() });
              if (overRequest) {
                assertInSequence(response.status === 400, { iteration, step, studentId: student.id }, `over-credit refund expected 400, got ${response.status}`);
              } else {
                assertInSequence(response.status === 201, { iteration, step, studentId: student.id }, `refund creation expected 201, got ${response.status} (${JSON.stringify(response.body)})`);
                activeRefunds.push({ id: response.body.id, amountKobo });
              }
            } else if (roll < 0.8 && activePayments.length > 0) {
              // reversal of a payment — 201 (frees credit back) or 409
              // (guard-blocked by a dependent refund) are both valid.
              const index = Math.floor(random() * activePayments.length);
              const target = activePayments[index];
              const response = await request(app.getHttpServer())
                .post(`/api/v1/fees/entries/${target.id}/reversal`)
                .set(auth(proprietorToken))
                .send({ reason: "Property test reversal (payment)" });
              assertInSequence(response.status === 201 || response.status === 409, { iteration, step, studentId: student.id }, `payment reversal expected 201 or 409, got ${response.status}`);
              if (response.status === 201) {
                activePayments.splice(index, 1);
              }
            } else if (roll < 0.9 && activeRefunds.length > 0) {
              // reversal of a refund — always safe, always 201.
              const index = Math.floor(random() * activeRefunds.length);
              const [target] = activeRefunds.splice(index, 1);
              const response = await request(app.getHttpServer())
                .post(`/api/v1/fees/entries/${target.id}/reversal`)
                .set(auth(proprietorToken))
                .send({ reason: "Property test reversal (refund)" });
              assertInSequence(response.status === 201, { iteration, step, studentId: student.id }, `refund reversal expected 201, got ${response.status} (${JSON.stringify(response.body)})`);
            } else if (activeAdjustmentIds.length > 0) {
              // reversal of an adjustment — 201 or 409, same as payment.
              const index = Math.floor(random() * activeAdjustmentIds.length);
              const targetId = activeAdjustmentIds[index];
              const response = await request(app.getHttpServer())
                .post(`/api/v1/fees/entries/${targetId}/reversal`)
                .set(auth(proprietorToken))
                .send({ reason: "Property test reversal (adjustment)" });
              assertInSequence(response.status === 201 || response.status === 409, { iteration, step, studentId: student.id }, `adjustment reversal expected 201 or 409, got ${response.status}`);
              if (response.status === 201) {
                activeAdjustmentIds.splice(index, 1);
              }
            }
          }

          const ledger = await request(app.getHttpServer())
            .get(`/api/v1/fees/students/${student.id}/ledger`)
            .set(auth(proprietorToken))
            .query({ pageSize: 100 });
          assertInSequence(ledger.status === 200, { iteration, studentId: student.id }, `GET ledger expected 200, got ${ledger.status}`);

          const entries = ledger.body.entries.items as ApiLedgerEntry[];
          assertInSequence(
            independentInvariantHolds(entries),
            { iteration, studentId: student.id },
            `dependent-refund invariant violated: entries=${JSON.stringify(entries.map((e) => ({ type: e.type, amountKobo: e.amountKobo, reversesEntryId: e.reversesEntryId })))}`,
          );

          // Review 3b-fix item 2 — an additional invariant, read from the
          // API's own reported balance rather than the independent
          // oracle: the ledger must never report negative available
          // credit at rest (no hypothetical reversal pending).
          assertInSequence(
            ledger.body.balance.creditKobo >= 0,
            { iteration, studentId: student.id },
            `creditKobo went negative: ${JSON.stringify(ledger.body.balance)} entries=${JSON.stringify(entries.map((e) => ({ type: e.type, amountKobo: e.amountKobo, reversesEntryId: e.reversesEntryId })))}`,
          );
        }
      },
      30_000,
    );
  });
});
