import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { screen, cleanup, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "../../test/render-with-providers";
import { authStore } from "../../lib/auth-store";
import { apiRequest, ApiError } from "../../lib/api-client";
import { SchoolProfilePage } from "./SchoolProfilePage";

vi.mock("../../lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/api-client")>();
  return { ...actual, apiRequest: vi.fn() };
});

const mockedApiRequest = vi.mocked(apiRequest);

function currentUser(role: string, school: Record<string, unknown> = {}) {
  return {
    id: "u1",
    email: "admin@sunrise.test",
    firstName: "Adaobi",
    lastName: "Nwachukwu",
    role,
    status: "ACTIVE",
    lastLoginAt: null,
    school: {
      id: "s1",
      name: "Sunrise College",
      slug: "sunrise",
      type: "SECONDARY",
      status: "ACTIVE",
      address: null,
      phone: "+2348000000000",
      email: "info@sunrise.test",
      ...school,
    },
  };
}

beforeEach(() => {
  authStore.setTokens({ accessToken: "access-token" });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  authStore.clear();
});

describe("SchoolProfilePage", () => {
  it("SCHOOL_ADMIN can edit and save the school profile", async () => {
    const user = userEvent.setup();
    let school = currentUser("SCHOOL_ADMIN").school;

    mockedApiRequest.mockImplementation(async (path: string, opts?: { method?: string; body?: unknown }) => {
      if (path.includes("/auth/me")) return { ...currentUser("SCHOOL_ADMIN"), school };
      if (path === "/api/v1/schools/s1" && opts?.method === "PATCH") {
        school = { ...school, ...(opts.body as object) };
        return school;
      }
      throw new Error(`unexpected apiRequest call: ${path} ${opts?.method ?? "GET"}`);
    });

    renderWithProviders(<SchoolProfilePage />);

    const addressInput = await screen.findByLabelText("Address");
    await user.type(addressInput, "12 Freedom Way, Lekki");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => {
      expect(mockedApiRequest).toHaveBeenCalledWith(
        "/api/v1/schools/s1",
        expect.objectContaining({
          method: "PATCH",
          body: expect.objectContaining({ address: "12 Freedom Way, Lekki" }),
        }),
      );
    });

    expect(await screen.findByText("Saved.")).toBeInTheDocument();
  });

  it("shows a readable error when the save fails", async () => {
    const user = userEvent.setup();
    mockedApiRequest.mockImplementation(async (path: string, opts?: { method?: string }) => {
      if (path.includes("/auth/me")) return currentUser("SCHOOL_ADMIN");
      if (path === "/api/v1/schools/s1" && opts?.method === "PATCH") {
        throw new Error("Network error");
      }
      throw new Error(`unexpected apiRequest call: ${path} ${opts?.method ?? "GET"}`);
    });

    renderWithProviders(<SchoolProfilePage />);

    const nameInput = await screen.findByLabelText("School name");
    await user.type(nameInput, " Updated");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(await screen.findByRole("alert")).toBeInTheDocument();
  });

  // v0.10 step 1 (SPEC_V0.10.md §4) — a standalone toggle, its own endpoint
  // and mutation, saves immediately on change (not part of the form
  // above's submit flow).
  it("SCHOOL_ADMIN toggling 'has boarding' PATCHes the dedicated has-boarding endpoint, not the general school PATCH", async () => {
    const user = userEvent.setup();
    mockedApiRequest.mockImplementation(async (path: string, opts?: { method?: string; body?: unknown }) => {
      if (path.includes("/auth/me")) return currentUser("SCHOOL_ADMIN", { hasBoarding: false });
      if (path === "/api/v1/schools/s1/has-boarding" && opts?.method === "PATCH") {
        return { ...currentUser("SCHOOL_ADMIN").school, hasBoarding: (opts.body as { hasBoarding: boolean }).hasBoarding };
      }
      throw new Error(`unexpected apiRequest call: ${path} ${opts?.method ?? "GET"}`);
    });

    renderWithProviders(<SchoolProfilePage />);

    const checkbox = await screen.findByLabelText("This school has boarding students");
    expect(checkbox).not.toBeChecked();
    await user.click(checkbox);

    await waitFor(() => {
      expect(mockedApiRequest).toHaveBeenCalledWith(
        "/api/v1/schools/s1/has-boarding",
        expect.objectContaining({ method: "PATCH", body: { hasBoarding: true } }),
      );
    });
  });

  it("shows the API's 409 message when turning off boarding is refused because a student is still boarding", async () => {
    const user = userEvent.setup();
    mockedApiRequest.mockImplementation(async (path: string, opts?: { method?: string }) => {
      if (path.includes("/auth/me")) return currentUser("SCHOOL_ADMIN", { hasBoarding: true });
      if (path === "/api/v1/schools/s1/has-boarding" && opts?.method === "PATCH") {
        throw new ApiError(409, {
          statusCode: 409,
          error: "Conflict",
          path: "/api/v1/schools/s1/has-boarding",
          timestamp: new Date().toISOString(),
          message: "Cannot turn off boarding while 3 students are still marked boarding. Change their residency to day first.",
        });
      }
      throw new Error(`unexpected apiRequest call: ${path} ${opts?.method ?? "GET"}`);
    });

    renderWithProviders(<SchoolProfilePage />);

    const checkbox = await screen.findByLabelText("This school has boarding students");
    expect(checkbox).toBeChecked();
    await user.click(checkbox);

    expect(
      await screen.findByText("Cannot turn off boarding while 3 students are still marked boarding. Change their residency to day first."),
    ).toBeInTheDocument();
  });

  it("TEACHER sees the profile read-only with no save controls", async () => {
    mockedApiRequest.mockImplementation(async (path: string) => {
      if (path.includes("/auth/me")) return currentUser("TEACHER");
      throw new Error(`unexpected apiRequest call: ${path}`);
    });

    renderWithProviders(<SchoolProfilePage />);

    const nameInput = await screen.findByLabelText("School name");
    expect(nameInput).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Save changes" })).not.toBeInTheDocument();
  });
});
