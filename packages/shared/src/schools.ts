import { z } from "zod";

export interface SchoolSearchResult {
  id: string;
  name: string;
  slug: string;
}

// PATCH /schools/:id, PROPRIETOR/SCHOOL_ADMIN path (v0.2 §2 RBAC split) —
// name/address/phone/email only; slug/type/status are SUPER_ADMIN-only
// fields not accepted on this path at all (400 if sent). hasBoarding is a
// SEPARATE endpoint (PATCH /schools/:id/has-boarding, v0.10 step 1,
// SPEC_V0.10.md §4) — deliberately not SUPER_ADMIN-reachable at all (only
// SCHOOL_ADMIN/PROPRIETOR), unlike every field here, so it doesn't belong
// in this same DTO/schema.
export const updateSchoolSchema = z.object({
  name: z.string().min(1, "School name is required"),
  address: z.string().optional().or(z.literal("")),
  phone: z.string().optional().or(z.literal("")),
  email: z.string().email("Enter a valid email address").optional().or(z.literal("")),
});
export type UpdateSchoolInput = z.infer<typeof updateSchoolSchema>;

// PATCH /schools/:id/has-boarding — SCHOOL_ADMIN/PROPRIETOR only, their own
// school only. Turning it off while any student is still BOARDING is
// refused (409, a clear message naming the count).
export const setHasBoardingSchema = z.object({
  hasBoarding: z.boolean(),
});
export type SetHasBoardingInput = z.infer<typeof setHasBoardingSchema>;
