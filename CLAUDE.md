# ScholaMetric — Project Constitution (CLAUDE.md)

This file is read by Claude Code at the start of every session. Nothing in this
repository may violate it. If a requested change conflicts with this document,
STOP and say so instead of implementing it.

---

## 1. What this project is

ScholaMetric is a multi-tenant school management platform for Nigerian schools
(nursery/primary/JSS/SSS), designed to eventually cover admissions, grading,
attendance, homework, messaging, report cards, and WAEC/NECO workflows.

Current phase: **v0.1 — Foundation** (see docs/SPEC_V0.1.md). Do not build
features from future versions unless explicitly asked.

---

## 2. Tech stack (fixed — do not substitute)

| Layer      | Choice                                              |
|------------|-----------------------------------------------------|
| Language   | TypeScript 5.x, `"strict": true` everywhere         |
| Backend    | NestJS 10 (REST, not GraphQL)                       |
| ORM        | Prisma (with raw SQL allowed for reports later)     |
| Database   | PostgreSQL 16                                       |
| Cache/queue| Redis 7 (BullMQ for background jobs — not in v0.1)  |
| Frontend   | React 18 + Vite + TypeScript                        |
| Routing    | react-router-dom 6.x                                |
| UI         | Tailwind CSS + shadcn/ui components, Lucide icons   |
| Charts     | recharts 2.x (dashboard only — added step 8)        |
| State/data | TanStack Query for server state; no Redux           |
| Auth       | Email + password with JWT (access 15m / refresh 7d).|
|            | Firebase Auth may replace this later — isolate auth |
|            | behind an `AuthService` so it is swappable.         |
| Validation | Zod on the frontend, class-validator DTOs on the API|
| Tests      | Vitest (frontend), Jest + Supertest (backend e2e)   |
| Containers | Docker + docker-compose for local dev               |

Do not add libraries beyond these without asking. No moment.js, no lodash
(use native), no axios (use fetch or NestJS HttpService).

---

## 3. Repository layout (fixed)

```
scholametric/
├── CLAUDE.md                  ← this file
├── docs/
│   ├── SPEC_V0.1.md           ← current version spec
│   ├── DECISIONS.md           ← append-only architecture decision log
│   └── API.md                 ← generated/maintained endpoint reference
├── docker-compose.yml         ← postgres + redis + api + web
├── apps/
│   ├── api/                   ← NestJS app (src/modules per domain,
│   │                             src/common for guards/filters,
│   │                             src/prisma, test/ for e2e)
│   └── web/                   ← React app (src/features per domain,
│                                 src/components/ui for shadcn,
│                                 src/components shared, src/lib, src/routes)
└── packages/
    └── shared/                ← shared types & Zod schemas (API contracts)
```
---

## 4. Multi-tenancy (the most important rule in this file)

- Every tenant is a **school**. Every domain table has a `school_id` column
  (FK → `schools.id`, `NOT NULL`, indexed). The only exceptions: `schools`
  itself and truly global tables (none exist yet).
- The authenticated user's `schoolId` comes from the JWT. It is **never**
  accepted from the request body, query string, or URL for scoping purposes.
- Every Prisma query on a tenant table MUST filter by `school_id`. This is
  enforced structurally: repositories/services receive a `TenantContext`
  (injected via a request-scoped provider) and there is a
  `forSchool(schoolId)` helper; direct un-scoped `prisma.student.findMany`
  style calls in domain modules are forbidden in code review.
- Every e2e test suite for a domain module MUST include a cross-tenant test:
  create data in School A, authenticate as School B, assert 404 (not 403 —
  do not leak existence).
- Unique constraints on tenant data are composite with `school_id`
  (e.g. `UNIQUE(school_id, admission_number)`), never global.

Violating tenancy is a data breach, not a bug. Treat it accordingly.

---

## 5. Backend rules

- Every endpoint requires authentication (`JwtAuthGuard` applied globally)
  except: `POST /auth/login`, `POST /auth/refresh`, `GET /health`.
  Public endpoints must be explicitly marked with a `@Public()` decorator.
- Authorization uses a `@Roles(...)` decorator + `RolesGuard`. Roles:
  `SUPER_ADMIN`, `PROPRIETOR`, `SCHOOL_ADMIN`, `TEACHER`, `BURSAR`, `PARENT`,
  `STUDENT` (`PROPRIETOR` added in v0.2 — identical access to `SCHOOL_ADMIN`
  everywhere except where a version's spec explicitly splits them, e.g.
  v0.4's owner-only publish actions; `PARENT`/`STUDENT` remain unusable
  until their accounts ship in v0.9).
  **2026-12-05: `UserRole.BURSAR` added in v0.10 (fees). The enum is no
  longer complete; the future general Roles & Permissions version replaces
  this role with a configuration.**
