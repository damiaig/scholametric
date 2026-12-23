import { randomUUID } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import request from "supertest";
import { createTestApp } from "./utils/create-test-app";
import { loginAs } from "./utils/login";

const FAKE_ID = "00000000-0000-0000-0000-000000000000";

// v0.10 step 1 (SPEC_V0.10.md §5) — the BURSAR role is new. This file
// proves the negative space: a Bursar token must get 403 on every
// EXISTING non-fees module's representative route, not just "the fees
// routes work." The fees module's own positive-access tests live in
// fee-schedules.e2e-spec.ts.
//
// If any of these ever returns 200 for a Bursar token, that is a real
// finding (a role gate quietly started allowing a role it was never
// written to allow) — this file is written to fail loudly in that case,
// not to be loosened to match.
describe("BURSAR negative sweep (e2e) — SPEC_V0.10.md §5", () => {
  let app: INestApplication;
  let bursarToken: string;

  beforeAll(async () => {
    app = await createTestApp();
    bursarToken = await loginAs(app, "bursar@sunrise.test", "sunrise");
  });

  afterAll(async () => {
    await app.close();
  });

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  const READ_ROUTES: string[] = [
    "/api/v1/students",
    "/api/v1/teachers",
    "/api/v1/personnel",
    "/api/v1/classes",
    "/api/v1/class-levels",
    "/api/v1/class-arms",
    "/api/v1/subjects",
    "/api/v1/sessions",
    "/api/v1/terms",
    "/api/v1/calendar/periods",
    "/api/v1/homework",
    "/api/v1/lessons",
    "/api/v1/exams",
    "/api/v1/grade-boundaries",
    "/api/v1/grading-presets",
    "/api/v1/portal-accounts",
    "/api/v1/audit-logs",
    "/api/v1/dashboard/stats",
    "/api/v1/schools",
  ];

  it.each(READ_ROUTES)("GET %s is 403 for a BURSAR token", async (route) => {
    const response = await request(app.getHttpServer()).get(route).set(auth(bursarToken));
    expect(response.status).toBe(403);
  });

  // v0.10 step 1 review, item 4(a) — write routes, not just reads. Every
  // body sent here is deliberately minimal/garbage: @Roles is a Guard,
  // which runs before any ValidationPipe, so a 403 must win regardless of
  // whether the body would otherwise be valid.
  //
  // POST /fees/charges/generate is deliberately NOT here — §5's table
  // allows Bursar to generate charges (unlike adjustments); its 200 is
  // covered by charges-generation.e2e-spec.ts's own dedicated Bursar test.
  const WRITE_ROUTES: { method: "patch" | "post"; path: string; body: Record<string, unknown> }[] = [
    { method: "patch", path: `/api/v1/schools/${FAKE_ID}`, body: { name: "Attempted" } },
    { method: "patch", path: `/api/v1/schools/${FAKE_ID}/has-boarding`, body: { hasBoarding: false } },
    { method: "patch", path: `/api/v1/students/${FAKE_ID}/residency`, body: { residency: "DAY" } },
    { method: "post", path: "/api/v1/fees/schedules", body: {} },
    { method: "patch", path: `/api/v1/fees/schedules/${FAKE_ID}`, body: {} },
    // v0.10 step 2 — §5's table: adjustments are Admin/Proprietor only.
    { method: "post", path: `/api/v1/fees/students/${FAKE_ID}/adjustments`, body: {} },
    // v0.10 step 3a — §5's table: reversals are Admin/Proprietor only,
    // never Bursar.
    { method: "post", path: `/api/v1/fees/entries/${FAKE_ID}/reversal`, body: {} },
    // v0.10 step 3b — §5's table: refunds are Admin/Proprietor only,
    // never Bursar (unlike payments).
    { method: "post", path: `/api/v1/fees/students/${FAKE_ID}/refunds`, body: {} },
    // v0.10 step 3c — §5's table: sending a payment notice is PARENT
    // only, never Bursar (unlike confirming/rejecting one, which IS
    // Bursar-reachable — see payment-notices.e2e-spec.ts's own full role
    // sweep for that positive case).
    { method: "post", path: `/api/v1/me/children/${FAKE_ID}/fees/payment-notices`, body: {} },
    // v0.10 step 3d — §5's table: publishing (create/edit) a payment
    // detail is Admin/Proprietor only, never Bursar (unlike reading the
    // list, which IS Bursar-reachable — see FEES_BURSAR_READABLE_ROUTES
    // below).
    { method: "post", path: "/api/v1/fees/payment-details", body: {} },
    { method: "patch", path: `/api/v1/fees/payment-details/${FAKE_ID}`, body: {} },
    // v0.10 step 4 — §5's table: creating/editing a payment plan, and
    // deciding a plan request, are Admin/Proprietor only, never Bursar
    // (unlike reading the plan list, which IS Bursar-reachable — see
    // FEES_BURSAR_READABLE_ROUTES below).
    { method: "post", path: "/api/v1/fees/plans", body: {} },
    { method: "patch", path: `/api/v1/fees/plans/${FAKE_ID}`, body: {} },
    { method: "patch", path: `/api/v1/fees/plan-requests/${FAKE_ID}`, body: {} },
  ];

  it.each(WRITE_ROUTES)("$method $path is 403 for a BURSAR token", async ({ method, path, body }) => {
    const response = await request(app.getHttpServer())[method](path).set(auth(bursarToken)).send(body);
    expect(response.status).toBe(403);
  });

  it("GET /fees/students (the one route this role IS meant to reach) is 200, proving the sweep above isn't just a broken token", async () => {
    const response = await request(app.getHttpServer()).get("/api/v1/fees/students").set(auth(bursarToken));
    expect(response.status).toBe(200);
  });

  // v0.10 step 1 review, item 4(b) — a route-DISCOVERY sweep, not a fixed
  // list: walks the live Express router (same technique as any "list all
  // routes" introspection tool) so a GET route added by a LATER version,
  // with no @Roles() at all, is caught automatically instead of silently
  // staying untested because nobody remembered to add it to a hand
  // written list above.
  //
  // v0.10 step 1 review round 2 -> ALLOW_PREFIXES (startsWith) renamed to
  // ALLOW_ROUTES (exact equality): a prefix silently waves through any
  // FUTURE route sharing that prefix without a deliberate decision — e.g.
  // adding `/api/v1/fees/students/:id/ledger` here used to be optional
  // ("/api/v1/fees/" already covered it); now every Bursar-reachable fees
  // route needs its own explicit line. ALLOW_ROUTES are the only paths
  // where a 200 for BURSAR is expected:
  //   - /health, /api/v1/schools/search: @Public(), no auth/role concept
  //     applies to either (CLAUDE.md §5's named exceptions).
  //   - /api/v1/auth/me: every authenticated role reads its own identity.
  //   - /api/v1/fees/students, /api/v1/fees/schedules,
  //     /api/v1/fees/schedules/:id, /api/v1/fees/students/:id/ledger:
  //     this role's own module (§5's table).
  //   - /api/v1/me/teaching: a REPORTED FINDING, not something this test
  //     silently condones — MeController has no @Roles() on this one
  //     route by pre-existing, documented design ("every authenticated
  //     role may ask 'what's my own teaching load'; the answer is just
  //     empty for someone with none" — see me.controller.ts's own comment
  //     above that handler). It predates v0.10 and is unrelated to fees;
  //     flagged to the reviewer rather than fixed here, per instruction.
  const ALLOW_ROUTES = [
    "/health",
    "/api/v1/schools/search",
    "/api/v1/auth/me",
    "/api/v1/me/teaching",
    "/api/v1/fees/students",
    "/api/v1/fees/schedules",
    "/api/v1/fees/schedules/:id",
    "/api/v1/fees/students/:id/ledger",
    // v0.10 step 3c — §5's table: confirming/rejecting a payment notice
    // is Bursar-reachable (unlike refunds/reversals/adjustments above),
    // so the queue it decides from is too.
    "/api/v1/fees/payment-notices",
    // v0.10 step 3d — §5's table: Bursar reads the payment-details list
    // (same tier as the fees/schedules/ledger reads above), but NOT its
    // history (/api/v1/fees/payment-details/:id/history stays Admin/
    // Proprietor-only — deliberately absent from this list, so the
    // generic sweep below still 403s it for Bursar).
    "/api/v1/fees/payment-details",
    // v0.10 step 4 — Bursar reads the plan list (same tier as the
    // schedules/payment-details reads above), but NOT plan requests
    // (/api/v1/fees/plan-requests stays Admin/Proprietor-only —
    // deliberately absent from this list, so the generic sweep below
    // still 403s it for Bursar).
    "/api/v1/fees/plans",
    // v0.10 step 5 — all three reports are Bursar-readable (same tier as
    // the reads above): §5's "see overall fee status, reports" row.
    "/api/v1/fees/reports/debtors",
    "/api/v1/fees/reports/collections",
    "/api/v1/fees/overview",
  ];

  function discoverGetPaths(app: INestApplication): string[] {
    const server = app.getHttpAdapter().getInstance();
    const router = (server as unknown as { _router: { stack: unknown[] } })._router;
    const discovered: { path: string; methods: string[] }[] = [];

    function walk(stack: unknown[]) {
      for (const layer of stack as Array<{
        route?: { path: string; methods: Record<string, boolean> };
        handle?: { stack?: unknown[] };
      }>) {
        if (layer.route) {
          discovered.push({ path: layer.route.path, methods: Object.keys(layer.route.methods) });
        } else if (layer.handle?.stack) {
          walk(layer.handle.stack);
        }
      }
    }
    walk(router.stack);
    return discovered.filter((route) => route.methods.includes("get")).map((route) => route.path);
  }

  // v0.10 step 2 review item 1 — proves the equality-match claim itself,
  // not just that it happens to produce the right answer today: the
  // sibling route exists in the live table, differs from its prefix by
  // more than just a trailing segment Express could ambiguously share,
  // and ALLOW_ROUTES' exact-match semantics treats them as two entirely
  // distinct strings.
  it("ALLOW_ROUTES matches /api/v1/fees/students and /api/v1/fees/students/:id/ledger as two DISTINCT routes, not one by prefix accident", () => {
    const getPaths = discoverGetPaths(app);
    expect(getPaths).toContain("/api/v1/fees/students");
    expect(getPaths).toContain("/api/v1/fees/students/:id/ledger");
    expect(ALLOW_ROUTES).toContain("/api/v1/fees/students");
    expect(ALLOW_ROUTES).toContain("/api/v1/fees/students/:id/ledger");
    // The specific failure mode this guards against: if ALLOW_ROUTES ever
    // reverted to prefix matching, removing the ledger entry would go
    // unnoticed because "/api/v1/fees/students" is a PREFIX of the ledger
    // path — equality matching is what makes that an explicit, visible
    // line in the list above instead.
    expect("/api/v1/fees/students/:id/ledger".startsWith("/api/v1/fees/students")).toBe(true);
    expect(ALLOW_ROUTES.includes("/api/v1/fees/students/:id/ledger")).toBe(true);
  });

  it("discovers every registered GET route and fails if any BURSAR-authenticated call outside the allow-list returns 200", async () => {
    const getPaths = discoverGetPaths(app);
    expect(getPaths.length).toBeGreaterThan(50); // sanity: the walk actually found the real route table, not an empty one

    const unexpected200s: string[] = [];
    for (const path of getPaths) {
      if (ALLOW_ROUTES.includes(path)) continue;
      const concretePath = path.replace(/:\w+/g, FAKE_ID);
      const response = await request(app.getHttpServer()).get(concretePath).set(auth(bursarToken));
      if (response.status === 200) {
        unexpected200s.push(path);
      }
    }

    expect(unexpected200s).toEqual([]);
  });

  // v0.10 step 1 review round 2 housekeeping (a) — a SECOND, narrower
  // sweep scoped to this module alone: every GET/POST/PATCH route under
  // /api/v1/fees/ that §5's table marks Admin/Proprietor-only must 403
  // for Bursar. This is deliberately independent of the generic
  // cross-module sweep above — it fails specifically if a FUTURE fees
  // write route is accidentally given BURSAR in its own @Roles() list,
  // which the generic sweep (GET-only, and only outside the allow-list)
  // would not catch on its own.
  const FEES_ADMIN_ONLY_WRITE_ROUTES: { method: "patch" | "post"; path: string }[] = [
    { method: "post", path: "/api/v1/fees/schedules" },
    { method: "patch", path: `/api/v1/fees/schedules/${FAKE_ID}` },
    { method: "post", path: `/api/v1/fees/students/${FAKE_ID}/adjustments` },
    // v0.10 step 3a — reversals are Admin/Proprietor only, never Bursar.
    { method: "post", path: `/api/v1/fees/entries/${FAKE_ID}/reversal` },
    // v0.10 step 3b — refunds are Admin/Proprietor only, never Bursar.
    { method: "post", path: `/api/v1/fees/students/${FAKE_ID}/refunds` },
    // v0.10 step 3d — publishing a payment detail is Admin/Proprietor
    // only, never Bursar (unlike reading the list).
    { method: "post", path: "/api/v1/fees/payment-details" },
    { method: "patch", path: `/api/v1/fees/payment-details/${FAKE_ID}` },
    // v0.10 step 4 — creating/editing a payment plan, and deciding a
    // plan request, are Admin/Proprietor only, never Bursar.
    { method: "post", path: "/api/v1/fees/plans" },
    { method: "patch", path: `/api/v1/fees/plans/${FAKE_ID}` },
    { method: "patch", path: `/api/v1/fees/plan-requests/${FAKE_ID}` },
  ];

  it.each(FEES_ADMIN_ONLY_WRITE_ROUTES)(
    "fees module: $method $path is 403 for a BURSAR token (Admin/Proprietor only)",
    async ({ method, path }) => {
      const response = await request(app.getHttpServer())[method](path).set(auth(bursarToken)).send({});
      expect(response.status).toBe(403);
    },
  );

  // Bursar-reachable fees routes, confirmed positively here so the
  // "admin-only" list above reads as a deliberate complement to this one,
  // not an arbitrary subset.
  const FEES_BURSAR_READABLE_ROUTES = [
    "/api/v1/fees/students",
    "/api/v1/fees/schedules",
    "/api/v1/fees/payment-details",
    "/api/v1/fees/plans",
    // v0.10 step 5 — debtors/overview default to the school's current
    // term (seeded for sunrise.test), so a bare GET 200s. Collections has
    // no such default (neither-given is a deliberate 400, not a
    // default — docs/DECISIONS.md 2026-12-21), so it needs an explicit,
    // self-contained date range here instead of relying on seed data ids.
    "/api/v1/fees/reports/debtors",
    "/api/v1/fees/overview",
    "/api/v1/fees/reports/collections?from=2026-01-01&to=2026-12-31",
  ];

  it.each(FEES_BURSAR_READABLE_ROUTES)("fees module: GET %s is 200 for a BURSAR token", async (path) => {
    const response = await request(app.getHttpServer()).get(path).set(auth(bursarToken));
    expect(response.status).toBe(200);
  });

  // v0.10 step 3a — the Bursar-allowed payment route. NOT added to
  // ALLOW_ROUTES above: that list only ever feeds discoverGetPaths' GET
  // sweep, and this route is a POST, so it structurally cannot appear
  // there. This is the write-route equivalent of FEES_BURSAR_READABLE_ROUTES
  // just above — a 404 for a nonexistent student id proves the @Roles()
  // gate let a BURSAR token THROUGH to FeesService (a 403 would mean the
  // gate rejected it before the student lookup ever ran), without this
  // sweep file creating a real payment row as a side effect.
  it("fees module: POST /fees/students/:id/payments is NOT 403 for a BURSAR token (404 for a nonexistent id proves the role gate passed)", async () => {
    const response = await request(app.getHttpServer())
      .post(`/api/v1/fees/students/${FAKE_ID}/payments`)
      .set(auth(bursarToken))
      .send({ amountKobo: 1_00, method: "CASH", idempotencyKey: randomUUID() });
    expect(response.status).toBe(404);
  });
});
