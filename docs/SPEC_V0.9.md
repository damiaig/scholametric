# SPEC v0.9 — Hardening pass (no new feature)

**Theme:** make the test suite deterministic, make "today" mean school-local today, and clear recorded debt.
**Rule:** zero new product surface. Any behavior change must be a bug fix named in this spec.
**Inputs read:** docs/BACKLOG.md (2 open items), docs/DECISIONS.md (flake entries 2026-08-31, 2026-09-01, v0.8.2 full-run entries, the 2026-07-13 → 2026-11-11 auth reversal, calendar `Date.UTC` entry), `apps/api/test/{global-setup,test-db,setup-env,jest-e2e}`, the lesson/homework date helpers, `students.controller/service`.

## 1. Scope triage

| # | Item | Verdict | Why |
|---|------|---------|-----|
| A | Test-DB reset + e2e flake class | **DONE** (2a `cfbd969`; flake class closed on CI evidence, residual local hang → v0.9.1) | Trust in the suite is the point of this version. |
| B | School-local "today" (WAT) | **DONE** (`de9b140` backend + shared, `8e26f1a` frontend + CI timezone steps) | Real user-facing bug, nightly window, grows with every date rule added. |
| C | `/auth/me` double-fetch (`staleTime`) | **DONE** (`85b1f38`, incl. session-boundary cache clearing) | One-line fix, root cause already documented (DECISIONS, v0.8.5 Step 3). |
| D | Repo hygiene (stray `*.diff`) | **DONE** (`85b1f38`, 13 files removed) | Trivial; stops recurring. |
| E1 | `students.service.findOne` has no teacher scoping | **DONE** (`39e9433`; rule approved via Q3) | Within-school PII exposure; small fix. Only product-visible change besides B. |
| E2 | `maxScore` form round-trip | **CLOSED, verified obsolete** (`85b1f38`) | Was about assessment *components*, which v0.7 deleted. Remaining `maxScore` in the code is the grade-boundary band cap (`schema.prisma:817`), a different field. Step 5 greps to confirm, then closes the line. |
| E3 | "zero requires_approval components can't leave DRAFT" | **CLOSED, verified obsolete** (`85b1f38`) | Same reason (components gone). |
| E4 | `grade-boundaries.e2e` tenant-mutation hygiene | **DONE** (in `cfbd969`) | Same class as the stale-state problem. |
| E5 | SPEC §2.3 post-publish editability; teacher report-card historical-term picker | **DEFER** | Product decisions, not hardening. Stay in DECISIONS. |
| F | Advisory-lock waits hold pool connections (cross-tenant starvation) | **DONE** (`b0f2b3f`, `315ca3f`, `2ff6923`; row-lock gap `4e2c413`) | Found by the flake diagnostics; potential production defect. See §2b. |

## 2. Item A — Deterministic tests

### A.1 Reset the test DB every run
`global-setup.ts` today creates `scholametric_test` only if missing, then `migrate deploy` + `db seed`. It never clears rows. Change to: **drop and recreate** (`DROP DATABASE IF EXISTS scholametric_test WITH (FORCE)` on the maintenance connection, then `CREATE DATABASE`), then migrate + seed.

- Drop/recreate over truncate: also heals schema drift, no table-ordering/FK concerns, and `WITH (FORCE)` kills connections left by a stale jest process (the cause of the ~4-hour hang in the 2026-09-01 entry).
- Cost: a few seconds locally. CI is unchanged in effect (already a fresh DB).
- Guard: the existing safety property (suite can never touch the dev DB) is preserved. The drop target is the literal name `scholametric_test`, derived through the same `withDatabaseName` path, and the setup refuses to run if `TEST_DATABASE_URL`'s db name is anything else.
- Regression test: a small unit test on the setup helper proving it refuses a non-`scholametric_test` target.

### A.2 The "passes alone, fails under full load" class — diagnose BEFORE fixing
I do not have a proven root cause, and the recorded evidence does not support a single answer. What DECISIONS actually records:

