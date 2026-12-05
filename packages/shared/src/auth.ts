import { z } from "zod";

// v0.6 step 2: one field, staff email OR STUDENT/PARENT portal username —
// no format validation beyond non-empty (see login.dto.ts on the API side
// for why: the two identifier shapes are structurally disjoint, so an
// unrecognized shape just won't resolve to any account).
export const loginSchema = z.object({
  schoolSlug: z.string().min(1, "Please select your school"),
  identifier: z.string().min(1, "Email or username is required"),
  password: z.string().min(1, "Password is required"),
});
export type LoginInput = z.infer<typeof loginSchema>;

// PROPRIETOR added in v0.2 (backend Prisma enum, step 1) — was missing here
// until v0.2 step 5 added the first frontend code that needs to compare
// against it (see docs/DECISIONS.md). BURSAR added in v0.10 step 1
// (CLAUDE.md §5's 2026-12-05 amendment, docs/DECISIONS.md) — this enum is
// no longer "complete."
export type UserRole = "SUPER_ADMIN" | "PROPRIETOR" | "SCHOOL_ADMIN" | "TEACHER" | "BURSAR" | "PARENT" | "STUDENT";
export type SchoolType = "NURSERY_PRIMARY" | "SECONDARY" | "COMBINED";
export type SchoolStatus = "ACTIVE" | "SUSPENDED";

export interface AuthUserSummary {
  id: string;
  // v0.6: null for STUDENT/PARENT portal accounts (they log in by
  // username, packages/shared's loginSchema `identifier` field above).
  email: string | null;
  firstName: string;
  lastName: string;
  role: UserRole;
  schoolId: string;
  school: { id: string; name: string; slug: string };
  mustChangePassword: boolean;
}

// v0.8.5 step 1 (SPEC_V0.8.5.md §2) — refreshToken dropped from both: it
// now travels only as an httpOnly cookie, invisible to JS, never in a
// response body. Updated here (not left stale) so the frontend's types
// stay honest about the actual wire shape rather than claiming a field
// that no longer exists — the alternative (a web-side type mismatch
// quietly swallowed) is worse than the mechanical fixture cleanup this
// forces across the test suite.
export interface LoginResponse {
  accessToken: string;
  user: AuthUserSummary;
}

export interface RefreshResponse {
  accessToken: string;
}

export interface CurrentUserSchool {
  id: string;
  name: string;
  slug: string;
  type: SchoolType;
  status: SchoolStatus;
  address: string | null;
  phone: string | null;
  email: string | null;
  // v0.10 step 1 (SPEC_V0.10.md §4) — when false (or absent, e.g. an
  // older test fixture that predates this field), boarding is hidden
  // everywhere in the app (no residency column/control, no BOARDING
  // schedule). Optional rather than required so this one new field
  // doesn't force every existing test's school fixture to be touched —
  // every real API response always includes it.
  hasBoarding?: boolean;
}

export interface CurrentUser {
  id: string;
  // v0.6: null for STUDENT/PARENT portal accounts — see AuthUserSummary.
  email: string | null;
  firstName: string;
  lastName: string;
  role: UserRole;
  status: string;
  lastLoginAt: string | null;
  school: CurrentUserSchool;
  mustChangePassword: boolean;
}

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, "Current password is required"),
  newPassword: z.string().min(8, "Password must be at least 8 characters"),
});
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
