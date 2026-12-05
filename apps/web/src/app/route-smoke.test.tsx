import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, cleanup, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { createTestQueryClient } from "../test/render-with-providers";
import { authStore } from "../lib/auth-store";
import { apiRequest } from "../lib/api-client";
import { AppRoutes } from "../App";

// Mounts every registered route (App.tsx's <AppRoutes>) with mocked auth and
// asserts each renders without throwing — a page that crashes to a blank
// screen (like the JOB_TITLE_LABELS bug this test was added to guard
// against, see docs/DECISIONS.md) fails this test, whatever else does or
// doesn't cover it. This is deliberately a *rendering* smoke test, not a
// data-correctness test: every non-auth endpoint below either 404s or
// returns a minimal-but-real-shaped fixture, and every route is expected to
// reach a stable state (success, error, or empty) without an uncaught
// exception either way.
vi.mock("../lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/api-client")>();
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
    // v0.10 step 1 — true so this fixture also exercises
    // StudentResidencyField on /students/route-smoke-id for free.
    hasBoarding: true,
  },
};

const PAGINATED_EMPTY = { items: [], total: 0, page: 1, pageSize: 20 };

const PERSONNEL_ROW = {
  id: "p1",
  schoolId: "s1",
  email: "teacher1@sunrise.test",
  firstName: "Bola",
  lastName: "Ogundare",
  role: "TEACHER",
  status: "ACTIVE",
  lastLoginAt: null,
  staffProfileId: "sp1",
  staffNumber: "SUN/STF/0001",
  jobTitle: "TEACHER",
  phone: null,
  qualification: null,
  dateEmployed: null,
};

const TEACHER_DETAIL = {
  ...PERSONNEL_ROW,
  classTeacherOf: [],
  subjectsTaught: [],
};

const CLASS_LEVEL_OVERVIEW = [
  {
    id: "lvl1",
    name: "JSS 1",
    rank: 1,
    arms: [{ id: "arm1", name: "A", enrollmentCount: 1, classTeacher: null }],
  },
];

const CLASS_ARM_DETAIL = {
  id: "arm1",
  name: "A",
  classLevel: { id: "lvl1", name: "JSS 1", rank: 1 },
  classTeacher: null,
  subjectTeachers: [],
  students: PAGINATED_EMPTY,
};

const CLASS_ARM_RESULTS = {
  classArmId: "route-smoke-id",
  termId: "term1",
  students: [],
  subjects: [],
  overall: null,
};

const STUDENT_ROW = {
  id: "st1",
  schoolId: "s1",
  admissionNumber: "SUN/2026/0001",
  firstName: "Wale",
  lastName: "Akintola",
  middleName: null,
  gender: "MALE",
  dateOfBirth: "2013-01-01",
  admittedOn: "2026-01-01",
  status: "ACTIVE",
  guardianName: "Guardian",
  guardianPhone: "+2340000000",
  guardianEmail: null,
  address: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  currentEnrollment: null,
  primaryGuardian: null,
};

const STUDENT_DETAIL = { ...STUDENT_ROW, guardians: [] };

const DASHBOARD_STATS = {
  totalActiveStudents: 0,
  studentsByLevel: [],
  currentSession: null,
  currentTerm: null,
};

// v0.8.2 step 5 — this fixture's fixed SCHOOL_ADMIN user has no teaching
// assignments, so both new homework routes render their empty state
// without ever calling GET /homework (HomeworkClassPage requires a real
// subjectId, absent from the bare "/homework/arms/route-smoke-id" path
// below, same as ClassGradesPage's own missing-subjectId prompt).
const MY_TEACHING = {
  classTeacherOf: [],
  subjects: [],
  currentSessionId: null,
  currentTermId: null,
  currentTermName: null,
};

