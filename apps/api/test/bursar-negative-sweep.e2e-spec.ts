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
  const WRITE_ROUTES: { method: "patch" | "post"; path: string; body: Record<string, unknown> }[] = [
    { method: "patch", path: `/api/v1/schools/${FAKE_ID}`, body: { name: "Attempted" } },
    { method: "patch", path: `/api/v1/schools/${FAKE_ID}/has-boarding`, body: { hasBoarding: false } },
    { method: "patch", path: `/api/v1/students/${FAKE_ID}/residency`, body: { residency: "DAY" } },
    { method: "post", path: "/api/v1/fees/schedules", body: {} },
    { method: "patch", path: `/api/v1/fees/schedules/${FAKE_ID}`, body: {} },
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
  // ALLOW_PREFIXES are the only paths where a 200 for BURSAR is expected:
  //   - /health, /api/v1/schools/search: @Public(), no auth/role concept
  //     applies to either (CLAUDE.md §5's named exceptions).
  //   - /api/v1/auth/me: every authenticated role reads its own identity.
  //   - /api/v1/fees/*: this role's own module.
  //   - /api/v1/me/teaching: a REPORTED FINDING, not something this test
  //     silently condones — MeController has no @Roles() on this one
  //     route by pre-existing, documented design ("every authenticated
  //     role may ask 'what's my own teaching load'; the answer is just
  //     empty for someone with none" — see me.controller.ts's own comment
  //     above that handler). It predates v0.10 and is unrelated to fees;
  //     flagged to the reviewer rather than fixed here, per instruction.
  const ALLOW_PREFIXES = ["/api/v1/fees/", "/health", "/api/v1/schools/search", "/api/v1/auth/me", "/api/v1/me/teaching"];

  it("discovers every registered GET route and fails if any BURSAR-authenticated call outside the allow-list returns 200", async () => {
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

    const getPaths = discovered.filter((route) => route.methods.includes("get")).map((route) => route.path);
    expect(getPaths.length).toBeGreaterThan(50); // sanity: the walk actually found the real route table, not an empty one

    const unexpected200s: string[] = [];
    for (const path of getPaths) {
      if (ALLOW_PREFIXES.some((prefix) => path.startsWith(prefix))) continue;
      const concretePath = path.replace(/:\w+/g, FAKE_ID);
      const response = await request(app.getHttpServer()).get(concretePath).set(auth(bursarToken));
      if (response.status === 200) {
        unexpected200s.push(path);
      }
    }

    expect(unexpected200s).toEqual([]);
  });
});
