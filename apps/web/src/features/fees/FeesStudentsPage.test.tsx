import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { screen, cleanup, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CurrentUser, FeesStudentListItem, Paginated } from "@scholametric/shared";
import { renderWithProviders } from "../../test/render-with-providers";
import { authStore } from "../../lib/auth-store";
import { apiRequest } from "../../lib/api-client";
import { FeesStudentsPage } from "./FeesStudentsPage";

vi.mock("../../lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/api-client")>();
  return { ...actual, apiRequest: vi.fn() };
});

const mockedApiRequest = vi.mocked(apiRequest);

function currentUser(overrides: Partial<CurrentUser["school"]> = {}): CurrentUser {
  return {
    id: "u-bursar-1",
    email: "bursar@sunrise.test",
    firstName: "Chidi",
    lastName: "Eze",
    role: "BURSAR",
    status: "ACTIVE",
    lastLoginAt: null,
    mustChangePassword: false,
    school: {
      id: "s1",
      name: "Sunrise College",
      slug: "sunrise",
      type: "SECONDARY",
      status: "ACTIVE",
      address: null,
      phone: null,
      email: null,
      hasBoarding: true,
      ...overrides,
    },
  };
}

const STUDENTS: FeesStudentListItem[] = [
  { id: "st-1", firstName: "Amaka", lastName: "Obi", admissionNumber: "SUN/0001", classArmLabel: "JSS 1 A", residency: "BOARDING" },
  { id: "st-2", firstName: "Tunde", lastName: "Bello", admissionNumber: "SUN/0002", classArmLabel: "JSS 1 A", residency: "DAY" },
];

function mockApi({ hasBoarding = true }: { hasBoarding?: boolean } = {}) {
  mockedApiRequest.mockImplementation(async (path: string) => {
    if (path.includes("/auth/me")) return currentUser({ hasBoarding });
    if (path.includes("/fees/students")) {
      return { items: STUDENTS, total: STUDENTS.length, page: 1, pageSize: 20 } satisfies Paginated<FeesStudentListItem>;
    }
    throw new Error(`unexpected apiRequest call: ${path}`);
  });
}

beforeEach(() => {
  authStore.setTokens({ accessToken: "access-token" });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  authStore.clear();
});

describe("FeesStudentsPage", () => {
  it("renders students with the Residency column when the school has boarding", async () => {
    mockApi({ hasBoarding: true });
    renderWithProviders(<FeesStudentsPage />);

    const table = within(await screen.findByRole("table"));
    expect(table.getByText("Amaka Obi")).toBeInTheDocument();
    expect(table.getByText("SUN/0001")).toBeInTheDocument();
    expect(table.getAllByText("JSS 1 A")).toHaveLength(2);
    expect(table.getByText("Boarding")).toBeInTheDocument();
    expect(table.getByText("Day")).toBeInTheDocument();
    expect(table.getByText("Residency")).toBeInTheDocument();
  });

  it("hides the Residency column entirely when the school has no boarding", async () => {
    mockApi({ hasBoarding: false });
    renderWithProviders(<FeesStudentsPage />);

    const table = within(await screen.findByRole("table"));
    expect(table.getByText("Amaka Obi")).toBeInTheDocument();
    expect(table.queryByText("Residency")).not.toBeInTheDocument();
    expect(table.queryByText("Boarding")).not.toBeInTheDocument();
  });

  it("searching narrows the request to GET /fees/students, never /students", async () => {
    mockApi();
    const user = userEvent.setup();
    renderWithProviders(<FeesStudentsPage />);

    await screen.findByRole("table");
    await user.type(screen.getByLabelText("Search students"), "Amaka");

    await vi.waitFor(() => {
      const calledPaths = mockedApiRequest.mock.calls.map((call) => call[0] as string);
      expect(calledPaths.every((path) => !path.includes("/api/v1/students"))).toBe(true);
      expect(calledPaths.some((path) => path.includes("/fees/students"))).toBe(true);
    });
  });

  it("shows a readable error with a retry button when the request fails", async () => {
    mockedApiRequest.mockImplementation(async (path: string) => {
      if (path.includes("/auth/me")) return currentUser();
      throw new Error("network error");
    });
    renderWithProviders(<FeesStudentsPage />);

    expect(await screen.findByText("Couldn't load students.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("shows the empty state when there are no matching students", async () => {
    mockedApiRequest.mockImplementation(async (path: string) => {
      if (path.includes("/auth/me")) return currentUser();
      if (path.includes("/fees/students")) {
        return { items: [], total: 0, page: 1, pageSize: 20 } satisfies Paginated<FeesStudentListItem>;
      }
      throw new Error(`unexpected apiRequest call: ${path}`);
    });
    renderWithProviders(<FeesStudentsPage />);

    expect(await screen.findByText("No students found. Try adjusting your search.")).toBeInTheDocument();
  });
});
