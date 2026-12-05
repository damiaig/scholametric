import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { screen, cleanup } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import type { DashboardStats, MyTeaching } from "@scholametric/shared";
import { renderWithProviders } from "../../test/render-with-providers";
import { authStore } from "../../lib/auth-store";
import { apiRequest } from "../../lib/api-client";
import { DashboardPage } from "./DashboardPage";

vi.mock("../../lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/api-client")>();
  return { ...actual, apiRequest: vi.fn() };
});

const mockedApiRequest = vi.mocked(apiRequest);

const CURRENT_USER = {
  id: "u1",
  email: "admin@sunrise.test",
  firstName: "Adaobi",
  lastName: "Nwachukwu",
  role: "SCHOOL_ADMIN",
  status: "ACTIVE",
  lastLoginAt: null,
  school: {
    id: "s1",
    name: "Sunrise College",
    slug: "sunrise",
    type: "SECONDARY",
    status: "ACTIVE",
    address: null,
    phone: null,
    email: null,
    hasBoarding: false,
  },
};

const TEACHER_USER = { ...CURRENT_USER, id: "u2", email: "teacher@sunrise.test", role: "TEACHER" };

const TEACHING: MyTeaching = {
  classTeacherOf: [
    { classArmId: "arm1", className: "SSS 2 A", sessionId: "sess1", sessionName: "2026/2027", enrollmentCount: 2 },
    { classArmId: "arm2", className: "JSS 1 A", sessionId: "sess1", sessionName: "2026/2027", enrollmentCount: 4 },
  ],
  subjects: [
    { id: "sa1", subjectId: "sub1", subjectName: "Mathematics", classArmId: "arm2", className: "JSS 1 A" },
  ],
  currentSessionId: "sess1",
  currentTermId: "term1",
  currentTermName: "FIRST",
};

const STATS: DashboardStats = {
  totalActiveStudents: 25,
  studentsByLevel: [
    { levelName: "JSS 1", rank: 1, count: 8 },
    { levelName: "JSS 2", rank: 2, count: 10 },
    { levelName: "JSS 3", rank: 3, count: 7 },
  ],
  currentSession: "2026/2027",
  currentTerm: "FIRST",
};

beforeEach(() => {
  authStore.setTokens({ accessToken: "access-token" });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  authStore.clear();
});

const PAGINATED_EMPTY = { items: [], total: 0, page: 1, pageSize: 20 };
const CLASS_LEVEL_OVERVIEW = [
  { id: "lvl1", name: "JSS 1", rank: 1, arms: [{ id: "arm1", name: "A", enrollmentCount: 25, classTeacher: null }] },
  { id: "lvl2", name: "JSS 2", rank: 2, arms: [{ id: "arm2", name: "A", enrollmentCount: 30, classTeacher: null }, { id: "arm3", name: "B", enrollmentCount: 28, classTeacher: null }] },
];

function mockAdminEndpoints(overrides: Record<string, unknown> = {}) {
  mockedApiRequest.mockImplementation(async (path: string) => {
    if (path.includes("/auth/me")) return CURRENT_USER;
    if (path === "/api/v1/dashboard/stats") return overrides.stats ?? STATS;
    if (path === "/api/v1/teachers") return overrides.teachers ?? { ...PAGINATED_EMPTY, total: 12 };
    if (path === "/api/v1/classes") return overrides.classes ?? CLASS_LEVEL_OVERVIEW;
    if (path === "/api/v1/portal-accounts") return overrides.portalAccounts ?? { ...PAGINATED_EMPTY, total: 104 };
    throw new Error(`unexpected apiRequest call: ${path}`);
  });
}

