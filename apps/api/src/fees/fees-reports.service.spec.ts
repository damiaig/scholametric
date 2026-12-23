import { NotFoundException } from "@nestjs/common";
import { FeesReportsService } from "./fees-reports.service";

// v0.10 step 5 — a plain unit test (no DB, no HTTP), same pattern as
// homework.service.spec.ts's makeService(): construct the service with a
// hand-rolled stub standing in for PrismaService/TenantContext. Exists
// specifically so the "no current term, no termId given" 404 path can be
// proven WITHOUT ever touching the real seeded schools' Term.isCurrent
// flag — flipping that on a shared, non-scratch row (even temporarily,
// even with a guaranteed revert) would risk every OTHER e2e file that
// runs concurrently against the same school under Jest's default
// multi-worker sequencer (CLAUDE.md §7 items 9/10's own incident log).
function makeService(termFindFirst: () => Promise<unknown>): FeesReportsService {
  const stubPrisma = { term: { findFirst: termFindFirst } };
  const stubTenantContext = { schoolId: "00000000-0000-0000-0000-00000000aaaa" };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return new FeesReportsService(stubPrisma as any, stubTenantContext as any);
}

describe("FeesReportsService — resolveTerm's no-current-term 404 (no DB)", () => {
  it("debtors() 404s with a clear message when no termId is given and the school has no current term", async () => {
    const service = makeService(async () => null);
    await expect(service.debtors({ page: 1, pageSize: 20 })).rejects.toThrow(NotFoundException);
    await expect(service.debtors({ page: 1, pageSize: 20 })).rejects.toThrow(/no current term/i);
  });

  it("overview() 404s with a clear message when no termId is given and the school has no current term", async () => {
    const service = makeService(async () => null);
    await expect(service.overview({})).rejects.toThrow(NotFoundException);
    await expect(service.overview({})).rejects.toThrow(/no current term/i);
  });

  it("does not reach any other prisma call before throwing — term.findFirst is the only stubbed method", async () => {
    let calls = 0;
    const service = makeService(async () => {
      calls += 1;
      return null;
    });
    await expect(service.overview({})).rejects.toThrow(NotFoundException);
    expect(calls).toBe(1);
  });
});
