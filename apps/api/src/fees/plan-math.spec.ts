import { addDaysToDateString, computePlanPartAmounts, computePlanStatus, dbDateToDateString, resolveEffectivePlanId, type PlanPartDue } from "./plan-math";

// v0.10 step 4 fix round (2026-12-21, item 8) — same seeded mulberry32
// PRNG as payments-property.e2e-spec.ts, for the same reason: a bare
// Math.random() makes a property-test failure irreproducible. Seeded
// from PLAN_MATH_PROPERTY_SEED (falls back to a fixed default, logged
// either way).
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
const envSeed = process.env.PLAN_MATH_PROPERTY_SEED;
const SEED = envSeed !== undefined ? Number(envSeed) : DEFAULT_SEED;
if (!Number.isFinite(SEED)) {
  throw new Error(`PLAN_MATH_PROPERTY_SEED must be a finite number, got: ${JSON.stringify(envSeed)}`);
}
// eslint-disable-next-line no-console
console.log(`[plan-math] seed=${SEED} (rerun with PLAN_MATH_PROPERTY_SEED=${SEED} to reproduce exactly; override to try a different sequence)`);
const random = mulberry32(SEED);

describe("dbDateToDateString / addDaysToDateString — SPEC_V0.10.md §4", () => {
  it("reads a @db.Date Date object via UTC getters, not local ones", () => {
    expect(dbDateToDateString(new Date(Date.UTC(2026, 8, 1)))).toBe("2026-09-01");
  });

  it("adds days across a month and year boundary", () => {
    expect(addDaysToDateString("2026-09-01", 0)).toBe("2026-09-01");
    expect(addDaysToDateString("2026-09-28", 5)).toBe("2026-10-03");
    expect(addDaysToDateString("2026-12-30", 5)).toBe("2027-01-04");
  });
});