- Every mutation endpoint has a class-validator DTO. No `@Body() body: any`.
- API responses use a consistent envelope:
  - Success: the resource or `{ items, total, page, pageSize }` for lists.
  - Error: `{ statusCode, message, error, path, timestamp }` via a global
    exception filter. Never leak stack traces or SQL.
- All list endpoints are paginated (`page`, `pageSize` ≤ 100, default 20)
  and support deterministic ordering (always a tiebreak on `id`).
- IDs are UUIDv7 (or UUIDv4 if v7 unavailable in the environment). Never
  auto-increment integers exposed to clients.
- Timestamps: every table has `created_at`, `updated_at` (UTC, `timestamptz`).
  Soft delete via `deleted_at` on user-facing records (students, users);
  all queries exclude soft-deleted rows by default.
- Migrations: Prisma Migrate only. Never edit an applied migration. Every
  migration must be runnable on a non-empty database (additive by default;
  destructive changes require an explicit note in `docs/DECISIONS.md`).
  Any migration containing hand-maintained raw SQL outside schema.prisma's
  DSL (a partial/filtered index, a trigger, a CHECK constraint — e.g. the
  trigram indexes on `students`, `ledger_entries`' append-only trigger)
  must be generated with `prisma migrate dev --create-only` and have its
  SQL reviewed before applying, never applied unreviewed. `migrate dev`
  without `--create-only` applies the generated SQL immediately, including
  its own recurring false-positive `DROP INDEX`/`DROP CONSTRAINT`
  proposals for anything it doesn't track — see `docs/DECISIONS.md` for
  the running list of migrations that have hit this.
- Passwords: bcrypt (cost 12). Refresh tokens stored hashed, rotated on use.
- Log with Nest's Logger; include `requestId` and `schoolId` in log context
  via an interceptor. Never log passwords, tokens, or full request bodies.
- `LOCK_TIMEOUT_MS` (env, default 5000): how long a lock-holding transaction
  (`runLockedTransaction`) waits before giving up with a retryable 409/503,
  mapped by `AllExceptionsFilter` (v0.9, `docs/DECISIONS.md`).

---

## 6. Frontend rules

- Design tokens (Tailwind config):
  - Primary `#1E4ED8` (royal blue), Secondary `#059669` (emerald),
    Accent `#F59E0B` (gold — achievements only),
    Danger `#DC2626`, Warning `#EA580C`, Success `#16A34A`,
    Background `#F8FAFC`, Card `#FFFFFF`, Text `#111827`, Muted `#6B7280`.
  - Fonts: Inter (UI), JetBrains Mono (numeric/tabular data).
  - Icons: Lucide only. No emojis anywhere in the UI.
- Every page is responsive at 360px, 768px, and 1280px widths. Tables
  collapse to cards on mobile.
- Server state via TanStack Query only; no fetching in `useEffect`.
- Forms: react-hook-form + Zod resolver, using schemas from `packages/shared`.
- All user-facing errors are readable sentences, never raw API messages.
- Loading, empty, and error states are required for every data view.
  A page that only handles the happy path is incomplete.

---

## 7. Testing & definition of done

A task is done only when ALL of the following are true:

1. `pnpm typecheck` passes with zero errors in all workspaces (no `any`,
   no `@ts-ignore` without a comment explaining why).
2. `pnpm lint` passes.
3. Backend: e2e tests cover every new endpoint — happy path, validation
   failure (400), unauthenticated (401), wrong role (403), cross-tenant (404).
4. Frontend: the feature renders with mocked API in at least one Vitest test.
5. `docker-compose up` still boots the full stack from scratch, including
   migrations and the seed script.
6. `docs/API.md` updated for any endpoint change.
7. Anything surprising or decided along the way is appended to
   `docs/DECISIONS.md` (date, decision, reason — 3 lines max each).
8. Every lock or concurrency test (anything asserting that two concurrent
   requests can't both win, or that a race is prevented) is
   mutation-checked when it is written: temporarily remove the lock,
   confirm the test fails, restore the lock, confirm it passes again.
   A concurrency test that passes whether or not the lock exists proves
   nothing — v0.10 step 2's PROVE found exactly this (the boarding
   concurrency test had been a false positive since Step 1, because its
   own fixture reset left an unrelated 409 guaranteed regardless of the
   lock; see `docs/DECISIONS.md`, 2026-12-07). The check itself is not
   committed (no `setTimeout` widening, no stray `console.log`), only its
   result — do the mutation, observe, revert via `git diff`/`git checkout`
   before amending.
9. Any e2e fixture that writes a row under a uniqueness constraint shared
   with real seed data or another file's fixture (e.g. `fee_schedules`'
   `(school, term, class_level, residency)`) must create its own scratch,
   disposable instance of the shared key — a scratch class level, not a
   real one — and delete it in a guaranteed hook (`afterAll`/`afterEach`,
   or `try`/`finally` for a single-test fixture), never inline after an
   assertion that can throw. v0.10 step 2 review round 4's PROVE found a
   fixture that created a fee_schedule under the real JSS 3 class level
   with no cleanup at all, which leaked silently into every local run
   (nothing else needed that exact tuple) and only collided with another
   file in CI, because Jest's default file sequencer is biased by cached
   per-file timing that a fresh CI checkout never has — see item 10 and
   `docs/DECISIONS.md`, 2026-12-11.
