import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { FeesStudentListItem, Paginated } from "@scholametric/shared";
import { apiRequest } from "../../lib/api-client";

export interface FeesStudentsListParams {
  page: number;
  pageSize: number;
  search: string;
}

// v0.10 step 1 (SPEC_V0.10.md §5) — GET /fees/students, the Bursar's own
// narrower lookup. Never calls /students (CLAUDE.md §4 of this spec: the
// Bursar must not open it).
export function useFeesStudents(params: FeesStudentsListParams) {
  return useQuery({
    queryKey: ["fees", "students", params],
    queryFn: () =>
      apiRequest<Paginated<FeesStudentListItem>>("/api/v1/fees/students", {
        query: {
          page: params.page,
          pageSize: params.pageSize,
          search: params.search || undefined,
        },
      }),
    placeholderData: keepPreviousData,
  });
}
