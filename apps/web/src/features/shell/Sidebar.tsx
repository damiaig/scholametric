import { NavLink } from "react-router-dom";
import {
  LayoutDashboard,
  Users,
  UserCog,
  Layers,
  BookOpen,
  IdCard,
  Settings,
  GraduationCap,
  CircleHelp,
  CalendarClock,
  ClipboardList,
  NotebookText,
  Wallet,
} from "lucide-react";
import { cn } from "../../lib/utils";
import { isBursar, isSchoolAdmin } from "../../lib/roles";
import { useCurrentUser } from "./use-current-user";
import { UserMenu } from "./UserMenu";

// v0.2 (SPEC_V0.2.md §4): Dashboard / Students / Teachers / Classes /
// Personnel / Settings. Teachers and Classes are visible to everyone
// (TEACHER gets read-only views server-side); Personnel and Settings are
// PROPRIETOR/SCHOOL_ADMIN only — absent from nav for TEACHER, not disabled,
// same convention as every other role-gated nav item in this app.
// Help (SPEC_V0.5.1.md §2.7, v0.5.1 step 6) is visible to everyone too —
// HelpPage itself branches its content by role, same pattern as /dashboard.
const BASE_NAV_ITEMS = [
  { to: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  { to: "/students", label: "Students", icon: Users },
  { to: "/teachers", label: "Teachers", icon: UserCog },
  { to: "/classes", label: "Classes", icon: Layers },
  { to: "/help", label: "Help", icon: CircleHelp },
];

// v0.7.2 — Grades gets a dedicated sidebar home for every role (reverses
// v0.7.1's "no sidebar item" decision, see docs/DECISIONS.md). TEACHER and
// SCHOOL_ADMIN/PROPRIETOR both land on GradesLandingPage (which forks its
// own content by role); STUDENT/PARENT go straight to the existing
// /me/grades (no new page for them). v0.7.2 step 2 (SPEC_V0.7.2.md §3)
// reverses this file's own earlier "admin excluded" call — that call
// assumed the class page would keep doing the job of reaching grades; it
// no longer can (Item 3 strips all grading UI from the class page), so
// admin now needs this same sidebar entry too.
const GRADES_ITEM = { to: "/grades", label: "Grades", icon: BookOpen };
const PORTAL_GRADES_ITEM = {
  to: "/me/grades",
  label: "Grades",
  icon: BookOpen,
};
// v0.8 step 3 (SPEC_V0.8.md §7 item 3) — this is the point where the
// reasoning that kept Step 2's builder off the sidebar (an infrequent
// admin setup action, Dashboard card only) flips: TEACHER/STUDENT/PARENT
// now have real, everyday-relevant timetable content for the first time,
// same category as Grades above — so they get the same permanent sidebar
// treatment.
const TEACHER_TIMETABLE_ITEM = {
  to: "/timetable/mine",
  label: "Timetable",
  icon: CalendarClock,
};
// v0.8.2 step 5 (SPEC_V0.8.2.md §6 item 5) — TEACHER-only this step (ruled
// at plan time, mirroring how grades authoring is teacher-facing); no
// SCHOOL_ADMIN/PROPRIETOR entry yet. Unguarded route underneath (see
// App.tsx) — a proprietor who also holds a teaching assignment can still
// reach /homework by URL, same as /timetable/mine already works for
// anyone regardless of sidebar visibility.
const HOMEWORK_ITEM = { to: "/homework", label: "Homework", icon: ClipboardList };
// v0.8.4 step 4 (SPEC_V0.8.4.md §6 step 4) — TEACHER-only this step, same
// staging as HOMEWORK_ITEM above (no SCHOOL_ADMIN/PROPRIETOR entry, no
// portal entry yet — those are Step 5). NotebookText distinguishes it
// from Homework's ClipboardList and reads as a cahier de textes.
const LESSON_ITEM = { to: "/lessons", label: "Lessons", icon: NotebookText };
const PORTAL_TIMETABLE_ITEM = {
  to: "/me/timetable",
  label: "Timetable",
  icon: CalendarClock,
};
// v0.8.2 step 6 (SPEC_V0.8.2.md §6 item 6) — visible to both STUDENT and
// PARENT (same branch PORTAL_GRADES_ITEM/PORTAL_TIMETABLE_ITEM already
// live in); reuses HOMEWORK_ITEM's own icon, same as PORTAL_GRADES_ITEM
// reuses GRADES_ITEM's.
const PORTAL_HOMEWORK_ITEM = { to: "/me/homework", label: "Homework", icon: ClipboardList };
// v0.8.4 step 5 (SPEC_V0.8.4.md §6 step 5) — visible to both STUDENT and
// PARENT, same branch as PORTAL_HOMEWORK_ITEM above; reuses LESSON_ITEM's
// own NotebookText icon (Step 4), same as PORTAL_HOMEWORK_ITEM reuses
// HOMEWORK_ITEM's.
const PORTAL_LESSON_ITEM = { to: "/me/lessons", label: "Lessons", icon: NotebookText };
// v0.8.1 step 2 (SPEC_V0.8.1.md §2.7) — admin/proprietor's calendar
// management now gets its own sidebar entry too, reversing Step 3's own
// "Dashboard card only" call for this role: the three separate cards
// (build/absences/settings) are gone, consolidated into one hub page
// (TimetableHubPage) this item points at. TEACHER/STUDENT/PARENT's own
// Timetable items above are unaffected — this is a distinct, admin-only
// entry to a different destination.
const ADMIN_TIMETABLE_ITEM = {
  to: "/timetable",
  label: "Timetable",
  icon: CalendarClock,
};
const PERSONNEL_ITEM = { to: "/personnel", label: "Personnel", icon: IdCard };
const SETTINGS_ITEM = {
  to: "/settings/school",
  label: "Settings",
  icon: Settings,
};
// v0.10 step 1 (SPEC_V0.10.md §2/§5) — BURSAR and SCHOOL_ADMIN/PROPRIETOR
// only (Teachers never see fee data, confirmed in the spec); absent for
// everyone else, same "hidden not disabled" convention as every other
// role-gated item in this file.
const FEES_ITEM = { to: "/fees/students", label: "Fees", icon: Wallet };

interface SidebarProps {
  onNavigate?: () => void;
}

export function Sidebar({ onNavigate }: SidebarProps) {
  const { data: user, isLoading, isError } = useCurrentUser();
  // v0.6 step 2: STUDENT/PARENT portal accounts only have their own
  // dashboard (StudentDashboard.tsx/ParentDashboard.tsx, via
  // DashboardPage.tsx) and no access to
  // Students/Teachers/Classes at all — those routes hit staff/admin-only
  // endpoints, so leaving them visible would be a dead-end 403 click, not
  // a placeholder. Help stays visible; its content mismatch for these
  // roles is deferred to v0.6 step 6 (per-role guide additions).
  const isPortalAccount = user?.role === "STUDENT" || user?.role === "PARENT";
  // TEACHER (SPEC_V0.3.md §4 item 2): same /dashboard route, different
  // label — that route renders "My Classes" instead of the admin dashboard
  // for this role (DashboardPage.tsx).
  const baseItems = isPortalAccount
    ? [
        ...BASE_NAV_ITEMS.filter((item) => item.to === "/dashboard"),
        PORTAL_GRADES_ITEM,
        PORTAL_TIMETABLE_ITEM,
        PORTAL_HOMEWORK_ITEM,
        PORTAL_LESSON_ITEM,
        ...BASE_NAV_ITEMS.filter((item) => item.to === "/help"),
      ]
    : user?.role === "TEACHER"
      ? [
          ...BASE_NAV_ITEMS.filter((item) => item.to === "/dashboard").map(
            (item) => ({ ...item, label: "My Classes" }),
          ),
          GRADES_ITEM,
          TEACHER_TIMETABLE_ITEM,
          HOMEWORK_ITEM,
          LESSON_ITEM,
          ...BASE_NAV_ITEMS.filter((item) => item.to !== "/dashboard"),
        ]
      : isSchoolAdmin(user?.role)
        ? [
            ...BASE_NAV_ITEMS.filter((item) => item.to === "/dashboard"),
            GRADES_ITEM,
            ADMIN_TIMETABLE_ITEM,
            FEES_ITEM,
            ...BASE_NAV_ITEMS.filter((item) => item.to !== "/dashboard"),
          ]
        : isBursar(user?.role)
          // v0.10 step 1 — no Dashboard (Bursar has none, lands on
          // /fees/students directly), no Students/Teachers/Classes (those
          // routes 403 for this role; the comment above on isPortalAccount
          // explains why a dead-end entry is worse than no entry).
          ? [FEES_ITEM, ...BASE_NAV_ITEMS.filter((item) => item.to === "/help")]
          : BASE_NAV_ITEMS;
  const navItems = isSchoolAdmin(user?.role)
    ? [...baseItems, PERSONNEL_ITEM, SETTINGS_ITEM]
    : baseItems;

  return (
    <div className="flex h-full flex-col gap-6 p-4">
      <div className="flex items-center gap-2 px-2">
        <GraduationCap
          className="h-6 w-6 shrink-0 text-primary"
          aria-hidden="true"
        />
        {isLoading ? (
          <span
            className="h-4 w-28 animate-pulse rounded bg-muted/20"
            aria-label="Loading school name"
          />
        ) : isError ? (
          <span className="text-sm text-muted">Unknown school</span>
        ) : (
          <span className="truncate text-sm font-semibold text-text">
            {user?.school.name}
          </span>
        )}
      </div>

      <nav className="flex flex-1 flex-col gap-1">
        {navItems.map(({ to, label, icon: Icon }) => (
          <NavLink
            key={to}
            to={to}
            onClick={onNavigate}
            className={({ isActive }) =>
              cn(
                "flex items-center gap-2 rounded-md px-3 py-2 text-sm font-medium",
                isActive
                  ? "bg-primary/10 text-primary"
                  : "text-text hover:bg-background",
              )
            }
          >
            <Icon className="h-4 w-4" aria-hidden="true" />
            {label}
          </NavLink>
        ))}
      </nav>

      <UserMenu user={user} isLoading={isLoading} />
    </div>
  );
}
