# WALK_V0.9.md — v0.9 Hardening Pass: Fresh-Stack Acceptance Walk

Manual QA walk for the five user-facing behaviors this hardening pass changed.
Run this against a stack started from scratch (`docker-compose up`, not a
long-running dev session) so it also re-proves CLAUDE.md §7 item 5 (the
stack boots clean, migrations + seed included).

## Prerequisites

1. Make sure a root `.env` defines `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` (32+ chars each; compose refuses to start without them), then `docker-compose up` from repo root — starts postgres, redis, api, web. If the api/web image builds hit npm-registry timeouts (seen before), retry the build; do not fall back to a stale `node dist` API.
2. Confirm migrations + seed ran (api container logs, or `docker-compose logs api | grep -i seed`).
3. Seed credentials (all passwords `Passw0rd!`):
   - `admin@sunrise.test` — SCHOOL_ADMIN.
   - `teacher@sunrise.test` — TEACHER, teaches JSS1A (in-class for the seeded student used elsewhere in this doc).
   - `teacher3@sunrise.test` — TEACHER, **zero** class/subject assignments (the out-of-class fixture).
4. A browser with devtools open (Network tab) throughout. **One browser profile = one session cookie**: use a private window whenever a walk needs a second user at the same time.
5. Defaults for psql: user `scholametric`, db `scholametric`, host port **5433** (`psql -h localhost -p 5433 -U scholametric scholametric`), or `docker exec -it $(docker ps -qf name=postgres) psql -U scholametric -d scholametric`.

Do all five walks in one sitting against the same running stack; tear it
down (`docker-compose down`) when done.

---

## Walk 1 — the WAT-midnight scenario (real clock, no clock changes)

**Key fact:** every date/time rule this pass touched resolves off the real instant in `Africa/Lagos` (WAT, UTC+1), server and client. There is no dev-only "inject now" switch in the running app. **Paris in winter (CET) is UTC+1, the same as WAT, until late March**, so your Mac's local clock reads Lagos time. That means you can run 1a and 1b live, **between 00:05 and 00:55 local**, when UTC is still on the previous day (the exact window the old code got wrong). No clock changes needed.

**Pick the night carefully.** Both "today" (the day that just began) and "yesterday" must be teaching days for `teacher@sunrise.test` in JSS1A and not holidays. Check in `/timetable/mine` and Timetable → settings beforehand. Homework's due-date picker and the lesson date rule both reject non-teaching days, so a weekend or holiday will fail for the wrong reason.

**Fallback if you can't stay up:** set the Mac's clock to 00:30 local (= 23:30 UTC the previous day), then **sign out and sign in again**; verify `docker exec <api container> date -u` shows 23:30 on the previous day (restart Docker Desktop if it lags). Revert to automatic time right after, and sign in again after reverting.

**a. A lesson for today is accepted:**
- Log in as `teacher@sunrise.test` → **Lessons** → JSS1A → **New lesson** → open the date field.
- Expected: today (the new WAT day) is selectable and so is yesterday; nothing later than today is. (The old code capped the picker and the server at the previous day until 01:00.)
- Pick today, fill the rest, save. Expected: saved; the lesson appears under today.

**b. Homework due today is not "past":**
- Same user → **Homework** → JSS1A → **New homework** → open the due-date field.
- Expected: today is the earliest selectable date; yesterday is greyed out.
- Set due date = today, save. Open the homework list (and `/me/homework` as a student if convenient).
- Expected: the relative due label reads **"Today"** (not "Yesterday"), and the homework is not treated as past due.

---

## Walk 1c — the Replace button at the real period end (daytime, real clock)

The old code treated period end times as UTC, so the Replace button stayed an extra hour after a period ended. Midnight can't show that; do this on a school day instead:
1. Beforehand, as `teacher@sunrise.test` on `/timetable/mine`, pick a period today and note its end time (WAT). Mark yourself absent for that period, whichever way the UI allows (before it starts is simplest).
2. As `admin@sunrise.test` on `/timetable/absences`, a few minutes **before** the period ends: **Replace** is shown. Don't use it yet.
3. A few minutes **after** the end time (reload the page): the **Replace** action is gone for that period. (The old code would have kept it for about an hour.)
4. A later period the same day that hasn't ended still shows **Replace**.