- classes N+1 query-count mismatch (3 vs 1), CI only, passed on re-run. Working theory: first-statement-on-fresh-connection overhead (unproven).
- portal-accounts 401 on a token issued seconds earlier, full serial run only.
- "socket hang up" in grades-publish, evaluations-engine, report-card, grades-review; "Worker exited unexpectedly" / out-of-memory runs; exams-publish.
- Suite runs `jest --runInBand`: **one process, 53 spec files, each building its own Nest app** (own Prisma pool, own Redis client) and closing it in `afterAll`.

So "connection-pool exhaustion" is one hypothesis among several. Candidate causes, to be tested not assumed:

1. Leakage between files: Redis state (throttler counters; login is limited to 10/min per IP), un-awaited work or open handles from a previous file's app.
2. One long-lived process accumulating memory/handles over 53 apps (matches the "Worker exited"/OOM entries).
3. Pool sizing / connection limits under the Prisma default pool.
4. Test-specific timing assumptions (the N+1 test is one).

**Step 1 produces evidence, no fixes:** run the full suite repeatedly (≥10 runs) with `--detectOpenHandles` and `--logHeapUsage`, log per-file pool/connection counts, and record every failure (file, test, error, run index). Output = a short findings note appended to DECISIONS, ranking causes by evidence. **Step 2 fixes only what the evidence shows.** Likely-shaped fixes (not committed to until evidence): explicit `connection_limit` on the test URL, awaited teardown + per-file Redis namespace/flush, `workerIdleMemoryLimit`/heap tuning, a warm-up request in the N+1 test before counting (this keeps the invariant "constant query count regardless of data size"; it does not loosen it).

### A.3 Test-state hygiene audit
Grep for specs that mutate seeded shared-tenant rows (Sunrise/Hillcrest) without restoring them, starting with `grade-boundaries.e2e-spec.ts` (flagged in DECISIONS). Fix by restoring in `afterAll` or using a spec-owned tenant. Order-independence is the target.

### A acceptance (REVISED 2026-11-23 after Steps 1-2c)
Original bar (15 clean local runs + 5 clean CI runs) was **not met locally**, and is replaced by the evidence below. CI base rate on `main` is 0/50 backend e2e failures (same pool size as the failing local arms), so the local hang rates are not representative. Stale-state failures are fixed and proven (2a, 5 back-to-back runs). The residual local hang (Node idle at 0% CPU, no DB connections) is moved to a v0.9.1 BACKLOG item: capture a live stack (`sample <pid>`, `ps -o state,wchan`) at the moment of a hang; suspects are process suspension/throttling and the Step 1 `psql` reporter itself. The original criteria are kept below for the record.

- 15 consecutive full local `pnpm test` runs, **zero failures, zero re-runs**, back to back with no manual DB cleanup.
- `me-student.e2e-spec.ts` passes on run 2 and run 15 (the original stale-state symptom).
- Next 5 CI runs green with no re-run.
- No assertion is loosened or deleted to get there; each test change is justified in DECISIONS.

## 2b. Item F — Lock waits starve the shared connection pool

### Finding (from Step 1 diagnostics, commit 34c4c60 and its corrections)
`grades`, `terms`, `students`, `exams`, `portal-accounts` and `personnel` wrap mutations in an interactive Prisma transaction that takes a `pg_advisory_xact_lock`. A transaction blocked on that lock keeps its pool connection for the whole wait. Prisma's transaction `timeout` is client-side only and does **not** cancel a connection blocked inside the lock call, so waiters outlive their configured timeouts. The pool is shared across all schools: one school's burst of same-key writes can occupy the pool and starve every other tenant's requests, including logins and reads. Three transactions (`portal-accounts`, `grades#updateEvaluation`, `exams#updateExam`) have no explicit options at all. Pool-size sensitivity (default 21 locally, 9 on the CI runner) is consistent with this; the sample sizes are small, so the wording stays "consistent with". Still open: the identity of the field lock holder that sat idle-in-transaction 20+ minutes (recorded, not required for the fix).