function mockApi() {
  mockedApiRequest.mockImplementation(
    async (path: string, opts?: { method?: string }) => {
      const method = opts?.method ?? "GET";

      if (path === "/api/v1/auth/me") return CURRENT_USER;
      if (path === "/api/v1/dashboard/stats") return DASHBOARD_STATS;

      if (path === "/api/v1/students" && method === "GET")
        return { ...PAGINATED_EMPTY, items: [STUDENT_ROW] };
      if (path === "/api/v1/students/route-smoke-id") return STUDENT_DETAIL;
      if (path === "/api/v1/students/route-smoke-id/guardians") return [];
      if (path === "/api/v1/audit-logs") return PAGINATED_EMPTY;

      if (path === "/api/v1/teachers")
        return { ...PAGINATED_EMPTY, items: [PERSONNEL_ROW] };
      if (path === "/api/v1/teachers/route-smoke-id") return TEACHER_DETAIL;
      if (path === "/api/v1/personnel")
        return { ...PAGINATED_EMPTY, items: [PERSONNEL_ROW] };
      if (path === "/api/v1/portal-accounts") return PAGINATED_EMPTY;
      // v0.10 step 1 — the Bursar's lookup route, but this fixture's
      // SCHOOL_ADMIN also reaches it (RequireBursarAccess allows both).
      if (path === "/api/v1/fees/students") return PAGINATED_EMPTY;

      if (path === "/api/v1/classes") return CLASS_LEVEL_OVERVIEW;
      if (path === "/api/v1/class-arms/route-smoke-id") return CLASS_ARM_DETAIL;
      if (path === "/api/v1/class-arms/route-smoke-id/results")
        return CLASS_ARM_RESULTS;
      if (path === "/api/v1/class-arms") return PAGINATED_EMPTY;
      if (path === "/api/v1/class-levels") return PAGINATED_EMPTY;
      if (path === "/api/v1/subjects") return PAGINATED_EMPTY;

      if (path === "/api/v1/sessions") return PAGINATED_EMPTY;
      if (path === "/api/v1/terms") return PAGINATED_EMPTY;

      if (path === "/api/v1/calendar/periods") return [];
      if (path === "/api/v1/calendar/breaks") return [];
      if (path === "/api/v1/calendar/holidays") return [];
      if (path === "/api/v1/calendar/class-school-days") return [];
      if (path === "/api/v1/calendar/timetable-slots") return [];
      if (path === "/api/v1/calendar/teacher-absences") return [];

      // SPEC_V0.7.1.md §3 (item 20) — /me/grades is reachable by any
      // authenticated role at the URL bar (the real gate is server-side,
      // same "UX lock, not the security boundary" pattern used everywhere
      // else in this app); this fixture's fixed SCHOOL_ADMIN user falls to
      // the PARENT branch (not STUDENT), which calls GET /me/children.
      if (path === "/api/v1/me/children") return { children: [] };
      // v0.8 step 3 — same "reachable by any role" shape; /me/timetable
      // falls to ChildTimetable with zero children (no further call), but
      // /timetable/mine (TeacherTimetablePage) always calls this directly
      // regardless of the fixture's actual role.
      if (path === "/api/v1/me/teaching-timetable") return { teacherUserId: "u1", from: "2026-01-01", to: "2026-01-01", days: [] };
      // v0.8.2 step 5 — /homework and /homework/arms/:id (HomeworkLandingPage,
      // HomeworkClassPage) both call this for the same "reachable by any
      // role" reason as the routes above.
      if (path === "/api/v1/me/teaching") return MY_TEACHING;

      throw new Error(
        `route-smoke.test.tsx: unexpected apiRequest call: ${method} ${path}`,
      );
    },
  );
}

// Every concrete path a user could actually land on — mirrors App.tsx's
// <AppRoutes> route list 1:1. Dynamic segments use a fixed fake id; the
// mock above returns real-shaped detail fixtures for exactly that id.
const ROUTES = [
  "/dashboard",
  "/students",
  "/students/new",
  "/students/route-smoke-id",
  "/teachers",
  "/teachers/route-smoke-id",
  "/classes",
  "/classes/arms/route-smoke-id",
  "/grades/arms/route-smoke-id",
  "/grades",
  "/grades/review",
  "/grades/exam-approvals",
  "/me/grades",
  "/me/timetable",
  "/me/homework",
  "/timetable",
  "/timetable/arms/route-smoke-id",
  "/timetable/absences",
  "/timetable/mine",
  "/homework",
  "/homework/arms/route-smoke-id",
  "/fees/students",
  "/personnel",
  "/settings/school",
  "/settings/academic",
  "/settings/calendar",
  "/help",
];

beforeEach(() => {
  authStore.setTokens({
    accessToken: "access-token",
  });
  mockApi();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  authStore.clear();
});

describe("route smoke test — every registered route renders without throwing", () => {
  it.each(ROUTES)("mounts %s without an uncaught error", async (route) => {
    const queryClient = createTestQueryClient();
    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[route]}>
          <AppRoutes />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    // Something App-shell-shaped ("Sunrise College" in the sidebar) should
    // show up once the route settles — proof the tree actually rendered
    // rather than the test just timing out.
    await waitFor(() =>
      expect(screen.getAllByText("Sunrise College").length).toBeGreaterThan(0),
    );

    // The route-level RouteErrorBoundary (ProtectedLayout.tsx) turns a
    // render crash into this exact message — its presence, not a thrown
    // exception, is what a real crash looks like from the outside (React
    // itself swallows the error once a boundary catches it).
    expect(screen.queryByText("Something went wrong.")).not.toBeInTheDocument();
    consoleErrorSpy.mockRestore();
  });
});