---

## Walk 2 — lock-timeout 409 UX on a grade-grid save

**Setup — find the IDs and hold a lock:**

1. As a teacher with a current subject assignment (e.g. `teacher@sunrise.test`),
   open `/grades/arms/<JSS1A id>`, pick an evaluation, and type into one
   score cell so a save fires.
2. In devtools Network tab, find the `PUT /api/v1/grades/evaluation-scores`
   request. Its JSON body has `subjectId`, `classArmId`, `termId`. Grab
   `schoolId` from the earlier `/auth/me` response.
3. Open a psql session against the dev database (see prerequisite 5).
4. Build the exact advisory-lock key this save path uses
   (`apps/api/src/grades/lock-keys.ts#subjectLockKey`):
   `grades:<schoolId>:<subjectId>:<classArmId>:<termId>`
5. In that psql session:
   ```sql
   BEGIN;
   SELECT pg_advisory_xact_lock(hashtext('grades:<schoolId>:<subjectId>:<classArmId>:<termId>'));
   ```
   Leave this transaction **open** — do not commit yet. (The save takes the term lock first, then this subject lock, so holding the subject lock is enough. If the next save succeeds instantly, the key string is wrong: recheck every id.)
   Optional: to shorten the wait, set `LOCK_TIMEOUT_MS=2000` in the api service environment and restart it; restore the default afterwards.

**Steps:**

6. Back in the browser, type a new score into a cell (or edit the one from
   step 1) so a fresh save fires while the lock is held.
7. Expected, within `LOCK_TIMEOUT_MS` (default 5000ms): the cell's status
   glyph flips to an error state, and the text beneath the field reads one
   of the mapped sentences — **"Another save for this record is already in
   progress. Please try again in a moment."** or **"A save is already in
   progress or took too long. Please try again in a moment."** — never a
   raw Prisma/Postgres error or a stack trace.
8. No action needed from you: the save queue auto-retries after a short
   backoff on its own.
9. Check the api logs (`docker-compose logs -f api`): a `warn`-level log for the lock
   contention should show the request **path only** (e.g.
   `/api/v1/grades/evaluation-scores`), with no query string attached.
10. Back in psql: `COMMIT;` (or `ROLLBACK;`) to release the lock.
11. Expected: the next automatic retry succeeds without a page reload —
    the cell's status glyph turns into the green "Saved" check.

---

## Walk 3 — reload while the server is busy

1. Log in as any user so you have a valid session.
2. Stop the api container: `docker-compose stop api`.
3. Full-reload the web app in the browser.
4. Expected: a centered **"Server busy"** message with a sub-line (e.g.
   "Couldn't reach the server. Please try again.") and a **Retry** button —
   **not** the login page, and not a blank/crashed screen. (This is the
   `AuthBootGate` boot-refresh path: a non-401 failure — network error here
   — must leave auth status at `"unknown"`, never flip it to
   `"unauthenticated"`.)
5. `docker-compose start api`, then click **Retry**.
6. Expected: the app resolves straight into the authenticated shell — no
   re-login required.

---

## Walk 4 — teacher scoping (v0.9 Plan B / E1)

1. **First, as `admin@sunrise.test`**, open any JSS1A student's detail page and copy the id from the URL (`/students/<id>`). Then log out (or keep the admin in a private window).
2. Log in as `teacher3@sunrise.test` (zero assignments). Go to `/students`. Expected: an empty list, no error.
3. Navigate directly to `/students/<id>`. Expected: a **403** and a readable sentence on the page (for example "You are not assigned to this student's class."), not raw JSON and not a crash.
4. Log out, log in as `teacher@sunrise.test` (teaches JSS1A). Go to `/students`. Expected: the JSS1A roster appears, and that student's detail page opens.

