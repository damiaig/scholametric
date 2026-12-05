import { Navigate, Outlet } from "react-router-dom";
import { Spinner } from "../components/ui/spinner";
import { useCurrentUser } from "../features/shell/use-current-user";
import { isBursar, isSchoolAdmin } from "../lib/roles";

// v0.10 step 1 (SPEC_V0.10.md §2/§5) — route guard for /fees/students.
// BURSAR and PROPRIETOR/SCHOOL_ADMIN all reach it (the role matrix makes
// every GET /fees/* route readable by all three); no TEACHER/PARENT/
// STUDENT path. Loading-aware, not just "falsy -> redirect" — same
// reasoning as RequireSchoolAdmin.tsx/RequireGradesAccess.tsx (redirecting
// while the role is still unknown would bounce a legitimate Bursar before
// /auth/me resolves).
export function RequireBursarAccess() {
  const currentUser = useCurrentUser();

  if (currentUser.isLoading) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted">
        <Spinner /> Loading…
      </div>
    );
  }

  if (!isBursar(currentUser.data?.role) && !isSchoolAdmin(currentUser.data?.role)) {
    return <Navigate to="/dashboard" replace />;
  }

  return <Outlet />;
}
