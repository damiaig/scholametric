# ScholaMetric — Backlog

## Deferred / known issues

- v0.10 step 3a's `Idempotent-Replayed` response header (`POST /fees/students/:id/payments`) is
  same-origin only right now. If the web app (or any other frontend) ever needs to read it
  cross-origin, it must be added to the API's CORS `exposedHeaders` list — browsers hide
  non-simple response headers from cross-origin JS by default otherwise. Not needed today: the
  web app is served same-origin.

- v0.10 step 3c — `confirmPaymentNotice` 409s if an active (unreversed) `BANK_TRANSFER`
  `PAYMENT` already exists under the same normalized bank reference (the duplicate-transfer
  guard, SPEC_V0.10.md §4/§5). `createPayment` (`POST /fees/students/:id/payments`) has **no**
  equivalent check — a Bursar recording a desk payment with a bank reference typed by hand
  could create a genuine duplicate that the notice flow would have caught. Not fixed here: a
  plain `POST .../payments` call has no notice to cross-check against, and this asymmetry was
  explicit in the 3c build plan, not an oversight. If this becomes a real problem, the same
  guard (same normalization, same "active payments only" scope) could be added there too.

- v0.10 step 3b (plan review, open question 6) — **CLOSED, v0.10 step 3c**: `createPayment`'s
  hand-rolled "student lock → idempotency pre-check → receipt-counter lock → insert" sequence
  has a second caller now (`confirmPaymentNotice`), the trigger condition this note itself set.
  Extracted into a shared helper (`createLockedPaymentEntry`, its own commit, no behavior change)
  before any step 3c feature work began — see `docs/DECISIONS.md`, step 3c. `createRefund`
  deliberately stays on its own separate, un-extracted sequence: its shape genuinely differs (a
  FIFO credit check sits between the idempotency pre-check and the receipt-counter lock, and it
  writes `last_refund_number`, not `last_number`) and it has no third caller of its own —
  extracting a shared helper now would be premature, not a fix for a real duplication.

- v0.10 step 3c fix round (2026-12-18, review item 6) — `payment_notices` has no delete endpoint
  today, but nothing stops a FUTURE one (or a direct DB operation) from deleting a decided
  (`CONFIRMED`/`REJECTED`) row: the `payment_notices_no_redecision_trg` guard trigger (migration
  `20261217090759`) only fires `BEFORE UPDATE`, never `BEFORE DELETE`. Deleting a `CONFIRMED`
  notice would silently erase the audit trail linking a parent's original claim to the
  `ledger_entries` row it became (the FK itself survives — `ledgerEntryId`'s `onDelete: Restrict`
  only protects the `ledger_entries` row from deletion while a notice still points to it, not the
  reverse). If a delete/archive feature is ever added here, it should reject deleting any
  non-`PENDING` row, or soft-delete instead.

- v0.10 step 3c fix round (2026-12-18, review item 6) — the duplicate-transfer guard's query
  (`confirmPaymentNotice`) filters `ledger_entries` on
  `UPPER(regexp_replace(reference, '\s+', '', 'g'))`, an expression with no matching index —
  every confirm runs a sequential scan over this school's `ledger_entries` (filtered first by
  `school_id`/`type`/`method`, so it's bounded by one school's `BANK_TRANSFER` payment volume,
  not the whole table). Fine at today's volume; if it becomes measurable, add a functional/
  expression index on exactly that expression.

- v0.10 step 3c, second review pass (2026-12-19) — `createPaymentNotice`'s own student-lock-
  protected "count this child's PENDING notices, then insert" pair (the double-click race the
  lock exists to prevent) has no deterministic, mutation-checked test. Every lock in
  `confirmPaymentNotice` has a static test-hook seam (`testHookAfterNoticeLockAcquired`,
  `testHookAfterDuplicateTransferCheck`) letting a test pause it mid-transaction and prove the
  lock is load-bearing; `createPaymentNotice` has no such seam, so this race is only provable
  via genuine concurrency (`Promise.all`), which this codebase's own precedent treats as
  weaker evidence than a deterministic seam. If this lock is ever suspected of regressing, add
  a seam (same shape as the two above) before trusting a timing-based test alone.

