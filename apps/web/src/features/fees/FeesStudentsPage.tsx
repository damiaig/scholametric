import { useState } from "react";
import type { FeesStudentListItem } from "@scholametric/shared";
import { PageHeader } from "../../components/PageHeader";
import { DataTable, type DataTableColumn } from "../../components/DataTable";
import { Avatar } from "../../components/Avatar";
import { Input } from "../../components/ui/input";
import { useDebouncedValue } from "../../lib/use-debounced-value";
import { getErrorMessage } from "../../lib/api-client";
import { useCurrentUser } from "../shell/use-current-user";
import { useFeesStudents } from "./use-fees-students";

const PAGE_SIZE = 20;

// v0.10 step 1 (SPEC_V0.10.md §2/§5) — the Bursar's own student lookup
// (name, admission number, class, residency). Deliberately not the
// /students page: a Bursar never reaches that route at all. The residency
// column is hidden entirely when the school has no boarding students
// (SPEC_V0.10.md §4 — boarding is structurally absent from the app then).
export function FeesStudentsPage() {
  const currentUser = useCurrentUser();
  const hasBoarding = currentUser.data?.school.hasBoarding ?? false;

  const [searchInput, setSearchInput] = useState("");
  const search = useDebouncedValue(searchInput, 300);
  const [page, setPage] = useState(1);

  const studentsQuery = useFeesStudents({ page, pageSize: PAGE_SIZE, search });

  const columns: DataTableColumn<FeesStudentListItem>[] = [
    {
      key: "name",
      header: "Name",
      cell: (row) => (
        <div className="flex items-center gap-3">
          <Avatar firstName={row.firstName} lastName={row.lastName} />
          <span className="font-medium">
            {row.firstName} {row.lastName}
          </span>
        </div>
      ),
    },
    { key: "admissionNumber", header: "Admission No.", className: "font-mono", cell: (row) => row.admissionNumber },
    { key: "class", header: "Class", cell: (row) => row.classArmLabel ?? "—" },
    ...(hasBoarding
      ? [
          {
            key: "residency",
            header: "Residency",
            cell: (row) => (row.residency === "BOARDING" ? "Boarding" : "Day"),
          } satisfies DataTableColumn<FeesStudentListItem>,
        ]
      : []),
  ];

  return (
    <div>
      <PageHeader
        title="Fees"
        description={studentsQuery.data ? `${studentsQuery.data.total} students` : undefined}
      />

      <div className="mb-4">
        <Input
          placeholder="Search by name or admission number…"
          value={searchInput}
          onChange={(event) => {
            setSearchInput(event.target.value);
            setPage(1);
          }}
          className="sm:max-w-xs"
          aria-label="Search students"
        />
      </div>

      <DataTable
        columns={columns}
        rows={studentsQuery.data?.items ?? []}
        rowKey={(row) => row.id}
        isLoading={studentsQuery.isLoading}
        isError={studentsQuery.isError}
        errorMessage={getErrorMessage(studentsQuery.error, "Couldn't load students.")}
        onRetry={() => studentsQuery.refetch()}
        emptyMessage="No students found. Try adjusting your search."
        page={page}
        pageSize={PAGE_SIZE}
        total={studentsQuery.data?.total ?? 0}
        onPageChange={setPage}
        renderMobileCard={(row) => (
          <div className="flex items-center gap-3">
            <Avatar firstName={row.firstName} lastName={row.lastName} />
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium text-text">
                {row.firstName} {row.lastName}
              </p>
              <p className="font-mono text-xs text-muted">{row.admissionNumber}</p>
              <p className="text-xs text-muted">
                {row.classArmLabel ?? "—"}
                {hasBoarding ? ` · ${row.residency === "BOARDING" ? "Boarding" : "Day"}` : ""}
              </p>
            </div>
          </div>
        )}
      />
    </div>
  );
}