### Design (server-side defenses, since only Postgres can cancel a blocked wait)
- `SET LOCAL lock_timeout` as the first statement of every lock-holding transaction, shorter than the client timeout, so waiters fail after a bounded wait instead of holding a connection indefinitely.
- `idle_in_transaction_session_timeout` at role/database/connection level, so abandoned idle-in-transaction holders are killed server-side.
- One shared transaction-options constant (`maxWait`, `timeout`) applied to every lock-holding transaction. Starting proposal, to be tuned in the plan: `maxWait` 10s, `lock_timeout` 5s, `timeout` 20s.
- Map Postgres lock-not-available (55P03) and Prisma timeout/maxWait errors to one retryable response (409/503, clear message) in the exception filter. Visible effect: a conflicting concurrent save returns "another save is in progress, retry" instead of hanging. Called out as a bug fix.
- Document an explicit `connection_limit` for the production `DATABASE_URL`.
- Small shared helper, no refactor of the ~23 call sites beyond wrapping them. A keyed in-process queue is a later design decision, taken only after these are measured.

### Acceptance (REVISED 2026-11-23)
Shipped in 2b (commits b0f2b3f, 315ca3f, 2ff6923): helper, mapped 409/503, regression + small-pool tests. The 20-run local arm criteria below were not met for reasons outside this mechanism (see §2 revision); the fix is verified directly by the regression and concurrency tests. Added in 2c: wrap the two row-lock paths `auth#refresh` and `student-guardians#setPrimary` in the same helper, with proof that a retryable error on `/auth/refresh` does NOT log the user out (boot gate and single-flight refresh retry it).
Original criteria:
- Pool=9 arm (CI-real size): 0 failures over 20 consecutive full runs.
- Pool=3 arm: no hangs; every run completes inside the hard timeout; any failure must be one of the designed fast, mapped errors (saturation above the pool size is expected to error, not hang).
- A kept deterministic regression test: a holder transaction holds the lock; the waiter returns the mapped 409/503 in about `lock_timeout`, not after 30s.
- Unexpected 401/404 responses in the arms are captured with their response body. If the shape recurs, investigate then; otherwise record it in BACKLOG with repro details.

## 3. Item B — School-local "today"

### Problem (confirmed in code)
`lesson.service.isDateInTheFuture` and `homework.service.isDueDatePast` (also used at the past-due-hidden filter, `homework.service.ts:484`) compute "today" from UTC. Schools are WAT (UTC+1, no DST). For the first hour after local midnight, UTC "today" is a day behind, so a teacher logging today's lesson at 00:30 WAT is rejected as "future", and homework due-date rules misjudge the same window. The frontend is inconsistent in the other direction: flatpickr's `"today"` token (AgendaView, lesson form `maxDate`, homework `minDate`) uses the **browser's** local zone. A second, related error: `isPeriodTimePast` (shared) treats period `HH:mm` as UTC, so a period that ended at 14:00 WAT is treated as ending at 15:00 WAT, i.e. the "Replace" button stays for an extra hour **every day**, not just near midnight.

### Design
- **One constant, no per-school field:** `SCHOOL_TIME_ZONE = "Africa/Lagos"` in `packages/shared`. Product is Nigeria-only (single zone, no DST). The DECISIONS entry that says "no per-school timezone field; none added" stays true. The helper takes the zone as a defaulted parameter, so a future per-school column is a swap, not a rewrite.
- **One helper pair in `packages/shared`** (new `school-time.ts`), no new dependency (built on `Intl.DateTimeFormat` with an explicit `timeZone`):
  - `schoolToday(now = new Date()): "YYYY-MM-DD"`
  - `schoolNowParts(now)`, for the period-time comparison.
- **Backend** replaces every ad-hoc "today": lesson future-check, homework due-date-past + the past-due-hidden filter, any `CalendarService` "today" default, and `isPeriodTimePast`. Step 1 of B starts with a **grep-enumerated list of every site** in the plan, so nothing is missed by assumption.
- **Frontend** passes `schoolToday()` into `StyledDatePicker` min/max bounds instead of the `"today"` token; the relative labels (Today/Tomorrow/Yesterday) use the same helper. This is what makes the UI agree with the server, including for you in Paris.
- Semantics preserved exactly: only *which instant counts as today* changes. Lesson: `lessonDate > schoolToday` is rejected. Homework: unchanged comparison, new "today".