- v0.10 step 3c, second review pass (2026-12-19) — the duplicate-transfer guard's
  normalization runs in two places that could disagree: JS's `/\s+/g` (the comparison value,
  and `createPaymentNotice`'s own content-replay match) versus Postgres's
  `regexp_replace(reference, '\s+', '', 'g')` (the stored column, `confirmPaymentNotice`).
  JavaScript's `\s` is Unicode-aware and matches `U+00A0` (NBSP) and other Unicode space
  separators; Postgres's ARE regex engine's `\s` is locale-dependent and may not treat `U+00A0`
  as whitespace under every locale. A bank reference containing an NBSP (plausible if ever
  pasted from a formatted bank statement or PDF) could normalize differently on the two sides,
  letting a genuine duplicate transfer through the guard undetected. Not reproduced — verify
  the server's actual locale behavior before relying on this guard for a reference known to
  contain non-ASCII whitespace.

- v0.10 step 3b fix round 2 (2026-12-16): the dependent-refund guard's soundness (DECISIONS.md,
  2026-12-16) depends on every active adjustment staying `<= ` its term's charge, and that
  precondition is enforced only by `createAdjustment`'s application-level cap — there is no DB
  constraint backing it. If charge reversal is ever allowed, or the cap logic changes, re-evaluate
  the guard. The alternative, if the precondition ever stops holding: a FIFO-simulation guard —
  append a synthetic REVERSAL row for the entry being reversed, run `computeFifoTermBreakdown` on
  the resulting set, and reject if the resulting `creditKobo < 0`.

