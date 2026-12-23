// v0.10 step 5 fix round 1 — extracted out of FeesReportsService.overview()
// so the rounding rule has its own unit tests independent of the DB.
// Integer-scaled math (collectedKobo * 10000, divided down at the end),
// not collectedKobo/chargedKobo*100 directly — the scale-by-10000-first
// order keeps the single division as close to the true ratio as
// Number's own float precision allows, rounded to exactly two decimal
// places at the very end. null (never 0 or NaN) when chargedKobo is 0:
// "nothing was ever charged" is a different fact from "charged but fully
// paid," and the two must never collide on the same value.
export function computePercentageCollected(collectedKobo: number, chargedKobo: number): number | null {
  if (chargedKobo === 0) {
    return null;
  }
  return Math.round((collectedKobo * 10000) / chargedKobo) / 100;
}