### Tests
- Injectable `now` at the boundary: 23:30Z (= 00:30 WAT next day) and 22:59Z / 23:00Z, for lessons, homework, past-due filter, and `isPeriodTimePast`.
- Run the date-rule specs under `TZ=UTC`, `TZ=Europe/Paris`, `TZ=Pacific/Kiritimati`: **identical results**. This is the proof the code no longer depends on process timezone.
- Replace the v0.8.4 *test-level* UTC workaround with `schoolToday()`, so tests stop pinning the old convention.
- A CI step (or a jest project) that runs this subset under a non-UTC `TZ`, so the bug class cannot return unseen (CI is UTC and never caught it).
- DECISIONS entry supersedes the "UTC convention" statements in the v0.8.2/v0.8.4 entries; BACKLOG item removed.

## 4. Item C — `/auth/me` double-fetch
`ProtectedLayout`'s children mount their own `useCurrentUser()` observer after the first fetch, and default `staleTime: 0` triggers one background refetch. Add `staleTime` (proposed 5 min) to `useCurrentUser`. Before building, confirm every path that changes user data (change-password, logout, any profile edit) invalidates or clears the query so the cache cannot serve stale identity. Tighten the AuthBootGate test from "nothing unexpected fired" to **exactly one `/auth/me` on first authenticated render**.

## 5. Item D — Repo hygiene
- `git rm` the 12 tracked scratch files at repo root: `gap2.diff`, `pretag-fix.diff`, `v05-step{1..6}.diff`, `v051-step{1,2,3,4}.diff` (one has a trailing-comma filename: `v051-step3.diff,`), `v051-step56.diff`. (`step4.diff` isn't in the repo, so it's local only.)
- `.gitignore`: root-anchored `/*.diff` and `/*.diff,`, `/*.patch`; add a CLAUDE.md line that review diffs go to a gitignored `.review/` directory. Root-anchored so legitimate patches elsewhere aren't hidden.
- History is not rewritten; a plain removal commit is enough.

## 6. Item E1 — Teacher scoping on student profiles (decision Q3)
`GET /students/:id` (and the `GET /students` list) let **any teacher in the school** open **any student's** profile (cross-tenant is already a 404; this is within-school). The results/report-card tabs already 403 gracefully, so the exposure is the profile itself (guardians, contact details). Proposed rule, reusing the existing `resolveTeacherAccess` read rule rather than inventing one: a teacher may read a student only if the student's current class arm is one they teach; admin/proprietor unchanged; 403 otherwise. The student list for teachers is filtered the same way. Proof: e2e for in-class vs out-of-class teacher, plus a frontend test that the teacher UI doesn't link to out-of-scope students.

## 7. Build steps (one theme, plan → approve → build → PROVE → commit → push → diff review)

1. **A diagnostics**: DONE (`34c4c60` + corrections). Findings-only.
2. **2a test infrastructure**: DONE (`cfbd969`).
3. **2b lock/pool fix (Item F)**: DONE (`b0f2b3f`, `315ca3f`, `2ff6923`; results `11141a5`).
4. **2c** diagnostics (`631d204`), row-lock gap + refresh-failure logout bug (`4e2c413`), school-local today backend + shared helper (`de9b140`), review fixes (`a3b4a79`, `7dc22fc`), `--runInBand` warning (`782d861`): DONE.
5. **B frontend** + the two non-UTC CI steps (Kiritimati UTC+14, Pago Pago UTC-11): DONE (`8e26f1a`). Scope grew once, approved: `formatDate()`/`formatDateTime()` had the same bug class and were fixed centrally.
6. **C, D, E1, E2/E3 closure**: DONE (`85b1f38`, `39e9433`).
7. **Fresh-stack acceptance walk** (`WALK_V0.9.md`: a live 00:30-WAT scenario, held-lock 409 UX with auto-retry, reload while the server is busy, teacher scoping, one `/auth/me`) + tag **v0.9.0**: DONE 2026-12-01 (all 12 sign-off rows PASS; see `WALK_V0.9.md`). Tag **v0.9.0** after the docs commit.

Order rationale: A first, because every later step's PROVE depends on a trustworthy suite.

## 8. Out of scope (stays out)
New features; production deploy config (cookie `SameSite=None` and the CORS origin are already tracked for deploy time); per-school timezone column; the historical-term report-card picker; post-publish editability; any redesign.