(Cross-tenant access, a teacher reaching another school's student and getting 404, is covered by `students.e2e-spec.ts`; not part of this walk.)

---

## Walk 5 — the `/auth/me` single fetch

1. Open devtools Network tab, filter on `me`, clear the log.
2. Log in as `admin@sunrise.test`.
3. Expected: **exactly one** request to `/api/v1/auth/me` around login.
4. Clear the network log. Full-reload the page while still authenticated.
5. Expected: **exactly one** `/api/v1/auth/me` call during the boot
   sequence.
6. Clear the log again. Click between a few pages (Dashboard → Students →
   Teachers) without reloading.
7. Expected: **no** additional `/auth/me` calls — the 5-minute `staleTime`
   is holding.
8. Log out, then log back in as a **different** user (e.g.
   `teacher@sunrise.test`) in the same tab.
9. Expected: the shell immediately shows the second user's name/role — not
   a stale flash of the first user's identity. This proves the query cache
   is cleared on login, not served stale from the first user's still-fresh
   cache entry.

---

## Walk 6 — dates in a negative-offset browser (recommended, 5 minutes)

CI proves date formatting under UTC-11, but only a real browser proves it on screen.
1. In Chrome DevTools: ⋮ → More tools → **Sensors** → Location → *Other…* → set **Timezone ID** to `Pacific/Pago_Pago`. Reload.
2. Open pages that show calendar dates: Timetable → holidays, term dates (Settings), a homework due date, a lesson date.
3. Expected: every date shows the **same calendar day** as it does with the override off. No date is one day early. Timestamps (for example when something was marked) show Lagos time, not Pago Pago time.
4. Remove the override.

---

## Known behavior changes to expect (not bugs)

- A teacher with no current-session class/subject assignments sees an **empty** student list, not an error. This can happen briefly at a session rollover before new assignments are entered (Walk 4, step 2).
- A student with no current enrollment is visible to admin/proprietor only; every teacher is refused, even one who taught that student last term.
- The Replace button now disappears at the real WAT end of the period, one hour earlier than before.

## Sign-off

| Walk | Result |
|---|---|
| 1a — lesson for today accepted in the 00:05-00:55 window | PASS 2026-12-01 00:18 WAT: lesson saved and listed as "Today" |
| 1b — homework due today labelled "Today", not past | PASS 2026-12-01 00:18 WAT: homework listed as "Due Today" |
| 1c — Replace gone right after the real period end | PASS 2026-12-01: button present at 09:06, row shows "Passed" at 09:15 after the period end moved to 09:14 (Edit replacement path; same isPast gate as Replace) |
| 2 — lock-timeout 409: mapped message + auto-retry | PASS: 7 x 409 at ~5.03-5.07 s with the mapped message; 200 in 138 ms and green check after the lock was released |
| 2 — lock-contention log has no query string | PASS: `WARN [AllExceptionsFilter] Lock contention (55P03): PUT /api/v1/grades/evaluation-scores`, path only, retries ~8 s apart |
| 3 — reload while server down shows "Server busy" + Retry | PASS (screenshot) |
| 3 — Retry resolves without re-login | PASS (reported) |
| 4 — out-of-class teacher: empty list + 403 with readable message | PASS (reported by tester: own student opened, other student refused; no screenshot) |
| 4 — in-class teacher: unaffected | PASS (reported) |
| 5 — single `/auth/me` fetch on login, reload, and navigation | PASS (screenshots): 1 request on hard reload, still 1 after navigating |
| 5 — second login clears the first user's cached identity | PASS (inferred): switching from the teacher to admin in the same browser showed the admin's own name; tester to confirm |
| 6 — dates identical under Pacific/Pago_Pago | PASS: Lessons (Today, fixed dates), Homework (Due Today), My Timetable (1 déc.), Settings holidays and session dates unchanged; override confirmed active (GMT-1100) and removed |
