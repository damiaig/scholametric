import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { Student, StudentResidency } from "@scholametric/shared";
import { apiRequest } from "../../lib/api-client";

// v0.10 step 1 (SPEC_V0.10.md §4) — its own endpoint/mutation, not folded
// into useUpdateStudent: PROPRIETOR/SCHOOL_ADMIN only, and can 400 while
// the school's hasBoarding flag is off.
export function useSetStudentResidency(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (residency: StudentResidency) =>
      apiRequest<Student>(`/api/v1/students/${id}/residency`, {
        method: "PATCH",
        body: { residency },
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["students"] });
      queryClient.invalidateQueries({ queryKey: ["audit-logs", "student", id] });
    },
  });
}
