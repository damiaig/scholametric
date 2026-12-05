import type { Student } from "@scholametric/shared";
import { Select } from "../../components/ui/select";
import { Spinner } from "../../components/ui/spinner";
import { getErrorMessage } from "../../lib/api-client";
import { useSetStudentResidency } from "./use-set-student-residency";

interface StudentResidencyFieldProps {
  student: Student;
  canManage: boolean;
}

// v0.10 step 1 (SPEC_V0.10.md §4) — rendered only when the school's
// hasBoarding flag is on (checked by the caller, StudentDetailPage); when
// it's off, boarding is structurally absent from the app, so this field
// doesn't even mount. Read-only for a non-managing viewer (TEACHER), same
// "hidden not disabled" pattern as the rest of this page's edit actions.
export function StudentResidencyField({ student, canManage }: StudentResidencyFieldProps) {
  const setResidency = useSetStudentResidency(student.id);

  if (!canManage) {
    return (
      <div className="flex flex-col gap-0.5 py-2">
        <dt className="text-xs font-medium uppercase tracking-wide text-muted">Residency</dt>
        <dd className="text-sm text-text">{student.residency === "BOARDING" ? "Boarding" : "Day"}</dd>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1 py-2">
      <label htmlFor="student-residency" className="text-xs font-medium uppercase tracking-wide text-muted">
        Residency
      </label>
      <div className="flex items-center gap-2">
        <Select
          id="student-residency"
          className="max-w-40"
          value={student.residency}
          disabled={setResidency.isPending}
          onChange={(event) => setResidency.mutate(event.target.value as Student["residency"])}
        >
          <option value="DAY">Day</option>
          <option value="BOARDING">Boarding</option>
        </Select>
        {setResidency.isPending && <Spinner className="h-3.5 w-3.5" />}
      </div>
      {setResidency.isError && (
        <p role="alert" className="text-sm text-danger">
          {getErrorMessage(setResidency.error)}
        </p>
      )}
    </div>
  );
}
