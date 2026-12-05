import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { CurrentUserSchool, SetHasBoardingInput, UpdateSchoolInput } from "@scholametric/shared";
import { apiRequest } from "../../lib/api-client";

export function useUpdateSchool(schoolId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateSchoolInput) =>
      apiRequest<CurrentUserSchool>(`/api/v1/schools/${schoolId}`, { method: "PATCH", body: input }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["auth", "me"] }),
  });
}

// v0.10 step 1 (SPEC_V0.10.md §4) — its own endpoint/mutation, not folded
// into useUpdateSchool above: SCHOOL_ADMIN/PROPRIETOR only, never
// SUPER_ADMIN, and can 409 on a rule unique to this one field (a BOARDING
// student still on roll).
export function useSetSchoolHasBoarding(schoolId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: SetHasBoardingInput) =>
      apiRequest<CurrentUserSchool>(`/api/v1/schools/${schoolId}/has-boarding`, { method: "PATCH", body: input }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["auth", "me"] }),
  });
}
