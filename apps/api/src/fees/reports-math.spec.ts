import { computePercentageCollected } from "./reports-math";

describe("computePercentageCollected", () => {
  it("is null when chargedKobo is 0, regardless of collectedKobo", () => {
    expect(computePercentageCollected(0, 0)).toBeNull();
    expect(computePercentageCollected(500_00, 0)).toBeNull();
  });

  it("rounds to exactly two decimal places (1/3 -> 33.33)", () => {
    expect(computePercentageCollected(1, 3)).toBe(33.33);
  });

  it("is exactly 100 when collected equals charged", () => {
    expect(computePercentageCollected(50_000_00, 50_000_00)).toBe(100);
  });

  it("can exceed 100 when collected is greater than charged (not clamped)", () => {
    expect(computePercentageCollected(150, 100)).toBe(150);
  });

  it("is 0 when nothing has been collected yet", () => {
    expect(computePercentageCollected(0, 10_000_00)).toBe(0);
  });
});