describe("computePlanPartAmounts — SPEC_V0.10.md §4", () => {
  it("splits evenly when it divides exactly", () => {
    expect(computePlanPartAmounts(100_000n, [5_000, 5_000])).toEqual([50_000n, 50_000n]);
  });

  it("the last part takes the rounding remainder", () => {
    // 100,001 kobo across 3 equal thirds: 33,333 + 33,333 + 33,335
    const amounts = computePlanPartAmounts(100_001n, [3_334, 3_333, 3_333]);
    expect(amounts.reduce((a, b) => a + b, 0n)).toBe(100_001n);
    expect(amounts[2]).toBe(100_001n - amounts[0] - amounts[1]);
  });

  it("total 0 — every part is 0, none negative", () => {
    expect(computePlanPartAmounts(0n, [5_000, 3_000, 2_000])).toEqual([0n, 0n, 0n]);
  });

  it("total smaller than the number of parts — some parts are 0, sum is still exact, none negative", () => {
    const amounts = computePlanPartAmounts(3n, [2_500, 2_500, 2_500, 2_500]);
    expect(amounts.reduce((a, b) => a + b, 0n)).toBe(3n);
    for (const amount of amounts) {
      expect(amount).toBeGreaterThanOrEqual(0n);
    }
  });

  it("property: for random totals and splits (that sum to 10000), the parts always sum to the total", () => {
    for (let i = 0; i < 200; i++) {
      const partCount = 1 + Math.floor(random() * 11); // 1..11 parts (plan cap is 12)
      const totalKobo = BigInt(Math.floor(random() * 10_000_000));
      // random shares that sum to exactly 10000
      const cuts = Array.from({ length: partCount - 1 }, () => Math.floor(random() * 10_000)).sort((a, b) => a - b);
      const bounds = [0, ...cuts, 10_000];
      const shareBasisPoints = bounds.slice(1).map((b, idx) => b - bounds[idx]).filter((bps) => bps >= 0);
      // Re-pad if filtering dropped a zero-width share so the length still matches partCount's intent.
      while (shareBasisPoints.length < partCount) shareBasisPoints.push(0);
      // A 0-share part is invalid in the real schema (CHECK requires > 0),
      // but the arithmetic here must stay sound regardless — only the
      // SUM-to-10000 invariant this function actually relies on matters.
      const amounts = computePlanPartAmounts(totalKobo, shareBasisPoints);
      try {
        const sum = amounts.reduce((a, b) => a + b, 0n);
        expect(sum).toBe(totalKobo);
        for (const amount of amounts) {
          expect(amount).toBeGreaterThanOrEqual(0n);
        }
      } catch (error) {
        throw new Error(
          `[seed=${SEED} iteration=${i}] rerun with PLAN_MATH_PROPERTY_SEED=${SEED} to reproduce exactly. Original: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  });
});

describe("computePlanStatus — SPEC_V0.10.md §5, boundary tests at due-1/today/+7/+8", () => {
  const today = "2026-06-15";
  const parts = (dueDate: string, amountKobo: bigint): PlanPartDue[] => [{ dueDate, amountKobo }];

  it("NO_PLAN when parts is null, regardless of paid amount", () => {
    expect(computePlanStatus(null, 0n, today)).toBe("NO_PLAN");
    expect(computePlanStatus(null, 1_000_00n, today)).toBe("NO_PLAN");
  });

  it("due date is YESTERDAY (due - 1) and unpaid -> OVERDUE", () => {
    expect(computePlanStatus(parts("2026-06-14", 1_000_00n), 0n, today)).toBe("OVERDUE");
  });

  it("due date is TODAY and unpaid -> DUE, not OVERDUE (has not 'passed' yet)", () => {
    expect(computePlanStatus(parts("2026-06-15", 1_000_00n), 0n, today)).toBe("DUE");
  });

  it("due date is exactly +7 days and unpaid -> DUE (inclusive end of the window)", () => {
    expect(computePlanStatus(parts("2026-06-22", 1_000_00n), 0n, today)).toBe("DUE");
  });

  it("due date is +8 days and unpaid -> ON_TRACK (outside the 7-day window)", () => {
    expect(computePlanStatus(parts("2026-06-23", 1_000_00n), 0n, today)).toBe("ON_TRACK");
  });

  it("a past due date that IS fully covered by what's been paid -> not OVERDUE", () => {
    expect(computePlanStatus(parts("2026-06-14", 1_000_00n), 1_000_00n, today)).toBe("ON_TRACK");
  });

  it("zero effective charge (all parts 0) -> ON_TRACK, not a special case", () => {
    expect(computePlanStatus(parts("2026-06-01", 0n), 0n, today)).toBe("ON_TRACK");
  });

  it("OVERDUE takes priority over a later part that's also due soon", () => {
    const multi: PlanPartDue[] = [
      { dueDate: "2026-06-10", amountKobo: 500_00n }, // already past, unpaid
      { dueDate: "2026-06-20", amountKobo: 500_00n }, // due soon
    ];
    expect(computePlanStatus(multi, 0n, today)).toBe("OVERDUE");
  });
});

describe("resolveEffectivePlanId — SPEC_V0.10.md §4", () => {
  it("falls back to the school's default plan when no APPROVED selection exists", () => {
    expect(resolveEffectivePlanId([], "default-plan")).toBe("default-plan");
  });

  it("returns null (NO_PLAN) when there's no APPROVED selection AND no default plan", () => {
    expect(resolveEffectivePlanId([], null)).toBeNull();
  });

  it("picks the most recently decided APPROVED selection over the default", () => {
    const selections = [
      { planId: "plan-A", decidedAt: new Date("2026-01-01T00:00:00Z"), id: "a" },
      { planId: "plan-B", decidedAt: new Date("2026-06-01T00:00:00Z"), id: "b" },
    ];
    expect(resolveEffectivePlanId(selections, "default-plan")).toBe("plan-B");
  });

  it("ties on decidedAt break by id desc", () => {
    const tiedAt = new Date("2026-06-01T00:00:00Z");
    const selections = [
      { planId: "plan-A", decidedAt: tiedAt, id: "aaaa" },
      { planId: "plan-B", decidedAt: tiedAt, id: "zzzz" },
    ];
    expect(resolveEffectivePlanId(selections, null)).toBe("plan-B");
  });
});