- v0.10 step 3b fix round 2 (2026-12-16/17) — four full-suite CLAUDE.md §7 item 10 runs hit real
  failures across two evenings, none in this round's changes. Full forensic writeup:
  DECISIONS.md, 2026-12-16/17 ("four full-suite failures, two root causes, neither a
  regression"). Final causes:
  - **Battery-forced hibernate** (one run: 5 failed suites / 47 failed tests —
    `audit-logs.e2e-spec.ts`, `student-guardians-lock-timeout.e2e-spec.ts`, `guardians.e2e-
    spec.ts`, plus two lost to log truncation — `POST /api/v1/students` 409 admission-number
    collisions). The machine ran on battery down to 1% and macOS forced a 'Low Power Sleep' →
    hibernate from 12:21 to 21:08 (+0100) — 8h46m, matching this run's own reported `Time:
    31764.064s` (8.82h) almost exactly (`pmset -g log`). No `caffeinate` flag prevents a
    critical-battery-forced hibernate. The admission-number collision is a downstream artifact
    of resuming mid-request after an 8.8-hour hibernate, not a generator bug —
    `generateAdmissionNumber` was checked directly and ruled out (every fixture admission
    number in this suite is already exactly 4 digits, so there's no ordering ambiguity for it to
    mishandle), and `guardians.e2e-spec.ts` passed 17/17 in isolation immediately after with no
    code changes. Closed: no further admission-number-generation investigation needed.
  - **Postgres checkpoint stalls under host/Docker-VM memory pressure** (three runs:
    `timetable-slots.e2e-spec.ts` 10/10 independent 30s timeouts + non-exit, 301.386s;
    `exams-publish.e2e-spec.ts` 8/8 independent 30s timeouts + non-exit, 241.845s — both passing
    clean and fast alone immediately after). Not sleep (`pmset -g log` clean throughout;
    `caffeinate -dims -s` held `PreventSystemSleep` continuously). `docker logs scholametric-
    postgres-1` shows a periodic checkpoint (`checkpoint_timeout`, ~5 min) stalling for ~190
    seconds writing only ~11% of `shared_buffers` (normally sub-second) during two timed
    incidents (`21:36:53→21:40:05`, 192.452s; `22:26:43→22:29:53`, 189.673s), with real
    `canceling statement due to lock timeout` errors landing inside the second window
    (`22:28:11`-`22:28:16`). `docker stats` showed every container far under its own memory
    limit (postgres at 1.38% of a 7.748 GiB Docker-VM limit that alone reserves nearly half the
    host's 16 GB) — the contention is host-vs-Docker-VM I/O/paging, not anything inside a
    container. Explains the "different file every time" pattern (pure timing coincidence with
    the ~5-minute checkpoint clock) and why every implicated file passes clean and fast alone.
    All three of this round's touched files (`refunds`/`reversals`/`payments-property.e2e-
    spec.ts`) passed clean in every run across all four incidents, and a `--detectOpenHandles`
    run passed 66/66 suites / 930/930 tests clean with zero warnings — ruling out a leak in this
    round's new code.
  - A fourth run's single spurious 401 in `grades-publish.e2e-spec.ts` is the separate,
    already-tracked 2026-12-12 unexplained-401-under-load class — unrelated to either cause
    above.
  - **Fix applied**: CLAUDE.md §7 item 12 extended with a swap-usage gate (<50%, else stop and
    tell the user to restart the Mac). **Resolved by observation, not by the originally-planned
    local runs**: PR #3's CI run (the full-suite proof going forward, per standing instruction)
    came back green on the first try. The deferred "two clean local full runs, then
    `--detectOpenHandles`, then a `main`-baseline comparison if it still stalls" plan is
    cancelled — local full-suite runs are no longer how this gets proved; CI is. No `--forceExit`
    was ever added anywhere.
  - Unrelated, unexplained: during this round's earlier 11-seed re-verification sweep (not a
    full-suite run), a single 201ms-duration failure occurred in `payments-property.e2e-
    spec.ts`'s first, unmodified test, on seed 7's first attempt — passed clean on immediate
    retry, has not recurred since, and was never reproduced closely enough to pin an exact
    cause. Logged here unexplained rather than guessed at.

- v0.10 step 3d (2026-12-20) — nothing alerts anyone when a school's payment detail changes
  (bank name/account number/instructions), beyond the audit trail itself being readable by an
  Admin/Proprietor who goes looking. A changed account number shown to parents is exactly the
  kind of fraud-risk event a notification (email/SMS to other admins, or a banner) would catch
  faster than someone noticing in `GET .../history`. Not built here — no notification
  infrastructure exists yet in this codebase for anything.

- v0.10 step 3d (2026-12-20) — a confirmed `payment_notices` row (and the `PAYMENT` ledger
  entry it becomes) records no link to WHICH `school_payment_details` row the parent actually
  paid into — there is no FK between the two tables at all. If a school ever has multiple
  active accounts and needs to reconcile "which published account did this transfer actually
  land in," that information doesn't exist anywhere in this schema today. Not built here: v0.10
  step 3c's `PaymentNotice`/`LedgerEntry` shapes were finalized before step 3d existed, and nothing
  in the spec asked for this link yet.

- v0.10 step 3d (2026-12-20) — `school_payment_details`/`school_payment_detail_history` have no
  delete path, by design, and the history table's own triggers block even a raw-SQL `DELETE`
  against it unconditionally (see `docs/DECISIONS.md`, 2026-12-20). Because
  `school_payment_detail_history.paymentDetailId` is `onDelete: Restrict`, a detail that was
  ever `PATCH`ed can never be removed either, through any path. `payment-details.e2e-spec.ts`
  therefore makes no attempt to clean up rows it creates (every label is a fresh `randomUUID()`,
  so nothing collides across runs). Confirmed (2026-12-20 fix round, reading `global-setup.ts`):
  `scholametric_test` is dropped (`WITH (FORCE)`) and recreated fresh on EVERY single `jest`
  invocation, not once per CI run — so rows from this file never carry over from one `pnpm test`
  (or standalone `jest ... payment-details.e2e-spec.ts`) invocation to the next. The only real
  effect is that rows persist for the lifetime of ONE run — if that single run's own test
  ordering or repetition ever pushed enough rows into one school within that one invocation, the
  paginated staff list (`GET /fees/payment-details`) or parent list (`GET /me/payment-details`)
  could in principle need a larger `pageSize` than a test assumes. Not a cross-run accumulation
  risk; not seen in practice.

- v0.10 step 3d fix round (2026-12-20) — the eventual frontend step for `school_payment_details`
  must render `instructions` as plain text (e.g. a `<pre>`/`white-space: pre-wrap` block, never
  `dangerouslySetInnerHTML` or a markdown/HTML renderer). It is free-form text entered by an
  Admin/Proprietor with a 1000-character cap and no format restriction at the DTO/DB layer, so
  rendering it as anything other than plain text would be an XSS risk the backend does not
  guard against.

- v0.10 step 4 (2026-12-21) — `updatePlan`'s "block deactivating the current default plan" check
  has a residual, accepted race: when `dto.isActive === false` and `dto.parts` is absent, it reads
  `current.isDefault` via a plain `findUniqueOrThrow`, not under any row lock. Two concurrent
  requests could both pass this check before either commits, surfacing as a raw
  `payment_plans_shape_chk` violation (an unhandled 500) instead of the intended clean 409. Not
  one of the three seams the step 4 plan called out for a deterministic test; see
  `docs/DECISIONS.md`, 2026-12-21, item 6. If this is ever suspected of firing in practice, the
  fix is to take the plan row's `FOR UPDATE` lock unconditionally (not only when `dto.parts` is
  present) before this check.

- v0.10 step 4 (2026-12-21) — no endpoint yet surfaces a student's resolved plan status
  (`computePlanStatus`/`resolveEffectivePlanId` in `plan-math.ts` are written and unit-tested, but
  nothing in `FeesService`/`MeController` calls them). Deferred per the step 4 plan's Q1: a
  composite `GET /me/children/:id/fees` (or staff equivalent) that surfaces `NO_PLAN`/`ON_TRACK`/
  `DUE`/`OVERDUE` per child/term is the natural next step once a real UI needs it.

- v0.10 step 4 (2026-12-21) — Bursar can read the plan list (`GET /fees/plans`) but not plan
  requests (`GET /fees/plan-requests` stays Admin/Proprietor-only, confirmed via the bursar
  negative sweep's generic discovery test). Deferred per the step 4 plan's Q1 — revisit if a
  Bursar workflow ever needs to see pending plan requests, not just the plans themselves.

- v0.10 step 4 (2026-12-21) — `POST /me/children/:childId/fees/plan-requests` carries no
  `@Audit()` decorator (same precedent as `createChildPaymentNotice`), so no `audit_logs` row is
  ever written for a parent's plan-request create, genuine or replayed. The e2e test asserting
  "no new audit row on replay" is consequently trivial (`auditLog.count` is 0 both before and
  after) — it would not catch a future regression that started writing audit rows only on
  replay. If parent-initiated audit trails are ever added to this module, this route and its test
  both need revisiting together.

## 2026-12-14 — a stuck jest process and a rejected hypothesis: NOT two overlapping e2e runs
While verifying `payments-property.e2e-spec.ts`'s new seeded PRNG (an UNREQUESTED extra check,
not part of the step 3a deliverable itself — two same-seed runs, then a different-seed run),
TWO DIFFERENT things happened, run strictly one after another, and must not be conflated:

1. **The first run (default seed, `det-1`) FAILED — this was not a hang.** Jest's own per-test
   timeout fired: `Exceeded timeout of 30000 ms for a test`, reported as a normal test FAILURE
   (`✕`, `Test Suites: 1 failed`), after completing only 2 of 20 iterations. Separately, AFTER
   that failure, the process also printed a lingering "Jest did not exit one second after the
   test run has completed" warning — an open-handles symptom (some in-flight HTTP/DB call the
   30s cutoff aborted mid-flight), not the failure itself. The process still exited on its own;
   the whole run took ~31s total.
2. **The third run (`PAYMENTS_PROPERTY_SEED=42`) HUNG — this is the real incident.** It sat at
   0% CPU for 28+ minutes with an empty output file (never got far enough to log even its first
   line) and had to be killed. `pg_stat_activity` showed ZERO connections to `scholametric_test`
   at the time — not a blocked query, not a lock wait, nothing. This rejects the natural first
   hypothesis (two jest runs overlapped against the same DB, so `global-setup.ts`'s `DROP
   DATABASE ... WITH (FORCE)` blocked on the other's still-open connection): that would show up
   as a visible blocked/blocking session pair in `pg_stat_activity`, and there was none. Checked
   the actual shell history too — every jest invocation in this session ran strictly
   sequentially (a `for` loop and sequential script statements never overlap by construction;
   no second `npx jest` was ever issued while one was still running). Zero DB connections plus
   0% CPU for 28+ minutes matches the ALREADY-documented v0.9.1 entry's own signature (OS-level
   suspension/throttling) exactly, not a new concurrency bug.

The middle run (`det-2`, same default seed as `det-1`) completed normally and, for as far as
`det-1` got before its timeout, produced byte-identical output — confirming the seeded PRNG
itself works correctly regardless of either anomaly above. CLAUDE.md §7 item 11 added
regardless, as a cheap general hygiene rule independent of whether it caused either incident.

## 2026-12-14 — amount_kobo needs a BIGINT migration once amounts approach the int4 ceiling
`MAX_PAYMENT_KOBO`/`MAX_REFUND_KOBO` (v0.10 step 3a, `packages/shared/src/fees.ts`) are set to
1,000,000,000 kobo (₦10,000,000) — a wide margin under `ledger_entries.amount_kobo`'s actual
int4 ceiling (2^31-1 kobo, ~₦21.47M), same reasoning as `MAX_FEE_ITEM_KOBO`. If a future version
ever needs a single payment/refund closer to that ceiling (or any ceiling increase at all),
`amount_kobo` needs a BIGINT migration first — the column itself, not just the application-level
constant, is what actually bounds a single row.

## 2026-12-14 — mutation-check findings, v0.10 step 3a: three advisory locks are defense-in-depth, not the sole guarantee
PROVE for step 3a (payments, receipt numbering, reversal) mutation-tested every new lock/guard
per CLAUDE.md §7 item 8. Three results worth recording because they're genuinely surprising, not
because anything is broken:
- Removing `fees:receipt-counter:${schoolId}` (receipt numbering) and removing the student lock
  in `FeesService.reverseEntry` each left their respective concurrency test passing 5/5 reruns,
  unchanged. Both are caught instead by a DB-level mechanism that doesn't need the lock at all —
  the atomic `INSERT ... ON CONFLICT DO UPDATE ... RETURNING` on `receipt_counters` (Postgres's
  own row lock), and Step 2's pre-existing flat unique index on `reverses_entry_id` respectively.
  Both locks stay in the code (mandated ordering/consistency with every other ledger write in
  this codebase), but neither is the thing actually preventing a double-write here.
- Removing the partial unique index on `(school_id, idempotency_key)` made the "same key, two
  DIFFERENT students, concurrent" test **flaky, not deterministically failing** — 2 of 5 reruns
  failed (both requests' in-lock pre-checks read "not found" before either committed, so both
  inserted). This is the one case among the three where the removed protection is load-bearing;
  it just doesn't fail every single time because the race window is narrow. See
  `docs/DECISIONS.md` (2026-12-14) for the instrumented timestamps that pinned this down.

## 2026-12-12 — unexplained: bursar-negative-sweep's "GET /api/v1/teachers is 403" got a 401 once, under full-suite load only
One of three fresh-jest-cache full-suite runs during v0.10 step 2 review round 4 PROVE got a 401
instead of the expected 403 on this one `it.each` case; 6/6 isolated re-runs (33/33 each) and 2/3
full-suite runs were clean. `JwtAuthGuard` is fully stateless (no DB lookup — see its own
docstring), so neither token expiry (this is the 2nd test in the file, seconds after `beforeAll`'s
login, nowhere near the 15m TTL) nor a deleted/disabled user explain a 401 here, and no
`JWT_ACCESS_SECRET` mismatch was found (grepped for any non-`??=` reassignment — none exists).
Root cause not found; this is logged as unexplained rather than attributed to a guess. The sweep
was not loosened.

**Checked and ruled out: not the v0.9.1 hang/suspend class.** That run's own FAIL line for this
file carries no parenthetical duration at all (Jest only prints one above its 5s slow-test
threshold — compare the same run's `portal-accounts.e2e-spec.ts (5067.014 s)`/
`teacher-visibility.e2e-spec.ts (2184.753 s)` lines), and the file's own isolated runs complete
in ~1.3s for all 33 tests. The run's overall `Time:` summary (144.902s) was also sane, ruling out
a suspend affecting the whole process around that point. Whatever caused this one 401, it
happened fast — this is a distinct, still-unexplained flake, not a second instance of the
documented hang.

## 2026-12-08 — four tests flaked under full-suite load during v0.10 step 2 PROVE; pass in isolation
Observed during the v0.10 step 2 review-round-3 PROVE (full backend e2e run, `--runInBand`):
`auth.e2e-spec.ts`, `schools-crud.e2e-spec.ts`, `teacher-absences.e2e-spec.ts`, and
`grades-publish.e2e-spec.ts` each failed once under full-suite load. Only `auth.e2e-spec.ts`
was re-run and confirmed in isolation this session — its "round-trips a refresh token value
containing '=' and '.' correctly" test passed 19/19 standalone, consistent with the known
pool-size/load-sensitive flake class already tracked above (classes.e2e-spec.ts,
portal-accounts.e2e-spec.ts, docs/DECISIONS.md 2026-08-31/2026-09-01) and in the v0.9.1 entry
above. The specific failing test names inside schools-crud/teacher-absences/grades-publish
were not captured this session (lost in a log-piping mistake, not re-diagnosed since the full
suite passed clean on immediate re-run) — flagged here as file-level, not test-level, pending a
future run that captures the specific assertion.

## v0.9.1: local e2e hangs with zero DB connections at 0% CPU — needs a LIVE capture, not a v0.9 blocker
Across the v0.9 Step 1/2b/2c flake-hunt, 4 of 6 local hard-timeout hangs showed the Node
process sitting at 0% CPU for minutes with **zero** Postgres connections open at kill time —
not a database wait in any form. CI's own backend e2e suite shows 0/50 failures in the same
window (same pool size as the failing local arms), so this is local-environment-specific, not
a shipped defect, and is explicitly not a v0.9 blocker (see docs/SPEC_V0.9.md §2 acceptance,
revised 2026-11-23). Ruled out: "second-connection acquisition shrinking the pool" (no excess
connections found in any dump), `FakeStorageService` (synchronous, no I/O), `AuditInterceptor`
(correct RxJS usage). Jest's own 30s per-test timeout is a real timer that would still fire if
the hang were simply one abandoned promise inside a normal test — it didn't, ruling that out
too. **Two named suspects, neither confirmed**: (a) macOS process suspension/throttling (App
Nap) or Docker Desktop pausing, which would freeze the whole process including its own
internal timers; (b) the flake-hunt harness's own custom Jest reporter
(`~/flake-hunt-data/reporter.js`, not part of this repo) doing a synchronous `execSync`
`docker compose exec ... psql` shell-out at every file boundary — confirmed every PROVE arm
ran with this reporter attached, and Node's `execSync` timeout option isn't airtight against
every way a wrapped Docker/psql call can hang. **v0.9.1 task**: capture a LIVE stack at the
moment of a hang, not a post-mortem log — e.g. `sample <pid>` (macOS) and
`ps -o state,wchan -p <pid>` taken *before* killing the process, run once without the custom
reporter attached to isolate suspect (b). Full findings: `~/flake-hunt-data/FINDINGS.md`.

**2026-11-25 — live data point supporting suspect (a).** A `pnpm run test` launched during
v0.9 Step B's PROVE sat overnight (elapsed `01-00:47:38`, only `2:09.67` of actual CPU time —
the host machine slept). `sample <pid>` before killing it showed the main thread genuinely
idle in `uv__io_poll` → `kevent`, every worker thread parked on a semaphore/condvar wait — not
blocked in a syscall, not spinning, just waiting for an I/O event that never arrived while the
OS had the process suspended. This is a live demonstration of the EXACT signature (0% CPU,
event loop idle, no forward progress) suspect (a) predicts macOS suspension would produce on
this process, including its own internal timers — not a reproduction of the original few-
minutes-long local flake (this one ran a full day, an obvious sleep/lid-close, not an ambiguous
short stall), but it confirms the mechanism is real and produces exactly this shape of hang,
making (a) the more plausible of the two suspects. Still doesn't rule out (b).

**2026-12-12 — seen again**, during v0.10 step 2 review round 4's fresh-jest-cache PROVE:
`portal-accounts.e2e-spec.ts` (reported duration `5067.014 s`) and `teacher-visibility.e2e-spec.ts`
(`2184.753 s`) each hit the same signature in one `--cacheDirectory=$(mktemp -d)` full-suite run —
a first test exceeding its Jest timeout, every later test in the same file cascading into
connection errors from there. A second and third full-suite run (fresh cache each time) passed
both files clean in well under a minute each, consistent with a one-off suspend, not a
regression — neither file was touched by that round's changes.

**2026-12-14 — seen again, three times, three different unrelated files, during v0.10 step
3a's full-suite runs.** Three consecutive full-suite runs each failed a DIFFERENT set of files,
none of them fees/payments/reversals (which passed 100% every single time, in isolation and
embedded in all three runs): (1) `me-homework`/`homework-retention`/`lesson-retention`/
`me-lessons` — traced to this session's OWN concurrent load at the time (git worktree add/
remove, git stash, a `docker builder prune` of 20GB, several already-heavy runs back to back
with no recovery gap); all four passed clean in isolation immediately after. (2)
`portal-accounts.e2e-spec.ts` — a 120s timeout on its "provisions the real seeded roster" test;
in isolation the SAME test took 42.5s, comfortably under the timeout but close enough to the
edge that it tips over under any added contention — exactly this entry's own pattern. (3)
`me-student.e2e-spec.ts` (361s timeout) and a cascading `academic-setup.e2e-spec.ts` 404
(consistent with a connection pool starved by (2)'s hang, not its own bug) — both passed clean
in isolation, in under 2s each. All seven files were re-verified individually against the CI
invocation before concluding this; none failed standalone.

## e2e test database never resets between local runs — FIXED (v0.9 Step 2a, 2026-11-19)
`apps/api/test/global-setup.ts` only created `scholametric_test` if it didn't already exist,
then ran `migrate deploy` + `db seed` — it never truncated existing rows. Across many local
`pnpm test` runs in one long-lived dev environment, this let state accumulate (e.g. extra
students from earlier runs whose fixtures weren't cleaned up), and `me-student.e2e-spec.ts`
hit this directly: a local full-suite run failed with a `(school_id, admission_number)`
unique-constraint violation, while running that same file in isolation immediately after hit
a *different* Prisma error — two different failures on identical, unchanged code is the
signature of stale row state, not a regression (confirmed: that file hasn't been touched
since v0.7.4, zero diff across any v0.8.5 commit). CI stayed green throughout on its own
always-fresh database. Noted during the v0.8.5 health check (2026-11-12); independently
confirmed as a major, real cause of flakiness during the v0.9 Step 1 flake-hunt (a dedicated
no-reset-between-runs arm produced 100-260 failed tests per run in half its runs).
**Fixed**: `global-setup.ts` now drops (`WITH (FORCE)`) and recreates `scholametric_test` on
every run, guarded by `assertIsTestDatabaseUrl()` (unit-tested) so this destructive step can
never target anything else. Proved with 5 back-to-back full-suite runs, no manual reset
between them — zero stale-state failures (docs/DECISIONS.md, 2026-11-20).

## v0.8.5 — TAGGED (2026-11-12, commit 0fdeb0a)
Session persistence + auth hardening. Shipped as planned below, plus a real reload bug the
walk caught that the plan didn't anticipate: the refresh cookie's `Path` was `/auth`, but the
API's global prefix means the real route is `/api/v1/auth/refresh` — `/auth` was never a
prefix of that path, so the browser never attached the cookie back on refresh at all (RFC
6265 path-matching; e2e/curl both missed it because they forward the cookie by hand). Fixed
by correcting the shared `REFRESH_COOKIE_PATH` constant to `/api/v1/auth` and adding a
regression guard that asserts the Set-Cookie path actually matches the mounted route, not
just a hardcoded literal. See docs/DECISIONS.md (2026-11-11) for the full writeup.

Original plan, for reference:

Two items, found while diagnosing "a full page refresh logs the user out" (not a bug — tokens
are deliberately memory-only with zero boot rehydration, a documented v0.1 decision trading
session persistence for zero persistent, XSS-exfiltratable browser credentials):

1. **httpOnly-cookie refresh token** — replaces the memory-only/no-rehydration v0.1 decision.
   Survives a reload without reintroducing the script-readable long-lived credential
   `localStorage` would. Needs: silent refresh on boot (exchange the cookie for a fresh access
   token before protected routes render), `Set-Cookie` on login/refresh instead of a body
   field, `SameSite=Lax`, and CSRF consideration since a cookie is now in play.
2. **Fix the refresh-rotation family-revocation race** — `AuthService.refresh()` revokes a
   user's whole refresh-token "family" on reuse detection via a read-then-write (no atomic
   guard), so a losing concurrent call can revoke a winning call's brand-new token moments
   after issuing it (confirmed live: two concurrent `/auth/refresh` calls with the same token —
   one got 200 + a new token, the other got 401 and revoked the family, and the "winning"
   new token was then also dead). Fix = an atomic conditional update
   (`UPDATE ... WHERE id = row.id AND revoked_at IS NULL`, checking the affected-row count)
   instead of the current read-then-write. Independent of item 1 — worth fixing regardless of
   which persistence option ships.

Both shipped in v0.8.5 (tagged above) — item 2 as the per-chain `family_id` + atomic rotation
rework, not the simpler single-row guard originally sketched here.
