import { PrismaClient } from "@prisma/client";
import { TEST_DATABASE_URL } from "./test-db";

// v0.10 step 2 review round 4 PROVE (2026-12-11) — the whole-suite
// backstop against exactly the class of bug this round found: a fixture
// that creates a fee_schedule under a REAL (non-scratch) class level and
// never cleans it up, silently waiting for an unlucky file-order
// collision to surface it (here, in adjustments.e2e-spec.ts's beforeAll,
// in CI only). Every fee-related file's own outer afterAll now asserts it
// leaves zero rows under the real class level(s) IT touches; this is the
// suite-wide check that nothing anywhere was missed, including a future
// fixture nobody thought to add a per-file assertion for. Runs ONCE after
// every e2e test file completes (Jest globalTeardown) and throwing here
// fails the whole `pnpm test` run (non-zero exit), same as any other
// uncaught error in a Jest lifecycle hook.
export default async function globalTeardown(): Promise<void> {
  const prisma = new PrismaClient({ datasources: { db: { url: TEST_DATABASE_URL } } });
  try {
    const schedules = await prisma.feeSchedule.findMany({
      include: {
        school: { select: { slug: true } },
        classLevel: { select: { name: true } },
        term: { select: { name: true } },
      },
    });

    // The ONLY fee_schedule rows that should ever exist at the end of a
    // run are the two prisma/seed.ts seeds for Sunrise JSS 1 (DAY +
    // BOARDING) — see seedFeeSchedule's two call sites. Nothing seeds a
    // schedule for Hillcrest, or for any other Sunrise class level.
    //
    // This filter must be updated whenever prisma/seed.ts's own
    // seedFeeSchedule calls change — a new seeded schedule (another class
    // level, another term, a Hillcrest one) will otherwise fail every
    // run here, not because a fixture leaked, but because the expected
    // list in this file fell out of sync with the seed.
    const unexpected = schedules.filter(
      (s) => !(s.school.slug === "sunrise" && s.classLevel.name === "JSS 1" && s.term.name === "FIRST"),
    );

    if (unexpected.length > 0) {
      const detail = unexpected
        .map((s) => `${s.id} (school=${s.school.slug}, classLevel=${s.classLevel.name}, term=${s.term.name}, residency=${s.residency})`)
        .join("\n  ");
      throw new Error(
        `global-teardown: fee_schedules contains row(s) beyond the two seeded Sunrise JSS 1 rows — a test fixture leaked:\n  ${detail}`,
      );
    }
  } finally {
    await prisma.$disconnect();
  }
}