10. Before signing off on any change to a shared e2e fixture (a scratch
    class/term/level/arm reused across files), run the full backend e2e
    suite at least once with `--cacheDirectory=$(mktemp -d)` — Jest's
    default sequencer orders files by cached timing when a cache exists,
    which can hide a fixture leak for every local run while CI's always-
    empty cache hits a different order and exposes it, exactly as
    happened in the incident above.
11. Never run two `jest` e2e invocations at the same time against
    `scholametric_test` — `global-setup.ts`'s `DROP DATABASE ... WITH
    (FORCE)` on one run can collide with a still-connected session from
    the other. Always wait for one invocation to fully exit before
    starting another, even when just running a single file.
12. Before any full backend e2e suite run, check: `pmset -g batt` (must
    report `AC Power`, charge > 50%), `sysctl vm.swapusage` (used must be
    < 50% of total — if not, STOP and tell the user to restart the Mac,
    don't just wait it out), `memory_pressure` (must not report critical),
    and free disk (`df -H /`, must be >= 30 GB). If any check fails, stop
    and report it instead of running — a loaded local machine can stretch
    a ~165s full run into many minutes (Postgres's own periodic checkpoint
    can stall for 3+ minutes under host memory/swap pressure, even with
    containers nowhere near their own memory limit — the contention is at
    the host/Docker-VM level), or into hours if the battery is critical
    enough to force an unstoppable hibernate (no `caffeinate` flag
    prevents that). See `docs/DECISIONS.md`, 2026-12-16, for the incidents
    that prompted this.
13. When inspecting a suspected-stuck or hung process (e2e investigation,
    not routine use), use `ps -o pid,ppid,%cpu,etime,comm` only — never a
    form that prints full command lines or process environments, which
    can include secrets (DB URLs, tokens). Verify the target process's
    identity this way before sending any signal; use `SIGTERM` only,
    never `SIGKILL`, and only after explicit per-instance confirmation.

CI runs on GitHub Actions for every push.

---

## 8. How Claude Code must work in this repo

1. Read this file, then the current spec in `docs/`, then the relevant
   existing code. Never assume file contents — open them.
2. Before writing code, output a short plan (files to create/modify, schema
   changes, endpoints). Wait for approval only if the plan deviates from the
   spec; otherwise proceed.
3. Implement ONLY the requested scope. Do not refactor unrelated code,
   rename things for style, or "improve" working modules unasked.
4. Extend, never rewrite. Existing public APIs and DB columns are frozen;
   breaking changes require an entry in DECISIONS.md and explicit approval.
5. Run the test suite. Fix failures you caused. Do not delete or skip
   failing tests to make the build green.
6. Stop when the scope is complete. Summarize what changed and what the
   next logical step is. Do not start the next step.
7. Scratch review diffs (`*.diff`, `*.patch`) go in the gitignored
   `.review/` directory at repo root, never committed loose at the top
   level.

---

## 9. Explicitly out of scope until their version

Mobile apps, offline mode, Firebase (any part), file uploads, payments,
messaging, timetables, report card PDFs, WAEC/NECO integration, analytics,
i18n. If asked to "prepare" for these, the only allowed preparation is
keeping module boundaries clean.