## 9. Open questions (Q1-Q4 RESOLVED: approved as recommended on 2026-11-12)
- **Q1 (timezone):** OK with a single `Africa/Lagos` constant instead of a per-school column? (Recommended: yes; Nigeria-only, one zone, no DST.)
- **Q2 (`isPeriodTimePast`):** include the one-hour-late "Replace" fix in this version? It's the same root cause and uses the same helper, but it is a small visible change: the button disappears 1 hour earlier than today. (Recommended: yes.)
- **Q3 (teacher → student profile):** is "a teacher sees only students in classes they teach" the right rule? Or do teachers need to look up any student in the school (e.g. by admission number)? If so, we keep list/search open and scope only the detail view.
- **Q4 (flake bar):** is "15 clean local runs + 5 clean CI runs" the right bar, or do you want a harder one?

## 10. Closeout (as of 2026-12-01, walk passed)

**User-visible behaviour changes in v0.9** (for the release note and the walk):
- Dates and "today" are school-local (Africa/Lagos) everywhere: lesson and homework date rules, date pickers, relative due-date labels, and displayed dates and timestamps.
- The timetable "Replace" button disappears at the real end of the period (WAT), one hour earlier than before.
- A save that collides with another save on the same record now returns a clear, retryable 409 ("another save in progress"), or a 503 "server busy" when the pool is saturated, instead of hanging. The grade-grid save queue retries automatically.
- A failed silent refresh no longer logs the user out unless the server definitively rejects the session (401). A busy server on page reload shows "Server busy" with a Retry button, never the login page.
- A teacher can open and list only students whose current class they teach. With no current session, a teacher's student list is empty by design.

**Carried to v0.9.1 (BACKLOG):**
- Local-only e2e hangs (Node idle at 0% CPU, no DB connections). Evidence so far: at least one was macOS suspension. Suspects still open: process throttling and the Step 1 `psql` reporter. Plan: capture a live stack at the moment of a hang.
- The unexplained "401/404 on a request that should succeed" shape: zero correlation with pool errors, reproduced on a clean DB, cause unknown. Capture response bodies if it recurs.
- The identity of the field lock holder that sat idle-in-transaction for 20+ minutes (recorded, not required for the fix).
- **DONE** (2026-12-01, `use-score-entry-save-queue.ts` + tests). ~~Score grid stays locked after an Unpublish until the page is reloaded (found in the walk; pre-existing from v0.7.4).~~ Fixed via a `prevLocked`-ref transition-tracking effect, declared immediately after `HYDRATE`, that re-syncs each cell's lock state the moment the server's `evaluationStatus`/row `status` actually changes — no reload needed, in either direction (Publish and Unpublish). Shares one `isRowLocked` helper with `HYDRATE`; still **PUBLISHED-only**. The backend's exam-track write lock additionally blocks `PENDING_APPROVAL` (`exams.service.ts`) — this sync does not proactively reflect that status, same gap `HYDRATE` already had; a teacher can still type into a `PENDING_APPROVAL` exam cell, and only discovers the block reactively via the existing `lockedStudentIds` 409 on save. Left alone deliberately (web-only, no API change, mirror `HYDRATE`'s existing computation) — new BACKLOG candidate if this needs proactive locking too.
- **Save-queue re-flush loop after unmount: DONE** (`e09d352`). Root cause: `stateRef` is kept in sync only by a post-render effect, so it freezes at its last value once the component unmounts, and `attemptFlush`'s "stranded during flight" re-check read that frozen `"pending"` cell forever and called itself again, forever — a cell still pending when a teacher clicked away mid-type looped real network saves indefinitely. Fixed with a `disposedRef` guarding the re-entrant call sites. Trade-off: a save that fails at the moment of unmount is no longer retried — that edit is dropped, where before it (wrongly) retried forever.
- `HomeworkFormDialog`: React duplicate-key warning in the attachments list (line 153: `homework.attachments` and `sessionAttachments` can overlap). De-dupe by id. Cosmetic.

**Acceptance evidence:** the fresh-stack walk passed on 2026-12-01 (12 of 12 sign-off rows). CI base rate on `main` before this version was 0/50 backend e2e failures; CI is green on every v0.9 commit through `39e9433`, including both timezone reruns. The original "15 clean local runs" bar was replaced as described in §2.