describe("DashboardPage", () => {
  it("renders the 3 metric cards (students/teachers/classes), the class-level chart, and the Review & Publish / Portal accounts cards", async () => {
    mockAdminEndpoints();

    renderWithProviders(<DashboardPage />);

    expect(await screen.findByText("25")).toBeInTheDocument();
    expect(screen.getByText("Students")).toBeInTheDocument();
    expect(screen.getByText("12")).toBeInTheDocument();
    expect(screen.getByText("Teachers")).toBeInTheDocument();
    // 3 class arms total across the 2 levels in CLASS_LEVEL_OVERVIEW.
    expect(screen.getByText("3")).toBeInTheDocument();
    expect(screen.getByText("Classes")).toBeInTheDocument();
    expect(screen.getByText("Sunrise College · 2026/2027 (First term)")).toBeInTheDocument();
    expect(screen.getByText("Students by class level")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Review & Publish/ })).toHaveAttribute("href", "/grades/review");
    expect(screen.getByText("104 provisioned")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Provision/ })).toHaveAttribute("href", "/settings/portal-accounts");
  });

  // v0.8.1 step 2 (SPEC_V0.8.1.md §2.7) — these three cards moved to the
  // sidebar's new "Timetable" item → TimetableHubPage; the dashboard no
  // longer renders them at all (not just relabeled/moved within the page).
  it("no longer renders the Build timetable / Absences & cover / Calendar settings cards (moved to the Timetable sidebar hub)", async () => {
    mockAdminEndpoints();

    renderWithProviders(<DashboardPage />);
    await screen.findByText("25");

    expect(screen.queryByRole("link", { name: /Build timetable/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Absences & cover/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Calendar settings/ })).not.toBeInTheDocument();
  });

  it("shows an error state with retry when stats fail to load", async () => {
    mockedApiRequest.mockImplementation(async (path: string) => {
      if (path.includes("/auth/me")) return CURRENT_USER;
      if (path.includes("/dashboard/stats")) throw new Error("boom");
      throw new Error(`unexpected apiRequest call: ${path}`);
    });

    renderWithProviders(<DashboardPage />);

    expect(await screen.findByText("Couldn't load dashboard stats.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("Y-axis ticks are distinct integers, not repeated/rounded to the same value", async () => {
    // Shaped like the real data that triggered the bug this guards: one
    // large level (104) among several small ones, producing multi-digit
    // tick values (0, 50, 100, 150 — computed by chart-ticks.ts, see
    // chart-ticks.test.ts for the pure tick-math tests). The real bug was
    // visual, not data: a negative chart margin pushed wide tick labels
    // outside the SVG's clipped viewBox, so only their last digit —
    // always "0" for round numbers — stayed visible (confirmed via live
    // Playwright screenshots against the real stack; jsdom has no real
    // SVG layout/overflow clipping, so it can't reproduce that part —
    // see docs/DECISIONS.md). What this test checks is that the DOM
    // actually contains every distinct tick value, i.e. recharts isn't
    // silently dropping/collapsing any of them.
    //
    // recharts' ResponsiveContainer needs a real non-zero container size
    // to render its children at all (jsdom's ResizeObserver stub in
    // test/setup.ts never fires, and elements default to 0x0) — stub one
    // just for this test.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      width: 500,
      height: 256,
      top: 0,
      left: 0,
      bottom: 256,
      right: 500,
      x: 0,
      y: 0,
      toJSON() {},
    });
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(500);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(256);
    const RealResizeObserver = globalThis.ResizeObserver;
    class FiringResizeObserverStub {
      #callback: ResizeObserverCallback;
      constructor(callback: ResizeObserverCallback) {
        this.#callback = callback;
      }
      observe(target: Element) {
        this.#callback([{ target, contentRect: { width: 500, height: 256 } } as ResizeObserverEntry], this);
      }
      unobserve() {}
      disconnect() {}
    }
    globalThis.ResizeObserver = FiringResizeObserverStub as unknown as typeof ResizeObserver;

    mockAdminEndpoints({
      stats: {
        ...STATS,
        totalActiveStudents: 126,
        studentsByLevel: [
          { levelName: "JSS 1", rank: 1, count: 6 },
          { levelName: "JSS 2", rank: 2, count: 104 },
          { levelName: "JSS 3", rank: 3, count: 4 },
        ],
      },
    });

    renderWithProviders(<DashboardPage />);

    await screen.findByText("Students by class level");
    const tickTexts = document.querySelectorAll(".recharts-yAxis .recharts-cartesian-axis-tick-value");
    const values = Array.from(tickTexts).map((el) => el.textContent);
    globalThis.ResizeObserver = RealResizeObserver;

    expect(values).toEqual(["0", "50", "100", "150"]);
    expect(new Set(values).size).toBe(values.length);
  });

  it("shows the empty-session banner when the current session has zero enrollments", async () => {
    mockAdminEndpoints({ stats: { ...STATS, totalActiveStudents: 0, studentsByLevel: [], currentSession: "2027/2028" } });

    renderWithProviders(<DashboardPage />);

    expect(
      await screen.findByText(/No students are enrolled in the current session \(2027\/2028\)/),
    ).toBeInTheDocument();
  });

  it("TEACHER: renders My Classes (class-teacher cards + subjects table) from mocked /me/teaching, not the admin dashboard", async () => {
    mockedApiRequest.mockImplementation(async (path: string) => {
      if (path.includes("/auth/me")) return TEACHER_USER;
      if (path.includes("/me/teaching")) return TEACHING;
      if (path === "/api/v1/grades/evaluations") return { classArmId: "arm2", subjectId: "sub1", termId: "term1", termClosed: false, locked: false, unlockReason: null, evaluations: [] };
      if (path === "/api/v1/exams") return { classArmId: "arm2", subjectId: "sub1", termId: "term1", termClosed: false, locked: false, unlockReason: null, exams: [] };
      if (path === "/api/v1/class-arms/arm2/results") return { classArmId: "arm2", termId: "term1", students: [], overall: null, subjects: [] };
      throw new Error(`unexpected apiRequest call: ${path}`);
    });

    renderWithProviders(<DashboardPage />);

    expect(await screen.findByRole("heading", { name: "My Classes" })).toBeInTheDocument();
    expect(await screen.findByText("SSS 2 A")).toBeInTheDocument();
    expect(screen.getByText("2 students")).toBeInTheDocument();
    // "JSS 1 A" appears twice: the class-teacher card and the subjects
    // table's link to the same arm.
    expect(screen.getAllByText("JSS 1 A")).toHaveLength(2);
    expect(screen.getByText("4 students")).toBeInTheDocument();
    expect(screen.getByText("Mathematics")).toBeInTheDocument();

    // Not the admin dashboard's content.
    expect(screen.queryByText("Students by class level")).not.toBeInTheDocument();
    expect(screen.queryByText("Active students")).not.toBeInTheDocument();
  });

  it("TEACHER with no assignments sees the empty state, not an error", async () => {
    mockedApiRequest.mockImplementation(async (path: string) => {
      if (path.includes("/auth/me")) return TEACHER_USER;
      if (path.includes("/me/teaching")) return { classTeacherOf: [], subjects: [] };
      throw new Error(`unexpected apiRequest call: ${path}`);
    });

    renderWithProviders(<DashboardPage />);

    expect(
      await screen.findByText("You have no class assignments yet — your school admin assigns these."),
    ).toBeInTheDocument();
  });

  // SPEC_V0.7.1.md §2.1/§2.4 — thin routing proof only; StudentDashboard.
  // test.tsx/ParentDashboard.test.tsx cover the actual rendered content.
  it("STUDENT: renders StudentDashboard (stat cards), not the admin dashboard", async () => {
    const STUDENT_USER = { ...CURRENT_USER, id: "u3", role: "STUDENT", firstName: "Chidi" };
    mockedApiRequest.mockImplementation(async (path: string) => {
      if (path.includes("/auth/me")) return STUDENT_USER;
      if (path.includes("/me/profile")) return { studentId: "st1", firstName: "Chidi", lastName: "Okafor", currentClassArmLabel: null };
      if (path.includes("/me/terms")) return { sessions: [] };
      throw new Error(`unexpected apiRequest call: ${path}`);
    });

    renderWithProviders(<DashboardPage />);

    expect(await screen.findByText("Welcome, Chidi")).toBeInTheDocument();
    expect(screen.queryByText("Students by class level")).not.toBeInTheDocument();
  });

  it("PARENT: renders ParentDashboard (child-switcher), not the admin dashboard", async () => {
    const PARENT_USER = { ...CURRENT_USER, id: "u4", role: "PARENT", firstName: "Ngozi" };
    mockedApiRequest.mockImplementation(async (path: string) => {
      if (path.includes("/auth/me")) return PARENT_USER;
      if (path.includes("/me/children")) return { children: [] };
      throw new Error(`unexpected apiRequest call: ${path}`);
    });

    renderWithProviders(<DashboardPage />);

    expect(await screen.findByText("No children linked to your account yet.")).toBeInTheDocument();
    expect(screen.getByText("Welcome, Ngozi")).toBeInTheDocument();
    expect(screen.queryByText("Students by class level")).not.toBeInTheDocument();
  });

  // v0.10 step 1 (SPEC_V0.10.md §2) — BURSAR has no dashboard; landing here
  // by any path (a stale bookmark, the catch-all route, etc.) redirects to
  // /fees/students instead of rendering AdminDashboard (whose stats/
  // teachers/classes/portal-accounts requests would all 403 for this role).
  it("BURSAR: redirects to /fees/students, never rendering the admin dashboard or firing its requests", async () => {
    const BURSAR_USER = { ...CURRENT_USER, id: "u5", role: "BURSAR", firstName: "Chidi" };
    mockedApiRequest.mockImplementation(async (path: string) => {
      if (path.includes("/auth/me")) return BURSAR_USER;
      throw new Error(`unexpected apiRequest call: ${path}`);
    });

    renderWithProviders(
      <Routes>
        <Route path="/dashboard" element={<DashboardPage />} />
        <Route path="/fees/students" element={<div>Fees marker</div>} />
      </Routes>,
      { route: "/dashboard" },
    );

    expect(await screen.findByText("Fees marker")).toBeInTheDocument();
    expect(screen.queryByText("Students by class level")).not.toBeInTheDocument();
  });

  // v0.10 step 1 review — while /auth/me is loading, `user` is undefined,
  // so none of the role checks (including the BURSAR one above) match;
  // without its own isLoading guard this component would fall through to
  // AdminDashboard regardless of the real role and fire its 4 admin-only
  // requests. Controls the /auth/me response's timing directly (a
  // deferred promise, never auto-resolving) to inspect that window before
  // resolving it to a BURSAR identity.
  it("fires no admin-dashboard request while /auth/me is still loading, then redirects once a BURSAR identity resolves", async () => {
    const BURSAR_USER = { ...CURRENT_USER, id: "u6", role: "BURSAR", firstName: "Chidi" };
    let resolveMe!: (value: typeof BURSAR_USER) => void;
    const mePromise = new Promise<typeof BURSAR_USER>((resolve) => {
      resolveMe = resolve;
    });

    mockedApiRequest.mockImplementation(async (path: string) => {
      if (path.includes("/auth/me")) return mePromise;
      throw new Error(`unexpected apiRequest call: ${path} (fired while /auth/me was still loading)`);
    });

    renderWithProviders(
      <Routes>
        <Route path="/dashboard" element={<DashboardPage />} />
        <Route path="/fees/students" element={<div>Fees marker</div>} />
      </Routes>,
      { route: "/dashboard" },
    );

    expect(await screen.findByText("Loading…")).toBeInTheDocument();
    // Still loading: nothing admin-dashboard-shaped rendered, and — the
    // real assertion — no second apiRequest call of any kind happened
    // yet (the mock above throws on anything but /auth/me, so a call to
    // /dashboard/stats etc. here would already have thrown synchronously
    // inside AdminDashboard's render).
    expect(screen.queryByText("Students by class level")).not.toBeInTheDocument();
    expect(mockedApiRequest).toHaveBeenCalledTimes(1);

    resolveMe(BURSAR_USER);

    expect(await screen.findByText("Fees marker")).toBeInTheDocument();
    expect(screen.queryByText("Students by class level")).not.toBeInTheDocument();
  });
});
