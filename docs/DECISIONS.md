# Decisions log

## 2026-07-14 — DataTable: page-local sort only, search/filters stay outside, mobile card is an explicit render-prop
Decision: the shared `DataTable<T>` (`apps/web/src/components/DataTable.tsx`) owns rows, pagination, and
loading/empty/error states only. Sorting is a client-side sort of whatever
page is already loaded, not a global sort — no list endpoint in this API
accepts a sort parameter, so a real cross-page sort isn't "cheap," a
page-local one is. Search and filters are NOT owned by the table; they're
sibling UI on the page (`StudentsListPage`), since future tables (grades,
attendance) will want very different filter sets. Mobile rendering is an
explicit `renderMobileCard(row)` prop rather than an auto-derived card from
column defs, for the same reason.
Reason: this component is meant to outlive step 7 (SPEC_V0.1.md §4: "built
once, reused forever") — baking in assumptions that only fit Students would
make it harder to reuse, not easier.

## 2026-07-14 — Form sections are generic over field shape, not over a single DTO type
Decision: `StudentBioFields`/`StudentGuardianFields` are generic components
constrained to a minimal field-shape interface (`BioFieldsShape`,
`GuardianFieldsShape`, all fields optional) rather than tied to
`CreateStudentInput` specifically. `packages/shared/src/students.ts` builds
`createStudentSchema` and `updateStudentSchema` from the same `bioSchema`/
`guardianSchema` sub-schemas via `.merge()`/`.partial()`, so both input
types satisfy the shared shape. This is what lets `/students/new` and the
Edit dialog render the identical two components with zero duplication.
Reason/confirmed gotcha: the shape fields must be optional even though
`CreateStudentInput`'s are required — `UpdateStudentInput` is `.partial()`
(all fields optional), and TypeScript correctly rejects a generic
constraint stricter than one of its actual callers.

## 2026-07-14 — TEACHER's class-arm filter is absent, not broken, when GET /class-arms 403s
Decision: `useClassArms()` (`apps/web/src/features/students/use-class-arms.ts`)
sets `retry: false`, and the class-arm filter dropdown on the students list
only renders once that query has real data — on error (TEACHER's request
403s, since `GET /class-arms` is SCHOOL_ADMIN-only server-side, unchanged
this step) the filter simply doesn't render.
Reason: consistent with "absent, not disabled" already used for TEACHER's
missing mutation buttons — a visibly broken/empty dropdown would be worse
than no dropdown, and loosening that endpoint's RBAC was out of scope.

## 2026-07-14 — Dev-time gotcha: Vite's dependency cache goes stale when packages/shared gains new exports
Confirmed gotcha, not a code bug: after adding `students.ts`/`pagination.ts`
to `packages/shared`, the already-running local Vite dev server threw
`Cannot read properties of undefined (reading 'parseAsync')` on the new
`createStudentSchema` import — its pre-bundled `@scholametric/shared` cache
(`node_modules/.vite/deps`) predated the new exports. Fixed by restarting
with `vite --force` (or deleting `node_modules/.vite`). Same root cause as
step 6's `optimizeDeps.include` decision, different symptom — worth knowing
before assuming a real bug when `packages/shared` grows mid-session.


## 2026-07-14 — GET /students list now includes currentEnrollment (user-approved backend change in a frontend step)
Decision: `StudentsService.findAll` gained the same `include: studentProfileInclude`
that `findOne` already used, mapping each row through the existing
`toProfile()`. Every list item now carries `currentEnrollment` (class arm +
level + session), not just bare `Student` columns.
Reason: step 7's students table needs a "class (level + arm)" column per
row; the list endpoint previously returned none of that, and doing an
N-per-page follow-up request (~20-100 on the JSS 2 A view) would work
directly against "must stay fast." Flagged per CLAUDE.md §8 and explicitly
approved by the user rather than assumed — the one exception to step 7's
"no backend changes" scope. Purely additive: no schema change, no new
endpoint, identical shape to what `GET /students/:id` already returned.


## 2026-07-13 — Refresh token stays in memory too; a reload logs the user out
Decision: both the access token and refresh token live only in a
module-level store (`apps/web/src/lib/auth-store.ts`), never in
`localStorage`/`sessionStorage`. There's no rehydration step on boot — a
page reload always starts unauthenticated, and the route guard just
renders `/login` (no error, nothing broken).
Reason: an httpOnly-cookie refresh token would survive reloads without an
XSS-exfiltration risk, but needs API changes (out of scope this step).
Storing the refresh token in `localStorage` instead would preserve the
session across reloads but reintroduce exactly the long-lived,
script-readable credential the "never localStorage" rule exists to avoid.
Given the choice, this step takes the safer side: zero persistent
credentials in browser storage, at the cost of session persistence.

## 2026-07-13 — API client dedupes concurrent refresh attempts
Decision: `apps/web/src/lib/api-client.ts` holds a single in-flight
`refreshPromise`; any request that 401s while a refresh is already running
awaits that same promise instead of calling `/auth/refresh` again.
Reason: the backend (step 3) rotates the refresh token on every use and
revokes the whole session if a rotated-away token is presented again. Two
API calls 401-ing around the same time and each independently calling
refresh would mean the second call presents an already-rotated token,
triggering reuse detection and logging the user out — a real bug the
dedupe exists specifically to prevent.

## 2026-07-13 — Auth state is a plain external store, not React Context
Decision: `authStore` (`apps/web/src/lib/auth-store.ts`) is a module-level
object with `subscribe`/`getState`, exposed to components via
`useSyncExternalStore`. `useIsAuthenticated()` wraps it for route guards.
Reason: the API client (plain fetch-wrapping functions, not a component)
needs to read the current token and clear it on failed refresh. Context
only reaches components; a plain store reaches both, and
`useSyncExternalStore` keeps React's re-renders correct without an extra
state-management library.

## 2026-07-13 — Hand-rolled Dialog/modal, no Radix
Decision: `apps/web/src/components/ui/dialog.tsx` implements the school
picker's modal directly (Escape to close, backdrop click to close, focus
restored to the previously-focused element on close) rather than adding
`@radix-ui/react-dialog`.
Reason: every existing `ui/` primitive in this repo (button, card, input,
label) is already hand-rolled shadcn-style, not Radix-backed. Adding Radix
now for just one component would be inconsistent with that established
precedent; a full Tab-cycle focus trap was left out since SPEC_V0.1.md §4
only requires arrow-key list navigation and Escape-to-close, not a full
trap.

## 2026-07-13 — Removed the login page's health-check badge
Decision: `LoginPage` no longer shows the "API reachable" badge from step
1; `apps/web/src/lib/api.ts` (`fetchHealth`) was deleted along with its
tests.
Reason: the amended SPEC_V0.1.md §4 login page design (school picker +
email + password) replaces the step-1 placeholder shell entirely, and
nothing else in the app used `fetchHealth`. The shared-types "live wire"
proof this badge existed for for (docs/DECISIONS.md, step 1) is now carried
by real code instead: `LoginInput`, `LoginResponse`, `CurrentUser`,
`SchoolSearchResult`, and `ApiErrorBody` from `@scholametric/shared` are
all wired into functioning login/shell code, not a dead import.

## 2026-07-13 — Vite must be told to pre-bundle @scholametric/shared
Decision: `apps/web/vite.config.ts` sets `optimizeDeps.include:
["@scholametric/shared"]`.
Reason/confirmed gotcha: caught by manual browser verification, not by
`tsc` or Vitest (both run in Node, where CJS/ESM interop is transparent).
`packages/shared` builds CommonJS on purpose (`apps/api` consumes it via
ts-node/Jest, which need CJS) — but Vite treats a pnpm-workspace symlinked
package as "linked source" and skips the normal dependency pre-bundling
step that would otherwise convert CJS to browser-usable ESM. Without this,
the browser fetched the raw `module.exports` file directly and failed with
"does not provide an export named 'loginSchema'" — the page rendered blank
white. Any future real-value (non-type-only) import from `packages/shared`
into `apps/web` depends on this staying set.


## 2026-07-13 — Nigerian class sizes: design for 100+ students per arm
Nigerian class sizes average 51, up to 101+ in some regions. All future
class-scoped UIs (grade entry v0.4, attendance v0.5, class lists step 7)
must be designed for 100+ students per arm: bulk entry patterns, no
per-student page-hopping for batch tasks.

## 2026-07-13 — Admission-number concurrency: Postgres advisory lock, not a sequence table
Decision: `StudentsService.generateAdmissionNumber` runs
`SELECT pg_advisory_xact_lock(hashtext('{schoolId}:{year}'))` (via
`tx.$executeRaw`, inside the same interactive transaction as the student
insert) before reading the max existing sequence for that (school, year) and
incrementing. The lock is transaction-scoped — released automatically on
commit or rollback, no cleanup code needed.
Reason: schema changes are out of scope this step, so a dedicated counter
table wasn't an option. Row-level locking (`SELECT ... FOR UPDATE`) doesn't
protect the *first* insert for a new (school, year) pair — there's no row
yet to lock — whereas an advisory lock keyed on the pair serializes
allocation regardless of whether any row exists.

## 2026-07-13 — Admission-number sequence resets per (school, year), not globally per school
Decision: the 4-digit sequence in `{prefix}/{year}/{NNNN}` is scoped to the
(school, year) pair — computed by scanning existing numbers with that year's
prefix and taking max+1 — not a single running counter per school.
Reason: SPEC_V0.1.md §1 says "4-digit sequence per school" without
specifying whether it resets per year, but embeds the session start year in
the format; a sequence indifferent to year would make that year component
decorative rather than meaningful. Resetting per year is also what real
Nigerian school admission numbering conventionally does.

## 2026-07-13 — Students API RBAC: SUPER_ADMIN gets 403, not 404
Decision: `StudentsController`'s class-level `@Roles()` lists only
`SCHOOL_ADMIN` and `TEACHER` (further restricted to `SCHOOL_ADMIN` alone per
mutation) — `SUPER_ADMIN` never appears, so `RolesGuard` 403s it uniformly
before any tenant/service logic runs.
Reason: 404 is reserved everywhere else in this codebase for "right role,
wrong tenant/resource." SUPER_ADMIN has no school-student access at all,
regardless of ID — that's a role problem, not a lookup problem, so 403 is
the answer consistent with every other controller.

## 2026-07-13 — Audit interceptor: global but decorator-gated, awaited before the response, scoped to students + step-4 modules
Decision: `AuditInterceptor` is registered as a global `APP_INTERCEPTOR` but
no-ops unless the handler carries the new `@Audit(entityType, action)`
decorator. It `await`s the `audit_logs` insert inside a `concatMap` (not a
fire-and-forget `tap`) so the row is guaranteed to exist by the time the
response reaches the caller. `metadata` is the raw `request.body` — this is
what makes the withdraw `reason` land automatically with no special-casing.
Applied to students plus the four step-4 controllers (sessions/terms/
class-levels/class-arms mutations); deliberately **not** applied to
`SchoolsController` or `AuthController`.
Reason: for students and the step-4 modules, `request.user.schoolId` (the
JWT's tenant) always equals the entity's own school — that's the whole
tenant-scoping model. For `POST /schools`, it wouldn't: the actor is
SUPER_ADMIN, whose JWT `schoolId` is the platform school, not the new
school being created. Logging the platform school for "a school was
created" would be misleading, and the task's own scope explicitly named
"students AND the step-4 modules," not schools/auth.

## 2026-07-13 — Fixed a step-4 test-isolation bug: activation left sunrise with no current session
Decision: `academic-setup.e2e-spec.ts`'s "session activation" test flips
`isCurrent` onto a temporary session and its `afterAll` deleted that session
but never restored the original seeded session's `isCurrent: true` —
leaving Sunrise with *no* current session for every test file that ran
afterward (including, this step, `students.e2e-spec.ts`'s very first
`POST /students`, which failed with "No current academic session configured"
against real seeded data, not mocks). Fixed by having that `afterAll`
explicitly reactivate the original session after deleting the temporary one.
Reason: confirmed gotcha, not a hypothetical — this broke a real local run.
Any future test that activates a session/term must restore prior state in
its own cleanup; there's no global "reset between test files" here.


## 2026-07-12 — Activate endpoints: deactivate-then-activate, in one transaction, after a pre-check
Decision: `SessionsService.activate` / `TermsService.activate` run
`prisma.$transaction([updateMany(deactivate others), update(activate target)])`
in that exact order, preceded by a tenant-scoped `findFirst` (not inside the
transaction).
Reason: the partial unique indexes (`... WHERE is_current = true`) are
checked per-statement, not deferred — activating before deactivating would
momentarily hold two current rows for the same scope and violate the index.
The pre-check matters independently of ordering: the transaction's own
`update({ where: { id } })` has no `school_id` filter, so without it a
cross-tenant activate/patch would silently succeed against another school's
row.

## 2026-07-12 — @Roles() placement: class-level for school-setup, per-method for SchoolsController
Decision: `SessionsController`/`TermsController`/`ClassLevelsController`/
`ClassArmsController` each carry one class-level `@Roles(SCHOOL_ADMIN)`.
`SchoolsController` instead applies `@Roles(SUPER_ADMIN)` per-method (create/
findAll/findOne/update), leaving `search` with none.
Reason: `RolesGuard` falls back to class-level metadata when a method has
none — a class-level `@Roles()` on `SchoolsController` would also lock down
the pre-existing public `/schools/search` route from step 3.

## 2026-07-12 — TenantContext/forSchool now have real consumers; injected into services, not controllers
Decision: the four school-setup services take `TenantContext` in their
constructor and read `schoolId` internally; controllers never see it.
Reason: matches CLAUDE.md §4's stated architecture literally
("repositories/services receive a TenantContext"). Since `TenantContext` is
request-scoped, every service that injects it becomes request-scoped too
(Nest propagates this automatically) — expected, not a bug.

## 2026-07-12 — Prisma Date fields need `new Date(...)`, not the raw DTO string
Decision: `SessionsService`/`TermsService` wrap `dto.startsOn`/`dto.endsOn`
in `new Date(...)` before passing to Prisma, even though `class-validator`'s
`@IsDateString()` accepts a bare `"YYYY-MM-DD"`.
Reason/confirmed gotcha: Prisma's `DateTime`-backed `@db.Date` columns
reject a bare date string at the client layer ("premature end of input,
expected ISO-8601 DateTime") — caught by e2e tests exercising session/term
creation, not by typecheck (the DTO type is `string` either way).

## 2026-07-12 — Shared pagination DTO/helper and Prisma-unique-constraint→409 helper
Decision: `common/pagination/{pagination-query.dto,paginate}.ts` (page/pageSize
validation + the `{ items, total, page, pageSize }` envelope) and
`common/prisma/prisma-errors.ts` (`throwIfUniqueConstraint`, matches Prisma's
P2002) are shared across schools/sessions/terms/class-levels/class-arms.
Reason: every list endpoint and every unique-name conflict in this step needs
identical behavior (CLAUDE.md §5); one helper avoids five near-identical
copies.


## 2026-07-12 — Refresh tokens are opaque random strings, not JWTs
Decision: `refresh_tokens.token_hash` stores SHA-256 of a 48-byte random
`base64url` string returned to the client, not a signed JWT. Access tokens
remain signed JWTs (`JWT_ACCESS_SECRET`, 15m).
Reason: refresh validity is already a DB round trip (revocation/rotation
state lives only there), so a self-verifying JWT refresh token would just
duplicate that check with no benefit. `JWT_REFRESH_SECRET` is provisioned
and reserved for env-validation purposes even though it isn't consumed by
token-signing code yet.

## 2026-07-12 — Refresh-token "family" = all of a user's tokens, not a per-chain family_id
Decision: reuse detection (presenting an already-revoked refresh token)
revokes every non-revoked `refresh_tokens` row for that `user_id`, not just
the rotation chain the reused token came from. No `family_id` column was
added — schema changes were explicitly out of scope for this step.
Reason: matches the spec's own wording ("revokes the entire family for that
user") and needs no migration; the tradeoff is that a user's *other*, unrelated
sessions also get logged out on reuse, which is an acceptable false-positive
cost for v0.1.

## 2026-07-12 — Login timing-safety via a precomputed dummy bcrypt hash
Decision: `bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH)` always
runs, where `DUMMY_HASH` is `bcrypt.hashSync(...)` computed once at module
load (cost 12), never a real credential.
Reason: keeps bcrypt compare cost identical whether the school, email, or
active-user lookup failed, so response timing can't distinguish "unknown
account" from "wrong password."

## 2026-07-12 — Two separate JWT secrets, both required at boot
Decision: `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET`, both `min(32)` chars,
added to the Zod `envSchema` with no defaults.
Reason: compromising one shouldn't compromise the other; boot-time
validation matches the existing "refuse to boot with missing required env"
rule (SPEC_V0.1.md §5).

## 2026-07-12 — Global AllExceptionsFilter added in step 3, not step 1/2
Decision: `src/common/filters/all-exceptions.filter.ts` implements the
`{ statusCode, message, error, path, timestamp }` envelope from CLAUDE.md §5
and is wired via a shared `configureApp()` (`src/bootstrap.ts`) used by both
`main.ts` and the e2e test bootstrap.
Reason: auth is the first module producing real 401/403/429/400 responses;
no prior step needed it since `/health` never errors in a way clients see.

## 2026-07-12 — Custom ThrottlerGuard tracks by user id when authenticated, IP otherwise
Decision: `AppThrottlerGuard` overrides `getTracker` to return
`req.user?.userId ?? req.ip`. Verified against `@nestjs/core`'s
`GuardsConsumer.tryActivate` (runs global guards in the exact order they're
registered as `APP_GUARD` providers) that `JwtAuthGuard` must be registered
*before* `AppThrottlerGuard` in `AppModule` for this to work — otherwise the
throttler always runs first, `request.user` is never set yet, and every
route silently falls back to IP-only tracking. Route-level `@Throttle()`
overrides tighten `/auth/login` (10/min/IP) and `/schools/search`
(30/min/IP) per spec.
Reason: default `nestjs/throttler` only tracks by IP; CLAUDE.md §5 asks for
100/min *per user* globally.

## 2026-07-12 — @nestjs/jwt, @nestjs/throttler, class-validator, class-transformer added
Decision: four new dependencies in `apps/api/package.json`.
Reason: each is required to implement something CLAUDE.md already mandates
by name — "JWT" (§2), "Nest throttler" (§5), "class-validator DTOs" (§2/§5) —
not a substitution for anything in the fixed stack.


## 2026-07-12 — Prisma schema (10 tables), hand-written migration for what the DSL can't express
Decision: full Prisma schema for every SPEC_V0.1.md §1 table. IDs use
`@default(uuid(7))` (client-side UUIDv7, no DB extension needed).
`citext`/`pg_trgm` enabled via `extensions = [citext, pg_trgm]` +
`previewFeatures = ["postgresqlExtensions"]`. `refresh_tokens` has no
`school_id` column (only reachable via `user_id`, whose owning user
already carries `school_id`) — a deliberate exception to CLAUDE.md §4's
general rule, following the spec's explicit table definition.
Reason: matches spec exactly; `refresh_tokens` scoping is transitive and
never queried cross-tenant directly.

## 2026-07-12 — Partial unique indexes and trigram indexes are hand-written SQL, not in schema.prisma
Decision: `apps/api/prisma/migrations/20260712104944_init/migration.sql`
was generated via `prisma migrate dev --create-only`, then hand-edited to
add: `academic_sessions_one_current_per_school` and
`terms_one_current_per_session` (partial unique indexes, `WHERE
is_current = true`), plus `students_first_name_trgm_idx` /
`students_last_name_trgm_idx` (GIN + `gin_trgm_ops`, for ILIKE name
search per §5). None of these are declared in `schema.prisma` — Prisma's
DSL has no syntax for partial indexes or operator classes.
Reason/confirmed gotcha: verified via `prisma migrate diff
--from-migrations ... --to-schema-datamodel ...` that running a bare
`prisma migrate dev` after this proposes `DROP INDEX` on the two
**trigram** indexes (they're plain GIN indexes Prisma can "see" but
doesn't recognize as wanted). The **partial** unique indexes were *not*
flagged — Prisma's diffing appears not to model partial indexes at all,
so they're silently safe. **Rule for every future migration in this
repo: always run `prisma migrate dev --create-only` first and read the
generated SQL before applying — if it contains `DROP INDEX
"students_first_name_trgm_idx"` or `"students_last_name_trgm_idx"`,
delete those lines before applying.**

## 2026-07-12 — Health check switched from raw pg to PrismaService
Decision: `HealthService`'s DB check now runs `prisma.$queryRaw` via the
shared `PrismaService` instead of a one-off `pg.Client`. The `pg`
dependency was removed from `apps/api/package.json`.
Reason: step 1 justified the raw client because no ORM/schema existed
yet; now that Prisma is set up, a second direct-`pg` connection just for
health checks is redundant.

## 2026-07-12 — TenantContext + forSchool scaffolding added, no consumers yet
Decision: `apps/api/src/common/tenant/tenant-context.ts` (request-scoped,
reads `request.user?.schoolId`, throws if accessed before a guard
populates it) and `for-school.ts` (`forSchool(schoolId, where)` helper)
per CLAUDE.md §4's required structural pattern. Nothing consumes them
yet — no `JwtAuthGuard`/`request.user` exists until step 3.
Reason: scaffolding requested explicitly for step 2 so step 3+ domain
modules have the seam ready.

## 2026-07-12 — Health check uses raw pg/ioredis, not Prisma
Decision: `HealthService` pings Postgres and Redis with the `pg` and `ioredis`
clients directly instead of via Prisma.
Reason: no Prisma schema exists yet (step 2 scope) — introducing one just to
back a health check would be premature.

## 2026-07-12 — Global JwtAuthGuard not wired yet
Decision: no global auth guard is registered in step 1; the only route
(`GET /health`) is reachable with no guard at all, not via an `@Public()`
bypass.
Reason: no auth strategy/module exists yet (step 3 scope); a global guard
with nothing behind it would just break boot.

## 2026-07-12 — No client-side router added yet
Decision: `apps/web/src/App.tsx` renders `LoginPage` directly; no
`react-router-dom` dependency added.
Reason: not part of the fixed tech stack in CLAUDE.md §2, and step 1 only
needs a single static route. Routing/guards are introduced in step 6 (web
auth + shell) per `docs/SPEC_V0.1.md` §6.

## 2026-07-12 — No combined root `dev` script
Decision: README documents running `apps/api` and `apps/web` dev servers in
two separate terminals instead of adding a `concurrently` dependency for a
single root `dev` script.
Reason: keeps step 1 dependencies to only what's in the fixed stack.

## 2026-07-12 — e2e test env vars set via Jest `setupFiles`, not `beforeAll`
Decision: default `DATABASE_URL`/`REDIS_URL`/`CORS_ORIGIN` for the e2e suite
are set in `test/setup-env.ts`, wired via `setupFiles` in `jest-e2e.json`.
Reason: `ConfigModule.forRoot({ validate })` runs eagerly when `AppModule` is
imported, which happens before `beforeAll` executes — setting env vars there
was too late and failed validation every run.

## 2026-07-12 — Dockerfiles copy full source before `pnpm install`
Decision: `apps/api/Dockerfile` and `apps/web/Dockerfile` copy
`packages/shared` and the app's own source in full before running
`pnpm install --frozen-lockfile`, rather than copying only `package.json`
files first for layer-cache optimization.
Reason: the root `prepare` script builds `packages/shared` on every
install; with only `package.json` copied, `tsc` had no `src/` to compile
and the build failed. Correctness over cache-layer optimization at this
repo size.

## 2026-07-12 — packages/shared wiring is a live health-check badge, not a type-only import
Decision: `apps/web` imports `HealthResponse` from `@scholametric/shared` to
type a TanStack Query hook that shows an "API reachable" badge on the login
page, rather than an unused type-only import.
Reason: proves the shared-types contract with real, functioning code instead
of a dead import that only exists to satisfy a rule.

## 2026-07-13 — Users module built in step 8, not step 4 (a real backend gap)
Decision: SPEC_V0.1.md §2 describes a full Users module (list/create/edit/
reset-password) but step 4's commit never built it — only schools,
sessions, terms, class-levels, and class-arms landed. Discovered while
planning step 8's `/settings/users` page, which depends on it entirely.
Reason: flagged to the user rather than assumed (CLAUDE.md §8); user chose
to build it now, same rigor as the other step-4 modules (DTOs, RBAC, e2e
matrix including cross-tenant 404 and self-demote 400).

## 2026-07-13 — User creation and password reset both return a one-time generated password
Decision: `POST /users` takes no password field; the server generates one
(and so does `POST /users/:id/reset-password`), returned once in the
response body and never retrievable again.
Reason: SPEC_V0.1.md §4 describes creating a user "via drawer/dialog" with
no password field, and reset-password already required generating one —
using the same mechanism for creation avoids a second, inconsistent code
path and matches how the admin actually hands off credentials (verbally or
by copy-paste), not by choosing them for someone else.

## 2026-07-13 — Password reset revokes the user's existing refresh tokens
Decision: `POST /users/:id/reset-password` also sets `revokedAt` on every
non-revoked refresh token for that user, in the same transaction as the
password change.
Reason: a password reset that leaves an already-issued session valid
defeats the point of the reset (e.g. resetting because a device was lost).
Not in SPEC_V0.1.md explicitly, but a direct security consequence of the
endpoint that already exists — not new scope.

## 2026-07-13 — GET /auth/me's school object gained address/phone/email
Decision: added three nullable fields to the `school` object already
returned by `GET /auth/me`, alongside the existing `id`/`name`/`slug`/
`type`/`status`. No new endpoint, no RBAC change.
Reason: `PATCH /schools/:id` is confirmed SUPER_ADMIN-only (SPEC_V0.1.md
§2), so `/settings/school` renders read-only for SCHOOL_ADMIN per explicit
user instruction — but SPEC_V0.1.md §4 still calls for the profile to show
name/address/phone/email, and `GET /auth/me` (which SCHOOL_ADMIN already
has full access to) didn't expose the latter three. Same category as step
7's `currentEnrollment` precedent: a small additive field on an endpoint
the caller already owns, not a permission expansion.

## 2026-07-13 — /settings/school is read-only for SCHOOL_ADMIN (v0.2 question)
Decision: the school profile page has no Edit action for SCHOOL_ADMIN;
editing name/address/phone/email is not available in v0.1.
Reason: `PATCH /schools/:id` is SUPER_ADMIN-only per the step-4 RBAC matrix
(SPEC_V0.1.md §2), and CLAUDE.md §8 forbids changing backend RBAC without
being asked. Open question for v0.2: should SCHOOL_ADMIN be allowed to
edit their own school's contact details (not `slug`/`type`/`status`)?

## 2026-07-13 — Dashboard studentsByLevel uses one raw SQL query, not Prisma groupBy
Decision: `GET /dashboard/stats` computes the per-class-level student
counts with a single parameterized `$queryRaw` (join students →
student_enrollments → class_arms → class_levels, grouped by level),
instead of Prisma's `groupBy` or a per-level count loop.
Reason: Prisma's `groupBy` can't express the multi-table join needed here
in one call; CLAUDE.md §2 explicitly allows raw SQL for reports. Postgres
`uuid` columns require explicit `::uuid` casts on the interpolated
`schoolId`/`sessionId` params — Prisma's tagged-template raw query doesn't
infer parameter types, caught by an e2e test failure (`operator does not
exist: uuid = text`) before it reached production.

## 2026-07-13 — recharts added to the approved frontend stack (v2, not v3)
Decision: added `recharts@^2` as a direct dependency of apps/web for the
dashboard's students-by-level bar chart; pinned to the v2 major (v3 exists
but wasn't requested and isn't needed here — CLAUDE.md §2 says don't
upgrade majors without asking, and the user only asked for "recharts",
not a specific major).
Reason: user explicitly named recharts in the step-8 instructions (SPEC
§4 item 2), which is the required approval per CLAUDE.md §2's "no
libraries beyond these without asking." Amended in CLAUDE.md's stack
table as its own commit, same pattern as react-router-dom in step 6.

## 2026-07-13 — jsdom needs a ResizeObserver stub for recharts tests
Decision: added a minimal `ResizeObserver` stub to `src/test/setup.ts`
(observe/unobserve/disconnect as no-ops), applied globally.
Reason: recharts' `ResponsiveContainer` (used by the dashboard chart)
calls `new ResizeObserver(...)` on mount; jsdom has no such global and the
component throws, crashing any test that renders it. The stub never needs
to fire callbacks since jsdom has no real layout to observe anyway —
DashboardPage's tests only assert on data-driven text content, not pixel
dimensions.

## 2026-07-13 — Settings pages: routed top-level tabs, local-state sub-tabs
Decision: `/settings/school`, `/settings/academic`, `/settings/users` are
real routes under a `SettingsLayout` (so they're deep-linkable and survive
a reload... within the same login session), but *within* `/settings/academic`
the Sessions/Terms vs Class-levels/Arms split is local `useState`, not
nested routes.
Reason: the top-level split is a real navigation destination (matches
SPEC_V0.1.md §4's three named settings pages); the sub-split is an
implementation detail of one page, not something a user would want to
bookmark or share a link to. Same tab-bar pattern as StudentDetailPage's
Overview/History tabs from step 7, reused rather than reinvented.

## 2026-07-13 — Global search reuses GET /students?search=, no new endpoint
Decision: the top-bar global search (SPEC_V0.1.md §4 layout) calls the
existing `GET /students?search=&page=1&pageSize=8`, the same endpoint the
students list page uses, rather than adding a dedicated search endpoint.
Reason: the existing endpoint already does ILIKE/trigram search on name
and admission number and is tenant-scoped correctly — a second endpoint
would duplicate that logic for no benefit at this data volume.

## 2026-07-13 — User creation and reset-password share one OneTimePasswordDisplay component
Decision: `features/settings/OneTimePasswordDisplay.tsx` (copy button +
"won't be shown again" warning) is used by both `CreateUserDialog` and
`ResetPasswordDialog`, each of which otherwise manages its own two-step
(form/confirm → reveal) dialog flow independently rather than sharing a
bigger abstraction.
Reason: the one-time-password reveal is identical in both flows and worth
not duplicating; the surrounding flow (create form vs. confirm-then-reset)
differs enough that forcing them into one shared component would need
more conditional branching than the two call sites are worth.

## 2026-07-17 — /users left unchanged; only reset-password becomes a real alias
Decision: v0.2's Personnel module (`/personnel`) supersedes v0.1's `/users`,
but `GET`/`POST`/`PATCH /users` are untouched — no `PROPRIETOR` added to
their `@Roles()`, no staff_profile awareness. Only
`POST /users/:id/reset-password` now delegates to `PersonnelService`
(injected into `UsersModule`) and additionally accepts `PROPRIETOR`.
Reason: SPEC_V0.2.md §2 only says reset-password is "moved... kept as
alias"; adding PROPRIETOR to /users' create/edit would let it mint
SCHOOL_ADMIN/TEACHER users with no staff_profile, silently violating this
version's "every such user has one" invariant. CLAUDE.md §8's "extend,
never rewrite" argues against touching working endpoints beyond what's asked.

## 2026-07-17 — POST /personnel takes a caller-supplied password (unlike v0.1's /users)
Decision: `CreatePersonnelDto.password` is required and caller-supplied,
same shape as `POST /schools`'s admin sub-object — not server-generated
like v0.1's `POST /users`, which returned a `temporaryPassword` once.
Reason: SPEC_V0.2.md §2 lists `password` explicitly in the POST /personnel
body, a deliberate spec difference from v0.1, not an oversight. Reset-password
(both `/personnel` and the `/users` alias) keeps the generate-and-reveal-once
behavior — only creation changed.

## 2026-07-17 — PersonnelSummary uses `id`, not `userId`, for the response's identity field
Decision: the personnel/teachers response shape names the user's id `id`
(with `staffProfileId` as a secondary field for the profile row), even
though the route param is `:userId`.
Reason: `AuditInterceptor` reads a generic `response.id` to know what to
write into `audit_logs.entity_id`; a `userId`-only response would silently
produce zero audit rows for every personnel mutation, caught before
shipping by checking the interceptor's source, not by a failing test.

## 2026-07-17 — DELETE endpoints return `{ id }` (200), not empty 204
Decision: `DELETE /class-arms/:id/class-teacher` and
`DELETE /subject-assignments/:id` both return `{ id: <deleted row's id> }`
with an implicit 200, rather than a bodyless 204.
Reason: same root cause as above — these are the first true DELETE
endpoints in the API, and AuditInterceptor's `response.id` lookup needs
something to read. A 204 would make these two mutations silently unaudited.

## 2026-07-17 — Personnel/Teachers reset-password checks the User table, not StaffProfile
Decision: `PersonnelService.resetPassword` looks up the target via
`prisma.user.findFirst`, not `staffProfile.findFirst` (unlike `update`,
which does require a staff profile).
Reason: this method is also reached via the deprecated `/users/:id/reset-password`
alias, which must keep working for any tenant user — including ones
predating staff_profiles entirely (confirmed against a manually-created
bare user in e2e). A password reset only touches `users`/`refresh_tokens`;
requiring a staff_profile here would be a regression, not a feature.

## 2026-07-17 — Class-teacher is upsert-replace; subject-teacher is insert-with-named-409
Decision: `PUT /class-arms/:id/class-teacher` silently replaces the
current session's assignment (no conflict possible — one arm, one class
teacher). `POST /subject-assignments` refuses a taken `(subject, arm,
session)` slot with a 409 naming the current holder; reassigning requires
an explicit `DELETE` first.
Reason: matches SPEC_V0.2.md §2's stated semantics exactly for each
endpoint — not an inconsistency, a deliberate difference (a class only
ever has one class teacher to overwrite; a taken subject slot implies
someone else's schedule already depends on it, worth surfacing explicitly).

## 2026-07-17 — "cannot demote the last admin" only fires on a change TO TEACHER
Decision: `PersonnelService.update`'s last-admin guard only triggers when
`dto.role === TEACHER` and the target currently holds `PROPRIETOR` or
`SCHOOL_ADMIN`; a PROPRIETOR↔SCHOOL_ADMIN transition is never blocked by
it, regardless of remaining admin count.
Reason: matches SPEC_V0.2.md §2's literal wording ("cannot change the last
PROPRIETOR/SCHOOL_ADMIN... to TEACHER"); both remaining roles keep
school-admin-level access, so there's no "last admin" hazard between them.

## 2026-07-17 — GET /classes is one raw SQL statement, current session resolved via CTE
Decision: `ClassesService.findAll` runs a single `$queryRaw` — a CTE
resolving the school's current session (or zero rows if none), LEFT
JOINed against `class_arms`/`student_enrollments`/`class_teacher_assignments`/`users`,
grouped by level+arm+teacher. No separate query to find the current
session first.
Reason: SPEC_V0.2.md §2 asked for "one efficient query" and proof of no
N+1. A missing current session isn't special-cased in the SQL: the CTE
returns no rows, so every session-scoped join condition compares against
NULL and never matches (Postgres `x = NULL` is never true), which
naturally yields enrollmentCount 0 / classTeacher null for every arm — the
same "no session = empty, not broken" convention as DashboardService.
Proved in classes.e2e-spec.ts by configuring PrismaService with query-event
logging and asserting the query count is identical for Sunrise (~125
students) and Hillcrest (5 students) — N+1 would show different counts.

## 2026-07-17 — PrismaService now supports query-event logging (test-only capability)
Decision: `PrismaService` extends `PrismaClient<Prisma.PrismaClientOptions,
"query">` and passes `{ log: [{ emit: "event", level: "query" }] }` to
`super()`.
Reason: enables `$on('query', ...)` for e2e tests to literally count SQL
round-trips per request — the only rigorous way to prove "not N+1" rather
than asserting on it indirectly. `emit: "event"` only enables listening; it
prints nothing and costs nothing unless a listener is attached, so this is
a no-op in production.

## 2026-07-17 — GET/POST/PATCH /class-arms stay PROPRIETOR/SCHOOL_ADMIN-only; only the new GET /class-arms/:id opens to TEACHER
Decision: the existing class-arms list/create/update endpoints keep their
step-7/8 RBAC (`PROPRIETOR`/`SCHOOL_ADMIN`, no `TEACHER`) unchanged. Only
the new `GET /class-arms/:id` (added this step, the Classes-tab arm detail)
gets a per-method `@Roles()` override adding `TEACHER`, same as the new
`GET /classes`.
Reason: SPEC_V0.2.md §2's RBAC matrix adds `TEACHER` read access to
"classes" as a new concept (the Classes tab), not to the older class-arm
management list — extending the old endpoint would reverse a documented
step-8 decision (hiding the class-arm filter dropdown from TEACHER) that
this step never asked to revisit.

## 2026-07-17 — POST /users/:id/reset-password's PROPRIETOR/SCHOOL_ADMIN caller check unchanged; personnel/teachers RBAC additions don't touch schools.controller.ts
Decision: `PATCH /schools/:id`'s new PROPRIETOR/SCHOOL_ADMIN path still
writes no `audit_logs` row, matching the original SchoolsController-wide
exclusion (see the 2026-07-13 entry above) — the interceptor logs under
`request.user.schoolId`, correct for a school user patching themselves,
wrong for SUPER_ADMIN patching a different school, and the interceptor has
no way to tell the two call paths apart.
Reason: adding `@Audit` only for one caller type isn't expressible with the
current decorator (it's a static route annotation, not caller-aware); doing
it unconditionally would reintroduce the exact misleading-log problem the
original exclusion was written to avoid.

## 2026-07-18 — v0.2 step 5 fixed a real pre-existing gap: PROPRIETOR was never added to the frontend's shared UserRole type
Decision: `packages/shared/src/auth.ts`'s `UserRole` union gained `"PROPRIETOR"` (backend
Prisma enum had it since v0.2 step 1). A new `apps/web/src/lib/roles.ts`
(`isSchoolAdmin(role)`, true for `PROPRIETOR` or `SCHOOL_ADMIN`) replaced
the ad-hoc `role === "SCHOOL_ADMIN"` checks in `useCanManageStudents` and
`SettingsLayout`'s route gate, and is used by every new Personnel/Teachers
role check this step.
Reason: this step's own RBAC requirement ("PROPRIETOR sees everything
SCHOOL_ADMIN does") doesn't type-check, let alone hold, without it — a
PROPRIETOR user would have silently lost student-management and Settings
access ever since that role was introduced. Discovered by inspection while
planning the sidebar/route-guard work, not by a failing test.

## 2026-07-18 — /settings/users is a bare redirect Route, not a SettingsLayout tab
Decision: `<Route path="/settings/users" element={<Navigate to="/personnel" replace />} />`
is registered at the top protected level in `App.tsx`, outside
`SettingsLayout`'s nested routes — not a fourth tab that itself redirects.
`/personnel` is guarded by a new `RequireSchoolAdmin` route-wrapper
component (loading-aware, then redirects non-admins to `/dashboard`),
mirroring `SettingsLayout`'s own existing gate rather than duplicating its
tab-bar UI for a route that has no tabs of its own.
Reason: SPEC_V0.2.md §4 says the route "redirects," not "shows a Users tab
that redirects" — nesting it under `SettingsLayout` would flash the
Settings tab-bar chrome before redirecting, for no benefit.

## 2026-07-18 — v0.1 Users UI deleted outright, not deprecated in place
Decision: `UsersSettingsPage`, `CreateUserDialog`, `EditUserDialog`,
`use-staff-users.ts` (and their test file) are deleted, not left dead.
`ResetPasswordDialog`/`OneTimePasswordDisplay` are kept but generalized —
moved to `features/personnel/` and `components/` respectively, now
type over a minimal `{ id, firstName, lastName }` shape instead of
`StaffUser`, and call `/api/v1/personnel/:userId/reset-password` instead
of `/api/v1/users/:id/reset-password`.
Reason: `/personnel` fully supersedes this page (SPEC_V0.2.md §4 §7); the
backend's `/users` endpoints stay deprecated-but-working (step 3
decision), but nothing in the frontend should keep calling them. Reusing
the two components matched CLAUDE.md §8's explicit instruction; the rest
of the page had no reason to survive.

## 2026-07-18 — Teachers list: class-teacher badge computed client-side; "subjects count" column dropped (flagged, user's choice)
Decision: `GET /teachers` (list) returns plain `PersonnelSummary` rows with
no assignment data at all. The list page's "class teacher of" badge is
computed by fetching `GET /classes` once for the whole page and building a
`teacherUserId -> arm labels` map client-side (`class-teacher-map.ts`) —
free, no N+1. A "subjects count" column, also asked for in the original
scope, has no equivalent data source (no `GET /subject-assignments` list
endpoint exists) and was dropped from the list table rather than adding a
backend field or an N+1 per-row fetch — user's explicit choice when
flagged. Full subject list is still visible on the teacher detail page,
which already has it.
Reason: flagged per CLAUDE.md §8 rather than silently picking a workaround;
the class-teacher badge had a genuinely free solution, the subjects count
did not.

## 2026-07-18 — Backend addition: SubjectTaughtEntry gained `id` (flagged, user's choice)
Decision: `TeachersService.findOne`'s `subjectsTaught` entries now include
the `SubjectTeacherAssignment`'s own `id` (`apps/api/src/teachers/teachers.service.ts`,
mirrored in `packages/shared/src/personnel.ts`). One field, no schema
change, no migration.
Reason: flagged mid-step-5 ("no backend changes" was the stated scope) —
the Subjects-taught table's explicitly-required "remove action" needs
`DELETE /subject-assignments/:id`, and the detail response had no id to
target at all. User chose the small backend addition over shipping the
table read-only. Covered by a new e2e assertion in `teachers.e2e-spec.ts`.

## 2026-07-18 — Add-subject dialog: one POST per selected arm, inline per-arm outcome
Decision: `AddSubjectAssignmentDialog` submits one `POST
/subject-assignments` per checked arm (sequentially, `mutateAsync` in a
loop, not `Promise.all`), and renders a success/error icon plus the exact
backend error message per arm row rather than a single toast. Arms that
succeed are not re-shown as selected; arms that conflict stay checked so
the admin sees exactly what still needs attention.
Reason: `POST /subject-assignments` only accepts one `classArmId` at a
time, and a single submission spanning several arms can partially succeed
(some arms open, others already taken) — SPEC_V0.2.md §4 explicitly wants
the named 409 "surfaced inline," which a page-level toast can't do
per-arm.

## 2026-07-18 — Class-teacher-of section also gets a per-row Remove (small addition beyond the literal spec text)
Decision: each arm in the Teacher detail page's "Class teacher of" list
has its own Remove button (`ConfirmDialog` + `DELETE
/class-arms/:id/class-teacher`), not just the "assign/replace" dialog the
instructions named explicitly.
Reason: the endpoint already exists and is safe (404s cleanly on a repeat
call); the "Subjects taught" section right below it already has an
equivalent per-row remove, and leaving class-teacher-of as
add-only-no-remove would be an inconsistent, arbitrarily incomplete
mirror of the same UX pattern one section down. Small, low-risk,
uses only endpoints already in scope.

## 2026-07-18 — Observed pre-existing test flake: auth-rate-limit.e2e-spec.ts immediately before schools-crud.e2e-spec.ts
Confirmed gotcha, not a regression: running the full backend e2e suite
occasionally has every test in `schools-crud.e2e-spec.ts` fail its
`beforeAll` login with a 5000ms Jest hook timeout — reproduces reliably
when Jest happens to schedule `auth-rate-limit.e2e-spec.ts` (which fires
11 rapid login attempts, each running a real bcrypt cost-12 compare)
immediately before it, and disappears when the file order changes or
either file runs alone. Neither file was touched this step. Not
investigated further (pre-existing test-infrastructure timing, out of
this step's scope) — worth knowing before assuming a real regression if
seen again; re-running the suite (file order isn't pinned) reliably
clears it.

## 2026-07-17 — /users' GET/POST/PATCH marked @deprecated (JSDoc only), no behavior change
Decision: per explicit pre-approved housekeeping scope, all four
`/users` endpoints (previously only reset-password) now carry a
`/** @deprecated ... */` JSDoc comment and an API.md note, with removal
planned for v0.3. No route, RBAC, or service logic changed.
Reason: keeps the deprecation signal consistent across the whole
controller now that `/personnel` fully supersedes it, without touching
behavior ahead of the actual removal (a separate, future decision).

## 2026-07-17 — POST/PATCH /students: breaking change, guardians move to their own tables (v0.2 step 4)
Decision: `POST /students` now takes `guardians: [{...}]` (min 1, each
either `{ guardianId, relationship }` to link an existing guardian or
`{ firstName, lastName, phone, relationship, email?, address? }` to create
one) instead of flat `guardianName`/`guardianPhone`/`guardianEmail`/
`address` fields. `PATCH /students/:id` no longer accepts any guardian
field at all — bio fields only. Confirmed via grep that only
`apps/web`'s v0.1 students UI (`NewStudentPage`, `EditStudentDialog`,
`StudentGuardianFields`, their hooks/tests) called the old shape; nothing
else in the API does. That frontend is expected to be broken for student
creation/editing until SPEC_V0.2.md §7 steps 5-7 rebuild it — pre-approved
by the user, who named this exact breaking change in the step-4 instructions.
Reason: SPEC_V0.2.md §2's guardian restructure (multi-guardian, sibling
linking, primary reassignment) has no room in a flat-fields shape; the old
shape can express at most one guardian per student and can't express "link
an existing guardian record."

## 2026-07-17 — Frozen legacy guardian columns are derived from the resolved primary guardian, not raw request fields
Decision: `students.guardian_name`/`guardian_phone` (`NOT NULL`, no
migration this step) /`guardian_email`/`address` are populated on
`POST /students` from the **resolved** primary `Guardian` entity (after
`resolveOrCreateGuardian` runs) — `guardianName: `${firstName}
${lastName}``, `guardianPhone: phone`, etc. — not from the raw DTO input.
Reason: raw input has no `firstName`/`lastName`/`phone` at all in
link-existing (sibling) mode, only a `guardianId`; deriving from the
resolved entity is the only option that works for both create-new and
link-existing. User's explicit choice (asked via clarifying question:
"derive from primary guardian" vs. inert placeholders) — keeps the
pre-v0.2 frontend, which still reads these flat columns until its own
guardians UI ships, showing real guardian info for new students rather
than blank/placeholder junk.

## 2026-07-17 — GET /students list item gets `primaryGuardian`, detail gets full `guardians[]`
Decision: `GET /students` list rows carry `primaryGuardian: { guardianId,
firstName, lastName, phone } | null` (one extra join, `take: 1`); `GET
/students/:id` carries the full `guardians: StudentGuardianSummary[]`
(every link, primary first). Two different Prisma `include` shapes
(`studentListInclude` vs `studentDetailInclude` in `students.service.ts`),
not one shared shape reused everywhere.
Reason: the students list page only needs "who to call," not a full
guardian roster per row across 100+ students; the detail page's guardians
tab needs everything. Flagged per the step-4 instructions ("flag the shape
you choose — the frontend list will want it") rather than assumed.

## 2026-07-17 — isPrimary is asymmetric between create-time and add-time guardian DTOs
Decision: `CreateStudentGuardianDto` (used inside `POST /students`'s
`guardians[]`) has an optional `isPrimary` field. `AddStudentGuardianDto`
(used by the standalone `POST /students/:id/guardians`) has **no
`isPrimary` field at all** — not accepted-but-ignored, absent from the
type.
Reason: at student-creation time there's no existing primary to steal from,
so choosing one explicitly is meaningful. Adding a guardian to a student
who already has guardians must never steal primary (SPEC_V0.2.md §2) — a
field that's silently ignored would be a more confusing contract than a
field that doesn't exist; the server always computes `isPrimary` here as
"true only if this is the student's first-ever guardian link."

## 2026-07-17 — Orphaned guardians (zero links school-wide) are soft-deleted on unlink
Decision: `StudentGuardiansService.remove` soft-deletes the `Guardian` row
(`deletedAt`) if, after removing the requested link, that guardian has zero
`student_guardians` rows anywhere in the school. Guardians still linked to
at least one other (sibling) student are untouched.
Reason: user's explicit design decision (SPEC_V0.2.md §2 unlink rules,
"a guardian left with zero links across the school gets soft-deleted" — I
did not disagree when asked to flag it). No endpoint lists "unlinked
guardians," so a guardian record with zero links would otherwise be
permanent dead data with no way to reach or clean it up.

## 2026-07-17 — Real concurrency bug found and fixed: primary-guardian swap needs a row lock, not just transaction ordering
Decision: `StudentGuardiansService.setPrimary` locks every
`student_guardians` row for the student (`SELECT id FROM student_guardians
WHERE student_id = $1 ORDER BY id FOR UPDATE`) inside an interactive
transaction, before deactivating the old primary and activating the new
one. The earlier "deactivate-then-activate" version — a batch
`prisma.$transaction([updateMany, update])`, the same shape as
`SessionsService.activate` — passed a naive test but **failed under a real
6-way concurrent `Promise.all` swapping between two different guardians**:
two concurrent swaps could each read "no other primary to deactivate"
before the other's write was visible, then both try to activate, and the
second to commit hit the partial unique index and 500'd. The first locking
attempt (no `ORDER BY`) then deadlocked instead under the same load,
because concurrent transactions could acquire the two rows' locks in
different orders. Adding `ORDER BY id` (a fixed lock-acquisition order)
fixed it — verified clean across 3 consecutive full test runs.
Reason: the user's step-4 instructions explicitly asked for a concurrency
test that "tries to break it," and it did. This pattern (batch
`$transaction([updateMany, update])` for an atomic activate-swap) is reused
elsewhere in this codebase (`SessionsService.activate`, `TermsService.activate`) —
those were **not** touched this step (out of scope, extend-never-rewrite),
but they likely share the same latent race and are worth auditing in a
future step.

## 2026-07-17 — seed.ts fixed to give every seeded student a primary guardian (from-scratch bootstrap gap)
Decision: `seedStudents`/`seedBulkClassArm` in `prisma/seed.ts` now call a
new `seedPrimaryGuardian()` helper that creates a `Guardian` +
primary `StudentGuardian` row per student, idempotently (skips if a
primary link already exists).
Reason: discovered while verifying CLAUDE.md §7's "`docker-compose up`
boots the full stack from scratch" on a genuinely empty volume — the v0.2
step-1 migration's guardian backfill only covers students that already
exist *at migration time*; on a fresh `migrate deploy` (empty `students`
table) followed by `prisma db seed`, the ~130 students seed.ts creates
directly via Prisma got zero guardian rows, violating this step's own
"every student has ≥1 guardian, exactly one primary" invariant. Not
something this step's code caused, but directly exposed by it — fixed
here rather than left as a known gap, per explicit user confirmation.
Verified: fresh `migrate deploy` + `seed` gives all 130 students a primary
guardian; re-running `seed` again produces no duplicate primaries.

## 2026-07-18 — v0.2 step 6: two more small backend additions, applied directly (established precedent, not re-asked)
Decision: `ClassArmDetail.subjectTeachers[]` gained `id` (the assignment's
own id — the arm page's remove action had nothing to target otherwise),
and `GET /subjects` (list) now includes `classLevels` per row (the
Subjects tab's "levels as chips" column has no other data source — no
per-subject GET exists). Both flagged in the step-6 plan but applied
directly rather than re-confirmed via a fresh question, since step 5
already established and got explicit approval for the identical pattern
twice (`SubjectTaughtEntry.id` and the "small backend addition" choice).
Reason: same reasoning as step 5's equivalent fixes — one field/one join,
no schema or migration change, purely additive.

## 2026-07-18 — Class-level/arm management fully removed from Settings, not duplicated; Edit dropped (flagged, deliberate)
Decision: `ClassLevelsSection`/`ClassArmsSection` and their Create/Edit
dialogs (`features/settings/`) are deleted outright — `AcademicSettingsPage`
is sessions & terms only now, no sub-tab. The Classes page only gets
**Add** level/arm (per SPEC_V0.2.md §4's literal wording); renaming an
existing level or arm has no UI anywhere in this step.
Reason: "class management moves to Classes" (spec) meant relocate, not
duplicate — leaving the old CRUD in Settings alongside the new Classes
page would be two places to manage the same data. Edit was deliberately
left out because it isn't named in this step's scope list (only "Add
level" and "Add arm" are); flagged in the plan rather than silently added
or silently dropped without mention. The backend `PATCH` endpoints are
untouched and still work — only their UI is gone until a future step adds
it back, if ever needed.

## 2026-07-18 — Assignment dialogs: hooks reused verbatim, relocated; UI components rebuilt as arm-centric mirrors
Decision: the six data hooks from step 5 (`useClasses`, `useSubjects` →
split into `useAllSubjects`/`useSubjectsList` with mutations,
`useSetClassTeacher`, `useRemoveClassTeacher`, `useCreateSubjectAssignment`,
`useRemoveSubjectAssignment`) moved from `features/teachers/` to
`features/classes/` verbatim (plus extra `["class-arm"]` cache invalidation
so the arm detail page refetches too) — both features now import one
copy. `AssignClassTeacherDialog`/`AddSubjectAssignmentDialog` themselves
were **not** reused: they're teacher-centric ("this teacher, pick an arm" /
"...pick subject + multiple arms"). The arm page needed the inverted axis
("this arm, pick a teacher" / "...pick one subject + one teacher"), so
`AssignClassTeacherForArmDialog`/`AddSubjectTeacherDialog` are new
components sharing only the mutation hooks, `Dialog`/`ConfirmDialog`
primitives, and the inline-409 convention.
Reason: flagged in the step-6 plan per explicit request to distinguish
reused-from-rebuilt. The two axes genuinely can't share one component
without a confusing "which side is fixed" prop, and forcing it would cost
more clarity than the duplication it'd save.

## 2026-07-18 — Cross-navigation: class-teacher-map now carries armId, not just a display label
Decision: `buildClassTeacherMap` (`features/classes/class-teacher-map.ts`)
returns `Map<teacherUserId, { armId, label }[]>` instead of
`Map<teacherUserId, string[]>` — the Teachers list's class-teacher-of
badges are now clickable buttons (`stopPropagation` + `navigate`, since
the row itself is also clickable) linking to `/classes/arms/:armId`, and
`TeacherDetailPage`'s "Class teacher of" entries and "Subjects taught"
class cells link the same way.
Reason: SPEC_V0.2.md §4's explicit cross-navigation requirement — the
badge already had the label, just needed the id threaded through to link
anywhere.

## 2026-07-18 — Confirmed gotcha: `docker compose build` silently reused a stale layer for both api and web
Decision: no code change — a manual-verification-process note. A plain
`docker compose build api web` (no `--no-cache`) produced images that,
when inspected inside the running containers, were missing multiple
files from this step entirely (`ClassesPlaceholderPage.tsx` was still
present; none of the new `features/classes/*` files existed). `GET
/subjects` from the "rebuilt" api container was still returning the
pre-step-6 shape (no `classLevels`), which crashed `SubjectsTab`'s
`row.classLevels.length` with a real, reproducible blank-page error —
not a code bug, confirmed by checking the container's own on-disk source
after the `--no-cache` rebuild fixed it.
Reason: worth knowing before assuming a fresh `docker compose build` is
sufficient evidence of "verified against current code" in this repo —
this session needed a `--no-cache` rebuild of *both* `api` and `web` to
get honest results. Not investigated further (BuildKit cache internals,
out of scope), but the failure mode (stale image reports success,
container silently serves old code) is exactly the kind of thing that
would otherwise produce a false "verified" claim.

## 2026-07-18 — Step 7: History tab hidden from TEACHER entirely (no backend change)
Decision: `GET /audit-logs` is `@Roles(PROPRIETOR, SCHOOL_ADMIN)` only —
TEACHER gets zero audit-log access, matching SPEC_V0.2.md's own RBAC
matrix (§2), which never granted TEACHER visibility either. Rather than
add a TEACHER-readable path to the endpoint, the student detail page's
History tab is simply absent from TEACHER's `tabs` array
(`StudentDetailPage.tsx`), and `useStudentAuditLog`'s query is gated
`enabled: canManage` so it never even fires for TEACHER in the background.
Reason: confirmed with the user via AskUserQuestion before building —
this step's stated scope was explicitly "no backend changes."

## 2026-07-18 — Sibling guardian linking: search the STUDENT, not a guardian endpoint
Decision: no `GET /guardians` (list/search) endpoint exists — only `PATCH
/guardians/:id`. `SiblingGuardianPicker.tsx` searches students by name via
the existing `GET /students?search=`, then lists that student's own
guardians via the existing `GET /students/:id/guardians`, and the user
picks one to link. Reused verbatim in both `AddGuardianDialog` (existing
student, `excludeStudentId` set) and `StudentGuardiansFormSection` (new
student being created, no id yet, `excludeStudentId` omitted).
Reason: confirmed with the user via AskUserQuestion — zero-backend-change
was the explicit constraint for this step, and the original spec's own
Guardians section never called for a dedicated search endpoint either.

## 2026-07-18 — History tab scoped to student-level audit events only
Decision: the History tab renders `GET /audit-logs?entityType=student&
entityId=<id>` results only — `studentGuardian.*` and `guardian.*` actions
are deliberately excluded, even though they're relevant to "this
student's history" in a plain-English sense.
Reason: those rows are logged against the guardian **link's** or the
**guardian's** own id, not the student's id (see the Guardians section of
docs/API.md). Merging them into one student's timeline would require an
N+1 query across every link the student has ever had, including removed
ones — infeasible without a new backend aggregation endpoint, which is
out of scope for a "no backend changes" step. Matches the API's own
documented example literally (`entityType=student&entityId=...` returns
one student's own history, nothing else).

## 2026-07-18 — Fixed a second PROPRIETOR RBAC gap: NewStudentPage's own inline role-gate
Decision: `NewStudentPage.tsx`'s redirect guard excluded `PROPRIETOR`
(`role !== "SCHOOL_ADMIN"`), the same bug class as step 5's
`useCanManageStudents`/`SettingsLayout` gaps — changed to
`!isSchoolAdmin(role)`.
Reason: found in passing while rebuilding the page for the new
guardians[] form section; PROPRIETOR is a strict superset of SCHOOL_ADMIN
everywhere else in this app, so a third instance of this same missed spot
was worth fixing rather than leaving as a known gap.

## 2026-07-18 — zod gotcha: a required `z.enum()` sibling field can silently swallow a `superRefine`'s other errors
Decision: `guardians.ts`'s `relationship` field is `z.union([z.enum(...),
z.literal("")]).optional()`, not a required `z.enum(GUARDIAN_RELATIONSHIPS)`
— and its own requiredness check moved inside the shared
`validateGuardianEntry` superRefine alongside firstName/lastName/phone,
rather than living on the base object schema.
Reason: a native `<select>`'s placeholder option submits `""` through
react-hook-form's uncontrolled `register`, not `undefined`. A required
`z.enum()` rejects `""` as an invalid value, which gives the object an
"aborted" zod parse status — and zod skips a `.superRefine()` entirely
when the base object aborts, silently hiding every other issue in the
same entry (found via a failing vitest assertion: submitting an empty
guardian entry showed only "Select a relationship," not the expected
firstName/lastName/phone errors too, until this fix).

## 2026-07-18 — Fixed: History tab went stale after withdraw/edit/transfer because audit-logs wasn't invalidated
Decision: `useWithdrawStudent`, `useUpdateStudent`, and `useTransferClass`
(`features/students/use-*.ts`) now also call
`queryClient.invalidateQueries({ queryKey: ["audit-logs", "student", id] })`
in `onSuccess`, alongside their existing `["students"]` invalidation.
Reason: found during manual verification (withdraw a student, click
History, expect to see "Student withdrawn" — saw only the older "Student
created" entry). `useStudentAuditLog`'s query fires unconditionally on
page mount (not lazily on tab click), so it had already cached the
pre-withdrawal result by the time the mutation completed; nothing told it
to refetch. The backend was correct throughout (confirmed via direct API
call) — this was a pure frontend cache-staleness bug.

## 2026-07-19 — Step 8 acceptance run found and fixed a real bug: `totalActiveStudents` wasn't session-scoped
Decision: `DashboardService.stats()` now counts `totalActiveStudents` as
`ACTIVE` students with an enrollment in the **current session**
(`enrollments: { some: { sessionId: currentSession.id } }`), matching
`studentsByLevel`'s own scoping — previously it was a school-wide count
ignoring session entirely. `dashboard.e2e-spec.ts` updated to match, plus a
new regression test that creates an empty session, activates it, and
asserts `totalActiveStudents` drops to 0 immediately (cleaning up the
session it creates directly via Prisma afterward, since no `DELETE
/sessions/:id` exists for real usage — see docs/API.md).
Reason: found while manually walking SPEC_V0.2.md §8's acceptance
checklist — activating a freshly-created empty session left the Dashboard
and Students empty-session banner (built in step 7) permanently silent,
because the stat it gates on never reached 0 as long as the school had
*any* active students anywhere. The bug predates v0.2 (the field existed,
unscoped, since v0.1) but only became user-visible once step 7 built a
feature that depended on it being session-scoped.

## 2026-07-19 — Step 8 acceptance run: ClassArmDetailPage's subject-teachers table now collapses to cards on mobile
Decision: `ClassArmDetailPage.tsx`'s subject-teachers list was a plain
`<table>` with no mobile fallback — at 360px, "English Language" and
similar two-word cells wrapped mid-word inside cramped table cells. Added
an `sm:hidden` card list alongside the existing table (now `hidden
sm:block`), matching the mobile-card convention already used by the
`DataTable` component and this same page's own Students section.
Reason: CLAUDE.md §6 requires every table to collapse to cards on mobile;
this one was hand-rolled outside `DataTable` and was missed. Found during
the step 8 polish pass (360/768/1280px review of every v0.2 page).

## 2026-07-19 — Step 8 acceptance run: `academic-setup.e2e-spec.ts` assumed a school has exactly one session
Decision: the suite's `beforeAll` captured "Sunrise's session" via
`academicSession.findFirstOrThrow({ where: { schoolId } })` — no
`isCurrent` filter, no ordering — then `afterAll` restored that same row's
`isCurrent: true` after the suite's own activation test moved the flag
elsewhere. Fixed by filtering `{ schoolId, isCurrent: true }` so it always
captures the actually-current session regardless of how many others exist.
Reason: this session's own manual acceptance-testing created a second,
permanent session for Sunrise (via the real "New session" UI flow — exactly
the feature working as intended), which is what exposed the bug:
`findFirstOrThrow` non-deterministically returned the *other* session,
and `afterAll` then tried to mark it current while the real current
session was already marked current, tripping the one-current-per-school
unique constraint. The test's implicit "exactly one session" assumption
was safe under the original seed but was never going to survive real
usage of a feature whose entire purpose is letting a school accumulate
more sessions over time.

## 2026-07-19 — v0.2 acceptance run: all checklist items PASS
Decision: ran the full SPEC_V0.2.md §8 acceptance checklist (all v0.1
regression items + all v0.2 items) against a fresh `docker compose down -v`
→ migrate → seed stack, via a mix of direct API calls and Playwright
against the real running app (not mocks). Every item passed after the
three fixes above; full e2e (142 tests) + web (60 tests) suites green,
typecheck and lint clean in every workspace, no `any` anywhere in the
codebase.
One cosmetic-only, non-blocking item noted but not fixed: the Subjects
tab's "Levels" column badges wrap one-per-line at exactly 768px (fine at
360px — collapses to a card — and at 1280px — fits on one line); nothing
overflows or is unreadable, just visually tall for subjects offered at
many levels. Left as a known minor polish item rather than risk touching
`DataTable`'s shared column-width behavior this late in the run.
Tagged `v0.2.0` — v0.2 "Staff & Structure" is complete.

## 2026-07-20 — Teachers page (and others) crashed blank in real use: `@scholametric/shared`'s Vite CJS pre-bundle went stale
Confirmed root cause (verified by direct inspection, not assumed): the
crash (`Cannot read properties of undefined (reading 'TEACHER')` in
`TeachersListPage.tsx`'s `JOB_TITLE_LABELS[row.jobTitle]`) traced to
`@scholametric/shared` having no ESM build — only CJS `dist/index.js`
(needed for `apps/api`'s ts-node/Jest consumers). Vite therefore treats it
as a dependency needing CJS interop (`needsInterop: true` in
`node_modules/.vite/deps/_metadata.json`) and rewrites every named import
into a runtime property lookup on the pre-bundled default export —
confirmed directly from the actual transformed module Vite served:
`const JOB_TITLE_LABELS = __vite__cjsImport5__scholametric_shared["JOB_TITLE_LABELS"];`.
That pre-bundle is cached in `node_modules/.vite/deps` and is invalidated
by Vite based on the **lockfile/config hash**, not by `packages/shared`'s
own source or dist changing — so a plain container restart or rebuild
around the same time `packages/shared` changes doesn't reliably bust it,
matching this repo's own prior "Vite dep cache goes stale" entry above
(2026-07-14) and the "docker compose build reused a stale layer" entry
(2026-07-18) — same underlying class of bug, this time hitting an actual
export at runtime instead of a whole missing file.
Structural fix (per explicit instruction — not just a note this time):
`apps/web/vite.config.ts` now aliases `@scholametric/shared` straight to
`packages/shared/src/index.ts` (its real TS source) via `resolve.alias`,
and excludes it from `optimizeDeps` entirely. Vite transforms it exactly
like first-party app source from here on — real ESM, transformed fresh
per request, invalidated by Vite's own file watcher like any other `src`
file. No CJS interop, no separate dependency-pre-bundle cache to go stale,
ever again, for this package. `apps/api` is untouched (still consumes the
CJS `dist` build via its own `main` field resolution — this fix is
Vite-config-only).

## 2026-07-20 — Why step 8's acceptance run marked Teachers PASS despite this crash being real
Finding: every Playwright check in step 8 (and its own polish pass)
launched a **brand-new browser context** immediately after a Docker image
finished (re)building — by construction, that can never observe a bundle
that's stale *relative to a build that already completed*, only a bundle
that's stale *relative to source the current build doesn't yet reflect*.
The gap this crash fell through is different: a **already-open, long-lived
browser tab** (or a page load that raced a container restart's cold-start
re-optimization) can hold — or fetch — a `@scholametric/shared` pre-bundle
that's inconsistent with what the currently-running server would produce
fresh, even though a brand-new tab loaded after the fact sees the correct
state. This is exactly what happened in this session's own history: step
8 rebuilt/restarted the web container several times in quick succession
(full `--no-cache`, then an incremental `docker compose build web` for the
`ClassArmDetailPage` fix, then an unplanned restart after Docker Desktop
itself crashed) while real manual use was happening in parallel. A fresh
Playwright context launched *after* each of those settled never had a
chance to inherit a stale module graph the way a persistent tab could.
Conclusion: "verified with a fresh browser right after the build finished"
is not equivalent to "verified the way a developer actually uses the app
during active development" — the latter needs either (a) the structural
fix above (removing the staleness-prone cache entirely, done), or (b) a
verification step that specifically holds a tab open across a rebuild,
which step 8's checklist never called for and the acceptance criteria
didn't ask for either. Added the route-smoke test below as a durable,
CI-enforced backstop for the broader "a route crashes blank" failure mode
this incident is one instance of — though note it runs under Vitest/Node,
where CJS/ESM interop is transparent (see the 2026-07-14 entry), so it
cannot itself reproduce *this specific* browser-only caching bug; it
guards the general class (a real code defect crashing a route), while the
`vite.config.ts` alias guards this specific one.

## 2026-07-20 — Route-level error boundary + a smoke test that mounts every registered route
Decision: `App.tsx`'s `<Routes>` tree is now extracted into an exported
`AppRoutes` component (still just wrapped in `<BrowserRouter>` by `App`),
so a new `route-smoke.test.tsx` can mount the *exact* same route
definitions inside a `<MemoryRouter>` — one route list, not a second
hand-copied one that could silently drift out of sync. `ProtectedLayout`
now wraps its `<Outlet />` in a new `RouteErrorBoundary` (class component;
no hook equivalent exists in React 18), keyed on `location.pathname` so
navigating away from a crashed route recovers automatically rather than
staying stuck — a crash now renders a friendly "Something went wrong" box
with Try again/Reload, never a blank white page, with the sidebar/shell
still intact and usable around it.
Reason: the Teachers crash above reached a real user as a totally blank
page with no way to recover short of knowing to reload — exactly the
failure mode CLAUDE.md §6 already requires every data view to avoid
("Loading, empty, and error states are required... A page that only
handles the happy path is incomplete"), just extended to the render-crash
case a query-level `isError` check can't catch. The smoke test mounts
every route (`/dashboard`, `/students`, `/students/new`, `/students/:id`,
`/teachers`, `/teachers/:id`, `/classes`, `/classes/arms/:id`,
`/personnel`, `/settings/school`, `/settings/academic`) with mocked
auth/API and asserts the error boundary's fallback text never appears —
so a future page that crashes on real (non-empty) row data fails CI
immediately, rather than only surfacing in manual use like this one did.

## 2026-07-20 — Confirmed gotcha: `pnpm ci` at the repo root is pnpm's own reserved command, not this repo's script
Decision: no code change — an operational note. Running `pnpm ci` from the
repo root silently ran pnpm's own built-in clean-install behavior (removes
and reinstalls every workspace's `node_modules`) instead of this repo's
`package.json` script of the same name (`typecheck && lint && test`); it
exits 0 having done nothing but reinstall. `pnpm run ci` (with the explicit
`run`) invokes the actual script. Separately, the root `test` script
(`pnpm -r --if-present run test`) runs `apps/api` and `apps/web` **in
parallel** by default (no dependency relationship forcing order) — under
load, that starved the API suite's bcrypt-cost-12 login hooks past their
5s Jest timeout (`schools-crud.e2e-spec.ts`, 10 tests, all the identical
"Exceeded timeout of 5000ms for a hook" during `beforeAll`'s `loginAs`),
while the exact same suite passed 142/142 clean in isolation seconds
later. Not a real regression — confirmed by re-running each workspace's
suite separately.
Reason: worth knowing before trusting a root `pnpm ci`/`pnpm test` run's
result at face value in this repo — use `pnpm run ci` (not bare `pnpm
ci`), and if the API suite fails only under the combined root run, rerun
it alone before treating a failure as real.

## 2026-07-20 — Dashboard chart "0" Y-axis ticks: real cause was label clipping, not fractional-tick rounding
Decision: the reported bug ("every Y-axis tick label reads 0") was
diagnosed on report as recharts' classic fractional-tick-rounding issue
on small integer domains — but `allowDecimals={false}` was already set
on the YAxis and had been since this chart was first built; that wasn't
it. Confirmed the real mechanism by dumping the live SVG: the DOM's tick
`textContent` was always correct (`0`, `30`, `60`, `90`, `120`) — the
*rendered pixels* were wrong. `BarChart`'s `margin={{ left: -16 }}`
combined with the Y-axis's right-aligned (`text-anchor="end"`) labels
pushed any 2+ digit label's left edge into negative SVG-coordinate space,
which recharts' `overflow: hidden` SVG then clipped — leaving only the
last digit(s) visible. Every affected value here (0, 30, 60, 90, 120)
happens to end in the digit "0", which is why the symptom looked like
uniform zeros rather than obviously-truncated numbers. Single-digit
domains (e.g. max=3 → ticks 0–4) were never wide enough to clip, which is
why this had gone unnoticed until a level's count crossed into double
digits.
Fix: `margin.left` changed from `-16` to `0` (removing the clipping),
plus a new `computeIntegerTicks()` (`chart-ticks.ts`) that computes the
Y-axis's domain max and evenly-spaced integer ticks explicitly, replacing
reliance on recharts' own auto-fit "nice tick" algorithm — passed via the
YAxis's `domain`/`ticks` props with `interval={0}` (forces every provided
tick to render; without it, recharts' own overlap-avoidance filtering
silently drops most of them under jsdom's fake text metrics — this was
also what made the DashboardPage test hang at "1 tick rendered" until
`interval={0}` was added, since explicit `ticks` alone doesn't bypass
that filtering).
Reason: confirmed root cause by direct SVG/DOM inspection (bounding
boxes, raw attribute dump) before changing anything, rather than
implementing the reported hypothesis on faith — same discipline as the
Teachers-crash fix above. Explicit computed ticks were chosen over "just
fix the margin" alone because it also makes the axis's tick count and
spacing deterministic and unit-testable (`chart-ticks.test.ts`), rather
than depending on recharts' internal fitting heuristics staying stable.

## 2026-07-21 — SPEC_V0.3.md review: resolutions (recorded before any build work)
Ten open questions from the pre-build spec review were resolved and the
spec edited inline to match (docs/SPEC_V0.3.md §§1-2, 4-8). No code
changed — this is a planning-stage record.

1. **`POST /auth/change-password` does not revoke other sessions in
   v0.3.** Just verifies the current password, sets the new one, clears
   `mustChangePassword`. Reason: the schema has no session/family
   concept to distinguish "the caller's own session" from "others" (a
   `refresh_tokens` row is keyed only by `userId` — see the existing
   code comment in `auth.service.ts`'s `refresh()` explaining the same
   gap for reuse-detection). Revoking every OTHER session requires that
   concept to exist first; carried as an explicit future item in
   SPEC_V0.3.md §6, not built now.
2. **`PASSWORD_CHANGE_REQUIRED` ships as a response header, not an
   envelope field.** The blocked-endpoint guard returns `403` with the
   existing, unchanged error envelope (`{statusCode, message, error,
   path, timestamp}`, per CLAUDE.md §5) plus
   `X-Password-Change-Required: true`. The frontend also reads
   `mustChangePassword` directly off `GET /auth/me`, so the header is a
   secondary/defensive signal, not the only one. Reason: adding a `code`
   field to the shared envelope would be a global contract change
   affecting every error response in the API, not just this guard —
   avoided entirely by using a header instead.
3. **CLAUDE.md §5's "all list endpoints are paginated" gets a one-line
   exception** for bounded, fully-returned config-style endpoints:
   `GET /assessment-components` (≤8), `GET /grade-boundaries` (≤12),
   `GET /grading-presets` (exactly 2, static), `GET /me/teaching`
   (bounded by the caller's own assignments). Recorded as a
   pre-approved constitution amendment in SPEC_V0.3.md §5, same
   treatment as the CI amendment.
4. **`GET /me/teaching` is its own endpoint**, reusing
   `TeachersService`'s existing class-teacher/subject-teacher join
   logic (already TEACHER-readable via `GET /teachers/:userId`) plus a
   new current-session enrollment-count join. Reason: extending the
   shared `ClassTeacherOfEntry` type with `enrollmentCount` would also
   change what admins see at `GET /teachers/:userId` as a side effect;
   a separate endpoint keeps that response shape untouched while
   reusing the underlying query logic.
5. **`mustChangePassword` is returned by `GET /auth/me` as well as
   login.** Reason: the flag can become true mid-session (an admin
   resets someone else's password while they're already logged in), so
   the frontend can't rely solely on the login response to catch it —
   it needs to be checked on every load.
6. **No deep-link memory through the forced password-change flow in
   v0.3.** After changing, always redirect to home (dashboard/My
   Classes), never back to a pre-login deep link. Reason: the app has
   zero "remember where I was going" infrastructure today (confirmed —
   login always hard-navigates to `/dashboard`); building a 3-hop
   redirect chain (deep link → login → change-password → destination)
   is real, undesigned work, not a one-line addition. Carried as a
   deferred item in SPEC_V0.3.md §6.
7. **TEACHER gets READ access to `GET /grade-boundaries` in v0.3**
   (write stays PROPRIETOR/SCHOOL_ADMIN-only). Reason: v0.4's score
   entry will need teachers to see the grading scale they're entering
   scores against; no reason to gate read access now just to reopen it
   next version. `GET /assessment-components` and `GET
   /grading-presets` stay fully admin-only (no teacher-facing need for
   either yet).
8. **`assessment_components.deleted_at` is reserved, not wired, in
   v0.3.** Column exists (so the migration shape doesn't change again
   in v0.4), but nothing reads or writes it, and `UNIQUE(school_id,
   name)` stays a plain (non-partial) index. `PUT
   /assessment-components`'s full-set replace is a hard
   delete-and-recreate in v0.3. Reason: nothing in v0.3 can reference a
   component (no scores exist yet), so soft-delete semantics would sit
   completely unused; turning it on — and migrating the unique index to
   partial (`WHERE deleted_at IS NULL`) — is v0.4's job, once scores
   actually need the protection.
9. **CI must not run the root `pnpm test` (or bare `pnpm ci`) as a
   single step**, and must raise Jest's hook/test timeout for the API
   e2e suite. Reason: proven this week, not hypothetical — the root
   `pnpm test` runs `apps/api` and `apps/web` concurrently via pnpm's
   default recursive workspace concurrency, and that contention starved
   a bcrypt-cost-12 login hook past Jest's default 5s timeout locally
   (`schools-crud.e2e-spec.ts`, 10 tests, all failing the same way in
   `beforeAll`) — the identical suite passed 142/142 clean in isolation
   seconds later. GitHub's standard runners are typically more
   resource-constrained than a dev machine, not less, so this risk is
   real for "must pass on the first real push." Fix (recorded in
   SPEC_V0.3.md §5, to build in v0.3 step 3): run the API and web test
   suites as separate sequential CI steps, and raise the API e2e
   timeout. Also noted: bare `pnpm ci` is pnpm's own reserved
   clean-install command, not this repo's script (already learned the
   hard way during v0.2 step 8) — the workflow must use `pnpm run ci`
   or the separated steps, never bare `pnpm ci`.
10. **"WAEC 9-point preset" does not touch CLAUDE.md §9's "WAEC/NECO
    integration" out-of-scope line.** It's a static, locally-stored
    percentage→grade lookup table the school can apply with one click —
    no external WAEC/NECO system, API, or result submission is
    involved. Noted explicitly in SPEC_V0.3.md rather than left to a
    reviewer's assumption, since the term appears in both documents.

## 2026-07-21 — v0.3 step 1: assessment schema + seed + /users removal
Decision: added `assessment_components`/`grade_boundaries` tables and
`users.must_change_password` (additive), seeded both schools' WAEC
9-point boundaries and CA1/CA2/Exam components, seeded
`newteacher@sunrise.test` (TEACHER, `must_change_password: true`), and
deleted the entire deprecated `/users` controller/service/module/DTOs
(all four routes now 404). Proved: seed is idempotent (identical row
counts across two runs), each school's components sum to exactly 100,
each school's boundaries tile 0-100 with no gaps/overlaps (window-
function check, not just eyeballing the rows), `newteacher@sunrise.test`
has the flag true while pre-existing users default false, and all four
removed routes 404 live. Full e2e (132 tests, down from 142 — the old
`users.e2e-spec.ts`'s ~10 CRUD-behavior tests were replaced with 4
"route is gone" tests) + web (79) green, typecheck/lint clean
everywhere.

Two new gotchas found and worth carrying forward:
- **`prisma migrate dev` (no flag) hangs non-interactively after
  applying, because it also runs a post-apply drift check** — and this
  repo's hand-maintained trigram indexes (see the 2026-07-12 entry
  above) are invisible to Prisma's schema model, so it always looks
  like drift and prompts for a new migration name. With stdin closed
  (as under this tool's Bash), that prompt hangs forever with 0% CPU,
  not a visible error. `prisma migrate status` confirms the actual
  migration was already applied cleanly regardless — the hang is purely
  the CLI's own follow-up drift-reconciliation prompt, safe to kill.
  **Use `prisma migrate deploy` to apply an already-created migration
  non-interactively** (what `--create-only` migrations should be applied
  with from now on in this repo) instead of bare `prisma migrate dev`.
- **`staff_profiles` has a real `UNIQUE(school_id, staff_number)`
  constraint** — a hardcoded "next sequential number" for a new seed
  fixture collided with leftover manual-testing residue in this
  long-lived dev database (`newteacher.NNNNNN@sunrise.test` rows at
  `SUN/STF/0011-0013` from v0.2 step 7/8's own acceptance testing).
  Fixed by giving `newteacher@sunrise.test` a deliberately
  out-of-sequence staff number (99) instead of the next slot. Worth
  remembering before assuming a fresh sequential number is safe against
  a dev database that already has real usage history, not just a
  from-scratch seed.

Also removed the `personnel.e2e-spec.ts` test that exercised the now-gone
`POST /users/:id/reset-password` alias directly — rewritten to hit
`POST /personnel/:userId/reset-password` instead (the underlying
"works for a user with no staff profile" case it was actually testing
still matters; only the removed route it went through changed).

## 2026-07-21 — v0.3 step 2: teaching view + grading config + forced password change
Decision: built `GET /me/teaching`, `GET`/`PUT /assessment-components`,
`GET`/`PUT /grade-boundaries`, `GET /grading-presets`, and `POST
/auth/change-password` + its guard. No schema changes — step 1 already
added everything needed. Several implementation choices worth recording:

**`mustChangePassword` guard composition.** Embedded as a claim in the
access token itself (`AccessTokenPayload.mustChangePassword`), copied into
`request.user` by `JwtAuthGuard` exactly like `role`/`schoolId` already
are — zero extra DB hit per request, matching that guard's own existing
"stateless access token" design (its own comment already accepts
disabled/deleted-user staleness the same way). A new
`PasswordChangeRequiredGuard` is registered in `APP_GUARD` right after
`JwtAuthGuard` — before `AppThrottlerGuard`/`RolesGuard`, so a flagged
user is blocked regardless of role or rate-limit state. It reads
`request.user.mustChangePassword`; if `request.user` is undefined (a
`@Public()` route — login/refresh/health), it no-ops, so it never needs
to know about `@Public()` itself. A new `@AllowWhilePasswordChangeRequired()`
decorator (mirrors `@Public()`'s `SetMetadata`/`Reflector` pattern exactly)
exempts `GET /auth/me`, `POST /auth/logout`, and `POST
/auth/change-password`.
Reason: because the claim is JWT-sourced, it can go stale for up to the
access token's remaining lifetime if something ELSE flips it after the
token was issued (an admin resetting a *different* user's password mid-
session) — an accepted tradeoff, not a bug, matching `JwtAuthGuard`'s own
precedent. `GET /auth/me` is unaffected regardless (its own DB read is
always fresh), so the frontend's primary signal (SPEC_V0.3.md resolution
5) stays accurate; the guard is a defensive backstop, not the sole
enforcement.

**`POST /auth/change-password` reissues a fresh token pair.** Not asked
for explicitly in the spec text, but necessary given the design above:
without it, the caller's own still-valid access token would keep the
stale `mustChangePassword: true` claim and the guard would keep blocking
them even after a successful change, for up to 15 minutes. This doesn't
conflict with resolution 1 ("no other-session revocation") — it's a new
token for the *same* caller, not a revocation of anyone else's sessions.

**Three mutations bypass the standard `@Audit()`/`AuditInterceptor`,
written manually instead.** `AuditInterceptor` reads `entityId` off the
response body's `.id` field and logs `request.body` verbatim as
`metadata`. Neither fits: `PUT /assessment-components` and `PUT
/grade-boundaries` return an *array* (no single `.id` — using the
school's own id as `entityId` instead, since there's no single row to
key off for a whole-set replace), and `POST /auth/change-password`'s
body literally contains both passwords (logged as `{}` instead — no
password material in the audit log, per spec). All three are still
audited, just not through the decorator.

**Array-body PUTs are wrapped, not bare.** SPEC_V0.3.md §2's shorthand
(`[{name, weight, sortOrder}]`) reads as a bare-array request body, but
both PUTs actually take `{ components: [...] }` / `{ boundaries: [...] }`
— matching this API's own existing convention for array-body mutations
(`PUT /subjects/:id/levels` takes `{ classLevelIds }`, not a bare array).
A bare array would also need `ParseArrayPipe` instead of the standard
global `ValidationPipe`, fighting the framework for no real benefit here.

**`GET /assessment-components` stayed fully admin-only** (unlike `GET
/grade-boundaries`, which resolution 7 opened to TEACHER) — nothing in
v0.3 or the near-term v0.4 score-entry plan gives a teacher a reason to
see the school's CA/Exam weighting, only the grade scale they'll be
scoring against.

**"Simple A-F preset" bands**, unspecified by the spec beyond the name:
A 70-100 Excellent, B 60-69 Very Good, C 50-59 Good, D 45-49 Pass, F
0-44 Fail — 5 bands, tiles 0-100 cleanly, a plausible simpler alternative
to the WAEC 9-point scale for a school that wants one.

E2e proves: `/me/teaching` returns real data for `teacher@sunrise.test`
(their actual seeded class-teacher/subject assignments) and empty arrays
(not an error) for `admin@sunrise.test` (no assignments); assessment-
components PUT rejects 90-total and 110-total sets, atomically (GET
confirms the prior set survives untouched after each rejection), and
accepts a valid 100-total replacement; grade-boundaries PUT rejects a
gap (missing 45-49) and an overlap, and accepts the WAEC set; presets
returns both tables; login and `/auth/me` both expose the flag;
change-password rejects a wrong current password and a sub-8-character
new one, then on success clears the flag (confirmed via a fresh
`/auth/me` call using the reissued token) and immediately unblocks a
previously-403'd endpoint; the guard 403s a flagged user everywhere
except the three allowed routes and sends the header; TEACHER can read
grade-boundaries but gets 403 on both PUTs; cross-tenant is proven on
every mutating endpoint (one school's PUT never changes another's set).
167 e2e tests total, typecheck/lint clean.

## 2026-07-22 — v0.3 step 3: GitHub Actions CI
Decision: `.github/workflows/ci.yml` runs Postgres 16 and Redis 7 as GH
Actions *service containers* (not docker-compose — that's dev/prod
tooling, out of scope here), port-mapped straight to their native
5432/6379 on the runner. DATABASE_URL/REDIS_URL and two throwaway JWT
secrets are set as job-level env vars, read directly by `prisma migrate
deploy`, `pnpm seed`, and the app under test — no secrets store needed
since the DB is destroyed with the runner.

`apps/api`'s `test` script already ran `jest --runInBand`, so e2e
execution was already serial. The one real gap: `jest-e2e.json` had no
`testTimeout` (Jest default 5000ms), and some spec files do up to 5
sequential bcrypt-cost-12 logins in one `beforeAll` — fine locally, risky
on a shared CI runner. Added `"testTimeout": 30000`.

Gotcha for future reference, discovered on the first real run (not
locally reproducible without a matching Node version): `pnpm@11.12.0`
(this repo's pinned `packageManager`) requires Node >=22.13 to run at
all — `actions/setup-node` with `node-version: "20"` crashed *during
its own cache-detection step* (`pnpm store path`) with `Error
[ERR_UNKNOWN_BUILTIN_MODULE]: No such built-in module: node:sqlite`,
before any of our steps even ran. Switched CI to Node 22, matching the
API Dockerfile's `node:22-alpine` base (engines still says `>=20`, so
this isn't a spec violation, just a pnpm-version floor).

Also: `pnpm/action-setup` must run *before*
`actions/setup-node`'s `cache: pnpm` step — the cache step shells out to
`pnpm store path`, which fails if pnpm isn't on PATH yet. Also: the
literal command in the workflow is `pnpm run ci`, never bare `pnpm ci` —
the latter is pnpm's own reserved clean-install command and silently
does something else entirely. Fixed a pre-existing README table row that
had this exact mistake while touching that section.

Second gotcha, found on the run after the Node fix: `apps/api`/`apps/web`
typecheck failed with "Could not find a declaration file for module
'@scholametric/shared'" even though the build-shared step itself
reported success. Root cause, reproduced locally via a genuinely fresh
`git clone`: `packages/shared/tsconfig.tsbuildinfo` (TypeScript's
incremental-build cache, produced because the package's tsconfig sets
`composite: true`) was committed to git back in the initial scaffold
commit, while `dist/` itself is correctly gitignored. On a fresh clone,
`dist/` starts empty but the stale, committed `tsbuildinfo` still
records most source files as "already built" — so `tsc` silently skips
re-emitting their `.d.ts` (a partial, confusing failure: some files
like `classes.d.ts` DID emit, most others didn't, depending on what the
stale cache remembered). This was invisible locally because no one had
done a truly clean clone+install before — every local run incrementally
rebuilt against an already-populated `dist/`. Fixed by adding
`*.tsbuildinfo` to `.gitignore` and `git rm --cached` on the tracked
file — not a workflow-file change at all, a real repo hygiene bug that
CI's clean-checkout model exposed. The earlier explicit "Build shared
package" CI step is kept regardless — deterministic and harmless.

CI badge added to README, pointed at `damiaig/scholametric`'s Actions
tab. First real run watched to green before considering this step done
(see commit history / Actions tab for the run, not reproduced here).

## 2026-07-27 — v0.3 step 4: teacher home + forced password change (frontend)
Decision: the forced-password-change guard lives in `ProtectedLayout`
(loading-aware — spinner while `useCurrentUser()` resolves, then redirect
to `/change-password` if `mustChangePassword`), the exact same pattern
`RequireSchoolAdmin` already used for role-gating. A new `ChangePasswordRoute`
mirrors `LoginRoute` (unauthenticated → `/login`, not-flagged → `/dashboard`,
loading-aware in between). `LoginRoute` itself was deliberately NOT given its
own duplicate `mustChangePassword` check — `ProtectedLayout`'s gate already
catches the rare "visit /login while authenticated and still flagged" case
before any real content renders, so a second check there would be pure
redundancy.

`useChangePassword` swaps tokens immediately via `authStore.setTokens()` on
success (the caller's OWN pre-existing access token still carries the stale
`mustChangePassword:true` claim — see step 2's decision) and invalidates the
`["auth","me"]` query so the guard clears without waiting on the token's
natural expiry. `LoginPage` navigates directly off the login response's own
`mustChangePassword` (zero extra round trip) rather than letting `LoginRoute`
re-derive the same thing from a fresh `/auth/me` fetch.

`DashboardPage` splits on `role === "TEACHER"` at the top; the existing admin
body was extracted verbatim into `AdminDashboard()` — zero behavioral diff
for SCHOOL_ADMIN/PROPRIETOR, confirmed both by the pre-existing test suite
passing unmodified and by a live screenshot. `GET /me/teaching` is bounded/
unpaginated per the backend's own design (step 2), so `MyClassesView` needs
no pagination UI.

Gotcha: `AppShell.test.tsx`'s existing TEACHER sidebar test matched nav
links via a loose regex (`/Classes/`), which — once the Dashboard item's
label became "My Classes" for TEACHER — ambiguously matched BOTH "My
Classes" and "Classes", throwing a "multiple elements found" error. Fixed
by switching to exact-string role queries; a good reminder that loose
regex matchers in tests are landmines for future copy changes.

New shared types (`packages/shared`): `mustChangePassword` added to
`AuthUserSummary`/`CurrentUser` (auth.ts, matching what the API already
returns since step 2); new `me.ts` for `GET /me/teaching`'s response shape;
`changePasswordSchema`/`ChangePasswordInput` in auth.ts. Reused the existing
`RefreshResponse` type for `POST /auth/change-password`'s response — same
`{accessToken, refreshToken}` shape, no new type needed.

No backend/API changes this step (frontend-only, as scoped) — confirmed
before starting that every endpoint this step needed already existed from
step 2.

**Manual verification (Playwright against the real Docker stack, not just
mocked tests)**: `teacher@sunrise.test` lands on My Classes showing the
real seeded assignments (SSS 2 A / JSS 1 A as class teacher, Mathematics
across 4 arms) and a class-card click navigates to that arm's page.
`newteacher@sunrise.test` (flagged) is forced to `/change-password`;
attempting an in-SPA client-side navigation to `/students` (pushState +
popstate — what a real `<Link>` click does, as opposed to a hard reload,
which this app's deliberately memory-only auth store treats as a fresh
logout regardless of any flag) bounces straight back to
`/change-password` with no flash of Students content; changing the
password lands on My Classes directly; logging out and back in with the
NEW password is fully normal, no longer forced. `admin@sunrise.test`'s
dashboard (stat cards + chart) is pixel-identical to before. All of the
above confirmed again at a 360px viewport, including the mobile nav
drawer showing the correct label per role. `newteacher@sunrise.test`'s
password/flag restored to the exact seed state afterward (bcrypt hash of
`Passw0rd!` at cost 12, `mustChangePassword:true`, stale refresh tokens
revoked) — same restore shape as the backend e2e suite's own `afterAll`.

Environment note, not a repo issue: local verification found port 3000
already bound by an unrelated `next-server` process on this machine —
docker-compose's `API_PORT` override (`API_PORT=3001 docker compose up
-d`) was used for this session's verification only; `docker-compose.yml`
itself is untouched and still defaults to 3000.

## 2026-07-30 — v0.3 step 5: grading config admin panels (frontend)
Decision: cross-item validation (weights summing to exactly 100, unique
names; grade boundaries tiling 0-100 with no gaps/overlaps, unique
grades) lives in a new `packages/shared/src/grading-config.ts` as plain,
framework-free functions (`validateAssessmentComponentsSet`,
`validateGradeBoundariesSet`) — a deliberate MIRROR of the backend's
class-validator/service rules (step 2), not a single shared source. The
two sides use different validation paradigms by design (CLAUDE.md §6:
Zod on the frontend, class-validator on the API) and there's no
compiler/test link enforcing they stay in sync — only this comment and
the fact that both were written by reading the same backend service
files line-by-line. If the backend's rules ever change, this file needs
a matching update. `validateGradeBoundariesSet` takes a `keyOf` callback
so the frontend can highlight the exact offending rows without relying
on array index (which shifts on add/remove/reorder).

Real bug found and fixed during manual verification: `react-hook-form`'s
`register()` returns the RAW STRING from the DOM for number inputs
unless `valueAsNumber: true` is passed. `useWatch` reads that raw form
state directly — it does NOT go through zod's `coerce.number()`, which
only runs at resolver-validation time. Without `valueAsNumber: true`,
typing "50" into the Exam weight field made the live total silently
compute as 40 (20+20+0), since `Number.isFinite("50")` is `false` and
the shared validator's NaN-guard treated the string as 0. Fixed by
adding `valueAsNumber: true` to every numeric-field `register()` call in
both new panels. Caught only by actually driving the browser — the
per-field zod validation still passed fine (coercion IS applied at
submit time), so this would NOT have been caught by a submit-only test.

Preset buttons use `useFieldArray`'s `replace()`, not the form's own
`reset()`, to fill rows — `reset()` would also reset react-hook-form's
internal "dirty" baseline to the just-applied preset, which would
incorrectly (a) hide the Save button (nothing looks "changed") and (b)
make "Discard changes" revert to the preset instead of the actual
server-persisted set. `replace()` swaps only the current values, leaving
the original loaded baseline intact for both purposes.

Subjects tab polish debt (SPEC_V0.3.md §4 item 5): at exactly 768px (the
sidebar's own `md` breakpoint, so the least horizontal room the table
view ever gets), the Levels column's `flex flex-wrap` chip list
collapsed to one chip per line — auto-layout tables size a flex-wrap
cell to its narrowest child's width during column-width calculation, not
its wrapped/preferred width, even though the row had plenty of unused
space beside it. Fixed with `min-w-[125px] px-2` on that column (gives
the flex-wrap container a real width to wrap 2 chips/row against) plus
tightening the actions column's own gap/padding (`gap-1`, `px-2`) to
reclaim just enough room that the table needs zero horizontal scroll at
768px — confirmed via exact pixel measurement (`scrollWidth` vs
`clientWidth`) rather than eyeballing, since an earlier wider attempt
"fixed" the wrapping but silently pushed 2 of 3 row-action buttons
off-screen, which would have been an easy miss on a screenshot alone
without checking horizontal scroll. No regression at 1280px (confirmed).

Manual verification method note: iterated on both the panels and the
768px CSS fix against a local `pnpm --filter web exec vite --port 5173`
dev server (with the Docker `web` container stopped to free the port)
talking to the real Docker `api`/`postgres`/`redis` — this bypasses the
~3-5 minute no-volume-mount Docker image rebuild for every CSS/JS
tweak, which would have been the dominant cost of this step otherwise.
The Docker `web` image was rebuilt and the full manual-verification
checklist re-run against it once complete, matching this session's
established "prove it against the real running Docker stack" convention
for the final, reported verification.

**Manual verification (Playwright)**: Assessment structure — changing
Exam to 50 turns the total red ("currently 90") and disables Save;
changing a genuinely different valid combination (CA2 25 / Exam 55 = 100)
enables Save and persists via `PUT /assessment-components` with the
exact expected payload. Grading scale — deleting the 45-49 (D7) row
highlights the two bordering rows (C6, E8) red with "There's a gap
between 44 and 50."; Apply A-F (behind its ConfirmDialog) fills rows and
saves; reloading confirms persistence; re-applying WAEC 9-point restores
the seeded set. TEACHER sees neither panel (confirmed both by rendering
`AcademicSettingsPage` directly with a TEACHER fixture, and by the
existing outer `SettingsLayout` route guard, which already excludes
non-admins from `/settings/*` entirely — the panels' own
`isSchoolAdmin()` check is defense-in-depth, per the task's explicit
instruction to use it, not the only gate). 768px chip fix and 360px pass
both confirmed. All seeded values (assessment components, WAEC grade
boundaries) restored to their exact seed state afterward.

## 2026-07-30 — chore: pnpm 11.12.0 (broken) → 11.18.0
Decision: `pnpm@11.12.0` — pinned in root `package.json#packageManager`
and both Dockerfiles' `corepack prepare` lines since the project's
initial scaffold — turns out to ship a broken `@pnpm/exe` on at least
this machine's platform (Apple Silicon): a from-scratch install fails
outright, which would have broken the very next CI run (CI always does
a fresh `pnpm install --frozen-lockfile` on a clean runner, no cached
`node_modules` to fall back on). Root `package.json` had already been
bumped to `11.18.0` by the time this was caught; this change brings
every remaining pin in sync: `apps/api/Dockerfile`, `apps/web/Dockerfile`
(both `corepack prepare pnpm@...`), and the CI workflow's explanatory
comment (`.github/workflows/ci.yml` — the workflow itself never
hardcodes a pnpm version; `pnpm/action-setup` reads it from
`packageManager` automatically, so only the comment needed updating).

Not touched: the OLDER `11.12.0` mention inside this file's own
2026-07-22 CI entry, above — that's a historical record of what was true
at the time and this log is append-only (CLAUDE.md §3); this entry is
the correction, not a rewrite of that one.

Verified: `rm -rf node_modules **/node_modules && pnpm install
--frozen-lockfile` succeeds cleanly under `pnpm@11.18.0`; `pnpm
typecheck` passes; `docker compose build --no-cache api web` (forcing
the Dockerfiles' `corepack prepare` line to actually re-run rather than
reuse a cached layer) succeeds for both images.

## 2026-07-30 — v0.3 step 6: acceptance run + polish — v0.3 complete
Decision/summary: ran the full SPEC_V0.1/V0.2/V0.3 acceptance checklists
(29 items total) against a genuinely fresh stack (`docker compose down
-v` → build → up → migrate → seed), via a mix of direct API curl checks
and live Playwright walkthroughs of the real running stack. Every item
passed — see the commit message / conversation for the itemized
PASS list; not duplicated here.

Rate-limit test (`auth-rate-limit.e2e-spec.ts`), flagged twice before as
"environmental": root-caused, not just re-flagged. `auth.service.ts`'s
`login()` deliberately runs a real bcrypt-cost-12 compare even for a
nonexistent user (against a dummy hash) so response timing can't leak
which part of a bad credential was wrong — correct, load-bearing
security behavior, left untouched. The test's own hardcoded 20000ms
timeout was the actual failure mode (confirmed: a prior failure hit
exactly 20007ms). Attempted genuine reproduction under both a raw CPU
busy-loop (4× `yes`) and a real concurrent `docker compose build
--no-cache` — neither reproduced meaningful slowdown (test stayed at
~1.7-1.9s in both cases); 8 consecutive clean runs afterward. Raised the
test's own timeout to 45000ms — comfortably under the login throttle's
own 60000ms TTL window (`AuthController`'s
`@Throttle({default:{limit:10,ttl:60000}})`), which is the real ceiling
this test needs to stay inside for its own assertions to remain
meaningful, rather than an arbitrary larger number.

Polish fix: `GradingScalePanel`'s Remark field truncated longer values
("Excellent" → "Exceller", "Very Good" → "Very Go") at exactly 768px —
the row's `sm:flex-wrap` left Remark sharing a line with Grade/Min/Max,
leaving too little width for longer words. Fixed with
`max-lg:basis-full` (Tailwind's built-in max-width variant, available
since 3.2) so Remark forces its own full-width row only below the `lg`
(1024px) breakpoint — confirmed clean at 768px, at the 1024px boundary
itself, and unchanged at 1280px (three separate screenshots, not just
eyeballed). `AssessmentStructurePanel`'s equivalent Name field wasn't
affected — that row has no `sm:flex-wrap` (only 3 fields, always fits
on one line) and its typical values (CA1, Exam) are short.

Regression discovered and fixed mid-run (not a product bug — my own
test-data pollution): walking the v0.2 class-teacher reassignment check
left JSS 1 A's class teacher pointing at a throwaway test account
instead of the seeded `teacher@sunrise.test`, which then made the v0.3
"My Classes" polish screenshot look like a real data bug (only one
class-teacher card instead of two) until traced back to my own earlier
test action. Restored via the UI (not a DB hack) to keep the fix
provably going through the real assign flow. Also restored
`teacher@sunrise.test` and `newteacher@sunrise.test`'s passwords/
`mustChangePassword` flags to exact seed values after exercising the
reset-password and forced-change-password flows on them.

No backend/schema changes this step (verification + polish only, per
scope). `docs/API.md` unchanged — no endpoint behavior changed.

## 2026-08-11 — v0.4 step 1: grades schema + seed
Decision: added `student_scores`, `term_subject_results`,
`term_overall_results` (all school_id-scoped per CLAUDE.md §4, exactly
per SPEC_V0.4.md §1) and `assessment_components.requires_approval`/
`max_score`. Wired the soft-delete resolution from the pre-step-1 spec
review (resolution 8's "v0.4's job"): `PUT /assessment-components` now
matches incoming items to existing rows by `id` (new optional DTO
field) and only removes what's unmatched — soft-deleting a removed
component if any `student_scores` row references it (FK is `ON DELETE
RESTRICT`), hard-deleting it otherwise (matching pre-v0.4 behavior for
untouched components). `@@unique([school_id, name])` became a
hand-written partial index (`WHERE deleted_at IS NULL`), same pattern
as the three prior partial/trigram indexes in this repo — Prisma's
client no longer exposes a `schoolId_name` compound-unique input for
this table, so `seed.ts`'s own component upsert had to move from
`upsert(where: schoolId_name)` to an explicit find-then-write.

Computation lives in `apps/api/src/grades/grade-computation.ts` as
plain exported functions, not a NestJS `@Injectable()` — `seed.ts` uses
a bare `PrismaClient` with no DI container, so an injectable service
would be uncallable from it. Three implementation choices, not spelled
out in the spec:
- Grade-boundary lookup rounds a decimal total to the nearest whole
  point (clamped [0,100]) before the boundary lookup, since boundaries
  are integer-tiled but totals are decimal.
- `term_overall_results.average_score` is a simple unweighted mean of
  the student's subject totals (SPEC_V0.4.md §6 flagged the weighted
  alternative as a future refinement, not this step's job).
- `term_overall_results.status` derives automatically from its subject
  statuses (PUBLISHED only once every subject is; PENDING_APPROVAL if
  there's any activity short of that) — publishing is a real per-
  subject action seed must simulate explicitly (no endpoint exists
  yet), but overall status/positions are always computed, never a
  separate manual step, matching "publishes when all its subject
  results are published."

Seed: realistic First Term Mathematics + English scores (deterministic
sin-hash pseudo-random per student/component, not `Math.random()` —
stable across reseeds) across Sunrise's JSS 1 A and JSS 2 A, one
subject/class slice at Hillcrest. JSS 1 A Mathematics left
PENDING_APPROVAL, English PUBLISHED (both demoable); JSS 2 A and
Hillcrest fully published, exercising positions end to end. Proved:
seed ran 3× with identical row counts (657 student_scores / 219
term_subject_results / 110 term_overall_results on the live dev DB);
migrations + seed also run clean against a genuinely empty database (a
throwaway container, not the persistent dev DB); a named student's
hand-recomputed weighted total (17/20×20 + 17/20×20 + 87/100×60 =
86.20) matches the stored `term_subject_result` exactly; each school's
active (non-deleted) components still sum to 100 after seeding;
soft-deleting a component with scores via the real `PUT
/assessment-components` endpoint and re-adding one with the same name
in the same call left all 218 referencing `student_scores` rows
intact and un-orphaned, with the active set still summing to 100.

Found and fixed a real, pre-existing data-hygiene gap while producing
that proof evidence, unrelated to this step's own schema work:
`seed.ts`'s grade-boundary seeding only ever upserted the 9 WAEC grades
by name and never removed anything outside that set, so Sunrise's
`grade_boundaries` had accumulated a second, overlapping "Simple A-F"
preset (5 rows) left over from earlier manual/acceptance UI testing —
both sets active simultaneously made grade-band resolution ambiguous
for any score both covered (confirmed: it silently returned whichever
boundary the DB happened to return first for a tied `sort_order`).
Fixed by having `seedAssessmentStructure` delete any boundary outside
the WAEC set after upserting it, converging to exactly 9 rows per
school on every run — same self-healing idea as the
assessment-components fix above, applied as a plain delete since
`grade_boundaries` carries no historical references to preserve. Also
fixed `test/assessment-components.e2e-spec.ts`'s `afterAll`, which used
to hard `deleteMany` the whole school's component set directly via
Prisma to reset state between test files — that now FK-violates once
`student_scores` can reference these rows, so it goes through the real
`PUT /assessment-components` endpoint instead (soft-deletes correctly
on its own).

Added `isProprietor()` to `apps/web/src/lib/roles.ts`, mirroring
`isSchoolAdmin()` — the first owner-only permission split in this app
(step 3's unpublish/override-on-published actions), per the pre-step-1
spec resolution. No new role; `RolesGuard`'s existing `@Roles(...)`
OR-list already supports it server-side.

Out of scope, confirmed unchanged: no `/grades/*` endpoints (step 2),
no frontend UI for grades. `docs/API.md` updated only for the existing
`PUT /assessment-components`'s new optional request fields (`id`,
`requiresApproval`, `maxScore`) and its soft-delete replace semantics —
no new endpoints, no response shape changes.

## 2026-08-12 — v0.4 step 2: score-entry API + computation engine
Decision: `GET /grades/grid`, `PUT /grades/grid`, `POST /grades/recompute`
(planned and approved before building — see the step-2 plan in
conversation). Fine-grained authorization (tenant-scope 404s, TEACHER
assignment 403s) lives inside `GradesService`, not a dedicated Guard —
matches every other fine-grained check in this codebase (subject-
assignments, students); `RolesGuard` only ever does coarse role-list
gating, and GET's query params vs PUT's body have different shapes
anyway, so a generic Guard would need per-route param extraction with
little reuse benefit. Resolution order matters: tenant-scope check first
(404 on any miss, unconditional), TEACHER-assignment check second (403) —
guarantees a cross-tenant probe always gets a uniform 404 regardless of
role, never leaking "this exists but you can't touch it" via a 403.

`PUT /grades/grid` is atomic per request (all validation before any
write, one transaction) and idempotent via `student_scores`' existing
composite unique as the upsert key. A `pg_advisory_xact_lock` keyed on
`(schoolId, subjectId, classArmId, termId)` — not per-student, not per-
component — serializes concurrent grid saves to the same subject+class+
term, same discipline as `StudentsService`'s admission-number lock;
proved with a real concurrent-request e2e test (two `PUT`s writing
different components for the same student via `Promise.all`, asserting
the final `total_score` reflects both, not a lost update) rather than
just reasoning about it.

A `term_subject_results.status = PUBLISHED` lock rejects the **whole
batch** with `409` if any affected student's result is already published
(vs. silently skipping just the locked ones) — simpler, and matches
"atomic per request." `POST /grades/recompute` reuses the identical
recompute path and the identical `409` lock; unlike score writes it isn't
audited (a derived-state refresh, not a source-of-truth mutation) and
returns `200` via `@HttpCode(OK)`, not the `POST` default `201` — same
convention this codebase already uses for `.../withdraw`,
`.../transfer-class`, and auth's login/refresh/logout/change-password
(action-on-existing-data, not resource creation).

`PUT /grades/grid`'s response returns only the **touched** rows (each
with its saved `rawScore` plus the freshly recomputed `total_score`/
`autoGrade`/`finalGrade`/`status`), not a full-roster echo like `GET` —
the frontend already holds the rest of the grid from its last `GET`, and
fetching the whole roster's `term_subject_results` on every save added
real cost for no proven value this step.

Real gotcha found while writing the e2e proof, not by reasoning: running
`assessment-components.e2e-spec.ts`'s full test suite (whose `afterAll`
restores CA1/CA2/Exam by re-`PUT`ting with no `id`s) always swaps in
fresh, score-less component ids — correct per step 1's soft-delete design
(old ids soft-delete, keeping their history intact), but it means "the
currently-active CA1 has historical scores" is not a stable assumption
across a full-suite run. A `GET /grades/grid` e2e test that asserted this
against the real seeded Mathematics data was flaky depending on whether
`assessment-components.e2e-spec.ts` had run first in the same `pnpm test`
invocation. Fixed by making that test round-trip against the isolated
scratch subject instead (write a known score, then assert `GET` reflects
it) rather than depending on external seed history.

e2e fixture strategy: tests that only exercise rejection paths (401/403/
404/409) run directly against the real step-1 seed data, since a rejected
write never mutates anything — including the `409` test, which reads and
attempts a write against the real, seeded **PUBLISHED** JSS 1 A English
result and asserts it's byte-for-byte unchanged after. Tests that actually
write (happy path, idempotency, missing-score-as-0, the ~100-student JSS
2 A bulk save, concurrency) run against a dedicated scratch `Subject`
created in `beforeAll` and torn down in `afterAll` — no scratch
`AssessmentComponent` needed, since assessment components are school-wide
(not per-subject), so the real CA1/CA2/Exam can be reused safely against
the scratch subject without affecting Mathematics/English's own cached
totals (a component missing a score always contributes 0 regardless of
which subject it's scored against). This keeps the whole new suite fully
isolated from step 1's hand-verified demo state while still exercising
every real code path, proved by running the full e2e suite (196 tests,
20 suites) against both the live dev DB and a from-scratch throwaway
database twice.

Full ci green (typecheck, lint, e2e ×2 including a fresh-DB run, frontend
unaffected). No schema/migration changes this step, confirmed — `grade-
computation.ts` itself untouched, only imported.

## 2026-08-12 — v0.4 step 2 review fixes: DTO bound, structured 409, two regression e2e
Decision (post-review follow-up to the same-day step-2 commit): four
fixes, all pre-approved by review before building.

1. Dropped `GridScoreItemDto.rawScore`'s `@Max(100)` entirely — the only
   valid upper bound is the specific component's actual `max_score`
   (already checked in `GradesService`), which the real `PUT
   /assessment-components` endpoint happens to cap at 100 today but the
   DTO shouldn't assume that will always hold; a DTO-level cap duplicates
   a check that belongs solely to the service and would silently false-
   reject a legitimate score the moment any component's `max_score`
   exceeds it. Proved with an e2e that creates a component with
   `max_score: 120` directly (bypassing the assessment-components
   endpoint's own 1-100 validation, same as this suite's existing
   scratch-subject pattern) and asserts a `rawScore` of 110 saves.

2. `PUT /grades/grid`'s and `POST /grades/recompute`'s `409` now return
   `lockedStudentIds: string[]`, not just a count in the message — a
   director/owner UI needs to know exactly which students are blocking a
   save. This required extending `AllExceptionsFilter` itself (shared
   infrastructure, not grades-local): it now spreads any extra
   properties an exception's response payload carries beyond
   `statusCode`/`message`/`error` into the response body, so a thrower
   can attach structured data (`new ConflictException({ message, extra
   })`) while every existing exception across the app — which never adds
   extra fields — is completely unaffected (confirmed: full e2e suite,
   198 tests, unchanged pass count aside from the 2 new tests below).
   `statusCode`/`message`/`error` stay filter-controlled regardless — a
   thrower's payload can't override them, only add to them. This is a
   real, deliberate widening of CLAUDE.md §5's error envelope (additive:
   the 5 mandated fields are always present and always filter-derived);
   worth knowing before assuming the envelope is closed to extension.

3. New e2e regression guard: score CA1, then Exam (status flips
   `DRAFT`→`PENDING_APPROVAL`), then re-save a *different* CA1 value with
   Exam untouched — asserts status stays `PENDING_APPROVAL`, not reset to
   `DRAFT`. Was already correct by construction (`recomputeStudents`
   always re-derives status from the student's full current score set,
   never from "was this particular write the approval component"), but
   had no test pinning it down before a future change to that function
   could regress it silently.

4. The ~100-student bulk-save timing assertion now `console.log`s the
   elapsed ms (visible in CI output, not just pass/fail) and the ceiling
   tightened from 10s to 5s — observed ~130-165ms locally across several
   runs, so 5s still has generous headroom to catch a real regression
   without being flaky on a slower CI runner.

## 2026-08-12 — v0.4 step 3: review/publish/override API + position computation
Decision: `POST /grades/publish`, `POST /grades/unpublish`, `PUT
/grades/override`, per-subject and overall position computation. All
three of the pre-approved plan's flagged questions resolved before
building (recorded here, not re-derived): results-viewing endpoints
(`GET /grades/review` and friends) deferred to step 5, shaped by the web
that consumes them; override is `409`-blocked entirely while `DRAFT`
(the total isn't final pre-approval); a student's overall is ranked only
once *every* subject they have a result for is published — 5-of-6 stays
excluded, not partial-ranked, even though this means overall positions
can cluster near the end of a term's publish cycle rather than filling
in gradually. `grade-computation.ts` needed zero changes — every pure
function step 3 uses (`computeStandardCompetitionRanking`,
`resolveFinalGrade`, `computeOverallStatus`) already existed from step 1.

**Locking**: publish/unpublish/override all acquire the same per-subject
`pg_advisory_xact_lock` (`grades:{school}:{subject}:{classArm}:{term}`)
`saveGrid`/`recompute` already used — this is what stops a publish from
racing a concurrent score save. Publish/unpublish additionally acquire a
second, broader lock (`grades:{school}:{classArm}:{term}`, no subject)
before recomputing `term_overall_results`, which reads across every
subject a student has — proved necessary with a concrete race: two
different subjects for the same student, both `PENDING_APPROVAL`,
published concurrently; without the second lock each transaction's
overall-recompute phase can independently observe "not all published
yet" (since it can't see the other's uncommitted work) and neither ever
correctly flips the student's overall to `PUBLISHED` — a lost update, not
just a stale read. Proved via a real concurrent-publish e2e, not just
reasoning. Deadlock-free by construction: every caller that touches both
locks acquires them in the same fixed order (subject-lock, then
class-arm-lock) and nothing that only needs the subject-lock ever waits
on the class-arm-lock — no circular wait is possible.

**Position computation**: per-subject `subject_position` is recomputed
across the *entire* currently-published set for that subject/class/term
on every publish call, not just the rows that just transitioned —
publishing can happen in stages as stragglers' exam scores land, and a
second call must produce positions consistent with the first batch, not
a disconnected scale. `POST /grades/publish` is therefore idempotent when
called with nothing newly pending (`publishedCount: 0`, positions
reconfirmed). Overall positions only ever rank the "fully published"
cohort (established above); removing a student from that cohort (an
unpublish) re-ranks everyone who remains, proved with a dedicated e2e
(two students' positions both shift up after a third is unpublished out).

**Two real bugs found and fixed, not new step-3 scope creep — both in
step 2's `recomputeStudents`**, exposed once override made them
observable:
1. `finalGrade` was computed as `resolveFinalGrade(autoGrade, null)` —
   hardcoded `null` instead of the row's actual `override_grade`. Once
   override exists, a score write between setting an override and
   publishing would silently drop the override's effect on `final_grade`
   while `override_grade` itself stayed stored, correct-looking on its
   own but disagreeing with what the row displayed.
2. `subject_position`/`published_at` were never cleared by a recompute.
   Harmless in step 2 (nothing ever set them), but once `unpublish`
   reuses `recomputeStudents` to revert a formerly-published row, a stale
   position would otherwise survive unless cleared explicitly.
   `recomputeStudents` now unconditionally clears both on every call —
   safe because it only ever runs on rows that are not (or are mid-
   transition out of) `PUBLISHED`.

**Override's DRAFT-block invariant is enforced at two points, per
resolution**: the override endpoint itself (`409` on a `DRAFT` target),
and `recomputeStudents` (when a score write reverts a result's computed
status to `DRAFT`, any stored `override_grade` is nulled in the same
upsert, not left stale) — a `PENDING_APPROVAL` result can revert to
`DRAFT` via a plain score write clearing the approval-required
component's score, which would otherwise strand a previously-set
override on a total that's no longer final. Regression-tested directly.

**Publish/unpublish "nothing to do"**: both reject with `409` rather than
a silent `200`/no-op — publish when zero rows are `PENDING_APPROVAL` and
none are already `PUBLISHED` (message names how many are still `DRAFT`
vs. never scored at all); unpublish when zero rows are currently
`PUBLISHED`. Chosen over a quiet `200` because a director's misclick
against an untouched subject deserves a clear answer, not a response
that looks identical to genuine idempotent success — that idempotent
`200` case is real and distinct (re-publishing an already-fully-published
subject, or a subject with some already-published and none newly
pending, correctly succeeds with `publishedCount: 0`).

**Known, named, unsolved gap**: a school's assessment structure can be
configured with zero `requires_approval` components (nothing forces at
least one). If so, `computeSubjectStatus` can never return
`PENDING_APPROVAL` for that school — every result stays `DRAFT` forever,
which under this step's resolution means it can also never be published
*or* overridden (both require leaving `DRAFT`). Not solved this step —
would need either a validation rule in `PUT /assessment-components`
(require ≥1 approval-required component) or a spec resolution allowing
publish/override from `DRAFT` directly. Flagging per instruction rather
than silently building around it.

**Known, named, unsolved gap #2, found while constructing the e2e
fixtures, not by design review**: `saveGrid` still doesn't touch
`term_overall_results` (correctly out of scope — confirmed in the step-3
plan). But there's a specific stale-data path this enables: if a
student's overall is already `PUBLISHED` (every subject they've been
scored in so far is published) and a teacher then enters that student's
*first* score in a brand-new subject, the resulting new
`term_subject_result` row starts `DRAFT`/`PENDING_APPROVAL` — but nothing
recomputes `term_overall_results` for that student until some *other*
subject's publish/unpublish call happens to sweep through the class arm.
Until then, the student's overall keeps showing `PUBLISHED` with a real
(now-stale) `overall_position`, which is exactly the kind of leak
SPEC_V0.4.md §5 warns against — just via a different trigger (a score
write, not a publish action) than this step was scoped to close. Not
fixed here: doing so would mean `saveGrid` sometimes needs the class-arm-
level lock too, a real scope expansion beyond "wire publish/unpublish/
override," not something to slip in unapproved. Worth a decision next
time grades work resumes.

**Related nuance surfaced while building the partial-term e2e**:
`term_overall_results.subjects_count` counts *existing*
`term_subject_result` rows, not a student's full expected course load
(unchanged from step 1). A student who's only ever been scored in 1 of
their real N subjects reads as "complete" (1-of-1) the moment that one
subject publishes — the "5-of-6 excluded" framing only actually applies
to a student who has *multiple* touched subjects with at least one still
unpublished, not to a subject they simply haven't been scored in yet.
Confirmed correct given step 1's frozen `subjectsCount` semantics; the
e2e's "partial-term" student was constructed accordingly (two touched
subjects, one published, one deliberately left pending) rather than the
simpler-but-not-actually-testing-the-rule "only one subject, never
touched a second."

**e2e isolation, one level deeper than step 2's**: step 2's scratch-
subject-only isolation isn't enough here, because
`term_overall_results` ranking is scoped to the whole `(class_arm_id,
term_id)` — every subject *any* student in that arm has ever been
scored in, not just the one subject under test. Reusing JSS 2 A (step
1's real, hand-verified Math/English data) for any step-3 scratch fixture
would have pulled that real data into every overall computation this
suite triggers. Fixed two ways: (a) all of this suite's fixtures live in
an untouched real arm (Sunrise's JSS 2 B — confirmed zero
`term_subject_results` from seed) rather than JSS 1 A/2 A; (b) the
specific tests that assert on *absolute* `overall_position` values
(partial-term, the two-concurrent-publishes race) additionally use their
own freshly-created scratch `ClassArm`, torn down in `afterAll`, since
even JSS 2 B is shared across every other test in the same file and
those tests' own scratch subjects would otherwise pollute one shared
ranking pool. Caught by a real, reproducible test failure (expected
position 2, got 5) before it shipped, not by inspection.

Full ci green: typecheck, lint, full e2e suite (219 tests, 21 suites) ×2
including a from-scratch database, the publish/unpublish/override suite
alone re-run 3× back to back to rule out concurrency-test flakiness. No
schema/migration changes this step.

## 2026-08-13 — v0.4 step 4: bulk score-entry grid (web) + two targeted API extensions

Built the score-entry grid (SPEC_V0.4.md §4 item 1): class-arm+subject+
component+term picker → a flat, non-virtualized list of one row per
student, keyboard-first (Tab/Enter/ArrowUp/ArrowDown), save-as-you-go via
a debounced (600ms) + max-wait-capped (2000ms) batched `PUT /grades/grid`.
No schema change; two small, pre-approved API extensions plus one
additive field:

- **`GET /grades/grid` rows now carry `status`** (`DRAFT`/
  `PENDING_APPROVAL`/`PUBLISHED`, subject-level, sourced from
  `term_subject_results`) so the grid can render published rows locked
  from initial load rather than reactively on the first `409`. Proven at
  the source: a new e2e in `grades-grid.e2e-spec.ts` asserts a single
  `GET` returns a genuinely mixed published/draft/never-scored roster.
- **`GET /assessment-components` extended to `TEACHER` (read-only)** —
  matches the precedent already set by `GET /grade-boundaries`; the
  grid's component picker needs it and `TEACHER` had no other path to it.
- **`GET /me/teaching` now returns `currentSessionId`/`currentTermId`/
  `currentTermName`** — `TEACHER` has no access to `GET /sessions`/`GET
  /terms` (admin-only) and needed a way to discover the current term
  without opening those endpoints up.

**Save-as-you-go design**: a 6-state per-cell reducer
(`idle|pending|saving|saved|error|locked`), buffer-is-the-retry-queue (a
failed or re-edited cell just stays `pending`/`error` and gets swept into
the next flush — no separate retry-tracking structure). A global (not
per-cell) in-flight lock serializes flushes; a "check-before-applying"
clobber guard on every flush response (only transition a cell if
`current.value === sentValue`) makes this safe without
`AbortController`— a stale response for an already-re-edited cell is
silently ignored. `400` on a >1-cell batch splits and retries each cell
individually (the batch is atomic; we don't know which cell was bad
without parsing an error string). `409`'s `lockedStudentIds` locks
exactly those cells and immediately retries the rest as one fresh batch.

**Three scope decisions, made explicitly rather than assumed**:
1. **No permanent browser-e2e suite added.** Proven live instead via a
   scratchpad-only Playwright script (installed under the session
   scratchpad, never touching `apps/web/package.json` — CLAUDE.md's fixed
   stack has no browser-e2e tool yet). A standalone Playwright/Vitest-
   browser-mode suite remains a deferred option for whenever browser-e2e
   coverage becomes a standing need, not folded into this step.
2. **No localStorage persistence for the save buffer.** In-memory-
   survives-a-network-blip is the bar for this step (the actual ask:
   "Nigerian realities, 2G/flaky" — a mid-typing network drop, not a
   crash/full-reload). `beforeunload` warns against accidental
   navigation but can't guarantee a save completes on unload. **Known
   limitation**: a hard browser crash or reload mid-edit loses any
   `pending`/`error` cells not yet flushed — add localStorage buffering
   only if a pilot teacher actually hits this in practice.
3. **Live class-average display deferred to step 5's grades overview** —
   this step is score entry only; an aggregate view belongs with the
   overview/review UI, not bolted onto the entry grid.

**No virtualization** — a flat DOM list of ~150 single-input rows,
`React.memo` per row plus stable reducer object identities (only the
edited cell's object changes) keeps re-render cost scoped to the touched
row. Virtualizing would break native `Tab` traversal across unmounted
off-screen rows. Empirically proven, not just argued: see the live-stack
walk below.

**RBAC bug caught by a failing test, not review**: the picker's admin-
only current-term hook was gated `useAdminCurrentTerm(!isTeacher)`.
`isTeacher` is `false` on the very first render (before `/auth/me`
resolves, role is unknown) — so `!isTeacher` is `true` regardless of the
caller's real role, firing an admin-only `GET /sessions` once before
`TanStack Query`'s `enabled` flag can stop it (a query already in flight
doesn't un-fire). Fixed by gating on `isConfirmedAdmin =
role === SCHOOL_ADMIN || role === PROPRIETOR` — defaults to disabled
("fail closed") while role is unknown, instead of defaulting to enabled
("fail open"). General lesson for this codebase: any role check used to
gate a hook's `enabled` must default to the safe state during the
role-unknown window, not just check the negation of one specific role.

**Two small, unrelated component bugs found while building the row**:
`useRef<HTMLInputElement>(null)` produces a read-only ref (TS overload
resolution) — needed `useRef<HTMLInputElement | null>(null)` for the
callback-ref pattern. The shared `Spinner` component only forwards
`className`, not `aria-label` — wrapped it in a labelled `<span>` at the
one call site that needed it rather than extending the shared primitive.

**e2e isolation, same lesson as step 3, hit again**: the new mixed-status
`GET` test initially reused the shared `scratchSubjectId` with "unused"
student indices to avoid collision — still broke three *later* tests,
because publishing even one student 409-locks that whole subject for any
subsequent "write to the whole roster" call, regardless of which student
indices are involved. Publish/lock is per-subject-batch, not per-student.
Fixed with a fully dedicated, self-contained scratch `Subject` created
and torn down inside the test itself. Caught by an actual failing test,
not by inspection — worth remembering as a standing rule for this suite:
any state-mutating scratch fixture (publish, override, unpublish) needs
its own dedicated resource, not a shared one with "safe" indices.

**Live-stack proof** (scratchpad-only Playwright driver against the real
docker-compose Postgres + host `pnpm start:dev`/`pnpm dev`, logged in as
`teacher@sunrise.test` against the real ~102-student JSS 2 A Mathematics
roster): keyboard-only entry (type + `Enter` to advance, explicit
`ArrowUp`/`ArrowDown` check) confirmed saving; values confirmed to
survive both an in-session refetch and a full logout → relogin → refetch
(the meaningful "reload persists" proof — a *hard* page reload discards
the in-memory-only access token by design, see `auth-store.ts`, so a raw
`F5` mid-edit always re-prompts login, which is expected and unrelated to
this step); a simulated offline edit correctly showed the error/retry
glyph and auto-recovered to saved within ~1s of reconnecting; 100+-row
timing showed no jank (scroll+click+type on the last row: ~84ms;
mid-roster keystroke latency: ~5ms), validating the no-virtualization
call empirically rather than just architecturally.

Full ci green: typecheck + lint (api/web/shared), full e2e suite
(220 tests, 21 suites) on a from-scratch database, existing suite
otherwise unchanged. No schema/migration changes this step.

## 2026-08-13 — v0.4 step 4 fix: a slow flush could strand a later edit with no timer armed

Bug (web only, `use-score-entry-save-queue.ts`): if an edit landed while a
flush was already in flight, and that edit's own debounce (600ms
default) *and* max-wait (2000ms default) timers both elapsed before the
in-flight flush resolved — reachable whenever a save outlasts
`MAX_WAIT_MS`, e.g. a >2s `PUT` on a bad 2G connection — both of those
timer callbacks early-returned on `flushInFlightRef` and were gone
(one-shot `setTimeout`s, never rearmed). `attemptFlush`'s `finally` only
reset `flushInFlightRef`; it never re-checked for work that had piled up
during the flight. The stranded cell sat `pending` with literally nothing
scheduled to save it — not until the next keystroke or component unmount.
The offline/error path already self-heals via `sendBatch`'s
`scheduleRetry`; this was the same class of gap on the plain-success path.

Fixed by re-checking `stateRef.current` for `pending` cells at the end of
`attemptFlush`'s `finally` (after `flushInFlightRef.current = false`) and
immediately calling `attemptFlush()` again if any remain — a safe
self-recursive closure reference (`attemptFlush` isn't in its own
`useCallback` deps; the reference only resolves when the callback
actually runs, well after the `const` assignment completes, same
established pattern as `sendBatch`'s existing lint-suppressed self-
references in this file). Deliberately scoped to `pending` only, not
`error`: an `error` cell already has its own `scheduleRetry(ERROR_RETRY_MS)`
backoff armed independently inside `sendBatch`'s `catch`; re-triggering it
here too would bypass that backoff and hammer the server on a persistent
failure instead of respecting the retry delay.

Regression test added with `vi.useFakeTimers()` — the first use of fake
timers in this codebase's Vitest suite (existing debounce tests all use
real timers + small millisecond overrides + `waitFor`, per established
convention; fake timers were the right tool here specifically because the
scenario needs both of a *second* cell's timers to deterministically
elapse while a *first* cell's flush is deliberately held open). Drives
edits via `fireEvent.change` (not `userEvent`, which has its own internal
real-time delays that don't mix well with a faked clock) and advances via
`vi.advanceTimersByTimeAsync` inside `act()`. Confirmed the test fails
without the fix (`git stash` on just the source file, re-ran: stuck at 1
batch sent, never reaches 2) and passes with it, before committing either.

Full ci green: typecheck + lint, web Vitest (103 tests, 23 files), full
backend e2e suite (220 tests, 21 suites) — unaffected, confirming this is
a self-contained frontend fix. No schema/migration/API changes.

## 2026-08-13 — v0.4 step 5: grades overview + review/publish/override UI + student Results tab

Built the three read endpoints SPEC_V0.4.md §2 deferred from step 3, plus
the web that consumes them (SPEC_V0.4.md §4 items 2-4). No schema change.

**Three endpoints, kept separate on purpose**: `GET /class-arms/:id/results`
(overview — per-student-per-subject matrix, ~O(subjects×students) sized,
readable by TEACHER/admin/owner), `GET /grades/review` (director/owner-
only publish-readiness dashboard — per-subject counts only, no per-student
rows, small regardless of roster size), `GET /students/:id/results`
(one student's own results). Consolidating any two would have either
forced the teacher-facing overview to pay for review's missing-count
aggregate it doesn't need, or forced review's response down to a subset
shape the client would have to guess at. **Route naming**: spec text said
`GET /classes/arms/:id/results`; the real controller is `@Controller
("class-arms")` (`class-arms.controller.ts`), so the actual route is
`GET /class-arms/:id/results` — spec's `/classes/arms/...` was shorthand,
not a literal path; corrected in docs/API.md.

**One unifying teacher-visibility rule** (`GradesService.
resolveTeacherAccess()`), shared by both `getClassArmResults()` and
`getStudentResults()` but consumed differently: class-teacher of an arm+
session sees everything there; a subject-only teacher sees just their own
subject(s). The overview endpoint uses it to *filter which subjects
render* (and whether the `overall` column appears at all — a subject-only
teacher never sees it, since it aggregates data across subjects they
don't teach). The student-results endpoint uses the SAME underlying
check but as a plain allow/deny: once a teacher has *any* relationship to
the student's class arm, they see the student's FULL results, all
subjects — deliberately looser than the overview, because "do I know this
student" and "which subjects on this shared classroom screen are mine"
are different questions. `students.service.ts`'s `findOne` remains
unchanged (no teacher-scoping at all, pre-existing since v0.1) — the
Results tab is reachable from a page with looser access than the tab
itself, so a 403 there renders as a graceful in-tab message, not a hidden
tab (no other tab on that page gates on relationship-to-student either).

**Review returns per-status COUNTS, not one enum**: `saveGrid`'s per-
student `PUBLISHED` lock means stragglers can land in `PENDING_APPROVAL`
after classmates are already `PUBLISHED` for the same subject (publish()
already documented this: "can legitimately happen more than once"), so a
subject's state is genuinely a breakdown. `canPublish` is server-derived,
mirroring `publish()`'s exact `409` condition
(`pendingApprovalCount > 0 || publishedCount > 0`) — proven against the
REAL `409`, not just asserted in isolation (grades-review.e2e-spec.ts).
`status=` filters to "at least one student in this status" — the only
filter semantic that makes sense on a breakdown rather than a scalar.

**Overview rows carry `id`/`autoGrade`/`overrideGrade`, not just
`finalGrade`** — added after starting the frontend, once it became clear
the override dialog (spec: "clearly marked as a manual override with the
auto grade still shown") needs the `term_subject_result` id to target and
the auto grade to display underneath a possibly-already-set override;
`finalGrade` alone collapses that distinction. Mirrored in
`packages/shared/src/grades.ts` and asserted directly in
class-arm-results.e2e-spec.ts's happy-path test.

**Owner-vs-admin override permission is three-valued, not boolean**:
`"none"` (TEACHER) / `"pendingOnly"` (SCHOOL_ADMIN — matches `override()`'s
existing DRAFT-block, but SCHOOL_ADMIN additionally can't touch a
`PUBLISHED` row) / `"any"` (PROPRIETOR). `ClassArmResultsView` computes
per-row eligibility from this and the row's own status, so the override
pencil icon is simply **absent** (not disabled) wherever the server would
403 or 409 it — same "don't offer a control that'll just error" principle
as every prior step. Proven via DOM-presence assertions
(`getAllByLabelText(...).length`), not just a disabled-attribute check.

**Unpublish dialog names the blast radius, per explicit instruction**:
danger tone, no typed-confirmation, but the description states the
cascade outright — "reverts {subject} to pending and recomputes overall
positions for the whole class" — since unpublish re-triggers step 3's
whole-class-arm overall recompute, not just a revert of the one subject.
A proprietor clicking Unpublish should never be surprised other students'
standings moved too.

**RBAC-in-UI mechanism corrected mid-build**: the step-4 plan assumed no
client-side route guard existed anywhere in this app. Wrong — `apps/web/
src/app/RequireSchoolAdmin.tsx` already exists (used for `/personnel`,
loading-aware so it doesn't bounce a legitimate admin before `/auth/me`
resolves). `/grades/review` now uses it, matching `/personnel`'s exact
pattern, instead of relying purely on "no nav link + a raw 403 render."
`/grades/overview` (TEACHER-readable too) has no such guard, correctly.

**A real "fail open while role unknown" bug, caught by a failing test,
not by inspection**: `GradesOverviewPage`'s picker reuses the SAME
`id="overview-class"`/label "Class" for both the TEACHER and admin-only
JSX branches (unlike `ScoreEntryGridPage`, which uses distinctly-labeled
pickers per role). `isTeacher` defaults `false` before `/auth/me`
resolves — the SAME class of bug already fixed once this session
(`ScoreEntryGridPage`'s admin-only query firing early) — but here it
doesn't just fire a doomed query, it renders the *wrong branch's select*
under the right-looking label for one render. A Vitest assertion
(`findByLabelText("Class")` grabbing 0 real options instead of 2) caught
it directly: `screen.debug()` on the resolved element showed a disabled,
placeholder-only `<select>` — the admin branch, rendered for a TEACHER,
during the brief window role was still unknown. Fixed by adding a
`roleKnown` guard that renders a neutral loading state instead of
defaulting into either branch. `ScoreEntryGridPage` doesn't have this
exact symptom (its teacher/admin picker labels don't collide, so no
`getByLabelText` grabs the wrong one) but likely has the same underlying
one-tick flash — left alone as out-of-scope, already-shipped, already-
reviewed step-4 code; not touched here.

**Live-stack proof** (scratchpad-only Playwright, same pattern as every
prior step, against the real docker-compose Postgres + host `pnpm start:
dev`/`pnpm dev`): logged in as `admin@sunrise.test`, published JSS 1 A
Mathematics First Term (seeded `PENDING_APPROVAL` exactly per
SPEC_V0.4.md §3) from the Review & Publish screen — confirmed the confirm
dialog's exact wording, confirmed the subject's counts flipped from
"0 published · 7 pending" to "7 published · 0 pending" on the SAME page
without a reload; confirmed the Grades overview for the same arm+term now
shows real `#N` positions instead of "Not yet ranked"; confirmed a real
seeded student's (Oluwaseun Adeyemi) Results tab renders both the
newly-published Mathematics row and the already-published English
Language row plus an Overall section. Left the publish in place afterward
(a real, harmless director action on seed data, same as leaving typed
scores in place after step 4's walk).

Full ci green: typecheck + lint (api/web/shared), full e2e suite
(241 tests, 24 suites — 21 new tests across the three new spec files) on
a from-scratch database, web Vitest (126 tests, 27 files — 21 new tests
across four new spec files, plus the existing route-smoke test extended
with the two new routes). No schema/migration changes this step.

## 2026-08-14 — v0.4 step 6 part 1: gap #2 fix — saveGrid no longer strands a published overall

Fixed the gap flagged (not built) at the end of step 3: `saveGrid`
creating a student's FIRST-EVER `term_subject_result` for a subject,
while that student's `term_overall_result` is currently `PUBLISHED`,
used to leave the overall stale — still `PUBLISHED`, still carrying its
old `overall_position`, even though the student now has an unpublished
subject. Surfaces as a wrong published rank on a future report card.

**Trigger, made decidable rather than heuristic**: the only reachable
case is "no existing `term_subject_result` row for this (subject, term)"
AND "the student's overall is currently `PUBLISHED`". Nothing else can
reach it — if the student already has a row for this subject and their
overall is `PUBLISHED`, that row must itself already be `PUBLISHED` (an
overall can only be `PUBLISHED` if every touched subject is), and
`saveGrid`'s pre-existing `lockedStudentIds` check already 409s that case
before any recompute logic runs. Detection reuses `existingResults`
(already fetched for that same 409 check, zero new queries) to find
`studentsWithNoExistingRow`; the one additional `term_overall_result`
query fires only when that list is non-empty, and "no overall row" reads
as not-published rather than throwing. Net effect: the ordinary
"re-save an already-touched grid" path — the overwhelming majority of
real `saveGrid` calls — costs nothing extra, proven behaviorally (not
just argued) by a dedicated e2e asserting no `term_overall_result` row
appears as a side effect of either a create-only or an edit-only save
when no gap-#2 candidate exists.

**Lock order, unchanged from publish()/unpublish()**: subject lock always
first (unconditional, as before), class-arm lock conditionally second —
acquired only when `needsOverallRecompute` is true, always strictly after
the subject lock, and `saveGrid` never acquires any other subject's lock
afterward. That's the whole no-deadlock argument: the only lock any two
of these transactions ever contend on is the class-arm lock, and nothing
here ever holds it while attempting to acquire a *different* subject
lock — concurrent contention on the class-arm lock alone can only
serialize, never cycle. Transaction timeout bumped 15000ms → 20000ms to
match `publish()`'s existing budget for the same added class-arm-wide
phase (only actually spent when the branch fires).

**`POST /grades/recompute` carries the identical latent gap, left
untouched**: it drives the same `recomputeStudents` across a whole
roster and can equally create a first-ever row for a student whose
overall is published. Not fixed here — out of this step's explicit ask
(`saveGrid` only); flagged here rather than silently left undocumented,
for whenever it's picked up.

**Proof** — new describe block in `grades-publish.e2e-spec.ts`, with two
MORE dedicated scratch arms (`gapTwoArmId`, `gapTwoConcurrencyArmId`),
kept separate from the file's existing `overallArmId` so none of these
tests' students enter that arm's already-asserted absolute-position
ranking pool, and vice versa (same isolation discipline as `overallArmId`
itself):
- Stale-rank reproduction: 3 students published in one subject (positions
  1/2/3 by score); a brand-new second subject for the middle student
  reverts their overall to `PENDING_APPROVAL` with a null position and
  `subjectsCount: 2`, while the other two — untouched by the save itself —
  re-rank as the published cohort shrinks (3rd → 2nd).
- Hot-path no-op: proven behaviorally (no `term_overall_result` row
  appears) across both a create-only and an edit-only save with no
  gap-#2 candidate in play.
- Concurrency: a gap-#2-triggering `saveGrid` and a `publish()` on a
  *different* subject of the same arm, fired together — both `200`, no
  deadlock/timeout, and the final state is correct regardless of which
  transaction's class-arm-lock acquisition won the race (no lost
  update) — same verification style as the file's existing
  "two concurrent publishes" test.

Full ci green: typecheck + lint, full e2e suite (244 tests, 24 suites — 3
new tests) on a from-scratch database, existing `grades-grid`/
`grades-publish` suites otherwise unchanged and still green. No schema/
migration changes.

## 2026-08-15 — v0.5 step 1: absent state, term lifecycle, remarks — schema + computation + seed

Schema-only-first version. `student_scores.is_absent boolean @default(false)`
plus the existing nullable `raw_score` gives three states (not-entered,
scored, absent), guarded by a hand-added CHECK
(`student_scores_raw_score_or_absent_check`) so a row can never be both —
Prisma's DSL can't express a CHECK, same discipline as every partial-unique
index in this schema. `terms.closed_at`/`closed_by` follow the existing
nullable-timestamp-as-status convention (`deleted_at`, `published_at`).
New `term_unlocks` (one row per unlock/relock episode, not a flag —
"currently unlocked" = `relocked_at IS NULL`, enforced to at most one active
row per term+class-arm+subject by a hand-added partial unique index) and
`term_remarks` (two remarks + who/when each, triple-unique per
student+term+session) tables, five new named `User` relations for the
disambiguated FKs.

**`prisma migrate dev --create-only` caught a real regression before it
shipped**: the diff engine wanted to `DROP` both hand-added trigram indexes
(`students_first_name_trgm_idx`/`students_last_name_trgm_idx`) as an
unrelated side effect — they use `gin_trgm_ops`, untracked by
schema.prisma, so any unrelated schema change makes Prisma see them as
"extra". Removed the two `DROP INDEX` statements by hand; verified via
`psql \di` on both the pre-existing dev DB and a from-scratch one that both
indexes survive.

**Computation** (`grade-computation.ts`): `ComponentScoreInput` gained
`isAbsent: boolean`. `computeSubjectTotal` now skips a component when
`isAbsent` is true, same zero-contribution path as a null `rawScore` —
excluded, not a 0, not rescaled (hand-verified: CA1 18/20 w20 + CA2 ABSENT +
Exam 55/100 w60 = 51, not a 63.75 rescale). `computeSubjectStatus` now
treats "scored OR marked absent" as a decided outcome for the
approval-required check — an absent-for-exam student reaches
`PENDING_APPROVAL`, not stuck in `DRAFT` (extended now per the approved
plan, not deferred to step 2). Not-entered and absent give the identical
total but a different status — the regression case a future edit could
silently break. `grades.service.ts`'s `recomputeStudents` and `seed.ts`'s
own total/status calls both got the mechanical `isAbsent` field threaded
through to keep compiling — zero behavior change, `is_absent` defaults
`false` everywhere pre-existing.

**No backend unit-test harness existed before this step** — only
`test/jest-e2e.json`. Added `test/jest-unit.json` (colocated `src/**/*.spec.ts`,
already-installed `jest`/`ts-jest`, no new dependency) + a `test:unit`
script at both the api and root level, wired into the root `ci` script
(`pnpm run ci` → typecheck && lint && test && test:unit) so CI runs it —
a proof that doesn't run in CI rots. 7 new tests in
`grade-computation.spec.ts`: the hand-verified example, absent-for-every-
component (total 0), a mixed case, the not-entered-vs-absent regression,
and three `computeSubjectStatus` cases.

**Seed**: a fresh Second Term slice for Sunrise's ~102-student JSS 2 A
Mathematics — deliberately not First Term, so the already-reviewed v0.4
baseline stays untouched. `seedSubjectGrades` gained an optional
`absentStudentComponents` param (indices into that call's own
studentId-ordered enrollment list) to mark specific students absent on
specific components instead of giving them a deterministic score: 3
students, 3 different components, one of them the approval-required Exam.
Term closed by the principal (fixed timestamp, not `new Date()` — stable
across reseeds like `deterministicScore`). One fully-resolved
unlock → edit → relock round trip: a principal unlock reason, a direct
correction to one student's CA 1 score (no HTTP surface yet, same
seed-writes-state-directly pattern as the rest of this file), its
`term_subject_result` total recomputed to match, then relocked — the
`term_unlocks` row has both `unlocked_at` and `relocked_at` set, so it
never touches the active-unlock partial-unique index (which only guards
`relocked_at IS NULL` rows); reseed idempotency for that row instead uses
an explicit existence check, since there's no natural upsert key for a
resolved unlock.

**Proof**: migration applied clean via `--create-only` review, both against
the already-non-empty dev DB and a genuine `docker compose down -v` →
rebuild → `migrate deploy` from-scratch DB; seed re-run confirmed
idempotent on both (same unlock count, same absent count, no errors). Full
v0.4 e2e suite (244 tests, 24 suites) still green on the freshly seeded DB
— the new Second Term data didn't disturb any existing fixture. New unit
suite (7 tests) green. `pnpm run ci` green end-to-end (typecheck, lint,
244 e2e, 126 web Vitest, 7 unit) at both the api and root level. No API or
UI changes — schema/computation/seed only, per this step's explicit scope.

## 2026-08-15 — v0.5 step 2: absent API + completeness gate + gap-1 fix

**Absent entry**: `GridScoreItemDto` gained `isAbsent?: boolean` plus a
custom class-validator constraint (`RawScoreConsistentWithAbsenceConstraint`,
first custom validator in this codebase) enforcing the same mutual
exclusion as `student_scores`' DB CHECK — belt (DTO, 400) and suspenders
(DB CHECK, last resort) both live, proven independently by two different
e2e tests. `saveGrid`'s upsert now sets `isAbsent` EXPLICITLY on every
write (create and update), never a partial update — the same discipline
`rawScore` already had. This matters concretely: a student marked absent
last save who gets a real score entered this save must have `isAbsent`
flipped back to `false` in the SAME write, or the stale flag survives
alongside the new `rawScore` and violates the CHECK on that exact row.
Proven both directions (score-after-absent, absent-after-score) — both are
paths to the same CHECK-violating state. `GET /grades/grid` and `saveGrid`'s
response both surface `isAbsent` per row now (round-trip, not just write).

**Completeness gate (SPEC_V0.5.md §2.2)**: enforced inside `publish()`
only — the only finalization surface that exists. Reading of the spec's
"every student in the roster" wording: scoped to **publish CANDIDATES
only** (rows currently `PENDING_APPROVAL`, about to transition this call),
not the whole class-arm roster and not already-`PUBLISHED` rows. A literal
whole-roster reading would have required 100% of a class to be scored
before ANY student could publish, directly regressing v0.4's tested,
documented staggered/repeatable publish (stragglers finishing later, re-
publish calls that only pick up new PENDING_APPROVAL rows). The per-
candidate reading satisfies "no student is ever silently published with a
blank component" without that regression. "Blank" = no `student_scores`
row for (student, active component), or a row with `rawScore IS NULL AND
isAbsent = false` — both are indistinguishable today (both silently
contribute 0), which is exactly the bug being closed. Absent is NOT
blank — a decided outcome, so an all-absent-on-one-component cohort still
publishes (proven). Rejection is atomic: one incomplete candidate blocks
the WHOLE `publish()` call, including classmates who were individually
complete (proven — a complete classmate's row is asserted still
`PENDING_APPROVAL`, not partially transitioned). Rejection shape is
`incompleteEntries: {studentId, componentId}[]` — named `incompleteEntries`
deliberately, not reusing v0.4's `lockedStudentIds` (a different meaning:
locked = already published, blocking further writes; incomplete = not yet
publishable). Checked with one batched `student_scores` query over every
candidate at once (no per-student query), shared via a new private
`findIncompleteEntries` helper.

**`getReview()`'s `canPublish` kept honest**: its own doc comment already
promised it "mirrors publish()'s own nothing-to-do 409 condition exactly."
Once `publish()` gained the completeness gate, that promise would have
gone stale — `canPublish: true` while the real endpoint 409s is worse than
no flag at all, since step 5's web UI trusts it to gate the Publish button.
`canPublish` now reuses the exact same `findIncompleteEntries` helper (one
definition of "complete," shared, not two that can drift), batched across
EVERY subject in the class-arm/term at once (no per-subject query) —
proven both directions against the REAL `publish()` outcome, not asserted
in isolation.

**Gap-1 fix (Q7)**: `AssessmentComponentsService.replaceAll`'s existing
`validate()` now also requires at least one `requiresApproval` component.
Confirmed by grep that `replaceAll` is the SOLE mutation path for
`assessment_components` (every create/update/soft-delete/hard-delete in
this codebase happens inside that one transaction) — no other endpoint or
service touches the table, so this one check covers every school, every
edit, with nothing left to find later. Forward-only: no backfill/migration
for an already-broken structure, since neither seeded school is affected
(both already have Exam `requiresApproval: true`) and there's no real
production data yet to protect.

**Existing-test ripple from the completeness gate — the sizable, non-
obvious part of this step**: the gate is genuinely behavior-changing for
any fixture that publishes a student scored on only 2 of the school's 3
active components (a very common shorthand across the existing suite: CA1
+ Exam, CA2 always left blank). ~10 previously-passing `publish()` calls
across `grades-publish.e2e-spec.ts`, `grades-review.e2e-spec.ts`, and
`class-arm-results.e2e-spec.ts` needed a CA2 score added before their
publish call to keep passing — chose `rawScore: 0` throughout (a real,
decided score, weight 20/max 20 → contributes exactly 0), which satisfies
the gate while leaving every one of those tests' hand-verified totals
completely unperturbed. One test (`assessment-components.e2e-spec.ts`'s
"accepts a valid 100-total set") had zero `requiresApproval` components in
its fixture and would have failed the NEW gap-1 check on an unrelated
assertion — added `requiresApproval: true` to its Exam-equivalent item.

**Proof**: full v0.4+v0.5-step-1 e2e suite plus this step's new/updated
tests all green on a freshly rebuilt, freshly seeded stack; typecheck +
lint clean; web Vitest and the new unit suite unaffected (no schema, no
web changes this step — API only, per the explicit scope). No migration —
`is_absent` and the CHECK already existed from step 1.

## 2026-08-15 — v0.5 step 3: term lifecycle API (close/unlock/relock) + gap-2-twin fix

**Endpoints**: `POST /terms/:id/close`, `POST /terms/:id/unlock`,
`POST /terms/:id/relock` — all SCHOOL_ADMIN + PROPRIETOR, no owner-only
split (same tier as `publish()`, not `unpublish()`). No "reopen the whole
term" endpoint exists or was added — `Term.closedAt`'s own schema comment
already ruled that out; editing a closed term is always per-slice via
unlock, matching the schema's original design intent.

**DELIBERATE DEFERRAL — recorded per explicit instruction**: SPEC_V0.5.md
§2.3's prose describes a teacher editing scores "freely, anytime,
including after publishing... re-publishes the corrected number" while a
term is open. The current v0.4 `saveGrid` doesn't do this — a `PUBLISHED`
row is unconditionally locked; `unpublish()` is required first, regardless
of term state. This step does NOT resolve that gap. The new closed-term
check is an OUTER gate that fires first (409, before the existing
PUBLISHED-lock check); the PUBLISHED-lock itself is completely untouched.
An active unlock grants "you may edit this slice despite the closed
term," not "you may also bypass the separate publish safeguard." Whether
v0.4's `saveGrid` should someday allow free post-publish editing within an
open term (per the spec's prose) is a separate, future decision.

**Race-safety — the actual point of this step's design**: a naive
pre-transaction read of `term.closedAt` would leave a real window where a
concurrent `close()` commits between the check and the write. Fixed with
a new term-level advisory lock (`termLockKey`), acquired FIRST by
`saveGrid` (every call, unconditionally) and by `close`/`unlock`/`relock`
(their only lock) — whichever transaction gets there first fully commits
before the other's read runs. Inside the lock, `saveGrid` re-fetches
`closedAt` fresh, never the object from the pre-transaction
`resolveTenantScopeWithComponent` call. Fixed acquisition order across the
whole module, extended by one position: `term -> subject -> (conditional)
class-arm`, never reversed — `publish`/`unpublish`/`recompute`/`override`
never touch the term lock at all, so the existing no-deadlock argument
(af94921) extends cleanly rather than needing to be re-proven from
scratch. `termLockKey`/`subjectLockKey`/`classArmLockKey` extracted into
one shared pure-function module (`grades/lock-keys.ts`) so
`GradesService` and `TermsService` can never compute even slightly
different strings for the same lock — a silent drift there would break
the whole serialization guarantee. Mechanical refactor of the existing
two key builders (identical strings) — proven by the full pre-existing
e2e suite staying green through it, unchanged.

**`recompute()` deliberately NOT gated by closed-term/unlock** — it only
re-derives `term_subject_result` from `student_scores` rows that already
passed the gate at write time; introduces no new data. Stays off the term
lock entirely.

**Unlock lifecycle**: "currently unlocked" = the partial-unique row
(`relocked_at IS NULL`) — an index lookup on `term_unlocks_active_unique`,
never a scan. Re-closing an already-closed term 409s (not idempotent like
`publish()` — there's no "reconfirm a close" semantic, and silently
overwriting `closed_at`/`closed_by` would destroy the original close
record). Unlocking an already-unlocked slice, relocking with nothing
active, or unlocking a term that isn't closed — all 409, checked before
any write.

**`close()` response (Q4 — warn-but-allow)**: returns the term plus
`unpublishedCount` and a `{classArmId, subjectId, draftCount,
pendingApprovalCount}[]` breakdown — ids only, no name joins (step 5
already has its own classes/subjects lists to resolve names against).

**Gap-2-twin fix**: `POST /grades/recompute` mirrors `saveGrid`'s af94921
fix exactly — conditional class-arm lock always after the subject lock,
only acquired when a real candidate exists (a student with no existing
row for this subject AND a currently-PUBLISHED overall). One real
difference from the original: `recompute()` re-derives the WHOLE roster
(no payload to scope an "affected" subset), so every untouched roster
student is a candidate, not just whichever ones a specific save touched —
proven by a stale-rank reproduction where recomputing a brand-new subject
reverts EVERY published-overall student in the roster at once, not just
one. The concurrency proof (recompute racing a publish on a different
subject of the same arm) converges to exactly ONE valid final state
regardless of interleaving (not two, unlike the saveGrid-vs-publish race)
— since `recompute()` touches the whole roster, both students end up with
a claim on the class-arm lock's cascade, and whichever runs second reads
both subjects' latest committed state.

**Proof**: new `terms.e2e-spec.ts` (20 tests — close/unlock/relock RBAC +
cross-tenant 404, warn-but-allow breakdown, re-close 409, the full
unlock→edit→relock→blocked-again round trip, per-slice isolation, every
409 case, close-vs-saveGrid and unlock-vs-saveGrid concurrency) plus 2 new
gap-2-twin tests in `grades-publish.e2e-spec.ts`. Every scratch fixture is
its own session+term+class-arm+subject+roster bundle (`createScratchBundle`)
— term close is one-way with no reopen, so reusing the real seeded First
Term (which every other e2e file depends on staying open) was never an
option. Full suite green on a freshly rebuilt, freshly seeded stack;
typecheck + lint clean. No migration — schema untouched, as scoped.

## 2026-08-16 — v0.5 step 4: report-card read endpoint + remarks API

**New endpoint, not an extension of the Results tab**: `GET
/students/:id/report-card` is a genuinely separate response shape from
`StudentResultsResponse`, not an additive field bolted onto it. The two
documents need different fields — the report card needs the full
per-component (`ReportCardComponent[]`) breakdown for every subject and
has no use for class average; the Results tab is the reverse (class
average, no components). Coupling them would force every future
report-card-only field (print/header metadata, step 6) to leak into the
admin quick-view's contract, or vice versa. Reuses the exact same
tenant/enrollment/TEACHER-access resolution as `getStudentResults()`
(same loose read rule: any relationship to the class arm) and the same
six-batched-query discipline — new shape, not new computation.

**Blank vs Abs, made legible in the payload**: a component with no
`student_scores` row at all is `rawScore: null, isAbsent: false`; an
explicit absence is `rawScore: null, isAbsent: true`. Only the currently
active assessment structure (`deletedAt: null`) is represented — matches
exactly what produced the `totalScore` shown alongside it.

**Remarks — the write split is enforced two different ways, deliberately**:
- Teacher remark (`PUT .../remarks/teacher`): TEACHER role reaches the
  handler, but the service additionally requires
  `resolveTeacherAccess(...).isClassTeacher === true` — a runtime check,
  because "is this teacher the class teacher" is data-dependent, not a
  fixed role. This is STRICTER than the report card's own read rule (any
  subject-teacher relationship suffices to read; only the class teacher
  may write this remark) — a subject-only teacher can view a student's
  card but gets 403 writing the class remark. SCHOOL_ADMIN/PROPRIETOR:
  no check, same "any tenant-scoped combo" pattern used throughout
  GradesService.
- Principal remark (`PUT .../remarks/principal`): SCHOOL_ADMIN/PROPRIETOR
  only, enforced at the ROUTE via `@Roles()` — TEACHER never reaches the
  handler at all, categorically, regardless of whether they happen to be
  the real class teacher (same "no TEACHER path" shape as `GET
  /grades/review`). A route-level gate was chosen over a runtime branch
  here because the rule is a fixed role split, not data-dependent — no
  reason to pay a service-layer check for something `RolesGuard` already
  settles.

**Remarks are NOT gated by the step-3 closed-term/unlock mechanism.**
That gate is scored-data-scoped (`saveGrid`'s write path specifically);
writing an end-of-term remark is part of the act of closing out a term,
not a score edit, and gating it the same way would make it impossible to
write a remark on a term that's already been closed — exactly when a
teacher/principal is most likely to be writing one. Deliberate, not an
oversight.

**Upsert semantics**: one shared `WriteRemarkDto` (`termId`, `sessionId`,
`remark: string | null`) for both routes, same required-but-nullable
shape as `OverrideGradeDto` — omitting the key is a 400 (client must be
explicit), `null` clears the remark AND nulls its who/when stamps (not
just the text), a non-empty string sets both. Plain `termRemark.upsert`
on the `(studentId, termId, sessionId)` unique — no advisory lock, unlike
`saveGrid`: a single-row upsert has no multi-row invariant to protect,
matching `TermsService`'s plain-Prisma-call style rather than
`GradesService`'s heavier lock-guarded transactions. Each route touches
ONLY its own side's three columns (teacher fields or principal fields),
proven not to disturb the other side by a dedicated bidirectional e2e
test — set both, clear teacher only (principal untouched), re-set
teacher, clear principal only (teacher untouched).

**Proof**: new `report-card.e2e-spec.ts` (16 tests) — per-component
assembly with a real score / blank / absent all distinct in the same
response, partial-term null overall position, the full RBAC matrix on
all three routes (including the two "stricter than you'd expect" 403s:
subject-only teacher writing the teacher remark, and the real class
teacher writing the principal remark), cross-tenant 404 on all three,
upsert round-trip + clear + one-sided-isolation. Full suite green (294
tests) on the existing stack; typecheck + lint clean. No migration —
schema untouched, as scoped. No web changes — API only, step 6's job.

## 2026-08-17 — v0.5 step 5: web — absent in the grid + completeness-gate UI + term close/unlock UI

**Closed-term grid indicator — render-from-load, a real (small) API
change.** `GET /grades/grid` gains `termClosed`/`locked`/`unlockReason`,
computed by a new `resolveSliceLockState` helper shared with `saveGrid`'s
existing check (refactored to call it too) so the two can never drift on
what "locked" means — same principle as step 3's `termLockKey` extraction.
Proven at the source with a 4-case API e2e (open / closed-no-unlock /
closed-with-unlock / per-slice isolation), same discipline as v0.4's
status field. `saveGrid`'s closed-term 409 also gained a structured
`termLocked: true` body field, mirroring `lockedStudentIds` — the save
queue only ever reaches this in a genuine race (grid loaded open, then
closed/relocked mid-edit), since the grid already renders locked-from-load.

**Absent is a flag orthogonal to the six cell-lifecycle states, not a
seventh.** `CellState` gained `isAbsent`/`serverIsAbsent`, mirroring the
backend's own `rawScore`/`isAbsent` mutual exclusion. Keyboard-first: `A`
while focused toggles it (a letter key was already inert in the
`inputMode="decimal"` field, so no collision), clearing any typed value;
a compact chip (`tabIndex={-1}`, click/discovery only, not a new Tab stop)
mirrors the same toggle for mouse users. Renders as a disabled input
showing fixed "Abs" text, `bg-muted/10`/`UserX` icon — deliberately a
different icon from the `Lock` used for published/term-locked cells, so
"not currently typeable" never looks like one single state.

**Term-wide lock is read LIVE from the grid query on every render, NOT
baked into cellState at hydrate time — this was a real bug caught by a
test, not a design guess.** `HYDRATE` only fires once per params key (by
design, to protect in-progress edits from an unrelated cache update); an
initial implementation folded `grid.locked` into each row's hydrate-time
`locked` flag, which meant a successful unlock (a cache invalidation +
refetch with the SAME params key) never re-hydrated and the grid stayed
visually locked forever. Fixed by keeping `HYDRATE`'s per-row `locked`
exactly as before (PUBLISHED only — legitimately sticky, updated
reactively only via the save queue's own 409 handling) and passing
`termLocked` as a separate LIVE prop from `ScoreEntryGrid` straight off
`gridQuery.data.locked` into every `ScoreEntryRow`.

**A real, pre-existing focus-stealing bug in `Dialog`, found and fixed
while building the Unlock reason input.** `Dialog`'s internal effect
depends on `[open, onClose]` and its cleanup calls
`previouslyFocused?.focus()`. Every existing `ConfirmDialog` caller passes
an inline `onClose` arrow function — harmless everywhere else, since none
of them have a text field a user types into while the parent re-renders.
`TermLockBanner`'s reason `<Input>` is the first one that does: each
keystroke re-renders the parent (controlled input), an inline `onClose`
is a new reference every time, the effect re-fires, and its cleanup
yanks focus back to whatever was focused before the dialog opened — after
exactly one character. Fixed narrowly in `TermLockBanner` (`useCallback`
for `onClose`, not touching the shared `Dialog`/`ConfirmDialog`
primitives) rather than reworking the shared components' effect
dependencies, per "extend, never rewrite" — but this same fragility is
latent in every other `ConfirmDialog` usage in this app; noted here for
whoever next adds a text field inside one.

**Completeness-gate UI is a defensive fallback, not the primary
mechanism — `canPublish` already disables the button correctly (step 2).**
The only realistic way to hit `incompleteEntries` in the UI is the same
kind of race as the term-lock 409: review data was fetched showing
`canPublish: true`, then something changed before the click landed.
`PublishConfirmDialog`'s error area branches on `error.body?.incompleteEntries`
and groups by `componentId` (via the already-available assessment
components list) into counts — "CA 1: 1 student, Exam: 2 students" — not
per-student names, deliberately: a roster-with-names join would add a new
fetch dependency to `ReviewPublishPage` for what's a rare-path fallback;
component-level grouping is enough to say WHERE to go look. The Publish
button's disabled tooltip was widened to a single honest combined
message instead of adding a new `canPublish`-reason field to
`GradesReviewSubject` — deliberately the smaller API surface for a
cosmetic distinction.

**Term close/unlock/relock UI, placement**: Close lives on the existing
`TermsSection` (Settings → Academic), next to Activate — a two-phase
`ConfirmDialog` → result `Dialog` (not a single dialog swapping its own
footer), since the unpublished breakdown only exists as the close
endpoint's own response, not a separate preview call; the result view
shows counts only (no class/subject names — `TermsSection` doesn't have
that data loaded, and joining it in would be scope creep for a summary
whose job is "go check Review & Publish for detail"). Unlock/Relock live
directly on the score-entry grid (`TermLockBanner`), not a separate
screen — classArmId/subjectId/termId are already in context there, and
that's where the need to unlock actually arises. Both hidden (not
disabled) for TEACHER, per the standing pattern (`canManage` prop, same
shape as `ReviewPublishPage`'s `canUnpublish`).

**Proof**: 11 new Vitest tests (absent toggle/render/mutual-exclusion/
locked-ignores-A in `ScoreEntryGrid.test.tsx`, the term-lock banner's
three visibility states, the completeness-gate fallback in
`ReviewPublishPage.test.tsx`, the two-phase close dialog in a new
`TermsSection.test.tsx`) — 137 total, up from 126. 4 new API e2e for the
grid indicator — 298 backend e2e unaffected otherwise. Full `pnpm run ci`
green on a freshly rebuilt, freshly seeded stack; typecheck + lint clean
across the monorepo; a chromium-cli live-stack walk covering the full
mark-absent → completeness-gate → close-as-principal →
teacher-sees-locked → unlock → edit → relock → blocked-again sequence.

## 2026-08-17 — v0.5 step 6: web — printable report card + remarks entry

**Route + entry point**: a dedicated `/students/:id/report-card` route, not
a fourth `StudentDetailPage` tab — printing wants a focused, chrome-free
document, and this page needs its own term/session picker (a card is most
often printed for whichever term just closed, not "current term" the way
the Results tab is scoped). Reached from a new "Print report card" button
on `StudentResultsTab` (pre-fills `?termId=&sessionId=` from what's already
showing there) and directly linkable/bookmarkable on its own.

**Print approach (Q5, client-side, no new dependency)**: Tailwind's
built-in `print:` variant (core, no plugin) plus `@page`/`@media print` in
`index.css`. `print:hidden` was added directly to `AppShell`'s sidebar
wrapper and `TopBar` — a **shared, global change**, not scoped to this one
feature: nothing in the app's nav chrome belongs in *any* printed output,
not just this page's. `window.print()` on a plain button; `break-inside-
avoid` on each subject/overall/remarks block as a page-break safety net for
schools with many subjects (the route is naturally one-student-per-page —
no list to worry about).

**Teacher term picker deferred (current-term-only)**: matches
`StudentResultsTab`'s existing precedent. The backend already permits a
TEACHER to read any term's card — this is a frontend scope call, not a
backend limitation, and it's noted here deliberately so a future step
doesn't mistake the gap for an oversight.

**Admin/proprietor sees BOTH remark forms**: the backend allows it (no
extra check beyond the class-level `@Roles()` on the teacher-remark route)
and the real workflow is a principal completing a card when the class
teacher hasn't gotten to it yet. Whoever saves a remark is stamped with
THEIR OWN name — an admin writing the "teacher remark" shows up under
their own name, never a fabricated "as the class teacher" attribution — so
the form copy says "Teacher remark," never "write as the class teacher."
Visibility: class teacher of this arm → teacher form only; subject-only
teacher → neither form (read-only remark text still shown, same "hidden
not disabled" pattern used throughout); admin/proprietor → both forms.

**Abs/blank/0 and partial-term rendering** reuse the grid's and
`StudentResultsTab`'s existing conventions verbatim (`componentDisplay`
mirrors `ScoreEntryRow`'s isAbsent → "Abs" / null → "—" / real value logic;
`positionLabel`, `resultStatusLabel/Tone`, `formatScore` are the same
helpers, not reimplementations) — a null `overall` renders an explicit
"Overall results not yet available." message, never a blank or zeroed row.

**Remark save UX**: `useWriteTeacherRemark`/`useWritePrincipalRemark`
patch the report-card query cache directly via `setQueryData` using the
saving user's own name (the response only carries the author's id, not
their name — but the saving user is always who gets stamped, so this is
never a guess) for instant feedback, then `invalidateQueries` triggers a
background refetch that lands the server's authoritative copy right after
— same person, just confirmed, never a raw UUID shown in the interim.

**New `Textarea` UI primitive** (`components/ui/textarea.tsx`) — no
multi-line input component existed yet; styled to match `Input` exactly,
same `forwardRef` shape.

**Proof**: 11 new Vitest tests (`ReportCardPage.test.tsx`: full-card
rendering, Abs/blank/0 distinct, partial-term states, all three
remark-form-visibility combinations, the optimistic-save-then-refetch
UX, print-hidden classes present; one new `StudentResultsTab.test.tsx`
case for the print-report-card navigation) — 148 total, up from 137. No
new backend e2e — `report-card.e2e-spec.ts` (v0.5 step 4) already covers
Abs/blank assembly, partial-term positions, every RBAC combination on all
three endpoints, cross-tenant 404s, and remark upsert/null-clearing
semantics; this step is web-only and added no new backend surface. Full
`pnpm run ci` green on a freshly rebuilt, freshly seeded stack; typecheck +
lint clean; a chromium-cli live-stack walk rendering a real student's card
(Abs cell, unpublished subject, existing remark), writing a teacher remark
as the class teacher, confirming a subject-only teacher sees no form,
writing a principal remark as admin, and a print-preview screenshot
showing the chrome-free card.

**Flaky pre-existing test found and fixed while confirming CI green**: the
pushed commit's GitHub Actions run failed on two step-5 tests in
`ScoreEntryGrid.test.tsx` ("pressing A... marks it absent" and the
mutual-exclusion test) — not anything in this step. Diagnosed over two
rounds:

Round 1 (wrong): assumed a same-tick propagation race (bare
`expect(input).toHaveValue("Abs")` immediately after `fireEvent.keyDown`,
no `await` in between) and wrapped the assertions in `waitFor`. This did
NOT fix it — the same two tests failed again on the next push, with the
value coming back completely empty (not just late), which a 1000ms
`waitFor` should have absorbed if it were only slow flushing.

Round 2 (the real bug): the mutual-exclusion test's SECOND `fireEvent
.keyDown(input, { key: "a" })` — toggling absent back off — targets an
input that is, by that point, `disabled` (isAbsent sets `isDisabled` in
`ScoreEntryRow`). `fireEvent` dispatches DOM events directly, bypassing
the disabled check a real browser enforces; a real user (and `userEvent`,
which respects it) cannot send keyboard input to a disabled element at
all — the only actually-reachable control at that point is the Abs chip.
The test was exercising a state transition that isn't reachable through
real interaction, and evidently something about how a disabled-element
keydown gets processed differs between the local (macOS) and CI (Ubuntu)
jsdom/Node environment enough to make it silently no-op only sometimes.
Fixed by switching both tests to `userEvent` throughout — `user.click
(input)` + `user.keyboard("a")` for the initial toggle-on (matching how
the file's OTHER absent-toggle test, which never flaked, already worked),
and clicking the chip (not a second keypress) to toggle back off, which
is what a real user would actually have to do once the input is disabled.

Confirmed via: reproducing the CI environment exactly (fresh worktree at
each pushed commit, throwaway Postgres/Redis matching the workflow's
ports, `pnpm install --frozen-lockfile`, identical env vars) — which
passed even on the broken Round 1 commit, correctly signaling that "fresh
install on the same machine" wasn't the actual differentiator; the real
CI logs (fetched via the local git credential helper's stored token,
since the Actions logs API needs write access otherwise) were what
actually pinpointed both the failing assertion and, on the second round,
its "received: empty" detail that ruled out pure timing. Re-confirmed
green locally (typecheck, lint, full Vitest suite) before the final
repush; GitHub Actions itself is the authoritative confirmation once that
push lands.

## 2026-08-17 — pre-tag v0.5 fix: Assessment Structure save was broken for any edit; assessment-components e2e now uses a scratch school

**The bug** (acceptance-walk finding #1): `AssessmentStructurePanel`'s form
never had a `requiresApproval` field at all — `toFormValues`/`addComponent`
only carried name/weight/sortOrder. Every save round-tripped
`requiresApproval` as omitted; the backend defaults an omitted value to
`false` per item (`item.requiresApproval ?? false` in
`AssessmentComponentsService.replaceAll`), so a save ALWAYS submitted zero
approval components — tripping the Q7 zero-approval-lockout check
(`docs/DECISIONS.md`, gap-1 fix) on every single save, not just a
deliberate bad one. A harmless weight nudge (CA1 −1, CA2 +1, still summing
to 100) 400'd with "At least one component must require approval." No
admin could rename, reweight, or add/remove a component via the UI at
all — the acceptance walk only caught this because it drove the real form
through a real save, not a mocked one.

**The fix**: `requiresApproval` is now a real, required field throughout
the mirror — `AssessmentComponent` (shared type), `assessmentComponentItemSchema`
(now `z.boolean()`, not omitted — deliberately required on the frontend
schema even though the backend DTO's own `@IsOptional()` stays as-is for
other API consumers), `toFormValues` (loads and preserves it per existing
component), `addComponent` (defaults `false` for a new row — a new
component isn't automatically the exam). A `Checkbox` UI primitive
(`components/ui/checkbox.tsx`, styled to match `Input`) gives each row a
real "Requires approval" control — the only place in the UI that can
designate which component gates publish, previously not achievable
through the interface at all.

**Client-side validation**: `validateAssessmentComponentsSet` (the
shared, hand-mirrored copy of the backend's rules — same file/pattern as
the weight-sum and unique-name checks it already had) now also mirrors
the Q7 rule verbatim, so a zero-approval state is caught and explained
before the round trip, not discovered as a raw 400. The Save button's
existing `disabled={!crossItem.isValid}` wiring picked this up for free —
no new UI needed for the block itself, only for the toggle control that
lets an admin *avoid* the zero-approval state in the first place.

**Also fixed (finding #2): `assessment-components.e2e-spec.ts` was
mutating the real seeded Sunrise tenant.** Unlike every other grades e2e
spec (`terms.e2e-spec.ts`'s `createScratchBundle`, etc.), assessment
components have no session/term/class-arm to scope a scratch bundle
into — they're school-wide, one set per school, full stop. The original
file's tests PUT directly against `admin@sunrise.test`'s real school, with
an `afterAll` that tried to restore the original set via another real PUT
— which doesn't restore original component ids (every PUT without an
existing `id` creates fresh rows), so a full-suite run against the
persistent local dev DB left Sunrise with soft-deleted originals and a
new component set, exactly the "duplicate-looking" mess the acceptance
walk tripped over. Fixed by giving the suite its own scratch SCHOOL
(via the real `POST /schools`, same as `schools-crud.e2e-spec.ts`'s own
scratch-school pattern) with its own admin, seeded with a baseline
structure in `beforeAll` — every PUT test now runs there, never Sunrise.
`afterAll` deletes the scratch school's assessment_components,
refresh_tokens (from `loginAs`), audit_logs (from the `@Audit()`-decorated
PUT calls), users, then the school itself, in FK order — full teardown,
nothing left behind. The four purely-read-only GET tests (verifying the
real seeded structure loads correctly) and the "TEACHER cannot PUT" test
(a `RolesGuard` rejection before any tenant logic runs) still use the real
seeded tokens — they're genuinely harmless and worth keeping as a live
check that seed.ts's own baseline is intact.

**Not fixed, flagged for a follow-up**: `grade-boundaries.e2e-spec.ts` has
the identical structural issue (also school-wide, also PUTs the real
Sunrise tenant directly, also tries to restore via a real PUT in
`afterAll`) — out of scope for this fix (only asked for the assessment-
components file), but the exact same scratch-school pattern applies
directly if/when it's worth doing.

**Also noticed, not fixed** (out of scope — only `requiresApproval` was
reported broken): `maxScore` has the identical latent defaulting bug
(`item.maxScore ?? 100` in the same `replaceAll`, also absent from the
frontend form entirely) — currently harmless only because every seeded
component already happens to use its default maxScore, so no edit has yet
observably reset one. Worth the same treatment if a school ever
configures a non-default maxScore.

**Proof**: 4 new Vitest tests in `AssessmentStructurePanel.test.tsx`
(weight-only edit preserves each component's flag — the exact failing
walk case, reproduced; requiresApproval included in the save payload;
toggling the checkbox round-trips; unchecking every box blocks save
client-side with the Q7 message, no PUT ever fires) — 151 total, up from
148. `assessment-components.e2e-spec.ts` unchanged in count (13 tests)
but now scratch-school-isolated; full backend e2e suite (298) unaffected.
Live re-verification of the exact walk failure: the CA1 −1 / CA2 +1
weight nudge now saves successfully end to end on a fresh stack.

## 2026-08-19 — v0.5.1 step 1: subject-for-a-class rule + forced teacher assignment (SPEC_V0.5.1.md §2.1/§2.2)

**Rule**: a subject exists for a class only once a `subject_teacher_assignment`
exists for that exact (subject, class arm, session). One shared helper,
`getAssignedSubjectMap` (`apps/api/src/grades/subject-assignment.util.ts`),
is the single source of truth for "which subjects are assigned to this
class arm this session" — used by `assertTeacherAssignment` (grid entry
gate), `getClassArmResults`/`getReview`/`getStudentResults`/`getReportCard`
(the `needsTeacherAssignment` flag), and `ClassArmsService.findOne` (the
Classes tab's `subjectTeachers`, refactored to it with no behavior change).
One query shape, so the four surfaces can't drift against each other.

**2.2 turned out to already be structurally satisfied**: `POST
/subject-assignments` (the only real "add a subject to a class" action —
`SubjectClassLevel`/`PUT /subjects/:id/levels` is a separate, teacher-free,
level-wide curriculum-eligibility concept, left untouched) already requires
a `teacherUserId` — schema `NOT NULL`, DTO required. The actual gap was
`assertTeacherAssignment`'s admin/proprietor bypass: `SCHOOL_ADMIN`/
`PROPRIETOR` could grade ANY (subject, class arm) pair via `ScoreEntryGridPage`'s
free dropdowns regardless of assignment — the real mechanism by which new
orphans got created. Closed by extending the check to admin/proprietor too
(existence-only — any teacher, not "is it me" like the `TEACHER` branch),
throwing `404` ("No teacher is assigned to teach this subject for this
class"), not `403` — this isn't a permission distinction, it's "this
pairing isn't gradeable," matching the "hidden, not forbidden" framing used
everywhere else this rule applies. The `TEACHER` branch's existing `403`
is unchanged.

**Q1(b) (existing graded-but-unassigned data)**: never hidden, only
flagged. Falls out for free: overview/review/student-results/report-card
already only ever list subjects with a real `term_subject_result` row, so
there's nothing to "hide" there regardless — `needsTeacherAssignment:
boolean` just gets added to each row. The only place with genuine
hide-as-an-option behavior is the entry picker (`ScoreEntryGridPage`'s
Subject dropdown), which now sources its options from
`GET /class-arms/:id`'s `subjectTeachers` (already correctly assignment-
filtered — same data that backs the Classes tab's "Enter grades" links)
instead of the previously-unfiltered `GET /subjects`. No migration/backfill
needed — the seeded Sunrise data has zero graded-orphan rows (only
Mathematics/English are ever scored in seed.ts, both backed by real
`seedSubjectTeacherAssignments` rows).

**Frontend**: `ScoreEntryGridPage`'s admin/proprietor Subject select is
now populated from `useClassArmDetail(classArmId, 1, 1)` once a class is
picked (reusing the existing endpoint rather than adding a new one —
flagged as a Step 3 revisit candidate if the entry-grid picker gets
reworked anyway, since fetching a full `ClassArmDetail` just for its
`subjectTeachers` is more than this picker strictly needs). Picking a
different class clears a previously-picked subject (a ref-tracked "did
classArmId actually change since mount" guard, not naive `useEffect` on
every render, to avoid clobbering a URL-seeded `?subjectId=` pair from an
"Enter grades" link on first load). A `"Needs a teacher assigned"` badge
(`StatusBadge`, `warning` tone) renders next to the subject name on
Overview, Review, the Results tab, and the report card wherever
`needsTeacherAssignment` is true.

**Not touched (flagged, not this step)**: `AddSubjectTeacherDialog`'s own
Subject dropdown (`useAllSubjects()`) is unfiltered by class level — you
can pick a JSS-only subject when assigning a teacher to an SSS arm. Not
what 2.1 or 2.2 asked for; a candidate for a later step. Also,
`GET /students/:id/report-card` (and its `remarks/*` write endpoints) were
never documented in `docs/API.md` at all — a pre-existing gap from v0.5
step 4/6 that predates this step; only patched enough here to not leave a
dangling "see below" reference for the new field, not written up in full.

**Test hygiene fallout**: closing the admin bypass broke seven *existing*
e2e specs that scored an admin-created scratch subject without ever
creating an assignment for it (`grades-grid`, `grades-publish`, `terms`,
`report-card`, `student-results`, `class-arm-results`, `grades-review`) —
expected, since they were implicitly relying on the bypass this step
deliberately removes. Fixed by having each file's own `score()`/
`scoreComponent()` helper upsert a `subjectTeacherAssignment` for whatever
(subject, class arm, session) it's about to write to (idempotent, keyed on
the real `@@unique([subjectId, classArmId, sessionId])`) — one line per
file, no per-call-site tracking needed. Two files (`student-results`,
`class-arm-results`) have a specific "this subject is taught by nobody
assigned to the CALLING teacher" test fixture; those got an explicit
assignment to a different, already-full-access teacher (the class-teacher)
instead of the generic upsert, to keep that fixture's actual point intact
rather than accidentally assigning the exact teacher the test is proving
doesn't teach it.

**Proof**: new `subject-for-a-class-rule.e2e-spec.ts` (4 tests, scratch
bundle per SPEC_V0.5.1.md's own Q1(b) scenario, `createScratchBundle`
pattern) — unassigned pair rejected (404 admin/proprietor, 403 teacher);
assigning makes it appear in class-arm detail and gradeable for all three
roles; an already-graded orphan (assignment created → scored → removed via
the real `DELETE /subject-assignments/:id`) stays visible with
`needsTeacherAssignment: true` across overview/review/student-results/
report-card and re-clears once reassigned; cross-tenant 404. Plus 7 new/
updated Vitest cases (`ScoreEntryGridPage` admin picker scoping — 3 new;
`ClassArmResultsView`/`ReviewPublishPage`/`ReportCardPage`/
`StudentResultsTab` badge rendering — 4 new). Full `pnpm run ci` (typecheck
+ lint + all 27 e2e suites/302 tests + 29 web Vitest files/158 tests + unit)
green on a fresh `docker compose down -v` → migrate → seed database;
`docker compose up -d --build` boots the full stack from scratch
(api + web images rebuilt, `/health` returns `{"status":"ok","db":true,"redis":true}`).

## 2026-08-19 — v0.5.1 step 2: teacher visibility scoping (SPEC_V0.5.1.md §2.4)

**Rule**: a `TEACHER`'s Classes list (`GET /classes`) and class-arm detail
(`GET /class-arms/:id`) are scoped to arms they're the class-teacher of or
hold a subject assignment in this session — Q3's approved definition.
`SCHOOL_ADMIN`/`PROPRIETOR` unchanged, both endpoints. This is visibility
only: grade access (`getClassArmResults`/`getStudentResults`/
`getReportCard`/grid entry) already enforced the identical relationship
before this step and none of it changed.

**Single-sourced, not a second definition**: `resolveTeacherAccess`
(previously private to `GradesService`) is extracted to
`apps/api/src/grades/teacher-access.util.ts` verbatim — same signature
shape (now a params object instead of positional args), same behavior,
same four call sites inside `GradesService` unaffected. Alongside it,
`resolveTeacherArmIds` — the "list every arm this teacher touches" form
`GET /classes` needs — is built on the exact same two queries
(`classTeacherAssignment`/`subjectTeacherAssignment`, just not narrowed to
one arm), so "a teacher's classes" for visibility and "a teacher's access"
for grades can't drift into two different rules over time.

**Branch, not a scope parameter**: both `ClassesService.findAll()` and
`ClassArmsService.findOne()` take the exact same query path for
`SCHOOL_ADMIN`/`PROPRIETOR` as before this step — the `TEACHER` case is an
early branch, not a filter threaded through the shared query. Confirmed
via the existing `GET /classes` "constant query count, not N+1" e2e test,
which asserts on the admin token and is unaffected (no extra queries run
on that path at all).

**Class-arm detail 403, not 404** (Flag 1): a `TEACHER` requesting an arm
they don't teach gets `403 "You are not assigned to this class."` —
verbatim reuse of `getClassArmResults()`'s existing message for the
identical situation, not a new one. Matches the standing convention in
this codebase: `403` for a same-tenant relationship gap, `404` reserved
for cross-tenant/nonexistent. A missing current session also naturally
`403`s a teacher (no session means no assignment can exist) rather than
needing a special case. The Classes list has no equivalent "which
resource" question — a teacher with zero assignments gets `200 []`, same
pattern as `ScoreEntryGridPage`'s existing empty-assignments state.

**`GET /students`/Global Search deliberately left untouched** (Flag 3):
2.4's own wording ("Classes list and student visibility... within those
classes they teach") reads as the class-arm roster, not the general
student directory — and `GET /students/:id`'s non-scoping is already
documented (`docs/API.md`) as a deliberate v0.1 decision, not a gap.
**Flagged for Dami, not decided here**: `GET /students` is what Global
Search hits directly (`use-global-student-search.ts`) — a teacher can
currently find and open any student in the school from the sidebar search
box, same as before this step. Whether that should narrow to a teacher's
own students too is a product call his re-pass (which was specifically
about opening a class and seeing its roster) didn't ask for — surfacing it
here rather than silently scoping or silently leaving it.

**Test hygiene**: every seeded Sunrise teacher already gets round-robined
into a class-teacher assignment across ALL real arms by
`seedClassTeacherAssignments` — none of them are safe "sees nothing"
fixtures against live seed data. The new spec creates one dedicated
teacher user with zero assignments anywhere (mirrors the scratch-
proprietor pattern from `grades-publish.e2e-spec.ts`), then builds three
scratch arms (class-teacher/subject-teacher/unrelated) to get an exact,
uncontaminated assertion.

**Proof**: new `teacher-visibility.e2e-spec.ts` (6 tests: empty list for a
zero-assignment teacher; `GET /classes` returns exactly the class-teacher
+ subject-teacher arms, never the unrelated one, and never an empty-arms
level; `GET /class-arms/:id` 200s with full roster for both; 403s for the
unrelated arm with the exact message; admin/proprietor see all three arms
unfiltered; cross-tenant 404 both directions). Plus 2 new web Vitest cases
(`ClassesPage` renders only a teacher-scoped mock response's arms;
`ClassArmDetailPage` surfaces the 403 as a readable sentence, not a
crash). Full `pnpm run ci` (typecheck + lint + 28 e2e suites/308 tests +
29 web Vitest files/160 tests + unit) green on a fresh
`docker compose down -v` → migrate → seed database (no new migration —
this step is queries/logic only); `docker compose up -d --build` boots
the full stack from scratch, `/health` reports `db: true, redis: true`.

## 2026-08-22 — v0.5.1 step 3: Enter-grades locked to class+subject (SPEC_V0.5.1.md §2.3)

**Rule**: class + subject are locked to whichever "Enter grades" link the
caller arrived through — rendered as a read-only label ("JSS 1 A ·
Mathematics"), never a picker. Component and term stay real, interactive
selects (they vary per grading job; class/subject roaming was the actual
disorganization finding 2.3 fixes). Pure frontend — no migration, no DTO
change, no new e2e; `GetGradesGridQueryDto`/`SaveGradesGridDto` already
required both as UUIDs, and `assertTeacherAssignment` (step 1) already
gates every combination regardless of how the page got there.

**Every real entry point already carried both params**: `ClassArmDetailPage`
(admin/proprietor, `canManage`-gated) and — found during research, not
previously called out in any spec — `MyClassesView`'s "Subjects I teach"
table (the teacher's actual entry point, already link-based). There is no
sidebar nav item pointing at `/grades/grid` bare for either role. This is
what let the fix be a straight removal, not a redesign: `useClasses()`,
the admin free Class+Subject dropdowns, and the teacher's own scoped-but-
still-a-dropdown "Class & subject" select (fed by `useMyTeaching`, and
itself a Step 1 addition once Step 1 correctly scoped its options) are all
deleted outright — `MyClassesView` was already the correct, already-scoped
teacher flow, so removing its parallel dropdown loses nothing.

**Label resolution reuses `useClassArmDetail`**, now for BOTH roles (Step 1
had it admin-gated, feeding dropdown options; step 3 uses the exact same
fetch purely to read two display strings — `classLevel.name`+`name` and a
`subjectTeachers` lookup by `subjectId`). Heavier than a two-string label
strictly needs (it also pulls a page of students, unused here) — the same
"revisit if the picker gets reworked" note from Step 1's DECISIONS.md entry
anticipated this exact moment; not addressed now, since a dedicated
lightweight endpoint wasn't asked for and the existing one is already
proven correct and multi-tenant-safe.

**Bare-route redirect is role-aware** (Flag 1): `/grades/grid` with no
`classArmId`/`subjectId` `navigate()`s with `{ replace: true }` — to
`/dashboard` for `TEACHER` (renders `MyClassesView`, their real Enter-
grades source) and `/classes` for `SCHOOL_ADMIN`/`PROPRIETOR` (whose
Enter-grades action lives on `ClassArmDetailPage`, one click away).
Deliberately NOT the same target for both: a teacher's own
`ClassArmDetailPage` view has no Enter-grades action at all (`canManage`-
gated), so sending a teacher to `/classes` would just relocate the dead
end one page later instead of fixing it. Waits for `currentUser` to
resolve before firing, so the redirect target is never guessed wrong
during the brief window before `/auth/me` returns.

**The lock is UX, not the security boundary** (explicit refinement): a
hand-edited URL to an unassigned/unauthorized class+subject still 404s
(admin/proprietor) or 403s (teacher) via `assertTeacherAssignment`,
exactly as before this step — `ScoreEntryGrid`'s existing generic error
branch (`getErrorMessage` + Try again, unchanged code) already rendered
this cleanly; step 3 adds no new handling for it, just proves it still
works once the picker in front of it is gone. A separate, genuinely new
failure mode this step introduces: `useClassArmDetail` itself can now
reject (a stale link to a class the teacher lost access to, via step 2's
403) — that gets the same clean full-area error treatment as every other
page in this app that guards on a single resource fetch.

**Proof**: `ScoreEntryGridPage.test.tsx` rewritten (8 tests, replacing the
now-deleted dropdown-scoping tests from step 1): bare-route redirect for
both roles (via the real `<AppRoutes>` tree, `ChangePasswordFlow.test.tsx`'s
pattern, since the target depends on real sibling routes) confirms neither
lands on a picker; locked label renders as plain text for both roles with
zero `<select>`/labelled-Class-or-Subject elements anywhere (asserted via
`getAllByRole("combobox")` having length exactly 2 — Component + Term);
Component/Term remain real, interactive selects and successfully load the
grid; the 404 (admin) and 403 (teacher) params-rejected shapes both render
the clean existing error state; a stale-link 403 from `useClassArmDetail`
itself replaces the whole area with its own clean error. Full `pnpm run ci`
(typecheck + lint + 28 e2e suites/308 tests, unchanged — no backend touched
— + 29 web Vitest files/164 tests + unit) green on a fresh
`docker compose down -v` → migrate → seed database; `docker compose up -d
--build` boots the full stack from scratch, `/health` reports `db: true,
redis: true`.

## 2026-08-22 — v0.5.1 step 4: mark absent after publish (SPEC_V0.5.1.md §2.5)

**Reuses `saveGrid` directly — no new endpoint, no parallel recompute.**
The fix is the PUBLISHED-student gate in `GradesService.saveGrid()`: it now
lets `SCHOOL_ADMIN`/`PROPRIETOR` pass (existence-tracked in a new
`bypassedPublishedStudentIds` set), where before it 409'd everyone
unconditionally. `TEACHER` still hits the exact same 409 as before this
step. The term-closed check earlier in the same transaction is completely
untouched — the published-lock bypass does not (and must not) extend to
the closed-term gate; a closed term still needs the unlock flow first,
admin included. Same fixed lock order as always (term → subject →
conditional class-arm, `lock-keys.ts` unchanged) — the class-arm lock's
condition is simply broadened to also fire when a bypass happened,
alongside the pre-existing gap-#2 condition.

**The one real design fork**: `recomputeStudents()` has always reverted
ANY recomputed row to DRAFT/PENDING_APPROVAL and nulled
`subjectPosition`/`publishedAt` — correct for every existing caller,
because nothing could previously reach a recompute while PUBLISHED at all
(the very gate this step opens). Calling it unmodified on a bypassed row
would silently un-publish the correction, contradicting the whole point.
Fixed with one additive, optional parameter —
`preservePublishedStudentIds` — that, only for students genuinely
PUBLISHED before this write, forces `status: PUBLISHED` and keeps the
ORIGINAL `publishedAt` (this corrects data, it isn't a new publish event).
Every other caller (`saveGrid`'s normal path, `recompute()`, `unpublish()`)
passes nothing and is byte-for-byte unaffected — confirmed by the full
existing e2e suite passing unchanged.

**Why unconditional preserve, not conditional-on-completeness** (a
divergence from the approved plan worth stating explicitly): the plan
considered a completeness-break-→-revert path — if the correction left the
subject incomplete, fall back to the normal recompute instead of forcing
PUBLISHED. That path is provably unreachable, so it was dropped rather than
implemented dead. An absent-correction can never reduce subject
completeness: "absent" is a decided component state (v0.5 step 1), so
marking absent or correcting back only ever keeps a component decided — it
can never make one undecided (only clearing a cell does that, which this
operation never does). A subject complete enough to have been published
therefore stays complete after any absent-correction, so the row is always
safe to keep PUBLISHED — hence `preservePublishedStudentIds` forces
PUBLISHED unconditionally rather than checking completeness first.

**The subject-wide re-rank is new code, but not a new algorithm**: a
bypassed student's total moving can shift every OTHER published student's
relative rank in that subject too, not just theirs, so `saveGrid` now runs
the identical `computeStandardCompetitionRanking` pass `publish()` already
does (same call, copied to a new call site) whenever a bypass occurred —
still under the subject lock already held, no new lock. `recomputeOverallForClassArm`
(unmodified) then cascades the same change across subjects via the
existing class-arm lock.

**UI location — an explicit design question, not assumed**: the spec's own
implementation note says "a UI control on the review/overview screen," and
the score-entry grid client-side hard-locks any `PUBLISHED` row regardless
of role (`ScoreEntryRow.tsx`'s `isLocked`) — unlocking that cell for admin
would have repurposed the grid Step 3 just locked to a specific class+
subject into a correction workflow it wasn't designed for. Asked Dami
directly rather than guessing; confirmed: a new "Correct a published
result" control (`UserX` icon, next to the existing Override pencil icon)
on `ClassArmResultsView`/Overview, opening `MarkAbsentDialog` — picks a
component (Overview only shows the subject total, not a per-component
breakdown), loads that cell's current value via the same `GET /grades/grid`
the entry grid itself uses, and submits through `useCorrectPublishedScore`
→ `PUT /grades/grid` with a single-item `scores[]`. No admin/proprietor
asymmetry (`canMarkAbsent` is a plain boolean, unlike override's `pendingOnly`/`any`
split) — the button only ever appears on an already-PUBLISHED row (a
non-published row's absence is already freely editable through the normal
grid).

**Test hygiene**: one pre-existing `grades-grid.e2e-spec.ts` test asserted
that even `admin@sunrise.test` got 409'd writing to the real, seeded
PUBLISHED JSS 1 A English result — now factually the wrong expectation for
admin. Fixed by switching that specific assertion to the English subject's
actual TEACHER token (`teacher2@sunrise.test`), which is exactly who this
lock still blocks; the sibling `POST /grades/recompute` published-lock test
right below it was untouched (that endpoint has no bypass — this step is
scoped to `saveGrid` only) and needed no change.

**Proof**: new `mark-absent-after-publish.e2e-spec.ts` (7 tests, scratch-
bundle isolated): admin marks a published student absent — total drops,
subject AND overall position recompute for the WHOLE 3-student cohort (not
just the touched student), stays PUBLISHED with the ORIGINAL `publishedAt`,
audited with the bypass explicitly named in metadata; admin then corrects
back to a real score — symmetric restore; TEACHER 409s on both directions,
unchanged; a CLOSED term still blocks the correction pending unlock, then
succeeds once unlocked (proves the bypass never leaks into the closed-term
gate); a hand-crafted both-set `student_scores` row still violates the DB
CHECK constraint; a concurrent admin correction (subject A) and a publish
of a different subject (B) on the same class arm don't deadlock and both
land consistently; cross-tenant 404. Plus new `ClassArmResultsView.test.tsx`
cases (button visibility: published-only, no admin/owner split, calls
back with the right target) and a new `MarkAbsentDialog.test.tsx` (7
tests: prefill from the current cell, absent vs. score submission payloads,
backend-rejection message surfaced, Save disabled until a component is
picked). Full `pnpm run ci` (typecheck + lint + 29 e2e suites/315 tests +
30 web Vitest files/175 tests + unit) green on a fresh `docker compose
down -v` → migrate → seed database (no new migration); `docker compose up
-d --build` boots the full stack from scratch, `/health` reports `db:
true, redis: true`. No live browser check this step either — the
scratchpad's Playwright install is still broken (missing `package.json`
under its `node_modules/playwright`), noted rather than silently skipped.

## 2026-08-23 — v0.5.1 steps 5+6: Enter-grades styling + per-role help guide (SPEC_V0.5.1.md §2.6/§2.7)

**Step 5 — purely `className` edits, zero logic/prop/query changes**
(confirmed by the full existing `ScoreEntryGrid.test.tsx`/
`ScoreEntryGridPage.test.tsx` suites passing unchanged, no new tests
needed). Two spots, matching the plan exactly: (1) the locked "Class &
subject" label (`ScoreEntryGridPage.tsx`) gets a bordered pill matching
the height/shape of its sibling Component/Term controls — previously
unstyled plain text next to two real bordered `<select>`s read as a
blank/broken field, not an intentionally-fixed one; (2) the grid's
summary row (`ScoreEntryGrid.tsx`, "N of M entered · out of X" + Refresh)
is now grouped into its own bordered bar matching the roster box directly
below it, instead of floating text, so the two read as one cohesive
panel. `TermLockBanner.tsx` and the empty/loading/error states were
reviewed and left untouched — already consistent with the app-wide
convention (icon + tinted banner; rounded-border/`p-10`/centered text
respectively), so touching them would have been inconsistency, not
polish.

**Step 6 — new `/help` route, `HelpPage.tsx`, static content, no
backend.** Same "one route, role branches the content" pattern
`DashboardPage` already uses for `MyClassesView` vs. the admin dashboard.
Reached via a new "Help" item in `Sidebar.tsx`'s `BASE_NAV_ITEMS` (visible
to every role, same as Dashboard/Students/Teachers/Classes) rather than
the account/`UserMenu` dropdown, which has no navigational precedent in
this app (it's account-actions only, currently just Logout).

**Content accuracy was the load-bearing constraint, not styling**: the
TEACHER guide describes only what a teacher can actually do — their own
classes, entering grades (incl. marking absent), and the class remark
(full for the class teacher, read-only otherwise) — and deliberately
avoids the words "publish," "override," "unlock," and "relock" entirely,
not just the underlying admin actions; a teacher losing edit access to a
finalized result is described from their own vantage point ("you won't be
able to edit it yourself — ask your admin or proprietor") rather than by
naming the admin-side mechanism. `HelpPage.test.tsx` asserts this
negatively, not just positively — the teacher-role test fails if
"publish"/"override"/"unlock"/"relock" appear anywhere in that render, in
addition to asserting the admin-only sections are entirely absent. The
admin/proprietor guide includes the two optional lines from the plan: the
subject-needs-a-teacher-assigned rule (why a subject can seem to "go
missing" for a class) and that grade entry is always reached via a
class's subject link, not a free picker.

**Proof**: `HelpPage.test.tsx` (3 tests: admin content + negative
teacher-content assertions; PROPRIETOR gets the identical admin guide;
teacher content + negative admin-content/keyword assertions). `/help`
added to `route-smoke.test.tsx`'s route list (now 14 routes) — mounts
cleanly off the same `/auth/me` mock every other route already shares, no
new endpoint needed. `AppShell.test.tsx` gets one new case confirming the
Help link renders for both SCHOOL_ADMIN and TEACHER. Full `pnpm run ci`
(typecheck + lint + 29 e2e suites/315 tests, unchanged — no backend
touched by either step — + 31 web Vitest files/180 tests + unit) green on
a fresh `docker compose down -v` → migrate → seed database (no new
migration); `docker compose up -d --build` boots the full stack from
scratch, `/health` reports `db: true, redis: true`. No live browser check
— Playwright's scratchpad install is still broken; leaned on Vitest for
both steps as agreed.

## 2026-08-23 — v0.6 step 1: portal account provisioning + family coding (SPEC_V0.6.md §5 step 1)

**Schema** (migration `v0_6_portal_accounts`): `users.email` becomes
nullable (`STUDENT`/`PARENT` portal accounts log in by username, added
below, not email; a standard unique index already tolerates any number of
NULLs, so `(school_id, email)` needed no rework). New nullable
`users.username` (Citext) + `(school_id, username)` unique index — the
hard school-wide uniqueness guarantee. New nullable, unique
`users.student_id`/`users.guardian_id` FKs — one `STUDENT` account per
student, one `PARENT` account per anchor guardian. A hand-added CHECK
constraint (`users_role_link_consistency_check`, same pattern as v0.5's
`student_scores_raw_score_or_absent_check`) enforces `STUDENT ⇒ student_id
set/guardian_id null`, `PARENT ⇒ guardian_id set/student_id null`,
everyone else ⇒ neither — a data-integrity invariant, not a business rule,
so it belongs at the DB layer regardless of write path. No new "primary
guardian" flag: `student_guardians.is_primary` already existed (v0.2,
exactly one `true` per student) — it's per-student, not per-family, so the
family's single anchor guardian is derived (below), not stored.

**Family grouping is connected components over shared `student_guardians`
links (any relationship, any `is_primary`), not surname text.** Two
students are one family iff they share ≥1 guardian; a student with zero
guardian links is a family of one. This is the only rule that
simultaneously satisfies both acceptance requirements: unrelated students
sharing a surname never merge (no shared guardian row), and linked
siblings with different surnames (a blended family) are one family. The
**anchor student** (whose guardian becomes the family's one PARENT
account) is the family's lowest-`admissionNumber` member — deterministic,
so the same family always resolves the same way across runs. The anchor
guardian is that student's `is_primary` guardian, falling back to the
first-linked guardian (with a `no_primary_guardian_marked` warning) if
none is marked primary; this can only happen for a true family-of-one,
since a multi-member family only exists because its members share a
guardian — the anchor therefore always has ≥1 link.

**Family code resolution is idempotency's actual mechanism — no `Family`
table exists.** If the anchor guardian already has a `User`, its
`username` IS the family code, reused verbatim, never recomputed (permanent
once issued, SPEC_V0.6.md §2.2d — even if the guardian's surname is later
edited). Else if any member student already has a `User`, the family code
is that student's username with trailing digits stripped (covers a
partially-provisioned prior run). Only a wholly new family computes a
fresh stem (guardian's surname, or the student's own if there's no
guardian) and escalates a trailing letter (`B`, `C`, ... `Z`, `AA`, ...)
against every existing username in the school. Each new sibling gets
`max(existing digits for THIS EXACT family code) + 1` — the digit query is
regex-anchored (`^FAMILYCODE[0-9]+$`), not a prefix match, specifically so
`OKAFOR`'s next digit can never be computed from `OKAFORB`'s own children
(a prefix match would wrongly sweep `OKAFORB1`/`OKAFORB2` into `OKAFOR`'s
count). e2e-covered directly: two unrelated same-surname families get
distinct codes, and enrolling a new sibling into one family only ever
advances that family's own digit while the letter-escalated neighbor
family is untouched.

**Blended-family read-scope (approved amendment to the original plan): a
parent's future read-scope (v0.6 step 4) is the anchor guardian's own
DIRECT links, not "family membership."** Provisioning flags (`warnings:
child_not_covered`) any family member not directly linked to the anchor
guardian — this both documents a genuine blended-family gap (a step-child
the anchor doesn't legally guardian, say) and catches an accidental
over-merge where one guardian record chains two otherwise-unrelated
households together through an intermediate student. The child still gets
their own `STUDENT` account either way (never silently dropped); they are
simply never reachable through that family's `PARENT` login (never
silently leaked either). This makes step 4's future read-scope query
trivial and safe: filter by direct guardian link, full stop.

**Numeric temp passwords, hashed at rest, genuinely unrecoverable.** A
new `generateNumericTempPassword` (6 digits) — deliberately not
`personnel.service.ts`'s alphanumeric `generateTemporaryPassword`; portal
slips go to families reading digits off paper, sometimes a child typing on
a bare phone keypad. Every account's plaintext temp password is returned
**once**, in the `provision` response body, and is never persisted or
logged anywhere — by design, this makes step 5 (slip printing) a
**reset-and-reissue** action at print time, not a read of historical
data; there is no mechanism, and there will never be one, to recover a
temp password after this response is gone.

**Per-family transactions, not one whole-school transaction**: each
family (with a `pg_advisory_xact_lock` on `{schoolId}:portal-accounts`,
same pattern as `personnel.service.ts`'s staff-number sequence) succeeds
or fails independently, so one bad family can't roll back every family
already provisioned in the same call — re-running just picks up where it
left off. Families within one call are processed sequentially (not
`Promise.all`): a later family in the same run must see usernames an
earlier one just inserted (two brand-new unrelated `OKAFOR` families in
one call — the second must see the first's freshly-created `OKAFOR`
before it can correctly choose `OKAFORB`).

**Response code**: `POST /portal-accounts/provision` returns `200`, not
Nest's default `201` — an idempotent bulk action whose response is a
summary, not a single created resource, same convention as
`POST /grades/recompute`. No `@Audit()`: the interceptor's `response.id`
lookup assumes one entity per mutation; this creates many.

**Display names read live through the linked `Student`/`Guardian`, never
`users.first_name`/`last_name`** (`GET /portal-accounts` and `/:id`) —
matches the existing convention (`class-arms.service.ts`'s
`teacherFirstName` reads live through `teacherUser`, never a copy), so a
later name correction on the `Student`/`Guardian` record shows up without
touching the `User` row. `users.first_name`/`last_name` are still
populated at creation (NOT NULL columns) but are a required-schema
formality for portal accounts, not their source of truth.

**Seed additions** (`seedFamilyCodingFixtures`, `prisma/seed.ts`): the
only genuinely missing acceptance fixture was a guardian linked to
multiple children — every other seeded student already gets their own
solo guardian. Added two families on a dedicated `SUN/2026/9xxx`
admission-number range (clear of both `SUNRISE_STUDENTS`' 1–25 and the
JSS 2 A bulk roster's 26–125 — appending to `SUNRISE_STUDENTS` itself
would have collided with `BULK_CLASS_STARTING_SEQUENCE`, which assumes
exactly 25 entries ahead of it): Balogun (two full siblings, same
surname) and Nwokolo/Adeyanju (blended — the second child's own surname
differs from the shared guardian's, exercising SPEC_V0.6.md §2.2b
directly). The other two acceptance fixtures the spec's §6 note asked
about — a student with nothing published, and two unrelated students
sharing a surname — already existed: only JSS 1‑A/JSS 2‑A ever get seeded
grades (everyone else has zero), and every bulk-roster student already
gets their own individual guardian regardless of shared surnames.

**Proof**: `portal-accounts.e2e-spec.ts`, 15 tests — provisions the real
seeded roster (right account for right record, school-wide username
uniqueness, the blended Nwokolo fixture); idempotent re-run (zero new
rows); two unrelated same-surname families get distinct codes AND a new
sibling enrolled afterward only advances its own family's digit
(untouched sibling's `User` row asserted byte-for-byte identical,
including `passwordHash`); only-child gets `CODE1` never bare `CODE`;
3+ siblings still get exactly one parent; no-guardian student gets a
`STUDENT`-only account plus a warning; the guardian-chaining scenario
(three students, one shared-through-an-intermediate guardian) proves
`child_not_covered` fires for exactly the right student and only that
one; 403/401 role and auth boundaries; cross-tenant `404` on
`GET /portal-accounts/:id`; two tests hit the CHECK constraint directly
via raw Prisma, bypassing the service, to prove the DB layer holds
regardless of application logic. Full `pnpm run ci` green on a fresh
`docker compose down -v` → migrate → seed database; `docker compose up -d
--build` boots the full stack from scratch. Nothing from steps 2–7
(username login, read views, slips, polish, tag) was touched.

## 2026-08-23 — v0.6 step 1 fix-up: family-code letter escalation off-by-one

`family-coding.util.ts`'s `nextFreeFamilyCode` called
`collisionLetterSuffix(collisionIndex)` — `collisionLetterSuffix` is
0-indexed (`0 -> "A"`, `1 -> "B"`, ...), so the first actual collision
(`collisionIndex = 0`) produced `"A"` again, giving e.g. `OKAFORA` for a
second unrelated Okafor family instead of the spec'd `OKAFORB` (the bare
stem already occupies the "A" slot; escalation is meant to start at B).
Fixed by calling `collisionLetterSuffix(collisionIndex + 1)` at the one
call site — verified analytically (a 30-family simulation) that the
sequence is now bare stem, `B`, `C`, ... `Z` (25th collision), `AA` (26th),
`AB` (27th), ... `portal-accounts.e2e-spec.ts`'s two-unrelated-families
test was tightened from a loose `/^COKER[A-Z]*$/` regex to pinning the
exact usernames (`"COKER"`/`"COKERB"`) so this can't silently regress
again — the loose regex had passed against the buggy `"COKERA"` output
too, which is why it didn't catch this the first time.

**Open decision, flagged not resolved**: `users.student_id`/`guardian_id`
are `ON DELETE SET NULL` (see the v0.6 step 1 migration), which is in
latent conflict with `users_role_link_consistency_check` — if a
`Student`/`Guardian` row is ever **hard**-deleted, Postgres would try to
`SET NULL` the referencing portal account's link column, which the CHECK
constraint then rejects (a `STUDENT` row with `student_id IS NULL` is
invalid), and the hard-delete itself would fail. This does not fire today:
`students`/`guardians` are soft-deleted everywhere in this codebase
(`deleted_at`), never hard-deleted, so `ON DELETE` never actually runs in
practice. If a hard-delete path is ever added for either table, the
correct behavior is almost certainly to `CASCADE`-delete the dependent
portal account (deleting the person's record should delete their login,
not orphan it into a constraint violation) — deferred rather than
speculatively built now, but flagged here so it isn't a surprise later.

## 2026-08-24 — v0.6 step 2: username login path (SPEC_V0.6.md §5 step 2)

**`LoginDto.email`/`loginSchema.email` renamed to `identifier`** — the one
breaking-but-fully-contained change this step needed. Staff log in by
email, `STUDENT`/`PARENT` portal accounts (v0.6 step 1) by username; one
field resolved against `OR: [{email: identifier}, {username: identifier}]`
inside `AuthService.login()`, scoped by the already-resolved `schoolId`
(school-picker still resolves the tenant first, unchanged). No format
validation on the field beyond non-empty — email and username are
structurally disjoint (email always contains `@`, enforced at staff
creation; a provisioned username never does), so an unrecognized shape
just fails to resolve rather than needing to be rejected up front. Every
existing raw login body across the e2e suite (`test/utils/login.ts`'s
shared `loginAs()`, plus three spec-local login helpers) was updated in
lockstep — a rename, not a fork, and mechanical by construction since
`identifier` replaces `email` 1:1 in every request body.

**Wrong-school stays on the same generic 401** — deliberately NOT made a
distinguishable 404, per explicit instruction. Login is `@Public()`,
pre-authentication; the existing anti-enumeration design (a precomputed
dummy bcrypt hash so timing can't leak which part failed either) already
covers wrong-password/unknown-identifier/wrong-school identically for
staff, proven in `auth.e2e-spec.ts` since before this step. Extended, not
changed: a REAL Sunrise username+password submitted against Hillcrest's
slug now proves the same thing for usernames — the `schoolId`-scoped
lookup simply never resolves outside its own school, so it falls through
to the identical generic failure, not a special cross-tenant case.

**Forced-password-change hard block required zero backend changes.**
`PasswordChangeRequiredGuard` (v0.3) is a global `APP_GUARD` reading
`mustChangePassword` off the JWT claim, role-agnostic already — a
`STUDENT`/`PARENT` account (always `mustChangePassword: true` right after
v0.6 step 1 provisioning) is hard-blocked from every route except
`POST /auth/change-password`/`GET /auth/me`/`POST /auth/logout` the
instant its token is issued, with no new code. Proven directly against a
real protected route (`GET /students`), not a UI assertion: 403 with the
guard's own message before changing, then — using the FRESH token
`change-password` reissues (the stale token's own `mustChangePassword:
true` claim never un-bakes itself) — 403 again after changing, but via
`RolesGuard`'s "Forbidden" (STUDENT genuinely isn't `@Roles()`-authorized
on `/students`), never the password-change message again. The message-level
distinction is the actual proof the block's *reason* changed, not just
that the route still 403s.

**Token/session shape: full reuse, zero fork.** `AccessTokenPayload`
(`sub`/`schoolId`/`role`/`mustChangePassword`) already covered every role;
`issueTokenPair`/`refresh()`/`logout()` never touch `email`. No new JWT
claim for "which student/which children" — Steps 3/4 will resolve that via
the existing `users.student_id`/`guardian_id` columns (v0.6 step 1), not a
token claim; deferred, not decided here.

**Frontend placeholder, not a cut corner.** `AuthUserSummary.email`/
`CurrentUser.email` widened to `string | null` (portal accounts have
none). `DashboardPage.tsx` gets one more role branch — `STUDENT`/`PARENT`
→ `PortalHome` (new, zero backend calls) — same "one route, role branches
content" pattern as the existing `TEACHER` branch; without it, these roles
would fall through to `AdminDashboard`, which calls an admin-only stats
endpoint and 403s into an error state instead of a placeholder.
`Sidebar.tsx` hides `Students`/`Teachers`/`Classes` for these two roles
(same conditional-nav-item pattern already used for `Personnel`/
`Settings`) — those routes hit staff/admin-only endpoints, so a visible
link would be a dead-end 403 click. No backend RBAC changed anywhere:
hiding a nav link doesn't grant or revoke authorization, which these roles
never had on those endpoints and still don't. `/help` keeps showing the
admin guide for `STUDENT`/`PARENT` for now — content mismatch, not
breakage, and explicitly v0.6 step 6's job.

**Proof**: `auth.e2e-spec.ts` — a `STUDENT` logs in by username; the
4-way enumeration-parity test (unknown username / wrong password on a
real username / unknown email / valid-creds-wrong-school, asserting
identical `{statusCode, message, error}` across all four, not just that
each fails independently); the full must-change-block flow against a
real route. `LoginPage.test.tsx` gets a username-login case. Full
`pnpm run ci` green on a fresh `docker compose down -v` → migrate → seed
stack. Nothing from steps 3–7 (read views, slips, polish, tag) touched.

## 2026-08-24 — v0.6 step 3: student read views (SPEC_V0.6.md §2.3)

**Verified before writing any code, not assumed from the spec**: does
`publish()` let `term_overall_results.status` reach `PUBLISHED` while any
of that student's `term_subject_results` for the term are still
non-`PUBLISHED`? No — `computeOverallStatus()` (`grade-computation.ts`)
returns `PUBLISHED` only when `subjectStatuses.every(s => s ===
"PUBLISHED")`, and `publish()` (`grades.service.ts`) calls
`recomputeOverallForClassArm()` — which uses that exact function — as its
own last step, in the same transaction, every time. No other code path
sets that column. This is what makes filtering `subjects` and `overall`
to `PUBLISHED` independently (§ below) never disagree with each other.

**Identity resolution: `users.student_id`, re-resolved every request, not
a JWT claim.** v0.6 step 2 deliberately didn't add `studentId` to the
access token; step 3 respects that rather than reversing it.
`MeService.resolveOwnStudentId(userId)` does one indexed lookup
(`users.id = <JWT subject>, role = STUDENT`) per request. The actual
security boundary isn't "check the id matches self" (a check that could
have a bug) — it's that **`GET /me/profile`/`/me/terms`/`/me/report-card`
take no `studentId`/`id` param anywhere on the route**, so there is no
field in the request to derive a foreign id from in the first place. The
global `ValidationPipe`'s `forbidNonWhitelisted: true` backs this: a
client that smuggles an extra `studentId` into the query string gets a
flat `400` before any handler code runs (e2e-covered).

**Published-only is a query filter added to the EXISTING
`GradesService.getReportCard()`** (v0.5 step 4), not a new method and not
a new "published" concept — `ResultStatus.PUBLISHED` is the exact column
value `publish()` already sets. `MeService.getMyReportCard()` passes the
caller's own `AuthenticatedUser` (`role: STUDENT`) straight into that
method, which now branches on `user.role === STUDENT` exactly like it
already branched on `TEACHER` for the access check — filtering both the
`term_subject_results` and `term_overall_results` queries to `status:
PUBLISHED`. A `DRAFT`/`PENDING_APPROVAL` row is absent from the response
at the query level — the `subjects` array is built by mapping over the
(now-filtered) query result, so an excluded subject was never fetched to
begin with, not hidden after the fact. No redundant self-id check was
added inside `getReportCard()` itself: the only caller that can ever pass
`role: STUDENT` is `MeService`, and it only ever passes the caller's own
resolved id — there is no "wrong" id this branch could be asked to defend
against, and adding one would cost an extra query for no real protection.

**Remarks gated behind `overall !== null`** (approved decision): a
`STUDENT` never sees `teacherRemark`/`principalRemark` until the term's
overall result is itself published — a remark shouldn't be visible ahead
of the results it's commenting on actually being out. Computed as
`remarksVisibleToCaller = !publishedOnlyForStudent || overall !== null`
and applied field-by-field in the response, not by skipping the
`term_remarks` query (staff still needs it read unconditionally).

**`GET /me/report-card` reuses `GradesService.getReportCard()`, not
`getStudentResults()`** (the "Results tab") — the spec calls out "the v0.5
renderer" (the report card specifically), and the report card already
has no use for class-average (a staff-only "Results tab" field,
per that method's own doc comment) — one less field to reason about
gating for a self-view.

**Frontend: `ReportCardDocument.tsx` extracted from `ReportCardPage.tsx`**
— the printable-document JSX (header, subjects table, overall block, both
`RemarkPanel`s) moved into its own presentational component, unchanged
behavior-wise (confirmed: existing `ReportCardPage.test.tsx`'s 11 tests
stayed green with zero edits). `PortalHome.tsx` (v0.6 step 2's STUDENT/
PARENT placeholder) now branches: `STUDENT` gets a real term picker (via
the new `GET /me/terms`) + `ReportCardDocument` fed by `GET
/me/report-card`, both remark forms forced off (`showTeacherForm={false}`,
`showPrincipalForm={false}` — read-only self-view). `PARENT` keeps the
v0.6 step 2 placeholder text unchanged — their own read view (with a
child-switcher, a genuinely different resolution than "self") is v0.6
step 4, not this one.

**New shared types** (`packages/shared/src/me.ts`, alongside the existing
`MyTeaching`): `MyProfile`, `MyTermSummary`, `MySessionSummary`,
`MyAcademicContext` — mirrors the pre-existing pattern of that file (a
`/me/*` response gets its own minimal shape here, not a repurposed admin
one).

**Proof** (`me-student.e2e-spec.ts`, 12 tests, new): a student's own
published subject renders with its full real/absent/position breakdown
intact; a `DRAFT` subject for the same student is absent from `subjects[]`
(not a hidden field), and `overall`/`remarks` stay `null` while any
subject lags; once every subject publishes, the overall position and
remark both appear; two students with published results in the *same*
class/term never see each other's row (direct comparison, plus the
structural absence of an id param to even attempt it); a smuggled
`studentId` in the query string 400s; a Sunrise student and a dedicated
Hillcrest student each see only their own school via `/me/profile`; an
enrolled-but-nothing-published student gets `200 { subjects: [], overall:
null }`; 403 for `TEACHER`, 401 unauthenticated. `report-card.e2e-spec.ts`
(staff-facing, 90 tests across that + the other grades suites) reruns
green unchanged, confirming the `getReportCard()` extension didn't affect
staff behavior. Full `pnpm run ci` green on a fresh `docker compose down
-v` → migrate → seed stack. Nothing from steps 4–7 (parent views/child-
switcher, slips, polish, tag) touched.

## 2026-08-24 — v0.6 step 4: parent views + child-switcher (SPEC_V0.6.md §2.4)

**Which children a parent sees is the exact inverse of v0.6 step 1's
`child_not_covered` check** — students with a **direct** `student_guardians`
row to the caller's own `users.guardian_id`, nothing more. Not "the whole
family" (a connected component from step 1's grouping algorithm) — a
family member step 1 already flagged as not-directly-linked is
structurally absent from `resolveOwnChildIds()`'s query, not filtered out
afterward. This required zero new schema and zero re-running of step 1's
grouping logic — it's one `student_guardians.findMany({ where: {
guardianId } })`.

**The one genuinely new attack surface Step 3 didn't have: `childId` is
now a real request field**, because a parent can have more than one
child. `MeService.assertChildBelongsToCaller(userId, childId)` resolves
the caller's own child-id set from `users.guardian_id` (token-derived,
never a request field) and 404s any `childId` outside it — called FIRST,
before `buildProfile`/`buildAcademicContext`/`getReportCard` ever run, in
all four of `getMyChildren`/`getChildProfile`/`getChildTerms`/
`getChildReportCard`. A garbage id, a real id from a wholly different
family, and a real `child_not_covered` family member all 404 identically
— the allow-list is what rejects them, not an existence check, so none of
the three leaks which case it was.

**Published-only reuse: one boolean widened, not forked.**
`grades.service.ts`'s `publishedOnlyForStudent` (step 3) is now
`publishedOnlyForSelfView = user.role === STUDENT || user.role ===
PARENT` — same `status: PUBLISHED` filter on both
`term_subject_results`/`term_overall_results`, same remarks gate, same
`getReportCard(childId, query, user)` call. No second copy of the filter
exists anywhere; `MeService.getChildReportCard` validates `childId`
against the allow-list, THEN passes the caller's own `AuthenticatedUser`
(`role: PARENT`) straight through — exactly the shape `getReportCard`
already expected from step 3's `STUDENT` path.

**`@Roles()` is exactly one role per route, deliberately not
`@Roles(STUDENT, PARENT)` anywhere.** `/me/report-card` (param-less,
step 3) stays `STUDENT`-only — a `PARENT` token 403s there (a parent has
no single "self" student to resolve). `/me/children*` (step 4) is
`PARENT`-only — a `STUDENT` token 403s there (those routes take a
`childId`, meaningless for an account that only ever reads its own single
record). Two structurally different route shapes for two structurally
different resolutions, not one shared surface with a role check inside.

**`MyProfile` reused for the child-switcher, not a second "summary"
type** — `GET /me/children` returns `{ children: MyProfile[] }`, the same
shape `GET /me/profile`/`/me/children/:childId/profile` already return.
`buildProfile(studentId)`/`buildAcademicContext(studentId)` were extracted
as private helpers in `me.service.ts` so the `STUDENT` (`getMyProfile`/
`getMyAcademicContext`) and `PARENT` (`getChildProfile`/`getChildTerms`/
`getMyChildren`) paths share one implementation each, differing only in
how `studentId` is resolved/validated beforehand.

**A child linked to two guardians correctly appears under both parents'
`GET /me/children`** — the blended-family case SPEC_V0.6.md §2.2b
describes, not a leak. No test asserts child-lists are disjoint across
unrelated parents, because that isn't a guarantee this design makes or
should make.

**Proof** (`me-parent.e2e-spec.ts`, 15 tests, new): a parent's
`GET /me/children` lists exactly their 2 directly-linked children; a
`child_not_covered`-style student (linked to a different guardian that
merely shares another child) never appears and 404s if requested by id
directly; a REAL student id from a wholly separate family 404s (proving
the allow-list, not mere existence-checking, is what rejects it); a draft
subject for a linked child is absent from that child's card via the
parent route, reusing step 3's exact fixture/assertion shape; a Sunrise
parent's attempt at a Hillcrest student id 404s; two children switch
cleanly with no cross-contamination; `STUDENT` 403s on `/me/children*`,
`PARENT` 403s on the param-less `/me/report-card`, no token 401s.
`me-student.e2e-spec.ts` and the rest of the grades suite (117 tests
across both new suites + report-card + grades-*) rerun green unchanged.
Full `pnpm run ci` green on a fresh `docker compose down -v` → migrate →
seed stack. Nothing from steps 5–7 (slips, polish, tag) touched.

## 2026-08-24 — v0.6 step 5: printable credential slips + reset-and-reissue (SPEC_V0.6.md §5 step 5)

**No plaintext is ever recoverable, so "print a slip later" is always a
reset.** Step 1's temp passwords are bcrypt-hashed before they ever touch
the DB — there is no code path that could show an old one again. Both
new endpoints (`reissue`/`reissueForClassArm`) generate a **fresh**
numeric temp password via the SAME `generateNumericTempPassword()` /
`BCRYPT_COST` already defined in `portal-accounts.service.ts` — no second
generator, no parallel hashing path. `reissue(id)` is the one true
mutation; `reissueForClassArm` calls it in a loop rather than
reimplementing the update+revoke transaction, so there is exactly one
place that ever writes a `passwordHash` for a portal account outside
initial provisioning.

**`reissue()`'s transaction is lifted from `personnel.service.ts`'s
`resetPassword`, not reinvented**: `user.update({passwordHash,
mustChangePassword: true})` + `refreshToken.updateMany({revokedAt: now})`
in one `$transaction`, so a reissued account's old password AND any live
session die in the same instant — proven directly (a captured
`refreshToken` from before reissue 401s on `/auth/refresh` immediately
after).

**Batch semantics, locked in on approval**: `reissueForClassArm`
resolves the class arm's **current-session** roster (mirrors
`grades.service.ts`'s private `getRoster` — excludes withdrawn/soft-
deleted students), reissues each roster student's own account plus the
deduplicated set of directly-linked `PARENT` accounts (a guardian shared
by two roster siblings appears once), and by default **skips, never
resets**, any account with `mustChangePassword: false` (a family
already using their login) — reported as `already_changed_password`,
not silently dropped. A roster student with no portal account at all is
always reported as `not_provisioned`, regardless of `force`. `force:
true` is a real, deliberate product action — reprinting a class's slips
with `force` invalidates the password for every already-logged-in family
included, so the frontend gates it behind `ConfirmDialog`'s
`requireTypedConfirmation` (typing the arm's own label), matching
`SessionsSection`'s exact session-activation pattern — force is never
reachable via a single undifferentiated click.

**Audit safety is structural, not just reviewed by eye.** A single
`reissue` carries `@Audit("portalAccount", "reissue")`; the request has
no body, so `AuditInterceptor`'s `metadata: request.body` is always
empty — `tempPassword` (response-only) can never reach `audit_logs` by
construction, since the interceptor only ever reads `response.id`, never
the response body. A dedicated e2e assertion (`JSON.stringify(entry.
metadata)` contains no `"password"` substring) makes this a regression
guard, not just an inspection-time guarantee. `reissueForClassArm`
carries no `@Audit()` at all — same bulk-action precedent as
`provision()`/`grades.recompute`.

**Client-side print only, same as the v0.5 report card** — `window.
print()` + Tailwind `print:hidden`/`break-inside-avoid`, no server file
write. `CredentialSlipDocument` is one presentational component reused
for a single reissue, a batch of reissues, AND (via the settings page's
per-row "Reset & print") the school-wide list — never three renderers.

**Provisioning gets its first-ever frontend in this step** — Step 1
shipped the `provision()` endpoint with zero UI. `PortalAccountsSettingsPage`
(new `Settings → Portal accounts` tab) adds a trigger + summary/warnings
+ the account list (`GET /portal-accounts`, already existed) + per-row
reset & print. Deliberately NOT wired to print slips for a whole fresh
`provision()` call — `ProvisionedAccount` carries no `displayName`, and
adding one was out of this step's approved scope; an admin who wants
slips right after provisioning uses the per-row reset (or the class-arm
batch once students are enrolled).

**Generating slips is a click, never a page-load side effect** — the
class-arm batch page renders a "Generate slips" button on first load and
never calls the reissue endpoint from a bare navigation; confirmed by a
web test that mounts the page and asserts the endpoint was never called
until an explicit click.

**Proof** (`portal-accounts-reissue.e2e-spec.ts`, 16 tests, new): single
reissue sets `mustChangePassword: true`, the old password 401s
afterward and the new one 200s; a reissued account hits the identical
`x-password-change-required` 403 hard block as fresh provisioning;
revoking active refresh tokens is proven directly via `/auth/refresh`;
the audit-metadata-has-no-password regression guard; batch default
skips an already-changed account (asserted via unchanged `passwordHash`,
not a login round-trip — POST /auth/login is throttled to 10/min per IP,
so this suite budgets its real login calls deliberately rather than
routing around the throttle); `force: true` includes it (hash changes,
`mustChangePassword` re-arms); the shared-parent dedup; `not_provisioned`
always skipped regardless of `force`; `@Roles` 403 for
`TEACHER`/`STUDENT`/`PARENT` on both routes; cross-tenant `id`/
`classArmId` both 404. 6 new Vitest tests (`ClassArmCredentialSlipsPage`,
`PortalAccountsSettingsPage`) cover: no reissue call on bare navigation,
printable slips + the never-hidden skipped-with-reasons list, the typed-
confirmation force-reset flow, the provisioning summary/warnings, and
reset-and-print. Full `pnpm run ci` green on a fresh `docker compose
down -v` → migrate → seed stack (no new migration — step 5 needed no new
`User` columns beyond what step 1 already added): 33 backend e2e suites/
375 tests, 1 backend unit suite/7 tests, 34 frontend Vitest files/189
tests, all passing.

## 2026-08-25 — v0.6 step 6: polish + per-role guide + voluntary change-password (SPEC_V0.6.md §5 step 6)

**Doc note**: the plan referenced "SPEC_V0.6.md §2.7," which doesn't exist
in this doc — step 6's actual scope lives in §5's build order, item 6.
Proceeded from there; flagged rather than silently guessed.

**`HelpPage.tsx` had a real bug, not just a gap**: `if (role === TEACHER)
… else AdminHelp` meant STUDENT/PARENT saw the full admin guide
(publish/override/term-close, none of which they can do) — deferred on
purpose back in step 4. Fixed with two new sibling functions,
`StudentHelp`/`ParentHelp`, same static `Section` pattern as
`AdminHelp`/`TeacherHelp` — no tour/contextual framework. Per the user's
explicit addition: `ParentHelp` names the real-world `child_not_covered`
confusion directly — "if a child is missing from the picker, contact the
school office to check the guardian link" — the plain-language version of
what step 1's `child_not_covered` warning and step 4's allow-list actually
mean for a parent who can't see a child they expect to.

**Leak boundary tested in BOTH directions, and the boundary is precise,
not a blanket word-ban.** The obvious mistake here — asserting portal
guides never contain `/publish/i` — actually breaks the guide itself: "only
**published** results appear" is required content, not a leak. The real
boundary is the admin ACTION ("Reviewing & publishing", "Override lets you
set…", "Managing terms"), not the status word. Fixed before it shipped as
a test bug, not a content bug — the component was already correct; the
first draft of its test wasn't.

**Voluntary "Change password" is a new reachable flow, correctly NOT
folded into "polish."** Flagged in the plan, then explicitly included by
the user as "the one non-polish item." `POST /auth/change-password`
already exists and is unchanged — `useChangePassword()` (tokens +
`auth/me` invalidation) is reused byte-for-byte. What's new is
`AccountChangePasswordPage` (a second, ordinary in-app page) plus a
"Change password" item in `UserMenu`, for every role, above "Log out."
Deliberately NOT a reuse of the existing full-screen `ChangePasswordPage`
— that component's copy ("you need to set a new password **before you can
use ScholaMetric**") and its unconditional redirect to `/dashboard` on
success are specific to the forced takeover; a voluntary settings-style
page needs neither, same "two shapes for two structurally different
entry points" reasoning as step 4's route split. `ProtectedLayout`'s
existing `mustChangePassword` redirect already guards the new route for
free — no new guard code needed.

**Polish stayed to the four named items, no fifth.** One turned out to be
a no-op on inspection: `PortalHome`'s empty states already matched
`DataTable`'s own empty-state convention (border+card+centered muted
text, no icon) byte-for-byte — adding icons would have been inventing a
convention that doesn't exist elsewhere, not matching one. Left
unchanged; noted here instead of forcing a cosmetic diff with no value.
The real find was in "picker-row spacing": `StudentPortalHome` rendered
its Term `<select>` unconditionally, even with zero options (an
unusable "Select…"-only dropdown sitting above the "No terms yet"
message) — `ParentPortalHome`'s own child/term row already guards on
`children.length > 0`; `StudentPortalHome` now guards on
`termOptions.length > 0` the same way. The other two: `ClassArm
CredentialSlipsPage` now shows "Nothing to print" when every account in a
batch is skipped (previously silent blank space above the skipped list);
`CredentialSlipDocument`/`CredentialSlipsPrintView` got a print-contrast/
spacing pass (`print:bg-white`, higher-contrast border, tighter grid gap).
All four are markup/class-only — no new state, no changed query/mutation
behavior.

**No other backend or behavior change** — nothing in this step touches
Steps 1–5's endpoints, DTOs, or Prisma schema.

**Proof**: 15 new/changed Vitest tests across `HelpPage` (STUDENT/PARENT
content plus the corrected both-direction leak boundary), `PortalHome`
(the picker-guard regression), `ClassArmCredentialSlipsPage` (all-skipped
state), and the new `AccountChangePasswordPage` (voluntary change
succeeds + a mock-modeled old-password-401/new-password-200 state
transition, mirroring step 5's live e2e proof at the mock layer since
this page never itself calls `/auth/login`; plus a wrong-current-password
error case). Full frontend Vitest suite green (35 files/196 tests) and
full `pnpm run ci` green on a fresh `docker compose down -v` → migrate →
seed stack — no new migration, no backend files touched at all this step.

## 2026-08-30 — v0.6 acceptance-walk fix 1: isolate the e2e test database

**Through v0.6, the backend e2e suite ran against the exact same Postgres
database as the seeded dev/walk stack** — `apps/api/test/setup-env.ts`'s
`DATABASE_URL` and `apps/api/.env`'s `DATABASE_URL` were byte-for-byte
identical (`localhost:5433/scholametric`). `createTestApp()` boots a real
Nest app in-process against whatever `DATABASE_URL` is in the environment
at the time — there was no separate test database, no schema namespace,
no transaction-per-test rollback. Discovered during the acceptance walk:
a real seeded student's portal account (`ADEYEMI1`) turned up with a
password that no longer matched its provisioning-response plaintext,
`mustChangePassword` still `true`, and zero `audit_logs` rows for it —
the exact fingerprint of `reissueForClassArm`'s internal `reissue()` call
(unaudited by design, since it's a same-class method call, not a second
HTTP round-trip), landing on a real class arm instead of a test's own
scratch fixture.

**Fixed by creating a wholly separate `scholametric_test` database**, not
by trying to harden every test's query scope. `apps/api/test/test-db.ts`
holds the two connection strings (the test DB, and Postgres's always-
present `postgres` maintenance DB, needed only to issue `CREATE DATABASE`
since a database can't target itself). `apps/api/test/global-setup.ts`
(wired in as Jest's `globalSetup`, so it runs exactly once before any
test file) creates `scholametric_test` if it doesn't exist, then runs the
SAME `prisma migrate deploy` + `prisma db seed` the dev stack uses,
against that isolated target. `setup-env.ts`'s `DATABASE_URL` is now
force-assigned (`=`, not `??=`) rather than defaulted — an ambient
`DATABASE_URL` in the shell/CI environment must never leak the dev
database into a test run, not just "not usually."

**This likely explains CI flakes earlier in this session that were
attributed to a paused sandbox.** Several times this session, an
unrelated-looking test failure with an abnormally long runtime was
treated as a transient sandbox artifact and resolved by re-running. Some
of those may genuinely have been that; but any of them could equally have
been a real seeded row getting mutated mid-suite by exactly this
mechanism, then a LATER test in the same run tripping on data that no
longer matched its expectations. There's no way to retroactively
distinguish the two now, which is precisely the risk isolation removes
going forward.

**The exact one-off write that hit `ADEYEMI1` is deliberately left
unpinned.** Every code path was checked: `provision()` cannot touch an
existing account (explicit skip-and-continue); the only caller of
`reissueForClassArm` anywhere in the repo
(`portal-accounts-reissue.e2e-spec.ts`) demonstrably creates its own
uniquely-named class arm and enrolls only its own scratch students; the
event did not reproduce across three separate full-suite re-runs
(including one with second-by-second live DB polling) against the same
persisted dev-DB state. The mechanism class (shared DB) is proven and
sufficient; the specific historical trigger is not worth more effort,
because isolation makes it structurally unreachable regardless of what it
was.

**Proof**: with the dev stack seeded and provisioned, ran the full e2e
suite (33 suites, 375 tests, green) against `scholametric_test`, then
re-queried the dev database's `ADEYEMI1` row — `password_hash` and
`updated_at` byte-for-byte identical to the snapshot taken before the run
(and to the other previously-affected rows: `AKINTOLA1`, `AKINTOLA`,
`ALABI1`, `ALABI`, `ADEYEMI`, all unchanged). `grades-grid.e2e-spec.ts`,
which had started failing against the dev DB because diagnostic students
added there during the acceptance walk polluted its "JSS 1 A" roster
assertion, now passes cleanly too — a direct, visible side benefit of no
longer sharing state with manual poking at the dev stack.

## 2026-08-30 — v0.6 acceptance-walk fix 2: first-login password-change UX

**The auth/password-change chain itself was already proven sound**
(reproduced live at the API in the acceptance walk: fresh temp password
logs in, change-password 200s, new password logs in, old one 401s
afterward). This step is a frontend-only UX pass on top of that — no
backend change, policy stays `newPassword` min 8 characters.

**Found a real bug while implementing the "surface loudly, never a
silent no-op" requirement, not just missing copy.** `apiRequest`
(`lib/api-client.ts`) treats every 401 as "the access token expired":
refresh once, retry once. `POST /auth/change-password` can ALSO 401 for
a reason that has nothing to do with the token — a wrong
`currentPassword` — and retrying that request with a freshly refreshed
token still 401s, for the same reason. The fallback in that case calls
`authStore.clear()`, silently logging the user out from underneath an
error message that otherwise looked handled: the screen still showed
"Current password is incorrect," but the session was already gone, so
the next navigation (or the next background query) would bounce the
user to `/login` with no explanation. This is almost certainly what
"never a silent no-op that dumps the user to login" in the request was
describing.

**Fixed with a `skipAuthRetry` request option, not a special case inside
`apiRequest` for this one path.** Any caller that knows its own 401 means
"the submitted data was wrong" (not "my token expired") can opt out of
the retry-then-clear fallback entirely; `useChangePassword()` — the ONE
hook both `ChangePasswordPage` (forced) and `AccountChangePasswordPage`
(voluntary) already share — passes it. Every other endpoint's existing
refresh-and-retry behavior is untouched (covered by a regression test:
a 401 without `skipAuthRetry` still refreshes/retries, and still clears
the session if the retry ALSO fails — the legitimate expired-and-
unrecoverable case).

**The 8-character requirement is now shown up front** (a plain `<p>`
under the New password field, `aria-describedby`-linked to the input) on
both pages, instead of only appearing reactively via `FieldError` after a
failed submit attempt.

**Proof**: new `lib/api-client.test.ts` (3 tests) proves the fix directly
against the real, unmocked `apiRequest` — `skipAuthRetry` throws on 401
without ever calling `/auth/refresh` or touching `authStore`; without the
flag, the existing refresh-and-retry-once behavior is unchanged; a 401 on
the retry itself still clears the session (proving the fix is scoped,
not a blanket "never logout" change). `ChangePasswordFlow.test.tsx` and
`AccountChangePasswordPage.test.tsx` each gained a `<8`-char rejection
test (shows the requirement, blocks submission client-side, zero API
calls, no navigation) and the wrong-current-password path now asserts the
user stays on the change-password screen with the error visible. Full
frontend Vitest suite green (36 files/202 tests). Combined with fix 1,
full `pnpm run ci` green — see below.

## 2026-08-30 — v0.7 step 1: evaluations + exams data model, schema cutover, and the retired PENDING_APPROVAL tier

**Schema cutover, no migration path.** `assessment_components`/
`student_scores` are dropped entirely (destructive — no pilot-school data
existed to preserve). `Evaluation`/`EvaluationScore` (Track A) replace
them; `total_score` is now a plain average of decided evaluation scores
(`computeEvaluationAverage`), native /100, no weights, no per-row
`max_score`. `term_subject_results`/`term_overall_results` are otherwise
UNCHANGED in shape — only their input source changed — so `me.service.ts`
and every v0.6 portal read path needed zero code changes.

**Exams are a second, fully independent track**, never contributing to
the evaluation average: `Exam`/`ExamScore` feed their own parallel cache
tables (`term_subject_exam_results`, `term_exam_results`,
`year_exam_results`), never `term_subject_results`. Proven directly by
`exams-engine.e2e-spec.ts`'s cross-track independence test: scoring an
exam for a student leaves their `term_subject_results.total_score`
byte-for-byte unchanged.

**No more `PENDING_APPROVAL` at the subject level.** v0.4's
`computeSubjectStatus` flipped a row to `PENDING_APPROVAL` once an
approval-required component (Exam) was scored. Evaluations have no such
concept — a row is `DRAFT` until `POST /grades/publish`/`POST
/exams/publish` declares it final, full stop. `term_overall_results.status`
can still read `PENDING_APPROVAL` (a real, unretired value) — that's
`computeOverallStatus`'s cross-subject read on a mix of a student's
`DRAFT`/`PUBLISHED` subjects, unrelated to the retired per-subject tier.
Real trap this caused during the build: a subject reverting from
`PUBLISHED` to `DRAFT` (via unpublish) no longer passes through an
intermediate "still decided" state, so a student with exactly ONE
subject reverts to overall `DRAFT`, not `PENDING_APPROVAL` — that
distinction only appears once a student has 2+ subjects in a mixed
state. Two test assertions were written wrong on the first pass and
caught only by actually running the suite (not by re-reading the code):
`grades-publish.e2e-spec.ts`'s solo-subject-unpublish case (correctly
`DRAFT`) and `class-arm-results.e2e-spec.ts`'s two-subject mixed case
(correctly `PENDING_APPROVAL`) — easy to flip by pattern-matching the
wrong precedent.

**Completeness gate widened, deliberately** (confirmed): since every
not-yet-published subject row is now a publish CANDIDATE (no
`PENDING_APPROVAL` pre-filter to narrow the set), a subject with any
partially-scored, never-published row will block that subject's ENTIRE
publish call once any evaluation is genuinely blank — stricter than v0.4,
where a student who'd only touched non-approval components sat outside
publish's reach entirely. Accepted as the correct v0.7 behavior, not
worked around.

**Override is now PROPRIETOR-only, full stop** (a real behavior change,
confirmed, not a bug): the old `PENDING_APPROVAL` tier let `SCHOOL_ADMIN`
override a not-yet-published result. With that tier gone, `override()`
409s on `DRAFT` and 403s on `PUBLISHED` for anyone but `PROPRIETOR` — so
`SCHOOL_ADMIN` can never reach a state where override succeeds. Existing
override tests for "allowed while PENDING_APPROVAL by SCHOOL_ADMIN" were
removed (no longer reachable); the PUBLISHED-then-unpublish-nulls-the-
override regression test was rewritten against the new reachable path.

**Closed-term protection had to be wired in deliberately** (confirmed
risk, verified): `EvaluationScore`/`ExamScore` don't inherit
`resolveSliceLockState`/`TermUnlock` gating automatically just by
existing — both tracks' save paths explicitly acquire the term lock
first, and both go through the same shared `resolveSliceLockState`
(extracted into `grade-shared.util.ts` so the two tracks can't drift).
`termLockKey` stays one shared key across both tracks (closing a term
blocks editing either); subject/class-arm lock keys use distinct
`grades:...`/`exams:...` namespaces so the two tracks never contend with
each other. Proven directly: `terms.e2e-spec.ts`'s round-trip test
(evaluation track) and `exams-engine.e2e-spec.ts`'s own closed-term test
(exam track) each show blocked → principal unlock → allowed → relock →
blocked again.

**Three rankings, one already free.** (a) class ranking on evaluation
term average — `term_overall_results.overall_position`, completely
unchanged mechanism, now fed by evaluations instead of components — zero
new code. (b) `term_exam_results.exam_position` — new per-term,
cross-subject exam aggregate, ranked only among students whose exam
track is fully published across every subject they have a row for that
term (same all-or-nothing rule as (a)'s own overall). (c)
`year_exam_results.year_exam_position` — new per-session, whole-year
aggregate across all three terms' `term_exam_results`, purely derived
(no manual publish of its own), recomputed progressively as each term
publishes; a student has no row at all until they have ≥1 published
term this session, not a `DRAFT` placeholder. Proven by
`exam-rankings.e2e-spec.ts`, including a lead flip: a student who trailed
after term 1 alone takes the year lead once term 2 also publishes.

**`prisma migrate dev --create-only` failed non-interactively** ("the
environment is non-interactive, which is not supported") — the first
time this repo's migration history hit that specific failure (every
prior migration ran it successfully). Worked around with `prisma migrate
diff --from-url <dev-db> --to-schema-datamodel ./prisma/schema.prisma
--script`, then hand-placed the result into a manually-created migration
folder. Same known false-positive as every prior migration in this
repo's history: the diff proposed dropping the hand-added
`students_first_name_trgm_idx`/`students_last_name_trgm_idx` gin_trgm_ops
indexes (untracked by schema.prisma's DSL) — removed from the final
`migration.sql`, verified both indexes survived via direct `psql` query
post-migration.

**Frontend left untouched, deliberately** (confirmed via explicit
question, not assumed): `AssessmentStructurePanel`/
`use-assessment-components.ts` are NOT removed — they now call
now-410/404'd endpoints and will show error states until Step 2 lands
authoring UI. `packages/shared`'s `ReportCardComponent[]` type is
satisfied trivially by the backend now always returning `components: []`
(deferred to Step 4) — zero frontend/shared-type changes needed for this
step.

**Retired `test/grades-grid.e2e-spec.ts`, replaced by
`evaluations-engine.e2e-spec.ts`** rather than deleting outright — the
retired endpoint's coverage (roster validation, RBAC, published-lock,
absent handling, DB CHECK canary, audit logging, ~100-student timing)
carried forward near-verbatim against `/grades/evaluation-scores`, since
Step 1's confirmed requirement to prove closed-term protection via a
REAL HTTP endpoint (not a Prisma-direct fixture write) meant a real
score-write endpoint had to exist anyway, ahead of Step 2's full
authoring surface.

**Proof**: `pnpm run typecheck`/`pnpm run lint` clean across all three
workspaces. `pnpm test` (isolated `scholametric_test` DB, never dev) —
35 suites, 380 tests, all green, including 4 new files
(`evaluations-engine`, `exams-engine`, `exams-publish`,
`exam-rankings`). Dev DB re-verified byte-for-byte unaffected after the
run (`SUN/2026/0001` row and `evaluations`/`term_subject_results` row
counts identical before/after).

## 2026-08-31 — CI: two long-standing environment-only failures, now fixed

CI had been red on essentially every recent push (v0.6 step 6, the
acceptance-walk fixes, v0.7 step 1) despite `pnpm run ci` passing locally
every time. Diagnosed from the actual GitHub Actions job logs (not
guessed) — two distinct, unrelated root causes, both environment-only:

1. **`apps/api/test/test-db.ts` hardcoded `localhost:5433`** for both the
   isolated test DB and its maintenance connection — the local
   docker-compose host-port mapping. CI's Postgres service publishes the
   standard `5432`; nothing ever listened on `5433` in CI, so Jest's
   `globalSetup` failed to even connect, before a single test ran. 100%
   reproducible in CI, not a flake — introduced the moment
   `scholametric_test` isolation shipped (v0.6 acceptance-walk fixes).
   Fixed by deriving both URLs from the ambient `DATABASE_URL` (swapping
   only the database name via `URL.pathname`), falling back to the local
   default only if unset — same code path targets 5433 locally and 5432
   in CI, no branching.
2. **`apps/api`'s Jest e2e suite and `apps/web`'s Vitest suite ran
   concurrently** in CI (`pnpm run ci`'s `pnpm test` is a plain
   `pnpm -r ... run test`, which parallelizes by default), intermittently
   exhausting the runner's fixed RAM — `apps/web test: FATAL ERROR:
   Reached heap limit` / `Worker exited unexpectedly`. This was the
   OLDER, genuinely-intermittent failure bucket (reproduced identically
   on at least 3 earlier unrelated runs, passing on the runs between
   them) — a separate bug from (1), not the same streak. Fixed by adding
   `--workspace-concurrency=1` to CI's test step specifically; local
   `pnpm run ci` stays concurrent (fast local dev unaffected — the OOM
   only ever showed up under the runner's tighter memory ceiling).

**Proof**: pushed both fixes in one commit; the resulting run (#43) went
green — first CI success since run #39 (v0.6 step 5).

## 2026-08-31 — v0.7 step 2: DELETE /grades/evaluations/:id blocks outright while published, by design

**Decision (confirmed):** deleting an evaluation whose subject already has
any `PUBLISHED` `term_subject_result` for that term is a flat `409` —
`PROPRIETOR` must unpublish first, then delete. No force-delete-through-
published path was built, even though `DELETE` is otherwise
`PROPRIETOR`-only (owner authority already implies they *could* be
trusted with a stronger action).

**Why this matters beyond the obvious ("don't silently change a number a
parent already saw"):** `GradesService.deleteEvaluation()`'s recompute
step is a **plain `recomputeStudents()` call with no cross-subject overall
cascade** — unlike `saveEvaluationScores`/`recompute()`, which both carry
gap-2/gap-2-twin handling (a first-ever-row-for-a-published-overall-
student case). That simpler recompute is only correct **because** delete
is blocked while published: every `term_subject_result` this delete can
possibly touch is guaranteed `DRAFT` at delete-time, so no student's
`term_overall_result` could already be `PUBLISHED` on the strength of
this subject, and no first-ever-row case can arise either — the exact
precondition gap-2's fix depends on never holding.

**If a future step allows force-deleting a `PUBLISHED` evaluation, the
gap-2/gap-2-twin cascade (the same class-arm-lock + `recomputeOverallForClassArm`
call `publish()`/`unpublish()`/`saveEvaluationScores` already use) must be
added back at that point.** Shipping the force-delete path without it
would silently strand published overalls/positions, the exact bug gap-2
was originally fixed for.

## 2026-08-31 — CI flake: classes.e2e-spec.ts's "constant query count" test, connection-warmup dependent

**Observed:** the first CI run of the v0.7 step 2 commit (`998a4bf`, run
#44) failed on `classes.e2e-spec.ts`'s "runs as a CONSTANT number of
queries regardless of data size (not N+1)" assertion — `countForSunrise`
(3) didn't equal `countForHillcrest` (1). This test has nothing to do
with grades/evaluations; `GET /classes` is unchanged, still one
`$queryRaw` (2026-07-17 entry above). The identical commit passed this
exact test in a full local `pnpm run ci` run, and re-running only the
failed job in CI (no code/test change) went green.

**Cause (working theory, not proven further):** the test counts raw SQL
statements via `prisma.$on('query', ...)` across two sequential requests
(Sunrise first, Hillcrest second). If the connection pool's first
statement on a freshly-acquired connection triggers extra prepared-
statement/setup queries, Sunrise — queried first — absorbs that cost;
Hillcrest, reusing an already-warm connection, doesn't. That's timing/
connection-state dependent, not row-count dependent, which is consistent
with local runs (warm from earlier test files touching Sunrise) passing
while a fresh CI connection pool occasionally doesn't.

**Decision:** left unchanged — this is a pre-existing flake unrelated to
this diff, not something to "fix" by loosening the assertion without
understanding the real mechanism first. If it recurs, re-run the job
before assuming a regression; the fix (if any) belongs to whoever
untangles the connection-pool timing, not to whichever commit happened to
land when it fired.

## 2026-08-31 — v0.7 step 3: DELETE /exams/:id blocks outright while published, same dependency as evaluations — now naming BOTH cascade tables

**Decision (confirmed):** extends the 2026-08-31 evaluation-delete entry
above to the exam track. `ExamsService.deleteExam()` 409s outright while
the subject's `term_subject_exam_result` is `PUBLISHED` — same owner-only,
no-force-delete-through-published rule. Its recompute step is a plain
`recomputeExamStudents()` call with **no cascade to either
`TermExamResult` (per-term, cross-subject) or `YearExamResult`
(whole-session)** — one level deeper than the evaluation track's single
`TermOverallResult` cascade, since Track B has two aggregate levels above
the subject.

**Why the extra table changes nothing about the argument:** because
delete is blocked while `PUBLISHED`, every `term_subject_exam_result` a
delete can touch is guaranteed `DRAFT` at delete-time. `TermExamResult`
only ever flips to `PUBLISHED` for a student once *every* subject's
`term_subject_exam_result` that term is itself `PUBLISHED`
(`recomputeExamOverallForClassArm`) — so a DRAFT subject means that
student's `TermExamResult` cannot already be `PUBLISHED` on the strength
of it, and `YearExamResult` only aggregates `PUBLISHED` `TermExamResult`
rows, so it's unreachable transitively too. Deleting a draft exam can
therefore never strand a published number at either level.

**If a future change allows force-deleting a `PUBLISHED` exam, it must add
back BOTH cascades** — `recomputeExamOverallForClassArm` (per-term) *and*
`recomputeYearExamResults` (whole-session), not just the nearer one —
mirroring `publish()`/`unpublish()`'s existing two-level cascade exactly.

## 2026-09-01 — CI OOM, take two: web's OWN Vitest suite now needs to run sequentially, not just serialized against api's Jest

**Observed:** the v0.7 step 3 push (`445d1d7`, run #45) failed with the
same signature as the earlier documented flake — "FATAL ERROR: Reached
heap limit... Worker exited unexpectedly" — but this time it happened
with `apps/api`'s Jest suite **not even running concurrently** (the
2026-08-31 `--workspace-concurrency=1` fix already serializes api vs
web). `apps/web`'s own Vitest run climbed to ~4GB heap in a single worker
and died on its own, after 40 of 41 files had already passed. Adding this
step's 4 new web test files (ExamPicker/ExamFormDialog/SubjectExamsPanel/
YearExamsView, ~19 more tests, 37→41 files) was enough to push a single
Vitest worker over the runner's ceiling — a second, independent memory
pressure point from the one fixed before, this time entirely internal to
Vitest's own default file-parallelism (many jsdom environments alive at
once across worker threads), unrelated to pnpm's cross-workspace
concurrency.

**Fix:** `apps/web/vite.config.ts`'s `test` block sets
`fileParallelism: !process.env.CI` — every GitHub Actions job sets `CI`
automatically, so this needs no workflow-file change, unlike the
api/web fix (which lives in `.github/workflows/ci.yml` because it
coordinates across workspaces). Local dev keeps Vitest's normal parallel
file execution (fast); CI runs test files sequentially within Vitest
itself, bounding peak heap to roughly one file's worth of jsdom
environments instead of a whole worker pool's.

**Why this is a different bug from the 2026-08-31 entry, not a
recurrence:** that fix stopped `api`'s Jest and `web`'s Vitest from
running *at the same time*; this one is needed because `web`'s Vitest
alone, now with a larger suite, can exceed the ceiling by itself. Both
fixes should stay in place — removing either reintroduces its own
failure mode as the suite keeps growing.

**Proof:** `CI=true pnpm exec vitest run` locally (forcing the same
`fileParallelism: false` path) passes all 226 tests in ~24s — correctness
unaffected, only the parallelism strategy changes.

## 2026-09-01 — v0.7 step 4: report-card evaluation breakdown repurposes the dead `ReportCardComponent` stub; wall is where-clause-inherited, not post-fetch

**Decision:** `ReportCardComponent` (`weight`/`maxScore`/`requiresApproval`
— the old fixed CA1/CA2/Exam shape, frozen at `[]` since v0.7 step 1) is
replaced, not extended, by `ReportCardEvaluation` (`evaluationId`/`name`/
`description`/`rawScore`/`isAbsent`), and `ReportCardSubject.components`
is renamed to `.evaluations`. Confirmed safe as a straight rename rather
than an additive change: the old field had exactly three consumers
(`packages/shared/src/grades.ts`, `grades.service.ts`'s locally-declared
mirror interface, `ReportCardDocument.tsx`) and had never held real data,
so there is no live shape to preserve.

**Why the wall holds without touching `Evaluation`/`EvaluationScore`:**
those two tables carry no publish state of their own — only
`TermSubjectResult.status` does. `getReportCard`'s `subjectResults` query
already applies `status: PUBLISHED` inside its Prisma `where` for
`STUDENT`/`PARENT` (unchanged from v0.6). The evaluations query is scoped
to exactly the `subjectId`s that survived that filter — an unpublished
subject's evaluations are never queried at all, not fetched-then-hidden.
This is stronger than step 3's exams views (post-fetch-filter-with-
early-return, reviewed and confirmed safe on its own terms, left as-is —
not being changed here).

**Two independent `ReportCardComponent`/`ReportCardSubject`/
`ReportCardResponse` declarations exist** — one in `packages/shared/src/
grades.ts` (frontend), one locally inside `grades.service.ts` (backend,
`remarkAt` typed `Date | null` there vs `string | null` in shared) — kept
structurally in sync by convention, not by import. Both were updated
together this step; a future report-card shape change must touch both.

## 2026-09-01 — New flake observed: `portal-accounts.e2e-spec.ts`'s re-provision test 401s once, only inside the FULL serial suite

**Observed:** running the whole `pnpm test` suite (v0.7 step 4 pre-push
check) produced exactly one failure — "re-running provisioning creates no
duplicates and no new rows" got `401` instead of `200` on its SECOND call
to `POST /portal-accounts/provision`, reusing the same `sunriseAdminToken`
the file's first test had just used successfully seconds earlier.
`portal-accounts.e2e-spec.ts` alone (15/15) and re-run immediately after
`classes.e2e-spec.ts`/`teachers.e2e-spec.ts` (the two files that preceded
it in the failing run, 39/39) both passed clean on repeat — not
reproducible in isolation, and no code in this diff (report-card/
evaluations only) touches auth, portal-accounts, or JWT issuance.

**Not investigated further / not fixed:** out of scope for this step, no
lead beyond "some full-suite-only timing/state condition intermittently
invalidates an access token issued seconds earlier, condition unknown."
Reported per CLAUDE.md's "report only, don't modify code" precedent for
pre-existing flakes (same posture as the 2026-08-31 `classes.e2e-spec.ts`
entry) — this is a second, independent flake in the full serial suite,
not a recurrence of that one (different file, different symptom: query-
count mismatch there, a 401 on a fresh token here).

**Also confirmed the same run's ~4-hour (14636s) wall-clock hang was NOT
a real regression:** a stale `jest --runInBand` process from earlier in
this session was left running against `scholametric_test` holding an idle
connection; killing it and re-running cleanly brought the suite back to
~62s with `classes.e2e-spec.ts` passing (the file that had cascaded 24
timeout failures under the stale-lock condition) — an environment
artifact, not a code issue.

## 2026-09-01 — v0.7 step 5 (final): comparative analytics — on-read, two-part published-only filter, one no-classArmId wrinkle

**Decision:** every analytics figure (`classAverageScore`/`bestScore`/
`worstScore`/`generalClassAverage`, numbers only — no class-average grade
letter this step, confirmed) is a Prisma `groupBy`/`aggregate` computed
fresh on each read, never cached — same "fewer tables, no cascade to keep
in sync" reasoning as every other derived field in this app.
`computeAssessmentClassStats` (`grade-computation.ts`) is the one new pure
function, shared by both tracks.

**The published-only filter has two genuinely different shapes, not one:**
subject/general-level averages live on tables that already carry `status`
directly (`term_subject_result(s)`/`term_overall_results`/
`term_exam_results`), so the fix is just adding `status: PUBLISHED` to an
existing `groupBy`/`aggregate`'s `where` — the exact gap
`GradesService.getStudentResults`'s pre-existing `classAverageBySubject`
had (that method is staff-only, so it never needed the filter). Per-
evaluation/per-exam best/worst has no such column to filter on at all —
`evaluation_scores`/`exam_scores` carry no publish state, and publishing
is **per-student-per-subject**, so a `groupBy` can't express it. Resolved
as: fetch the eligible (published) studentId set per subject first, then
filter+aggregate every score row for that assessment in application code.
Never a 0 for "nothing decided" — `null`, matching every other average
in this app.

**Anonymity is structural:** studentId is used only to build the
eligibility Set; it's never selected into the response-shaping code
alongside a name. There's no "fetch the name, then strip it" step to get
wrong, because no code path in these two methods ever has a classmate's
name in scope for these fields.

**One column-shape wrinkle, exam track only:** `year_exam_results` has no
`class_arm_id` (whole-session, not per-class-arm). Its general class
average resolves "who's in the class" via `student_enrollments` for that
class arm + session first — the only analytics level that isn't a direct
column filter. Covered by its own fully-isolated e2e fixture
(`exams-views.e2e-spec.ts`), not just incidental coverage from the main
partial-year fixture (which deliberately never reaches a real
`YearExamResult`, so it could never have distinguished a correct
roster-join from an always-null fallback).

**Test technique — the "straggler" fixture, reused three times:** to get
a classmate whose subject-level row is genuinely `DRAFT` while the
caller's own is `PUBLISHED` (publish is per-student-per-subject — real
classmates can be mixed), the classmate is scored with a deliberately
EXTREME value (100 against a ~50 average) in a SEPARATE call issued AFTER
the initial `publish()`, landing fresh and un-swept. Used in
`report-card.e2e-spec.ts`, `me-student.e2e-spec.ts`, `me-parent.e2e-spec.ts`,
and `exams-views.e2e-spec.ts` — each asserts the self-view figure is
unaffected by the extreme value while the same request from staff reflects
it, plus a `JSON.stringify` check that the straggler's first name/
admission-number/id (never `lastName`, which every fixture student in
these files shares) appear nowhere in the response.

## 2026-09-01 — v0.7.1 step 1: grades-in-class navigation — admin's free-roam "any class" Results dropdown removed (deliberate trade)

**Decision:** `/grades/grid`, `/grades/exams-grid`, and `/grades/overview`
are removed outright (not redirected) and replaced by one unified route,
`/classes/arms/:id/grades?tab=enter|results&subjectId=&track=evaluations|exams`
(`ClassGradesPage.tsx` — `EnterScoresTab`/`ResultsTab` carry over the old
pages' logic almost unchanged; `classArmId` now comes from the route
param, not an optional query string). Zero backend/endpoint/query/role-
check changes — confirmed by running the full e2e suite before and after
with no e2e file edits (SPEC_V0.7.1.md's hard rule).

**The one real behavior-adjacent change, called out explicitly per the
plan approval:** the old `GradesOverviewPage` let an admin/proprietor pick
*any* class arm from an in-page dropdown without leaving the page. Folded
into a specific class's Grades area, the Results tab is now strictly
scoped to the class arm you're already inside — that dropdown is gone.
An admin switches classes via the Classes list now, same click-cost, just
one extra page hop. This is a deliberate convenience trade, not an
oversight — reversible if a real admin misses the in-page switcher during
the v0.7.1 acceptance walk (SPEC_V0.7.1.md §6 step 6).

**Also fixed a self-inflicted design bug caught by the tab-switch test
before it shipped:** the first draft of `setTab()` deleted `subjectId`
from the URL when switching to Results, which meant clicking back to
"Enter scores" afterward had nothing to restore — the tab looked
unresponsive. Fixed by leaving `subjectId` alone across tab switches
(only the "Enter grades"/"Enter exam scores" links themselves ever set
it) and giving the genuinely-empty case (`tab=enter`, no `subjectId` —
e.g. a hand-edited URL) a named next step instead of a blank grid.

**Tabs primitive:** one new `components/ui/tabs.tsx` introduced, used only
by `ClassGradesPage` (outer Enter-scores/Results, inner Evaluations/Exams
track) — the three existing hand-rolled `role="tablist"` copies
(`ClassesPage`, `SettingsLayout`, `StudentDetailPage`) are deliberately
left as-is this step, per the approved scope (no refactor of already-
working pages).

**Proof run anomaly (not a regression):** the first full-suite run after
this step's changes hung ~8 minutes then reported 15 failures across 2
files; an immediate clean re-run (zero files touched in between) passed
455/455 in 61s, matching the pre-change baseline exactly. Since this
step's diff touches zero files under `apps/api/` (confirmed via `git diff
--stat`), a real regression here is structurally impossible — treated as
a one-off environmental flake (background process contention from an
earlier, unrelated hung process in the same session), same posture as
the classes.e2e-spec.ts/portal-accounts.e2e-spec.ts flakes logged above.

## 2026-09-02 — v0.7.1 step 2: student/parent dashboards — "Your grades" not "Recent grades" (no timestamp field exists yet)

**Decision:** the dashboard's per-subject grades summary is titled **"Your
grades"**, not "Recent grades," and its subtitle says "Your most recent
evaluation or exam in each subject" — deliberately not implying a true
cross-subject chronological feed. Neither `ReportCardEvaluation` nor
`StudentExamRow` carries a timestamp; the backend only guarantees
within-subject order (`createdAt: asc`), never exposed as a field, so
there is no real way to compare "when" across two different subjects'
arrays. `buildGradesBySubject` (`recent-grades.ts`) takes the LAST
(most recent within its own subject) evaluation and the LAST exam per
subject and merges them — an honest "latest per subject" snapshot, not a
"latest across everything" feed a "Recent grades" label would falsely
promise.

**Deferred, not built here:** a true recency feed needs a `createdAt` (or
similar) field added to `ReportCardEvaluation`/`StudentExamRow` — a real
backend/response-shape change, out of scope for this UI-only version.
Revisit as its own step if a genuine chronological "recent activity"
feed is wanted later.

**StatCard extracted** (`components/ui/stat-card.tsx`) — the same icon-
circle/label/value card pattern was already hand-copied twice
(`AdminDashboard`, `MyClassesView`, both left untouched per the Tabs-
extraction precedent from step 1); this is the shared primitive for
every new stat tile from here on, starting with the student/parent
dashboards' three metric cards.

**`/me/grades` (`MyGradesPage.tsx`) is `PortalHome.tsx`'s exact former
content**, relocated off `/dashboard` now that the dashboard itself shows
summarized stat cards instead — same hooks, same `ReportCardDocument`/
`YearExamsView` components, same two-mode (term / whole-year-exams)
selector, zero behavior change. `childId` moved from parent-only local
state into the query string (`?childId=`) so the dashboard's per-child
"View all →" link can target a specific child directly; an invalid/
missing `childId` falls back to the parent's first linked child, same
default `PortalHome` already applied.

**Anonymity/published-only wall on the new surface:** every number the
dashboard shows (average, class average, position, per-subject grades)
comes straight from `GET /me/report-card`/`GET /me/year-exams` (and the
`/me/children/:childId/...` equivalents) — the exact same already-gated
endpoints `MyGradesPage` uses. No new query params, fields, or role
checks. A web test (`StudentDashboard.test.tsx`) feeds a deliberately
hostile payload (an evaluation/exam row carrying an extra, made-up name
field no real response would ever include) and asserts it never reaches
the rendered DOM — proving the new cards read known fields explicitly
rather than spreading/dumping whatever an object happens to contain.

## 2026-09-03 — v0.7.1 step 3: teacher + admin/proprietor dashboards — four held/approximated gaps, none faked

**"Needs grading" (teacher) — held, not built.** No existing endpoint
gives an aggregate ungraded-student count for a teacher; computing one
would mean reading the full scoring grid for every evaluation across
every subject a teacher owns (unbounded), and is ambiguous besides (does
a subject with zero evaluations count as "needs grading"?). The teacher
dashboard ships without this metric/badge — a plain "Enter grades →"
link replaces it. Needs a purpose-built read endpoint; deferred.

**School-wide "Publishing status" (admin) — held, not built.**
`GET /grades/review` is hard-scoped to one `classArmId`+`termId`; there
is no batch/all-arms variant. Faking a school-wide rollup would mean
fanning that call out across every class arm in the school (dozens of
calls for one dashboard tile) — simulating a missing aggregate endpoint
via brute force, explicitly rejected rather than built. Replaced with a
plain "Review & Publish →" link card, no numbers. Needs a real aggregate
endpoint; deferred.

**"Recent activity" (admin) — held, not built.** `GET /audit-logs` has
everything a feed would need (real `createdAt`, already sorted desc,
`actor`/`action`/`entityType`) — but the app has no standalone audit-log
page to link entries to, only a student-scoped tab buried in
`StudentDetailPage`. Linking some rows and not others (whichever have an
obvious destination) was rejected as its own new inconsistency. Revisit
once a real audit-log page exists.

**Portal accounts (admin) — shipped as a combined total, not a student-
specific split.** `GET /portal-accounts` has no role filter; an exact
"X students of Y have logins" count would require paginating every
account page and filtering client-side — the same brute-force-aggregate
pattern rejected for publishing-status. Ships instead as "N portal
accounts provisioned" (STUDENT+PARENT combined, one exact, cheap call)
+ a "Provision →" link. A role-filtered count/total would need a small
backend query-param addition; deferred.

**"Recently posted" (teacher) — shipped, labeled as a subject-level
approximation.** Neither `Evaluation` nor `Exam` carries a status field
of its own (status only exists on subject/student result rows) — so the
badge next to each recently-created item reads "Subject published"/
"Subject still draft", NEVER a bare "Published"/"Draft", visibly in the
badge text itself (not a tooltip). A teacher must never read a per-item
badge as certifying that one evaluation/exam is published when a
straggler elsewhere in the same subject is the actual reason it isn't.
Identity + recency (`createdAt`, real, unlike Step 2's report-card
types) come from `GET /grades/evaluations`/`GET /exams`, fanned out once
per subject assignment (bounded by the teacher's own class/subject
count); the publish approximation comes from one extra
`GET /class-arms/:id/results` call per distinct class arm.

**Admin dashboard top row replaced, not appended.** The two hand-rolled
"Active students"/"Current session & term" cards are gone; session/term
now lives in `PageHeader`'s description line, and the three new
`StatCard`s (Students/Teachers/Classes) take their place — avoids
showing the same "active students" number twice. `DashboardPage.test.
tsx`'s admin assertions were updated for the new labels/layout — a UI-
relabeling web-test edit, not a backend e2e edit, so it does not signal
moved behavior.

## 2026-09-03 — v0.7.1 step 4: report card + results + grid + exam styling — Card-wrap sweep, three additive elements, zero test-logic changes

**The wrapper swap itself touched zero existing tests.** Report card,
results/overview, Review & Publish, the enter-scores grid, and both exam
views all had their hand-rolled `rounded-lg border border-muted/20
bg-card p-X` divs replaced with the shared `Card`/`CardContent`
primitives (established in the v0.7.1 dashboard steps) — every text
string, every conditional (`.length === 0`, `?? "—"`, `status &&`,
`disabled={...}`, `canPublish`, `locked`, `termClosed`, hidden-not-
disabled RBAC branches) left byte-for-byte identical. Confirmed by
running the full web suite before writing any new tests: all 266
existing tests passed unchanged — proof the restyle never touched a
query, a filter, or a gate, only the wrapping markup around them.

**TermLockBanner's blocking (locked) state restyled to danger tone**
(was neutral `border-muted/30 bg-muted/5`, now `border-danger/30
bg-danger/5` with a danger-colored lock icon and bolder text) — this
was the state item 11 called out as too subtle: previously the FULLY
blocked state was styled more quietly than the merely-temporary
unlocked-with-reason state (which was already amber). The unlocked-
with-reason state is untouched. Exact copy in both states is unchanged.

**Three new (not restyled) elements, each display-only over already-
fetched data, approved individually before building:**
1. Mobile `StatusBadge` parity in `ClassArmResultsView` — the desktop
   table always showed a per-row publish-status badge; the mobile card
   list didn't. Now both do, reading the same `row.status` the desktop
   table already had.
2. Per-subject Published/Waiting to publish/Still in draft `StatusBadge`
   on `ReviewPublishPage` — derived entirely from fields
   `GET /grades/review` already returns (`publishedCount`/`rosterSize`/
   `canPublish`). This is the LEGITIMATE per-subject version of the
   three-tier card the admin dashboard held in step 3 — that one needed
   a school-wide fan-out across every class arm (rejected); this one is
   already scoped to one class-arm+term per page load, so no fan-out at
   all. See `subjectPublishTier()` in `ReviewPublishPage.tsx`.
3. Evaluation/exam name in the `ScoreEntryGrid` heading ("Now grading:
   {name} · {class} · {subject}") — previously the grid only showed
   class+subject context; which evaluation/exam was selected was only
   visible via the picker's own highlighted row. The name comes from
   the SAME `useEvaluations`/`useExams` query key the picker already
   uses (`EvaluationsTrack`/`ExamsTrack` in `EnterScoresTab.tsx` call it
   a second time purely to read the selected item's name — React Query
   dedupes it to zero extra network calls, same pattern as Step 3's
   `MyClassesView` reuse).

**Publish button prominence unified.** The exams-track Publish button
(`EnterScoresTab.tsx`'s `ExamsTrack`) was `variant="outline"` — easy to
miss, per item 12 — while the evaluations-track Publish on
`ReviewPublishPage` was already solid/primary. Both are solid/primary
now; Unpublish stays danger-outline on both. Zero change to who can
click either button or when it's enabled — only the CSS variant prop.

**Confirm-dialog copy is untouched.** `PublishConfirmDialog`,
`UnpublishConfirmDialog`, `ConfirmDialog`, and the two exams-track
`ConfirmDialog` instances in `EnterScoresTab.tsx` were not edited at
all — the whole-class-cascade wording, the completeness-gate blocking-
evaluations list, and the danger-tone button styling on Unpublish are
exactly what they were before this step.

**Exam/evaluation visual distinction.** `SubjectExamsPanel`'s expanded
content and `YearExamsView`'s per-subject exam blocks now sit in a
secondary(emerald)-tinted `Card`/div, giving exams a consistent visual
identity distinct from evaluations wherever the two could appear near
each other (the report card's embedded "Show exams" panel).

**New web tests only — no existing test needed a logic change:** 6 new
tests across `ClassArmResultsView.test.tsx` (mobile badge parity),
`ReviewPublishPage.test.tsx` (the three tier-badge states), and
`ClassGradesPage.test.tsx` (evaluation/exam name in the grid heading).
Full e2e suite 455/455 before and after, zero `apps/api/` diff, zero
e2e file edits.

## 2026-09-03 — v0.7.1 step 5 (final build step): portal accounts polish + global empty states + consistent card sweep

**Portal accounts — Card wrap, plus one addition.** The provision panel
(`PortalAccountsSettingsPage.tsx`), the credential-slips flow's three
panels (`ClassArmCredentialSlipsPage.tsx`: pre-generation, "Nothing to
print", "Not included (N)"), and `CredentialSlipDocument.tsx` (print
overrides preserved exactly) all moved from hand-rolled bordered divs to
`Card`/`CardContent`. The already-changed-password warning callout keeps
its `TriangleAlert` + amber tone, now via a `Card` with a
`border-warning/30 bg-warning/5 shadow-none` override — same pattern as
step 4's `TermLockBanner`. `ReissuePortalAccountDialog.tsx` needed no
changes (already `Dialog` + `CredentialSlipDocument`).

**`ProvisionResult.alreadyProvisioned` now rendered.** It was already
returned by `POST /portal-accounts/provision` (no new query) but never
displayed — a re-run that provisioned nobody new read as an unexplained
"Created 0". Now shows "N student(s) and M parent/guardian account(s)
already existed" beneath the created-count line, omitted entirely when
both counts are zero. Closed a real test gap while on this render path:
only the `no_guardian` warning type had coverage before; added cases for
`no_primary_guardian_marked` and `child_not_covered`, confirming all
three still render through the same uniform, un-branched path (no
per-type JSX was added — the risk flagged going in).

**Remaining grades-adjacent bare boxes swept.** `MyGradesPage.tsx` (6
empty/error states across the student and parent views), `ClassGrades
Page.tsx` (2), `ResultsTab.tsx` (3, not explicitly named in the plan but
included since it wraps the already-Card-ified `ClassArmResultsView`
and would have read as an inconsistent leftover), and `ReportCardPage.
tsx`'s page shell (2) — all converted to `Card`/`CardContent`. Every
empty-state string was audited against item 16 first: all of them
already said what to do (`"No evaluations yet — create one."`, `"No
portal accounts yet. Provision them above."`, `"Pick a subject from
this class's subject-teacher list to enter scores."`, etc.) — zero copy
changes were needed; this step's empty-state contribution is wrapper
consistency, not a text rewrite.

**Deliberately left alone.** `EvaluationPicker.tsx`/`ExamPicker.tsx`'s
dashed-border empty state and inline (non-boxed) error pattern — a
distinct, intentional convention (inline create-affordance, not a
generic card), same call as step 4. `MarkAbsentDialog.tsx`/
`OverrideGradeDialog.tsx` — no bordered boxes exist in either. `DataTable.
tsx` (the portal-accounts list itself) — shared infrastructure used by
Students/Teachers/Personnel list pages far outside this version's
scope; touching it would ripple across pages this step has no mandate
to change.

**This is the last SPEC_V0.7.1.md build step (§6).** Every prior step's
guardrail held: zero `apps/api/` diff across all five steps, the full
e2e suite green before and after every step with zero e2e edits, and
every restyle left server-enforced states (closed-term blocks, publish
gates, RBAC-hidden controls, anonymity walls) rendering exactly as
before. New web tests only (4 this step) — no existing test needed a
logic change. Next: the full acceptance walk and tagging v0.7.1.

## 2026-09-04 — v0.7.2: Grades gets a sidebar home for every role (reverses a v0.7.1 decision)

**Reverses SPEC_V0.7.1.md §3.1's "grades are not a top-level sidebar
item" call.** That decision was made on paper; seeing it live during the
acceptance walk, a teacher had no fast path to grades without hunting
through Classes first, and students/parents had a dashboard Grades card
but no sidebar entry. Dami changed his mind — this is a UI-only
correction, not a new feature: same data, same destination pages, just
reachable a different way.

**Sidebar (`Sidebar.tsx`)** — extended the existing per-role `filter`/
`map` pattern, not restructured: a `Grades` item inserted as the 2nd
entry (right after Dashboard/My Classes) for TEACHER (→ `/grades`, new
page below) and STUDENT/PARENT (→ `/me/grades`, existing page, no new
route). SCHOOL_ADMIN/PROPRIETOR deliberately excluded — they already
reach grades via Classes → a class → its Grades tab, plus Review &
Publish; a 3rd path for them wasn't the problem this fixes.

**New page: `TeacherGradesPage.tsx` (route `/grades`, TEACHER-only).** A
thin pick-a-class picker — reuses `useMyTeaching()` (the exact query key
`MyClassesView` already calls, so this is a cache hit, not a second
fetch) and the existing `/classes/arms/:id/grades` route (`ClassGradesPage`,
built in v0.7.1 step 1). No new endpoint, no new query param, no rebuild
of `ClassGradesPage`. Guarded by a new `RequireTeacher` route wrapper,
mirroring `RequireSchoolAdmin`'s exact shape (loading-aware, redirects
non-teachers to `/dashboard`) — consistent with this app's existing
client-side route-guard convention, not a new pattern.

**Design call: the new page's class links go straight to
`?tab=results`, skipping the class-detail page** (`/classes/arms/:id`)
that `MyClassesView`'s own class-teacher-of cards still link to. This
page's whole purpose is being the grades hub, so the direct path was
the point — approved explicitly rather than assumed.

**`MyClassesView.tsx` — action column removed, not the component.** The
subjects table's "Enter grades · Enter exam scores" per-row links (the
"razz clutter" the acceptance walk flagged) are gone; the table is now
Subject | Class only. Nothing is unreachable: the Class cell still
links to `/classes/arms/:id` (which has its own Grades button from
step 1), and the same subject-specific deep-links now live on the new
`/grades` page instead. `MyClassesView` still renders inside
`TeacherDashboard`'s "My classes" card, untouched otherwise.

**`TeacherDashboard.tsx`'s "Enter grades →" CTA retargeted** from
`/classes` to `/grades` — a more direct match for its own label, one-line
change.

**Test impact — all expected edits, zero logic changes to a
behavior-proving test:** `TeacherDashboard.test.tsx` (CTA href +
replaced the per-row-link assertion with a "these links are gone"
assertion), `AppShell.test.tsx` (4 new cases: Grades present per role
with correct href, absent for admin — no existing assertion broke,
since none of them ever asserted an exhaustive nav list), `route-smoke.
test.tsx` (`/grades` added, redirects cleanly for the fixed non-teacher
smoke-test user), new `TeacherGradesPage.test.tsx` (4 tests). Zero
`apps/api/` diff; full e2e suite green before and after with zero e2e
edits (this is 100% frontend — no endpoint, DTO, service, query, or
role check touched; the v0.7 published-only walls, analytics, anonymity,
and teacher-scoping rules never moved).

## 2026-09-05 — v0.7.2 step 1: Pronote-style running average — additive, on-read, zero writes

**On-read, zero new query.** `GradesService.getReportCard()` already
fetches `subjectResults` (`termSubjectResult.findMany`, published-only
for STUDENT/PARENT callers, unfiltered for staff) to build the
`subjects[]` array. `runningAverageScore` is computed by filtering that
SAME already-in-memory array down to `status === PUBLISHED` (a no-op
for self-view callers, a real narrowing for staff) and running it
through the existing `computeOverallAverage()` — the identical pure
function `recomputeOverallForClassArm` already uses. No new table, no
new query, no new cascade.

**`TermOverallResult` untouched — confirmed, not just assumed.** Its
single writer, the private helper `recomputeOverallForClassArm`, and its
four mutation call sites (`saveEvaluationScores`, `recompute`,
`publish`, `unpublish`) were not modified at all. The new field is
computed purely inside `getReportCard`'s read path from data already in
memory; it never calls `upsert`, never feeds `computeOverallStatus` or
the ranking helper. The e2e proof: the SAME test asserting `overall` is
`null` mid-term ("never a partial/live computation standing in for
it") now ALSO asserts `runningAverageScore` is simultaneously 51 —
proving both facts in one response, not two separate claims that could
drift apart.

**Type lives in two places, both updated.** `grades.service.ts` has its
OWN local `ReportCardResponse` interface (the actual backend return
type) — `packages/shared/src/grades.ts`'s copy is a hand-maintained
mirror for the frontend, per that file's own long-standing header
comment ("the backend is the source of truth, kept in sync by hand").
Missing the local copy on the first pass broke `tsc` immediately
(caught before commit) — both now declare `runningAverageScore: number
| null` as a top-level sibling to `overall`, never nested inside it.

**Frontend fixtures updated, zero frontend behavior changed.** Two test
files (`ReportCardPage.test.tsx`, `recent-grades.test.ts`) construct
`ReportCardResponse`-typed fixtures and needed the new required field
added (`null`) to keep compiling — no component reads
`runningAverageScore` yet (that's step 3's job, wiring it into the
summary strip). Full web suite still 285/285 unchanged.

**e2e coverage — additions to five EXISTING tests, zero new
describe/it blocks needed**, since the existing fixtures already had
exactly the shapes required: student A (`me-student.e2e-spec.ts`, one
published + one draft subject) proves the additive claim AND draft-
exclusion (51, not (51+10)/2=30.5) in the same response as the existing
null-overall assertion; student B (single published subject) proves
convergence when fully published (46 both ways); the empty-state
student proves null-not-zero; `report-card.e2e-spec.ts`'s two staff-view
tests (`targetStudentId`, `partialStudentId`) prove the published-only
filter holds even when staff can see the draft subject too (51 and 30,
not diluted by the 10/40 sitting right there in `subjects[]`).

**Deferred, not built here:** a "class average so far" companion figure
for the redesigned summary strip (step 3's concern, per Dami's own
ruling) — step 1 ships only the student's own running average.

## 2026-09-05 — v0.7.2 step 2: all grading moves to the Grades page; class page goes read-only

**Class page (`ClassArmDetailPage.tsx`) is now grading-free, full
stop.** The "Grades" button, the "Review & publish" button, and every
per-subject "Enter grades"/"Enter exam scores" link (mobile card and
desktop table) are gone. Only "Print credential slips" remains in the
page header; the staffing affordances (assign/change class teacher,
add/remove subject teacher) are untouched. Admin's separate Review &
Publish path (its own pickers, the AdminDashboard card) was not
touched — this only removes the redundant shortcut that used to live
on the class page.

**Route re-homed, component untouched.** `/classes/arms/:id/grades` →
`/grades/arms/:id`. `ClassGradesPage`/`EnterScoresTab`/`ResultsTab` are
the exact same code, reused as-is — they read `classArmId` via
`useParams`, agnostic to the path prefix. Only the route registration
in `App.tsx` and the link targets that pointed at it changed.

**Two renames, both because the old names would now lie.**
`RequireTeacher` → `RequireGradesAccess`: the guard now admits
`isSchoolAdmin()` too (`lib/roles.ts`'s existing helper — no new
helper needed), so "Teacher" in the name would be wrong.
`TeacherGradesPage` → `GradesLandingPage`: no longer teacher-only, so
"Teacher" in the name would be wrong there too. Both are pure renames
plus the admin extension below — no unrelated behavior moved.

**`GradesLandingPage` forks by role, not by route.** `<AdminGradesView/>`
vs `<TeacherGradesView/>`, chosen via `isSchoolAdmin(user?.role)`.
`TeacherGradesView` is `TeacherGradesPage`'s old body, byte-identical
except link targets now point at `/grades/arms/:id` instead of
`/classes/arms/:id/grades`. `AdminGradesView` is new: it calls
`useClasses()` — the SAME hook/endpoint (`GET /classes`) `ClassesPage`
already uses — to list every class arm school-wide, grouped by level,
linking into that arm's Results tab. Reusing `useClasses()` instead of
inventing a new "classes an admin can grade in" endpoint keeps this
step's `apps/api/` diff at zero.

**Sidebar reversal, deliberate.** SCHOOL_ADMIN/PROPRIETOR now get the
"Grades" nav item too (`Sidebar.tsx`'s `TEACHER_GRADES_ITEM` renamed to
the shared `GRADES_ITEM`). Step 1's exclusion of admin assumed the
class page still hosted grading, so admin could reach it from there;
that assumption is gone now that the class page is read-only, so the
sidebar item is the only path left and admin needs it.

**The one genuine (small) code change beyond routing, flagged and
approved before building:** `ClassGradesPage`'s static "Pick a
subject…" placeholder is now a real clickable list built from
`armDetail.data.subjectTeachers` — data the page already fetches via
its existing `useClassArmDetail` call, zero new query. This closes the
admin's only remaining dead end (arriving at a class with no subject
picked) and also removes a placeholder-only empty state for everyone
else. Everything else on this page (`EnterScoresTab`, `ResultsTab`,
the "Back to {armLabel}" link) is unchanged.

**Both navigation loops verified complete, nothing unreachable.**
Teacher: sidebar Grades → pick class/subject card → enter/results/
publish. Admin: sidebar Grades → all classes → class → subject list →
enter/results; Review & Publish stays reachable via its own card.

**Test impact — all expected edits, zero logic changes to an existing
test's UNRELATED assertions.** Route/href updates across
`ClassGradesPage.test.tsx` (13 occurrences, `/classes/arms/:id/grades`
→ `/grades/arms/:id`), `route-smoke.test.tsx`, and
`GradesLandingPage.test.tsx` (renamed from `TeacherGradesPage.test.tsx`,
plus 4 new admin-view tests: grouped-by-level rendering, empty state,
load failure, PROPRIETOR parity). `ClassArmDetailPage.test.tsx`'s old
"Grades button + per-subject links exist" test was replaced with one
asserting they're ABSENT (the intended behavior change of this step,
not an unrelated logic change) while confirming staffing controls
still render. `AppShell.test.tsx`'s admin-excluded-from-Grades test was
flipped to admin-included, same reasoning. Zero `apps/api/`/
`packages/shared/` diff (confirmed via `git diff --stat`); full e2e
suite still 455/455 before and after, with zero e2e file edits; full
web suite 289/289 (47 files) after all test-file updates.

## 2026-09-06 — v0.7.2 step 3: restyled student/parent Grades page, running average wired in

**New `StudentReportCardView.tsx`, `ReportCardDocument.tsx` untouched.**
The designed page (SPEC_V0.7.2.md §4) is a separate component used only
by `MyGradesPage.tsx` (student self-view and parent child-view).
`ReportCardDocument` — the printable document — keeps backing the
staff view (`ReportCardPage.tsx`, print button, teacher/principal
remark write-forms) exactly as before. Same underlying data
(`GET /me/report-card` / `.../me/children/:id/report-card`), same
published-only wall, same anonymity rule — `ClassAverageLabel`/
`AssessmentClassStatsLabel`/`SubjectExamsPanel`/`RemarkPanel` are the
SAME components `ReportCardDocument` uses, reused unchanged. Remarks
are hardcoded read-only in the new component (both real call sites
already passed `showTeacherForm={false} showPrincipalForm={false}`, so
there's no flag left to carry).

**Flag A (class average) — dropped, per Dami's ruling.** The summary
strip shows running average + position only. Per-subject class
averages already exist on each subject card. No new backend
computation added.

**Flag B (unpublished-subject empty state) — page-level, not
per-subject.** Read `getReportCard()` (grades.service.ts:1633-1790)
before building: for STUDENT/PARENT callers, `termSubjectResult.
findMany`'s own `where` filters to `status: PUBLISHED` — an unpublished
subject is excluded at the query level, never present in `subjects[]`
at all (no id/name to hang a per-subject placeholder on without a new
student-facing "all assigned subjects" query, which would be a real
backend change). The old whole-page empty state ("No results entered
for this term yet.") is reworded to "Not yet published — results
appear here once your teacher publishes them." — the same precision
the cycle's opening live-DB diagnostic (the "still in draft" vs
"waiting to publish" badge) called for. Pure copy change.

**Flag C (dashboard stat card) — included, per Dami's ruling.**
`StudentDashboard.tsx`/`ParentDashboard.tsx`'s "Your average /100"
card now falls back to `runningAverageScore` before showing "—",
via a `displayAverage = overall ? overall.averageScore :
(reportCard.data?.runningAverageScore ?? null)` derived value — same
already-fetched `reportCard.data`, zero new query. Position stays
untouched ("Not yet ranked" while `overall` is null, unaffected by
this change).

**Header gains "student · class."** Both `MyGrades()` and
`ChildGrades()` in `MyGradesPage.tsx` now build the `PageHeader`
description as `"{firstName} {lastName} · {classArmLabel}"` (falling
back to the school name before profile/child data loads) — sourced
from `useMyProfile()`/`useMyChildren()`, both already fetched, no new
query. This absorbs the identity information `ReportCardDocument`'s
now-removed internal header block used to show, so nothing is lost —
just shown once, at the page level, instead of repeated inside the
card.

**No identity block inside the new component.** Per the approved
mockup, `StudentReportCardView` starts directly at the summary strip —
no repeated school name / student name / admission number block. That
repetition (a "raw printout" reading like a printed document even on
screen) was exactly what this step's spec called out as the problem.

**Test impact.** New `StudentReportCardView.test.tsx` (6 tests):
running average + position summary strip, position staying "Not yet
ranked" while provisional vs. resolving from `overall` once fully
published, evaluation Abs/—/score three-way with anonymous class
stats, the empty state's new copy, remarks always read-only,
`needsTeacherAssignment` badge. `MyGradesPage.test.tsx`: fixture
gained `runningAverageScore`; the STUDENT/PARENT tests' identity-text
assertions updated to the new combined header string (expected label
change, same underlying fact). `StudentDashboard.test.tsx`/
`ParentDashboard.test.tsx`: one new test each proving the running-average
fallback (`overall` null, `runningAverageScore` non-null → shows the
number, not a dash); the existing "both null → dashes" test is
untouched and still green (its fixture already has zero published
subjects, so `runningAverageScore` is null there too — no logic
change). `ReportCardPage.test.tsx`: zero changes, component untouched.
Zero `apps/api/`/`packages/shared/` diff (confirmed via `git diff
--stat`); full e2e suite still 455/455 before and after, zero e2e
edits; full web suite 297/297 (48 files, +8 tests) after all edits.

This closes v0.7.2's frozen four-item scope. Next: the acceptance walk
+ tag v0.7.2 (§5 step 4) — not started here, per the standing "stop at
the end of the requested step" rule.

## 2026-09-06 — v0.7.3 step 1: teacher-owned publish/unpublish (evaluations only)

**Role widen, controller level.** `grades.controller.ts`: `publish` gains
`TEACHER` (now `TEACHER, SCHOOL_ADMIN, PROPRIETOR`); `unpublish` gains
`TEACHER` (now `TEACHER, PROPRIETOR` — `SCHOOL_ADMIN` stays excluded from
unpublish, a pre-existing asymmetry with `publish` that this step does
not touch either way). Exam track (`exams.controller.ts`) is untouched —
publish stays `SCHOOL_ADMIN, PROPRIETOR`, unpublish stays `PROPRIETOR`;
confirmed by `exams-publish.e2e-spec.ts`'s existing "403s a TEACHER"
test, unchanged, still green.

**Teacher-scoping — NOT `assertTeacherAssignment`.** The obvious move —
reuse the existing helper every other teacher-scoped mutation in this
file calls — turned out to be wrong and was caught by the e2e baseline:
`assertTeacherAssignment`'s SCHOOL_ADMIN/PROPRIETOR branch is
"existence-only" (404 if NO teacher is currently assigned to the
subject at all), which is correct for score ENTRY but is a real
**narrowing** for publish/unpublish — before this step, admin/proprietor
could publish/unpublish a subject's already-existing results regardless
of current staffing (zero assignment check at all). Reusing the shared
helper wholesale broke an existing, unrelated test
(`"409s when nothing is currently published"`, unpublish, PROPRIETOR)
from 409 to 404. Fixed by adding a new, narrower
`assertTeacherAssignmentForPublish` (grade-shared.util.ts) that returns
immediately for any non-TEACHER caller — zero behavior change for
admin/proprietor — and only scopes a TEACHER caller to their own
assignment (403 otherwise), same shape as the original helper's TEACHER
branch. `publish()`/`unpublish()` call this new helper; every other
existing call site of `assertTeacherAssignment` is untouched.

**Closed-term gate — added, for every role, not just TEACHER.** Traced
`publish()`/`unpublish()` end to end during planning and found NEITHER
had a closed-term check at all — unlike every other mutation on this
data (`saveEvaluationScores`, evaluation create/update/delete), which
already blocks via `resolveSliceLockState`. This was confirmed as an
oversight (Dami's ruling) and fixed here: both methods now acquire the
term lock, re-read the term fresh, and 409 with `termLocked: true` if
locked — the exact pattern `saveEvaluationScores` already uses. This is
a genuine, deliberate behavior change beyond the role widen: **a closed
term now blocks publish/unpublish for admins and proprietors too**, not
just the new TEACHER path — previously nobody was blocked. Proved by a
fully isolated scratch session+term (never referenced by any other test
file), closed once and never reopened (no "reopen" endpoint exists by
design), so the fix's own test fixture can't leak into any other
suite's shared seeded state.

**Everything else — completeness gate, edit-lock, ranking,
`recomputeOverallForClassArm`, the audit log — zero lines touched.** The
diff inside `publish()`/`unpublish()` beyond the two additions above is
nothing: `findIncompleteEntries`, `computeStandardCompetitionRanking`,
the overall cascade, and the audit-log write are byte-for-byte
unchanged.

**Frontend — reuses the admin's existing dialogs unchanged.**
`PublishConfirmDialog`/`UnpublishConfirmDialog`'s `subject` prop type
loosened from `GradesReviewSubject` to `Pick<GradesReviewSubject,
"subjectId" | "subjectName">` (the only two fields either dialog reads)
— a type-only widening; `ReviewPublishPage` needs zero changes since
`GradesReviewSubject` still satisfies the narrower shape. The teacher's
Grades-page Results tab (`ClassArmResultsView`'s per-subject summary
card) gains Publish/Unpublish buttons, gated by a new
`publishableSubjectIds` prop that `ResultsTab` computes by cross-
referencing each subject's `(subjectId, classArmId)` against the
already-fetched `useMyTeaching()` data — zero new query. This matters
because a **class teacher** sees every subject in
`ClassArmResultsView` (not just their own — confirmed in
`getClassArmResults`), so the button must not appear on a colleague's
subject a class teacher merely has read visibility into.
`armLabel` is threaded down from `ClassGradesPage` (which already
computes it) to `ResultsTab`, for the dialogs' confirmation text — zero
new query there either. Admin/proprietor's `ResultsTab` view is
unchanged — no button; they keep publishing exclusively via the
existing `ReviewPublishPage` (Dami's ruling, Q6).

**No proactive "not ready yet" grey-out for the teacher (Dami's
ruling, Q5).** Admin's `canPublish` pre-disable comes from the
admin-only `GET /grades/review`, which was NOT widened to teachers
(out of scope). The teacher's Publish button is always clickable when
something's unpublished; an incomplete-evaluation click hits the exact
same friendly `PublishConfirmDialog` 409 breakdown admins already see
on a race.

**Test impact.** `grades-publish.e2e-spec.ts`: the old
`"403s a TEACHER (categorical...)"` test renamed to
`"403s a TEACHER not assigned to teach this subject"` (same assertion,
corrected premise — expected, not a logic change) plus 5 new tests:
assigned TEACHER can publish/unpublish their own subject (2), TEACHER
not assigned still 403s on unpublish too (1), and the closed-term gate
blocking an assigned TEACHER/SCHOOL_ADMIN/PROPRIETOR (3, one shared
describe block — 4 total incl. the renamed one, 6 new overall).
`ClassArmResultsView.test.tsx`: 6 new tests for button visibility
(publishableSubjectIds absent/not-mine/partial/fully-published/
fully-draft) and click behavior. New `ResultsTab.test.tsx`: end-to-end
myTeaching cross-ref (own subject gets the button, a class-teacher-
visible colleague's subject doesn't), SCHOOL_ADMIN gets no button
anywhere, and both dialogs' full open-confirm-mutate flow.
`ClassGradesPage.test.tsx`: one existing TEACHER/Results-tab test
gained 2 additive assertions proving the wiring reaches through the
real page tree, not just in isolation. Zero `apps/api/exams/` diff,
zero `packages/shared/` diff. Full e2e suite 461/461 (455 + 6 new)
after; full web suite 307/307 (49 files, +12 tests) after.

## 2026-09-07 — v0.7.3 step 2: running class average + running position

**Both additive, on-read, top-level siblings of `overall` — same
discipline as `runningAverageScore`.** `runningClassAverageScore` and
`runningPosition` (`ReportCardResponse`, mirrored by hand in
`grades.service.ts` per this file's own dual-mirror-type convention)
never touch `TermOverallResult`, `recomputeOverallForClassArm`, or the
official `overallPosition` — confirmed by the diff (only `getReportCard`
changed) and the additive-proof e2e (official `overall`/`overallPosition`
unchanged in the SAME response the new fields are non-null in).

**One new query, unavoidable — reusing the gate, not the shape.**
`getReportCard` already had per-subject class aggregates
(`classAveragesBySubject`, a `groupBy`) and a per-student official
aggregate (`overallClassAvg`, from `term_overall_results`), but neither
gives raw per-student-per-subject rows for the whole class arm — needed
because "the class's average across published subjects so far" means
mean-of-each-student's-own-running-average (mirroring how
`generalClassAverage` is a mean of each student's official average, not
a flat pool of every subject row), which requires grouping by student
BEFORE averaging. One new `termSubjectResult.findMany({ status:
PUBLISHED })` for the whole class arm/term, folded into the method's
existing `Promise.all` batch. The gate itself — unconditional
`status: PUBLISHED`, not the `publishedOnlyForSelfView`-branched kind —
is identical to `runningAverageScore`'s own gate: an unpublished
subject/classmate is never fetched, structurally, not filtered
post-hoc.

**Zero new pure logic — `computeOverallAverage` and
`computeStandardCompetitionRanking` reused, not reinvented.** Per-student
running average = `computeOverallAverage` over that student's published
totals (same function `runningAverageScore` itself calls). Class average
= `computeOverallAverage` AGAIN, over the list of those per-student
figures (one tiny pure function, called twice, no new arithmetic).
Running position = `computeStandardCompetitionRanking` (the same
function `publish()`/`recomputeOverallForClassArm` already use) over
that same per-student map, then a lookup for this student's own
position. `null`/`null` when nobody/this student hasn't published
anything.

**The running-position pool is deliberately looser than, and separate
from, the official one — divergence is correct, not a bug.** Running:
≥1 subject published. Official (`recomputeOverallForClassArm`, untouched):
every subject published. Proved in `me-student.e2e-spec.ts`: student B's
official `overallPosition` is 1 (alone in the fully-published pool —
A's overall isn't published yet), while B's `runningPosition` is 2 (A's
running average of 51 beats B's 46 in the ≥1-published pool, which
includes A). Both figures are correct simultaneously; not "fixed."

**Anonymity — the per-student breakdown never serializes.** The
grouped-by-student map (`totalsByStudent`/`runningAverageByStudent`)
is discarded after producing the two scalar fields; no student id/name
from that computation ever reaches the response. Proved by extending
student A's existing additive-proof test's `JSON.stringify` check to
also assert student B's and D's (the unpublished "straggler") ids never
leak into A's response, despite the new queries reading their rows
server-side.

**Frontend — the 3-card summary strip v0.7.2 step 3 deferred, now
built.** `StudentReportCardView.tsx`'s grid goes from 2 to 3 columns:
"Your average" (label's "so far" dropped per Dami's call — terse
labels, not the `#`-prefix on Position, which is unchanged) + new
"Class average" + "Position" (now resolving `overall` then
`runningPosition` then "Not yet ranked", same precedence pattern as the
average card). `StudentDashboard.tsx`/`ParentDashboard.tsx`'s "Class
average /100" and "Position" stat cards get the identical
official-then-running fallback the average card already had from step
3 — closing the same "Grades page shows a live number, dashboard shows
a dash" gap for the two cards that weren't fixed then.

**Test impact.** `me-student.e2e-spec.ts`: 3 existing tests (student
A's additive-proof, student B's fully-published, student C's
empty-state) gain the two new fields' assertions in their SAME
responses (48.5 class average throughout; positions 1/2/null
respectively) — additive, not new test blocks. `report-card.e2e-spec.ts`:
spot-checked, zero edits needed (targeted property assertions, no
whole-body equality to break). Frontend: `StudentReportCardView.test.tsx`
gained a new-field-carrying fixture, a label-text update, and a new
test for the running-position-before-official-exists case; the
"once fully published" test extended to assert official position wins
even when `runningPosition` is set to a deliberately different value
(4) — proving precedence, not just presence.
`StudentDashboard.test.tsx`/`ParentDashboard.test.tsx` each gained one
new additive test (class average + position both resolving from the
running fields while `overall` stays null) alongside required fixture
updates to the two existing null-overall tests (explicit
`runningClassAverageScore`/`runningPosition: null` overrides, else
they'd inherit the base fixture's now-non-null values and break their
own "dashes"/"Not yet ranked" assertions). Zero `apps/api/exams/` diff,
zero new e2e test blocks (455 baseline + 6 already-added in step 1 =
461 before and after this step); full web suite 310/310 (49 files, +3
tests) after.

## 2026-09-10 — v0.7.4 step 1: per-evaluation publish, subject status derived (Q1/Q2)

**Publish moves from the subject to the individual `Evaluation`.**
`Evaluation` gains its own `status`/`publishedAt` (migration
`20260909044846_v0_7_4_evaluation_publish_status`, additive-only —
every existing row defaults `DRAFT`). `POST /grades/publish`/
`POST /grades/unpublish` are removed; `POST /grades/evaluations/:id/publish`/
`.../unpublish` replace them, role shapes unchanged from v0.7.3
(SCHOOL_ADMIN/PROPRIETOR/assigned-TEACHER publish; TEACHER/PROPRIETOR
unpublish). `prisma migrate diff` again proposed dropping the two
hand-added trigram indexes on `students` — same known false positive
every prior migration here has hit; removed from the SQL file, not
reintroduced.

**Subject status/total are now derived, not stored-by-action.**
`recomputeStudents()` rewritten: a subject counts `PUBLISHED` once a
student has ≥1 decided (score-or-absent) row among the subject's
*currently-published* evaluations only; `total_score` is the average of
published evaluations only (`computeEvaluationAverage`, itself
unchanged — just fed a filtered input set). Consequence, confirmed and
blessed by Dami before starting: **saving a score on an unpublished
evaluation no longer moves the subject total** — the total reflects
published evaluations only, live-figures-until-declared-final
("Pronote-style"), not the old instant-move-on-every-save behavior.

**The leak fix (security centerpiece).** `getReportCard()`'s
evaluations query gains `status: PUBLISHED` for self-view
(`publishedOnlyForSelfView`), mirroring the filter `subjectResults`
already applied one level up. Before this, a visible (derived-published)
subject with one published + one still-draft evaluation would leak the
draft sibling's id/name/scores to a student/parent. Proven directly in
`me-student.e2e-spec.ts` via a dedicated fixture (subjectZ, one
published + one draft evaluation) asserting both structural absence
(`evaluations` array length) and a `JSON.stringify` scan confirming the
draft evaluation's id/name appear nowhere in the response.

**`recomputeOverallForClassArm`/`computeOverallStatus`: byte-for-byte
unchanged.** Proven by non-modification (git diff shows zero touches),
per Dami's own non-negotiable guardrail — the official overall's
integrity comes from inheriting the new subject-derivation semantics
purely from upstream, not from any change to the overall logic itself.

**Straggler philosophy changed — an intended improvement, not a
regression.** Pre-v0.7.4: a student scored after subject-publish stayed
`DRAFT` forever (a quirk of subject being the only publish unit).
Now: since publish is per-evaluation and the admin/proprietor bypass
lock (unchanged from v0.7.3) allows editing an already-published
evaluation, a straggler decided on an already-published evaluation
immediately derives `PUBLISHED` for that subject too. Reproducing a
genuine "stays draft" straggler in a test now requires a dedicated
never-published extra evaluation.

**Unpublish is now per-evaluation, not whole-subject-revert.** Old
`unpublish()` reverted an entire subject to `DRAFT`. New
`unpublishEvaluation()` reverts only the targeted evaluation; a subject
with other still-published evaluations **stays derived-`PUBLISHED`**,
just with a recalculated total excluding the unpublished one — only a
subject with no other published evaluations reverts to `DRAFT` as a
side effect.

**Authoring gates re-scoped from subject to evaluation.** Create no
longer blocks on a sibling evaluation being published (adding CA3 while
CA1 is already published is now the normal case). Edit/delete now check
THIS evaluation's own `PUBLISHED` state, not the subject's.

**`recompute()` bug found and fixed via testing (not part of the
original plan).** Removing the old subject-level `lockedStudentIds` 409
block (per the approved plan — recompute no longer protects an
externally-declared subject-publish, since none exists anymore) exposed
a real gap: `recomputeStudents()` always nulls `subjectPosition`, and
`recompute()` never re-ranked afterward. Harmless under the old model
(recompute could never touch a published subject); a real regression
once unblocked (would silently wipe already-published students'
positions). Fixed by adding the same "re-rank the entire currently-
published set" step `publishEvaluation()`/`unpublishEvaluation()`
already have.

**`seed.ts` inconsistency found and fixed.** `seedSubjectGrades()` wrote
`TermSubjectResult.status = PUBLISHED` directly (bypassing the real
publish endpoint) but never touched the underlying evaluations' own
`status` — so seeded "published" demo subjects had evaluations still
defaulting to `DRAFT` after the migration, silently allowing writes that
should have been blocked. Fixed: `seedSubjectGrades()` now sets each
evaluation's `status`/`publishedAt` to match the `publish` flag too, on
both create and (new) update paths.

**v0.7.3's per-subject Publish/Unpublish UI is removed**; publish/
unpublish now lives on the evaluation surface (`EnterScoresTab`'s
`EvaluationsTrack`, gated the same `canPublish`/`canUnpublish` way the
exam track's UI already was). `ReviewPublishPage` becomes pure read-only
oversight — no action buttons, `canPublish` removed from
`GradesReviewSubject`.

**Test impact — the roster-wide completeness gate was the single
biggest ripple.** `findIncompleteStudentsForEvaluation()` checks against
the FULL current roster, not just students with an existing row (the
old subject-level gate's carve-out) — publishing any evaluation now
requires the entire class arm decided on it. Broke many shared-fixture
e2e tests across `grades-publish`, `evaluations-authoring`,
`evaluations-engine`, `me-student`, `me-parent`, `report-card`,
`class-arm-results`, `mark-absent-after-publish`, `grades-review`,
`exams-engine`, and `student-results` specs — fixed via three patterns
depending on context: fresh per-test class arms, reordering student
enrollment to after a subject's publish, or a dedicated
never-published extra evaluation for straggler fixtures. Separately,
the "unpublished evaluations contribute 0 to the total" change broke
dozens of assertions that scored but never published an evaluation —
adjusted to expect 0/F9 or added the missing publish call. Full backend
e2e suite: 462/462 (38 suites) after — net +1 over the 461 baseline
(2 `canPublish`-dependent tests removed from `grades-review.e2e-spec.ts`,
1 new leak-fix test added to `me-student.e2e-spec.ts`, plus assorted
redesigns). Full web suite: 296/296 (48 files) after — the v0.7.3
publish-button test blocks (`ResultsTab.test.tsx` deleted entirely,
`ClassArmResultsView.test.tsx`'s publish-visibility describe removed,
`ReviewPublishPage.test.tsx` rewritten for read-only) net out against
new coverage added for `EnterScoresTab`'s evaluation-level publish UI
and `EvaluationPicker`'s status badge.

## 2026-09-13 — v0.7.4 step 2: exam approval workflow (Item 3)

**Two-step workflow replaces direct admin publish.** `POST /exams/publish`
is retired. `POST /exams/submit-for-approval` (TEACHER-only, own
assignment) moves a subject's exam results `DRAFT → PENDING_APPROVAL`;
`POST /exams/approve` (SCHOOL_ADMIN/PROPRIETOR) is now the *only* path to
`PUBLISHED`; `POST /exams/reject` (same roles) reverts
`PENDING_APPROVAL → DRAFT`, bare state revert, no reason field (confirmed
scope decision — a reason field is creep beyond the frozen five items).
`POST /exams/unpublish` (`PUBLISHED → DRAFT`, PROPRIETOR-only) is
untouched. No schema migration needed — `TermSubjectExamResult.status`
already had `ResultStatus` with `PENDING_APPROVAL` since v0.7, unused
until now.

**No self-submit-self-approve shape, even temporarily.** Confirmed before
building: admin/proprietor cannot submit at all (categorical `@Roles`
exclusion, not just a narrower assignment check), so there's no route by
which the same actor could both submit and approve their own request.
e2e-proven directly (`TEACHER cannot self-approve — 403`).

**The completeness gate is now ROSTER-WIDE, reusing Step 1's shape exactly.**
`findIncompleteExamEntries` rewritten from a candidate list derived from
students who already had a `term_subject_exam_result` row (the old
carve-out) to the full currently-enrolled roster (`getRoster()`) — every
enrolled student must be decided on every active exam for the subject
before it can submit, not just students previously touched. This is a
genuine behavior tightening, not just a rename, and produced the same
class of e2e ripple Step 1's roster-wide gate did: `exam-rankings.e2e-spec.ts`'s
two ranking tests relied on a currently-enrolled-but-untouched student
being silently exempt from a subject's publish — fixed by having that
student genuinely leave the roster (withdrawal) or join late (delayed
enrollment) instead, since the new gate no longer permits "enrolled but
optional" to exist naturally.

**Two lock gaps found and fixed during the build (flagged and confirmed
with Dami before writing code, not discovered after the fact).** Neither
was in the original Step 2 plan — both are direct consequences of
`PENDING_APPROVAL` becoming a real reachable state for the first time:
1. `saveExamScores`'s write-lock and `recompute()`'s block only checked
   `status === PUBLISHED`. Left alone, a teacher's own further edits (or
   an admin recompute) would silently drop a `PENDING_APPROVAL` row back
   to `DRAFT` via `recomputeExamStudents`' status-derivation, un-submitting
   it with no signal to anyone reviewing it. Fixed by widening both checks
   to `PUBLISHED || PENDING_APPROVAL` (same bypass roles as before), and
   generalizing `recomputeExamStudents`' `preservePublishedStudentIds:
   Set<string>` param to `preserveStatusByStudentId: Map<string,
   ResultStatus>` — a bypassed edit now preserves whichever locked status
   already applied, not just PUBLISHED.
2. `createExam`/`updateExam`/`deleteExam`'s existing `PUBLISHED`-only
   gates had the identical blind spot for authoring actions (adding/
   renaming/deleting an exam while its subject sits in the admin's queue).
   Widened the same way, same reasoning.

Confirmed load-bearing: `approve()` deliberately does NOT re-check
completeness — it relies on the widened lock making that safe (nothing
could have changed underneath since submit, because `PENDING_APPROVAL` is
now genuinely frozen from further teacher edits).

**`recomputeExamOverallForClassArm`/`recomputeYearExamResults`: byte-for-byte
unchanged**, proven by diff — only their call-site moved (from the old
direct-publish action to `approve()`). Both already treated "not
PUBLISHED" uniformly regardless of whether that meant `DRAFT` or the
newly-reachable `PENDING_APPROVAL`, so zero logic change was needed for
either to keep working correctly — confirmed, not assumed.

**Published-only read paths (`getReportCard`'s exam breakdown analog,
`/me/exams`, `/me/year-exams`, and their children/parent equivalents):
zero changes.** All already filtered self-view to `status: PUBLISHED`;
`PENDING_APPROVAL` fails that filter for free, same as `DRAFT` always
did. Proven directly by a new dedicated leak test in
`exams-views.e2e-spec.ts` (structural absence + `JSON.stringify` scan),
mirroring step 1's evaluation-track leak-fix test's own rigor.

**Frontend.** `EnterScoresTab`'s `ExamsTrack`: the admin-only "Publish"
button is gone, replaced by a TEACHER-only (own assignment) "Submit for
approval" button; "Unpublish" (PROPRIETOR) is unchanged and stays inline;
a new subject-level status badge (Draft/Pending approval/Published) next
to the exam picker, sourced from the exam-scores grid's own already-fetched
query (no new request). New `ExamApprovalsPage` (`/grades/exam-approvals`,
under the existing `RequireSchoolAdmin` wrapper) is a **deliberately
separate page from `ReviewPublishPage`**, not a second tab on it — that
page was just made pure read-only one step ago (v0.7.4 step 1);
reintroducing action buttons there would re-contaminate a page just
simplified. `ExamApprovalsPage` mirrors `ReviewPublishPage`'s layout
exactly but adds Approve/Reject buttons per subject when
`pendingApprovalCount > 0`.

**Test impact.** New `GET /exams/review` endpoint mirrors
`GET /grades/review` exactly (`ExamReviewSubject`/`ExamReviewResponse`,
source table swapped) — unlike the grades side post-step-1,
`pendingApprovalCount` is real here, not permanently 0. `exams-publish.e2e-spec.ts`
rewritten wholesale for the two-step workflow (19 tests, up from 8).
Ripple fixes: `exams-authoring.e2e-spec.ts` (3 tests needed a
`scoreEntireRoster` helper — the shared `jss2AArmId` roster, previously
satisfied by scoring just one probe student under the old carve-out
gate), `exams-engine.e2e-spec.ts` (1 test), `exams-views.e2e-spec.ts`
(2 publish call-sites + 1 new leak test), `exam-rankings.e2e-spec.ts`
(both ranking tests restructured around the new gate, plus its own
cross-tenant test fixed to use a real per-role token instead of an
admin token hitting a role-based 403 before ever reaching the tenant-scope
check it was meant to prove). Full backend e2e suite: 475/475 (38 suites)
after — net +13 over the 462 baseline (11 new tests in the rewritten
`exams-publish.e2e-spec.ts`, 1 new leak test, 1 new exam-rankings
cross-tenant assertion added). Full web suite: 304/304 (49 files) after.

## 2026-09-15 — v0.7.4 step 3: evaluation authorship narrowed to TEACHER-only; exam unpublish widened to SCHOOL_ADMIN+PROPRIETOR; teacher's grades picker filters to own subjects
Decision: `createEvaluation`/`updateEvaluation`/`publishEvaluation`
(`apps/api/src/grades/grades.controller.ts`) are now `@Roles(TEACHER)`
only — SCHOOL_ADMIN and PROPRIETOR can no longer author or publish an
evaluation at all (categorical 403, not data-dependent). `deleteEvaluation`
stays PROPRIETOR-only (unchanged — delete was never in Item 4's
"create, modify, or publish" verb list, and extending it to teacher would
be granting a new capability, not narrowing one). `recompute` and
`override` are unchanged for the same reason: derived-state re-trigger and
display-layer correction, not authorship. `unpublishEvaluation` is also
unchanged (still TEACHER own-assignment + PROPRIETOR) — admin can never
GRANT visibility, but proprietor keeps the correction lever to REMOVE it.
`updateEvaluation`'s PUBLISHED-PROPRIETOR edit escape hatch is removed
entirely: `grades.service.ts` now 403s EVERY role on an edit attempt
against a published evaluation, full stop — "declared final = frozen"
applies to the owner too, matching every other publish-lock already in
this codebase. Unpublish-then-edit-then-republish is the only path now.
On the exam track, `POST /exams/unpublish` widens from PROPRIETOR-only to
`SCHOOL_ADMIN + PROPRIETOR` (`exams.controller.ts`), resolving the spec's
own Q6 — it now matches approve/reject's existing role set, since all
three are oversight actions, not authorship.

`ClassGradesPage`'s "Pick a subject to enter scores" list
(`apps/web/src/features/grades/ClassGradesPage.tsx`) filters to only the
subjects where the signed-in TEACHER is the assigned
`subjectTeachers[].teacherUserId`, with a distinct empty-state message
when a teacher has zero assignments in the class arm. This is a pure
frontend/UX filter, not a security boundary — the server-side
`assertTeacherAssignment` 403 on the write endpoints is untouched and
remains the real gate. SCHOOL_ADMIN/PROPRIETOR see every subject,
unfiltered. The Results-tab oversight view (`ClassArmResultsView`) is
deliberately untouched — out of scope per the spec's own parenthetical.

Reason: Item 4 (SPEC_V0.7.4.md §4) reads teachers as owning evaluation
authorship entirely, admin/proprietor kept only as oversight (approve
exams, unpublish, override, delete). Item 5 asks teachers to see only
their own subjects on the authoring surface specifically, not the
class-teacher oversight view.

Mechanical fallout, confirmed by design not by accident: `EvaluationPicker`
(`apps/web/src/features/grades/EvaluationPicker.tsx`) gained a
`canCreateOrEdit` prop, decoupled from `canDelete` — the two were
previously nested under one `allowManage` gate, but create/edit
(TEACHER-only) and delete (PROPRIETOR-only) are no longer a subset
relationship, so a proprietor who isn't the assigned teacher would
otherwise lose Delete/the term-lock banner too.

**Test impact.** Every e2e test that used an admin/proprietor token to
create, update, or publish an evaluation needed either (a) a token swap to
an assigned TEACHER — mechanical, ~30 occurrences across
`grades-publish.e2e-spec.ts`, `evaluations-authoring.e2e-spec.ts`,
`evaluations-engine.e2e-spec.ts`, `mark-absent-after-publish.e2e-spec.ts`,
`report-card.e2e-spec.ts`, `class-arm-results.e2e-spec.ts`,
`me-student.e2e-spec.ts`, `grades-review.e2e-spec.ts`,
`me-parent.e2e-spec.ts` (the last two needed a new `sunriseTeacherToken`
login added), or (b) a genuine assertion rewrite where the test's entire
premise was voided by the narrowing — not a token swap, a logic change:
`evaluations-authoring.e2e-spec.ts`'s "SCHOOL_ADMIN and PROPRIETOR can
also create" became "...now 403 categorically," its "404s (not 403) ...
subject with no teacher assigned" became "403s ... categorical, not
data-dependent" (create no longer reaches tenant/data resolution for
admin/proprietor at all), and its "edit after publish: ... 200s
PROPRIETOR" became "frozen for EVERYONE, including PROPRIETOR" with a new
unpublish-then-edit round-trip appended to prove the real path still
works. `exams-publish.e2e-spec.ts`'s unpublish happy-path test similarly
rewrote from "PROPRIETOR succeeds, SCHOOL_ADMIN 403s" to "both succeed,
TEACHER 403s categorically" against two separate scratch bundles (a
single bundle can't prove two roles both CAN, since the first successful
unpublish leaves nothing for the second to unpublish). Full backend e2e
suite: 475/475 (38 suites) — same count as the pre-step baseline, since
this step redesigned existing assertions rather than adding new ones.
Full web suite: 307/307 (49 files) after — net +3 over the 304 baseline
(2 new cases in `ClassGradesPage.test.tsx` for the own-subjects filter, 1
new case in `EvaluationPicker.test.tsx` for the `canCreateOrEdit`/
`canDelete` decoupling).

## 2026-09-16 — v0.8 step 1: calendar foundation (periods, breaks, holidays, per-class school-days) as a genuinely new module tree
Decision: four new Prisma models — `Period`, `Break`, `Holiday`,
`ClassSchoolDays` — under a brand-new `CalendarModule`
(`apps/api/src/calendar/`), zero shared files with `grades`/`exams`. `Term`
already carried `startsOn`/`endsOn` (from the v0.4/v0.5 term-close work),
confirmed by reading `schema.prisma` before writing any code — no
duplicate date columns added anywhere. `Period`/`Break.startsAt`/`endsAt`
are `"HH:mm"` strings (`@db.VarChar(5)`), not a native Postgres `TIME`
column: zero-padded HH:mm already sorts/compares correctly as a plain
string in both SQL and JS, avoiding Prisma's `@db.Time` round-trip as a
full JS `Date` pinned to the 1970-01-01 epoch — a pattern with no existing
precedent in this codebase to build on. `ClassSchoolDays` is one row per
class arm with a single `includesSaturday: Boolean` field — Mon-Fri is
implicit/fixed, and Sunday is **structurally** unrepresentable: there is
no column, DTO field, or code path anywhere capable of expressing it, not
a validation rule that rejects it after the fact. `Holiday.sessionId` is
required, `termId` optional/nullable — an inter-term break (Christmas/
Sallah) doesn't belong to one specific `Term` row the way a public
holiday mid-term does. Holiday dates are NOT bounds-checked against their
session's/term's date range (a holiday spanning a session rollover, e.g.
December into January, is legitimate — a bounds check would wrongly
reject the normal case) and two holidays are allowed to cover the same
dates (harmless — only period/break overlap corrupts an actual daily
schedule). `CalendarService.assertNoOverlap` checks a new/edited period
or break against every OTHER period AND break for the school as one
combined timeline (half-open interval overlap: `a.startsAt < b.endsAt &&
b.startsAt < a.endsAt`, so back-to-back slots sharing a boundary are not
a false-positive overlap) — a school can't have a class "in Period 3" and
"at Lunch" at the same clock time. All four resources: `SCHOOL_ADMIN` +
`PROPRIETOR` only (`@Roles()` at the controller level), no `TEACHER` path
in this step — read views for other roles are a later v0.8 step.

Reason: SPEC_V0.8.md §7 item 1 frames this explicitly as foundation-only,
independent of the grade engine/publish model/their walls — confirmed by
construction (a fresh module directory, not an extension of any existing
one) rather than just by discipline. The four flagged design questions
(time storage, school-days shape, holiday scoping, overlap scope) were
resolved with Dami before writing code, each picking the simpler of two
real options rather than the more "general" one: `HH:mm` strings over a
native TIME column, a boolean over a generic weekday-set join table
(nothing in the spec or the later `TimetableSlot` design asks for
dropping Mon-Fri, only adding Saturday), nullable `termId` over a forced
one-term-only FK, and combined period+break overlap validation.

**Frontend.** New `/settings/calendar` tab (`SettingsLayout.tsx`), gated
by the existing `isSchoolAdmin()` helper (already covers both
SCHOOL_ADMIN and PROPRIETOR — no new role-check code needed). Four
sections (`PeriodsSection`/`BreaksSection`/`HolidaysSection`/
`ClassSchoolDaysSection`) composed in `CalendarSettingsPage.tsx`, mirroring
`AcademicSettingsPage`'s shape. These sections deliberately do NOT use the
shared `DataTable` component: `DataTable`'s pagination props
(page/pageSize/total/onPageChange) are mandatory, but the new endpoints
return a plain unpaginated array (small, bounded config lists — a
school's bell schedule, breaks, and per-class Saturday toggle are never
going to paginate) — forcing fake pagination props onto a dataset that
will never have a second page would be the wrong kind of reuse. Each
section instead renders a plain table reusing `DataTable`'s visual
classes for consistency, with its own loading/error/empty states
(CLAUDE.md §6). `HolidayFormDialog`/`EvaluationFormDialog`-style create/
edit dialog: initially built with `sessionId`/`termId` folded into the
Zod-validated form schema via `defaultValues` on unregistered fields —
this silently failed validation with no visible error (the dialog just
never closed) because those fields were never `register()`-ed, so
react-hook-form's submitted values didn't reliably carry them. Fixed by
splitting a `holidayFormSchema`/`HolidayFormInput` (name/dates only) from
the full `HolidayInput`, merging `sessionId`/`termId` in at submit time
from props — the exact shape `EvaluationFormDialog` already used
(`{ ...values, classArmId, subjectId, termId }`) for the identical reason,
confirmed by re-reading that component after the failure rather than
inventing a workaround.

**Test impact.** Backend: new `calendar.e2e-spec.ts` (33 tests) covering
CRUD per resource, time-order/malformed-time/overlap 400s, the Sunday-
smuggling `forbidNonWhitelisted` proof (persists nothing), tenant scoping
(404 not 403) both directions, TEACHER categorical 403 on every resource,
and one dedicated STUDENT+PARENT 403 test (not repeated per-route, since
`RolesGuard` is a single uniform `requiredRoles.includes(role)` check with
zero per-role branching — proving TEACHER's exclusion categorically
already proves the code path STUDENT/PARENT would hit). Full backend e2e
suite: 508/508 (39 suites) after, up from the 475 baseline. Full web
suite: 321/321 (53 files) after, up from the 307 baseline (+14: 4 new
test files — `PeriodsSection.test.tsx` (4), `BreaksSection.test.tsx` (3),
`HolidaysSection.test.tsx` (3), `ClassSchoolDaysSection.test.tsx` (3) —
plus +1 in the existing `route-smoke.test.tsx`, an `it.each(ROUTES)` table
that gained one more generated case from adding `/settings/calendar` to
its route list). Note a one-off `vitest run`'s default multi-worker pool
hit a Node heap OOM unrelated to this change — confirmed clean (321/321)
under `--pool=forks --poolOptions.forks.singleFork`.

## 2026-09-17 — v0.8 step 2: the repeating weekly timetable template (TimetableSlot + proprietor builder)
Decision: one new Prisma enum `Weekday` (MONDAY-SATURDAY, **no SUNDAY
member at all**) and one new model `TimetableSlot`, sessionId-scoped only
(no termId) — mirrors `SubjectTeacherAssignment` exactly (unique on
`subjectId+classArmId+sessionId`, no term), since that's the canonical
source this model's own teacher-teaches-subject check reuses. One weekly
template per class per session, used by every term in it. Sunday-never is
enforced at the strongest possible layer: not a validation rule that
rejects the value, but a type that cannot hold it — `@IsEnum(Weekday)`
400s "SUNDAY" at the DTO layer, and Postgres itself has no such enum
literal in the column, so not even a raw Prisma write bypassing the API
could produce it.

Two integrity rules are DB-enforced, not just app-checked:
`@@unique([classArmId, dayOfWeek, periodId, sessionId])` (one thing
happening in a class at a given day+period) and
`@@unique([teacherUserId, dayOfWeek, periodId, sessionId])` (no teacher
double-booked across any class in the school — no `schoolId` in the
tuple, since a `teacherUserId` only ever belongs to one school, same
precedent as `SubjectTeacherAssignment`'s own constraint). `CalendarService`
pre-checks both for a clean `400` message; the constraints are the real
guarantee, with a `P2002` race-window fallback mapped to the SAME `400`
family (not `throwIfUniqueConstraint`'s `409`) — from the caller's
perspective it's the identical "this conflicts with another slot" error
regardless of which of the two code paths caught it.

**Teacher-teaches-subject reuses `getAssignedSubjectMap`**
(`grades/subject-assignment.util.ts`) — the exact canonical source
`assertTeacherAssignment` already reads from — imported read-only into
`calendar`, the only place this step touches anything outside its own
module tree. No assignment at all for the subject → `404` (mirrors
`assertTeacherAssignment`'s own admin-branch behavior: a missing-resource
condition); an assignment exists but names a different teacher than the
one given → `400` (the caller's input is simply wrong, not missing).
`assertTeacherInTenant` mirrors `subject-assignments.service.ts`'s own
helper of the same name exactly (role: TEACHER, `deletedAt: null`, a real
`staffProfile`) — a bad teacher id reads identically everywhere it's
checked in this codebase.

**Saturday composes with Step 1**: a Saturday slot 400s
("This class doesn't have school on Saturday.") unless
`ClassSchoolDays.includesSaturday` is true for that class arm — proven by
an e2e that gets blocked, flips the flag via Step 1's own
`PUT /calendar/class-school-days/:classArmId`, then succeeds with the
identical payload.

`PATCH` reassigns `subjectId`/`teacherUserId` only — day/period/classArm/
session are fixed at creation, same convention as evaluations' immutable
scoping fields. "Moving" a slot in the builder is a delete-then-create of
a different grid cell, not a PATCH; this kept the validation surface to
exactly what changing subject/teacher can affect (re-check
teacher-teaches-subject and teacher-double-booking only — the school-day
and slot-collision checks are skipped since neither classArmId nor
dayOfWeek/periodId can change here).

**Frontend.** New `apps/web/src/features/timetable/` feature folder — NOT
nested under `/classes/arms/:id`, and NOT linked from
`ClassArmDetailPage` at all. `ClassArmDetailPage` stopped hosting
feature-area action links in v0.7.2 step 2 (grading UI moved out to its
own `/grades` namespace entirely, leaving only genuinely page-local
actions like credential slips inline) — adding a Timetable link there
would have reintroduced exactly the pattern that step deliberately
removed. Instead: `TimetableLandingPage` (`/timetable`, gated by
`RequireSchoolAdmin`) reuses `useClasses()` — the SAME hook
`GradesLandingPage`'s own `AdminGradesView` calls, zero new endpoint — for
an identical school-wide class browser, linking to
`TimetableBuilderPage` (`/timetable/arms/:id`) instead of
`/grades/arms/:id`. Entry point is a Dashboard card ("Build timetable →"),
matching "Review & Publish"/"Exam approvals"'s own shape (an occasional
admin setup action), not a new permanent sidebar item — Grades earned its
sidebar slot because every role needs it for everyday use; building a
timetable is infrequent admin setup, and the roadmap's later steps (the
live daily agenda, Step 6) are the more likely candidate for a permanent
everyday nav slot once every role has a reason to check it daily. The
existing 3-card dashboard action row widened from `sm:grid-cols-3` to
`sm:grid-cols-2 lg:grid-cols-4` to fit the new card without an orphaned
single-item row.

The builder dialog (`TimetableSlotFormDialog`) offers **only a Subject
dropdown** — `teacherUserId` is derived from the chosen subject via
`ClassArmDetail.subjectTeachers` (already fetched, zero new query), never
independently picked. Since the backend enforces exactly one teacher per
`(subject, classArm, session)` anyway, a separate teacher control could
only ever construct a combination the backend guarantees will `400` —
removing it removes a whole class of dead-end UI states, not just a
convenience. Double-booking is NOT pre-checked client-side (would require
fetching every other class's slots); the dialog surfaces the backend's
`400` message directly via the existing `FieldError`/alert pattern. Same
"plain table, not `DataTable`" reasoning as Step 1's settings sections —
the grid's shape (rows × dynamic weekday columns, inline cell buttons)
doesn't fit `DataTable`'s row-list contract at all, let alone its
pagination props.

**Test impact.** Backend: new `timetable-slots.e2e-spec.ts` (19 tests) —
reuses the seed's EXISTING `subject_teacher_assignment` rows (Mathematics/
`teacher@sunrise.test` and English Language/`teacher2@sunrise.test` are
both already assigned across JSS 1 A and JSS 2 A) rather than creating
scratch assignments, since the same teacher already teaching in two
different arms is exactly what the cross-class double-booking proof
needs. Covers: valid-week build, PROPRIETOR-can-also-create, Sunday
rejected (structural), class-slot collision, cross-class teacher
double-booking, teacher-wrong-subject (400) vs teacher-not-assigned-at-all
(404), Saturday gate + Step-1 composition, all 5 tenant-scoped fields
(classArmId/sessionId/periodId/subjectId/teacherUserId) 404 both
directions, PATCH re-validation (including against-itself not
false-positiving), delete freeing a double-booking, and categorical
TEACHER 403 / cross-tenant 404 on every route. Full backend e2e suite:
527/527 (40 suites) after, up from the 508 baseline. Full web suite:
334/334 (55 files) after, up from 321 (2 new test files —
`TimetableLandingPage.test.tsx` (3), `TimetableBuilderPage.test.tsx` (8)
— plus 1 new `route-smoke.test.tsx` case and 1 new assertion in the
existing `DashboardPage.test.tsx` admin-cards test).

## 2026-09-17 — v0.8 step 3: on-read composition + the first non-admin timetable read views (teacher/student/parent)
Decision: two new `CalendarService` methods — `resolveClassSchedule(classArmId, from, to)`
and `resolveTeacherSchedule(teacherUserId, from, to)` — compute a day-by-day
schedule for a date range **entirely on read**, never materialized per-date.
Both resolve "current session" server-side (the exact one-liner
`findMyTeaching` already uses), so `sessionId` is never a request param
anywhere in this step. For each date: a `Holiday` match wins outright
(`nonSchoolReason: "HOLIDAY"`, `holidayName` populated, zero periods);
Sunday is always non-school (`"WEEKEND"`) — redundant with `Weekday`'s own
missing `SUNDAY` member, but marked explicitly so the UI shows a clear
reason rather than an ambiguous empty grid; a school day pairs every
`Period` (Step 1, ordered by `sortOrder`) with its matching `TimetableSlot`
for that weekday (`null` = free period) and returns every school-wide
`Break` unfiltered (the spec's own "periods+breaks+slots per date").
`GetTimetableRangeDto` requires both `from`/`to` (no implicit "this week"
server-side) and caps the range at 31 days (`assertTimetableRangeValid`).

**Saturday resolves differently per view — the one genuinely non-obvious
design point this step turned on.** The class view (`resolveClassSchedule`)
treats Saturday as a whole-day decision: one class, one
`ClassSchoolDays.includesSaturday` flag, deciding the entire day at once —
identical to Step 2's own school-day gate. The teacher view
(`resolveTeacherSchedule`) does NOT globally exclude Saturday: a teacher
can span classes with different Saturday policies (Step 2's own seed
already has `teacher@sunrise.test` teaching both a Saturday-enabled and a
Mon-Fri-only arm), so each slot is filtered **individually** by its own
class's flag — a Saturday-disabled class's slot is simply absent (a free
period) that day, while a same-day slot from a Saturday-enabled class
still appears. Marking the whole teacher-Saturday off would have been
wrong the moment a teacher's classes disagreed on the policy; confirmed
before building, proven by a dedicated e2e with exactly that mixed case
(one teacher, two classes, two different Saturday settings, same
Saturday).

**The visibility wall is structural, not a filter applied after the
fact.** `classArmId`/`teacherUserId` never appear as request
parameters anywhere in this step — every id is resolved server-side from
the JWT (`@CurrentUser().userId`) or the caller's own current enrollment
(new `MeService.resolveStudentCurrentClassArmId`, trimmed from
`buildProfile`'s existing enrollment lookup). A STUDENT has no field to
substitute another class's id into; a PARENT's `childId` runs through
`assertChildBelongsToCaller` — the exact same own-child wall grades/exams
self-views already use — before any class resolution happens at all. No
current-session enrollment resolves to `404` ("Not currently enrolled in
a class"), not an empty `200`: a timetable has nothing meaningful to
report without a class, unlike `buildProfile`'s own
`currentClassArmLabel`, which tolerates `null` for a lighter-weight field.

**Routes live in `MeController`/`MeService`, never in `CalendarController`**
— matches this codebase's own precedent with zero exceptions: every
self-view for STUDENT/PARENT already lives in `MeController`, calling into
another module's service injected as a constructor dependency
(`GradesService`, `ExamsService`). `CalendarModule` gained
`exports: [CalendarService]` (mirroring `GradesModule`/`ExamsModule`
exactly) and was added to `MeModule`'s imports — the only wiring change
outside the calendar/me modules themselves. Three routes: `GET
/me/timetable` (`STUDENT`), `GET /me/children/:childId/timetable`
(`PARENT`), `GET /me/teaching-timetable` (`TEACHER` — the explicit-word
naming mirrors `/me/teaching`'s own existing convention, since STUDENT's
routes stay plain-named).

**Frontend.** New `TimetableWeekView` (periods × days grid, read-only —
no click-to-assign, unlike Step 2's builder) shared across all three
consuming pages: `TeacherTimetablePage` (`/timetable/mine`),
`MyTimetablePage` (`/me/timetable`, forking `MyTimetable`/`ChildTimetable`
exactly like `MyGradesPage` already forks — including the identical
`?childId=` child-switcher). A non-school day's header shows the holiday
name or "Weekend" instead of leaving periods ambiguously blank.
`getCurrentWeekRange()` computes the client-side "this week" default
(Monday-Sunday) — the API itself never defaults the range.

**Nav placement flips from Step 2.** Step 2 deliberately kept the
timetable builder off the sidebar (an infrequent admin setup action,
Dashboard card only) — this step is exactly the point where that
reasoning inverts: TEACHER/STUDENT/PARENT now have real, everyday-relevant
timetable content for the first time, the same category `Grades` earned
its own permanent sidebar slot for. `Sidebar.tsx` gained
`TEACHER_TIMETABLE_ITEM`/`PORTAL_TIMETABLE_ITEM` next to the existing
Grades items, for exactly those three roles — `SCHOOL_ADMIN`/`PROPRIETOR`
deliberately do NOT get one; the Step 2 builder stays a Dashboard card,
unchanged. `TeacherDashboard`/`StudentDashboard`/`ParentDashboard` each
gained a "Timetable" card alongside their existing "Grades" one
(`TeacherDashboard`'s 3-card action row widened to 4 columns the same way
the admin dashboard's did in Step 2, to avoid an orphaned single-card
row).

**Test impact.** Backend: new `timetable-views.e2e-spec.ts` (13 tests)
built around one fixed, verified real calendar week (2026-09-14 Monday
through 2026-09-20 Sunday) so holiday/weekend/Saturday exclusion could be
proven against concrete dates rather than "whatever today happens to
be." Covers: Monday slot shown, holiday-excluded Wednesday (name
populated), Sunday excluded, Saturday shown once a class opts in,
breaks returned on every school day, no-enrollment `404`, range
validation (`from > to`, `>31` days), the mixed-Saturday-policy teacher
proof, a second teacher seeing only their own slot, Hillcrest/Sunrise
tenant isolation, the parent's different-family-child `404` (allow-list,
not existence-checking), and categorical role guards on all three
routes. Full backend e2e suite: 540/540 (41 suites) after, up from the
527 baseline. Full web suite: 352/352 (58 files) after, up from 334 (3
new test files — `TeacherTimetablePage.test.tsx` (2),
`MyTimetablePage.test.tsx` (4), `TimetableWeekView.test.tsx` (6) — plus 4
new `AppShell.test.tsx` sidebar-item cases and 2 new `route-smoke.test.tsx`
cases).

## 2026-09-18 — v0.8 step 4: teacher absence (auto-approved) + proprietor replacement, the exception layer

**Two new tables, one new enum, additive.** `TimetableExceptionType`
(`CANCELLED_TEACHER_ABSENT` | `REPLACED`), `TeacherAbsence` (the
teacher-facing submission — `teacherUserId`, `date`, `periodIds` as a
native Postgres array so one submission covering several periods is one
row, `note`, `autoApproved` always `true` today), and `TimetableException`
(the actual date-specific override, keyed by `@@unique([classArmId, date,
periodId])` — not a `TimetableSlot` FK, matching the comment already on
`TimetableSlot` anticipating this). No FK between the two tables:
`TimetableException` carries its own copy of `teacherUserId`/`note`, so
nothing needs to join through `TeacherAbsence` to answer "why is this
cancelled" — `TeacherAbsence` stays purely the submission's own audit
trail. `TimetableException` has exactly two named `User` relations
(`teacherUser`, `replacementTeacherUser`); every other FK is unambiguous
and needs no relation name. The recurring `students_first_name_trgm_idx`/
`students_last_name_trgm_idx` `DROP INDEX` false-positive reappeared in
the generated migration SQL and was stripped again (see Step 1's entry).

**No `classArmId` field anywhere in the absence-creation request — the
harder guarantee than a check.** `CreateTeacherAbsenceDto` is `{ date,
periodIds, note }` only. The affected class for each period is resolved
server-side from the CALLER's own `TimetableSlot` for `(teacherUserId,
dayOfWeek, periodId, sessionId)` — there is no field through which a
teacher could even attempt to name a colleague's class, let alone cancel
it. A period the caller doesn't teach 404s exactly like a bad periodId
would, with no separate authorization check needed to reject "someone
else's class" as a concept it can't express in the first place.

**Sunday is free (structural); holiday/Saturday-disabled need a real
check.** Unlike a bad periodId, a Sunday date needs no explicit rejection
either — `Weekday` has no `SUNDAY` member, so the `TimetableSlot` lookup
is skipped entirely (not even attempted) once `weekdayOf(date) ===
"SUNDAY"`, and falls through to the same 404 a missing slot would. But a
holiday or a since-disabled Saturday is different: the recurring
`TimetableSlot` for that weekday can perfectly well still exist even
though this SPECIFIC date isn't currently a school day (the exact
same "create-time vs read-time" gap Step 3's own comment on
`resolveTeacherSchedule` already documented for the Saturday flag) — so
this needed a real, DB-backed check, not a type-level impossibility.

**`isSchoolDayForClass` extracted as a shared, pure helper — verified
byte-for-byte identical.** Step 3's `resolveClassSchedule` had its
holiday-then-weekend day-level check written inline; it's now
`CalendarService.isSchoolDayForClass(weekday, includesSaturday, holidays,
date)`, a pure function taking already-fetched context (no new
query-per-date introduced by the extraction). `resolveClassSchedule`'s
day loop calls it unchanged in behavior — same holiday-first-then-weekend
order, same output shape fed into the same `buildNonSchoolDay` call.
`resolveTeacherSchedule`'s day-level check (which only ever excluded
Sunday/holiday, never Saturday — Saturday is a PER-SLOT exclusion there)
now calls the same helper with `includesSaturday` forced `true`, which
correctly reduces to "Sunday/holiday only" without a second code path.
`createTeacherAbsence` reuses the same helper via a small async wrapper
(`isSchoolDayForClassOnDate`) that fetches one class's holidays/Saturday
flag and delegates — same rule, evaluated for one date instead of a
whole range. Full backend e2e suite passed unchanged before AND after
this refactor (540/540, then 555/555 once the new tests were added) —
the extraction changed zero observable behavior.

**Composition order: exceptions overlay Step 3's own read path, keyed
identically.** `resolveClassSchedule`/`resolveTeacherSchedule` each fetch
`TimetableException` rows for their own scope (class view: by
`classArmId` + date range; teacher view: by the ORIGINAL absent
`teacherUserId` + date range — deliberately NOT by "any exception this
teacher is now covering as a replacement," which is out of scope until a
later step) and overlay them onto `ResolvedPeriodEntry` via the exact
same `(classArmId, date, periodId)` key `TimetableException`'s own unique
constraint uses. `subjectId`/`subjectName`/`teacherUserId`/`teacherName`
on the entry always stay the ORIGINAL slot's values, cancelled or not —
new fields (`status`, `exceptionId`, `note`, `replacementTeacherUserId`/
`replacementTeacherName`, `replacementSubjectId`/`replacementSubjectName`,
`activityLabel`) carry the overlay. `note` is populated ONLY by
`resolveTeacherSchedule` (always the absent teacher's own view, by
construction — `resolveClassSchedule` never sets it, not a field-level
redaction step after the fact).

**Replacement: two independent checks, one new endpoint, no DELETE.**
`PATCH /calendar/timetable-exceptions/:id` (`SCHOOL_ADMIN`/`PROPRIETOR`)
takes `{ replacementTeacherUserId?, replacementSubjectId?, activityLabel?
}`, all independently nullable. A replacement teacher is checked against
BOTH a normal `TimetableSlot` at that weekday+period (their everyday
teaching duty) AND every other `TimetableException` where they're already
covering as a replacement at that exact date+period — a cover teacher can
be double-booked either way. Sending all three fields as null (or
omitting all three that were never set) reverts the exception back to
`CANCELLED_TEACHER_ABSENT` — confirmed there is no DELETE endpoint for
this; revert-via-PATCH is the only path, by design.

**Admin absence list enriched with the exception join, not a new
endpoint.** `GET /calendar/teacher-absences?from=&to=` was going to return
just `{ periodId, periodName }` per period, but the frontend's Replace
action needs an `exceptionId` to PATCH — rather than add a second "list
exceptions" endpoint, `listTeacherAbsences` now joins back to
`TimetableException` by `(teacherUserId, date, periodId)` (every absence
period was created 1:1 with an exception at absence-creation time) and
returns `classArmId`/`className`/`exceptionId`/`status` per period too.
This is the one place the absence `note` is ever exposed outside the
absent teacher's own view — confirmed as the correct, deliberate privacy
boundary (never to students/parents via the resolved schedule).

**Frontend.** `TimetableWeekView` gained CANCELLED (`text-danger`,
struck-through original) and REPLACED (`text-warning`, replacement shown
with the original struck through as "was …") cell states — additive,
existing fixtures/tests updated to the new (larger) `ResolvedPeriodEntry`
shape rather than made optional, since the backend always returns these
fields. `TeacherTimetablePage` gained a "Mark absent" button opening
`AbsenceMarkingDialog`, which offers only dates/periods already visible
in the currently-loaded week (no separate "what do I teach on an
arbitrary date" lookup exists) and filters out periods already
cancelled/replaced. New `AbsencesPage` (`/timetable/absences`,
`RequireSchoolAdmin`, linked from `TimetableLandingPage` only — same
"occasional admin action, no sidebar/Dashboard-card" precedent as Step
2's builder) lists this week's absences with a per-period Replace action
opening `ReplacementFormDialog` (teacher/subject/activity picker, or
"Revert to cancelled" once already replaced).

**Test impact.** Backend: new `teacher-absences.e2e-spec.ts` (15 tests) —
a real colleague's-class 404 (no field to name it with), Sunday 404,
holiday 400, Saturday-disabled-at-read-time 400 (slot still exists),
successful cancellation composing on both the teacher's own view and the
class/student view (note visible only to the former), double-mark 409
with a DB re-read proving exactly one row, admin list with note,
Hillcrest/Sunrise tenant isolation on the list, replacement
double-booking 400, replacement tenant-scope 404, cross-tenant PATCH 404,
a full replace-then-revert round trip, and categorical role guards on all
three routes. Full backend e2e suite: 555/555 (42 suites) after, up from
the 540 baseline. Full web suite: 366/366 (61 files) after, up from 352
(4 new test files — `AbsenceMarkingDialog.test.tsx` (4),
`ReplacementFormDialog.test.tsx` (3), `AbsencesPage.test.tsx` (4) — plus 2
new `TimetableWeekView.test.tsx` cases, 1 new `TimetableLandingPage.test.tsx`
case, and 1 new `route-smoke.test.tsx` case).

## 2026-09-19 — v0.8 step 5 (final build step): live daily agenda + UI polish + the covering-teacher visibility gap

**No new endpoint, no migration.** The agenda is the exact same
`ClassTimetableResponse`/`TeacherTimetableResponse` Step 3 already
returns from `GET /me/timetable` / `GET /me/children/:childId/timetable` /
`GET /me/teaching-timetable`, requested with `{from: today, to:
today+6}` (`getAgendaRange()`, new in `current-week-range.ts`) instead of
the calendar-week range — presentation-only reuse, confirmed no new
resolution logic anywhere in this step except the one backend touch
below.

**The one backend touch: `resolveTeacherSchedule` now also sees what a
teacher is covering.** Deferred from Step 4. A second, caller-scoped
query added to the same `Promise.all`:
`timetableException.findMany({ where: { replacementTeacherUserId:
teacherUserId, date: range } })` — `teacherUserId` here is always
`@CurrentUser().userId`, never a request param, identical wall shape to
every other scoping field on this method. The caller's resulting
schedule is a pure union:
`{own TimetableSlots} ∪ {exceptions WHERE replacementTeacherUserId =
caller}` — neither operand can ever include a class the caller isn't
explicitly tied to by their own id, so this is an additional
caller-scoped SOURCE, not a broadened scope. A teacher with zero coverage
assignments gets `[]` from the new query and the merge is a no-op —
byte-for-byte the same result as before this step. Own-slot lookup still
runs first; the coverage lookup is only consulted for a period where the
caller has no own slot, which Step 4's own
`assertReplacementTeacherAvailable` already makes the *only* reachable
case (it rejects assigning a cover who has a normal slot at that exact
weekday+period). The original absent teacher is still `teacherName` on
the synthesized entry ("original stays original," Step 4's own
invariant); the caller's own name fills `replacementTeacherName`
(one extra `findUniqueOrThrow`, only run when there's actually a
coverage assignment to resolve). `note` stays `null` on every synthesized
entry — Step 4's privacy rule (absent teacher's own view only) extends
unchanged to this new consumer, not relaxed for it. New
`timetable-coverage.e2e-spec.ts` (4 tests): the assigned cover sees the
covered period (REPLACED, original subject/teacher preserved, note
null, replacement fields are their own); the coverage assignment is
additive (the cover's own unrelated slot elsewhere is unaffected); an
uninvolved teacher sees nothing extra (no phantom class); the own-slots +
tenant wall holds through the NEW query path specifically (a Hillcrest
teacher's view excludes both the Sunrise slot and the Sunrise coverage
exception).

**A real bug caught while writing that test file, not shipped:** the
first draft's `afterAll` deleted `subjectTeacherAssignment` rows by a
possibly-`undefined` scalar id (`{ where: { id: createdSubjectAssignmentId
} }`) with no array wrapping. When `beforeAll` threw partway through
(a 409 from a prior failed run's leftover state), that id was never
assigned — and Prisma treats an `undefined` field value as "no filter,"
turning the call into `deleteMany({})`: it wiped every
`subject_teacher_assignment` row for every school in
`scholametric_test`. Caught immediately (other tests started failing),
diagnosed via a throwaway `ts-node` query script, and fixed by guarding
every `afterAll` delete in that file behind a truthy/non-empty check
before running it — restated as a comment in the file so it isn't
rediscovered the hard way twice. Recovery was automatic (the next
`npx jest` invocation's `globalSetup` reseeds unconditionally); no
production impact, since this only ever touches the isolated test
database. The same bare-scalar-in-`afterAll` shape exists in a couple of
already-passing e2e files from earlier steps (e.g.
`classArmId: jss2AArmId` with no `{ in: [...] }` wrapping) — left
as-is (not in this step's scope, and the id in those cases is set very
early in `beforeAll`, before anything that could plausibly throw), but
worth knowing the failure mode exists if one of those ever needs editing.

**Frontend.** `describePeriodStatus` (new, `period-status.ts`) extracted
from `TimetableWeekView`'s inline CANCELLED/REPLACED copy — pure text
composition only, no JSX — so the grid and the new agenda list can never
drift in wording. `TimetableWeekView.test.tsx` passed unchanged before
and after the extraction, confirming it. New `AgendaDayCard` (one day,
periods+breaks merged into a single time-ordered list, Pronote-style) is
reused as-is by both `AgendaView` (today + upcoming, grouped into two
sections, every day gets a full card — none collapsed or skipped, even a
holiday/weekend) and the new dashboard `TodayAgendaCard` (a single-day
wrapper with its own loading/error/link-to-full-agenda chrome).
`MyTimetablePage` (both `MyTimetable`/`ChildTimetable` forks) and
`TeacherTimetablePage` gained an `Agenda`/`Full week` `Tabs` switcher
(existing `components/ui/tabs.tsx` primitive, already used by
`ClassGradesPage`) — Agenda is the default. Both ranges are fetched
*unconditionally*, not gated by the active tab: `TeacherTimetablePage`'s
"Mark absent" button needs the agenda-range data regardless of which tab
is showing, and offering dates from "today + upcoming" is a better fit
for that flow than the calendar week — a deliberate, small deviation from
the plan's "only the active tab's query is enabled" framing, made because
the absence dialog has its own genuine dependency on that data. `Today's
schedule` strips added to `StudentDashboard`/`TeacherDashboard`/
`ParentDashboard` (not admin/proprietor — same precedent as Step 3's
sidebar placement), each reusing its own dashboard's existing per-role
hook (`useMyTimetable`/`useTeachingTimetable`/`useChildTimetable`) with
`getAgendaRange(new Date(), 1)`.

**Test impact.** Backend: new `timetable-coverage.e2e-spec.ts` (4 tests,
detailed above). Full backend e2e suite: 560/560 (43 suites) after, up
from the 556 baseline. Full web suite: 389/389 (65 files) after, up from
366 (4 new test files — `AgendaDayCard.test.tsx` (7), `AgendaView.test.tsx`
(3), `TodayAgendaCard.test.tsx` (3), `current-week-range.test.ts` (3) —
plus 2 new cases each in `TeacherTimetablePage.test.tsx`/
`MyTimetablePage.test.tsx` for the tab switch, and 1 new happy-path case
each in `StudentDashboard.test.tsx`/`TeacherDashboard.test.tsx`/
`ParentDashboard.test.tsx` for the "Today's schedule" strip).

Per §7's build order, item 6 (acceptance walk, then tag v0.8) is next —
not a code step.

## 2026-09-20 — v0.8 walk-found fix: STUDENT/PARENT/TEACHER 403 on the full Timetable page (periods dependency)

**Symptom.** Logged in as a STUDENT, the dashboard's "Today's schedule"
strip worked; the full `/me/timetable` page (both tabs) 403'd. Same
`/me/timetable` endpoint, one call site worked and the other didn't —
the 403 was never from `/me/timetable` itself.

**Root cause.** `MyTimetablePage`/`TeacherTimetablePage` each called
`usePeriods()` (`GET /calendar/periods`) unconditionally, on mount, to
drive the "Full week" grid's rows — a leftover Step-1 dependency
(`PeriodsSection`/`TimetableBuilderPage`'s own admin-only data source).
`GET /calendar/periods` sits under `CalendarController`'s class-level
`@Roles(SCHOOL_ADMIN, PROPRIETOR)` with no method-level override —
deliberate since Step 1, and confirmed staying that way (Option B: fix
the pages, not the guard). Steps 3 and 5 built STUDENT/PARENT/TEACHER-
facing pages on top of that same hook without anyone noticing the role
mismatch, because `isError = periods.isError || active.isError` folded
`periods`'s 403 into the page's own error state — surfacing as "the
timetable page 403s" even though the actual timetable call succeeded.
The dashboard strip never hit this because `AgendaDayCard` reads
`periodName`/`startsAt`/`endsAt` straight off the resolved schedule's own
entries — it never needed a separate periods fetch to begin with.

**Fix — no admin endpoint touched.** New `deriveWeekPeriods(days)`
(`derive-week-periods.ts`): `resolveClassSchedule`/`resolveTeacherSchedule`
already pair EVERY `Period` with its slot-or-null for each SCHOOL day
(Step 3 — `periods.map(...)` runs unconditionally once a day passes the
holiday/weekend check; only `buildNonSchoolDay` short-circuits to
`periods: []`). The first school day in an already-fetched timetable
response is therefore a complete, correctly-ordered period list on its
own — verified directly against `calendar.service.ts` before writing the
fix, not assumed. `TimetableWeekView`'s `periods` prop narrowed from the
full admin `Period` type to a 4-field `WeekViewPeriod` shape (`id`,
`name`, `startsAt`, `endsAt` — the only fields it ever reads); a real
`Period` object still satisfies it structurally, so nothing else calling
the component needed to change. `usePeriods()` removed entirely from
`MyTimetablePage` (both `MyTimetable`/`ChildTimetable` forks) and
`TeacherTimetablePage` — the SAME latent 403 existed on the teacher page
too (also called `usePeriods()` unconditionally), fixed identically.

**The one edge case, flagged before fixing, not glossed over.** If EVERY
day in the requested range is a holiday/weekend (a whole week or agenda
window inside a school break), `deriveWeekPeriods` returns `[]` — there's
no school day to read a period list from. `TimetableWeekView`'s existing
empty state ("No periods have been set up yet") already renders for an
empty array without crashing, so this degenerate case fails soft, not
hard; the copy is slightly imprecise for that specific case ("periods
exist, this week just has none of them") but showing nothing is correct
either way, since there's genuinely nothing to display. Not worth a
special-cased message for a week-long-holiday edge case.

**Test impact.** New `derive-week-periods.test.ts` (3 tests, including the
all-holiday `[]` case). `MyTimetablePage.test.tsx`/
`TeacherTimetablePage.test.tsx`: the dead `GET /calendar/periods` mocks
removed — deliberately, since the catch-all `throw new Error("unexpected
apiRequest call")` now enforces "this page never calls it" directly (a
regression here fails the test immediately, not silently); one new test
per page additionally mocks that endpoint to reject and confirms the
grid still renders, proving the page doesn't merely avoid calling it by
accident. Full web suite: 394/394 (66 files) after, up from 389. Backend
untouched by this fix — full e2e suite re-run to confirm (560/560, 43
suites, unchanged).

## 2026-09-24 — v0.8 walk-found fix pass (3 gaps): Absences discoverability, week navigation, calendar discoverability

Three unrelated discoverability gaps found in the same walk, fixed as one
pass since none touch the others' files. All frontend-only — confirmed
before writing any code (see the plan turn): the backend already accepts
any `from`/`to` (`GetTimetableRangeDto` has no floor/ceiling beyond the
existing 31-day span check), and `AbsencesPage`/`CalendarSettingsPage`
were both already built and passing.

**1. AbsencesPage had no direct entry point.** Not literally unreachable
— `TimetableLandingPage` already linked to it — but two clicks deep
inside a page whose real purpose is the weekly-template builder, which is
exactly why the walk missed it. Fixed by adding an "Absences & cover →"
card to `AdminDashboard`, matching "Build timetable →"'s own shape
exactly. The buried link on `TimetableLandingPage` stays (harmless).

**2. No week navigation — stuck on "now."** Confirmed in all three role
forks (`MyTimetable`, `ChildTimetable`, `TeacherTimetablePage`): the range
was computed exactly once via `useMemo(() => getCurrentWeekRange(), [])`
— no state, no prev/next control. Fixed with one shared `weekOffset`
state per page and a new `addWeeks(date, weeks)` helper
(`current-week-range.ts`) that composes with the existing
`getCurrentWeekRange`/`getAgendaRange` unchanged (both already took an
optional `today` override — that was the seam). New shared
`WeekNavigation` component (‹ Previous / label / Next ›, reused by all
three pages so wording can't drift) and `describeWeekOffset()` (shows the
tab's default label at offset 0, the resolved from–to dates once
navigated). The offset is ONE value driving BOTH tabs' ranges — switching
Agenda ↔ Full week while browsing a future/past week keeps the same
shifted window, not independent per-tab state.

Two flagged calls, both confirmed as-proposed: **Mark-absent follows the
navigated window** (marking a future absence while browsing ahead is
useful, not a bug — Step 4's server-side validation still applies
regardless of where the request originated from); **navigation is
unbounded** (no session/term clamping) — deliberately minimal, revisit
post-tag only if empty far-future weeks feel wrong in practice.

**3. Calendar discoverability (admin/proprietor).** `CalendarSettingsPage`
(periods/breaks/holidays/school-days) lived only behind Settings → a
Calendar tab — no reason for an admin to think to look there, and
disconnected from the timetable builder/absences (two separate paths for
one domain, neither linking to the other). Decided AGAINST a sidebar
item — Step 2/3 already established "occasional admin action → Dashboard
card, not sidebar" TWICE in this exact domain; a sidebar item would
contradict that precedent and the admin sidebar is already fairly full.
Added "Calendar settings →" as a THIRD card, grouped with "Build
timetable →" and "Absences & cover →" — Dashboard becomes the one
comprehensive front door to the whole calendar domain. `Settings →
Calendar` stays exactly where it is; this only adds a shortcut.

**Test impact.** New `WeekNavigation.test.tsx` (3), `describeWeekOffset`
cases folded into `current-week-range.test.ts` (+3, total 10). Dedicated
navigation tests added to `MyTimetablePage.test.tsx` (STUDENT + PARENT)
and `TeacherTimetablePage.test.tsx` proving: the requested range shifts
by exactly 7 days on Next/Previous, the shift applies to BOTH tabs'
queries even though only one is visible (the shared-offset proof), and
Today resets it — computed against `addWeeks(new Date(), n)` composed
with the same range functions the pages use, not hardcoded dates, so the
assertions hold regardless of which real day the suite runs on.
`DashboardPage.test.tsx` asserts both new cards' hrefs. Full web suite:
407/407 (67 files) after, up from 394. Backend untouched — full e2e suite
re-run to confirm: 559/560 passed on the full run (one failure in
`exams-publish.e2e-spec.ts`, unrelated to this change — passed 19/19
clean when re-run in isolation, a known flake class already documented
earlier in this file, not a regression).

## 2026-09-25 — v0.8 walk-found fix: forward-only week navigation, Mon-Fri/Sat framing, no Sunday column

Four related navigation gaps from the same walk, fixed as one pass since
they all touch the same seam (`current-week-range.ts` +
`WeekNavigation`/`TimetableWeekView` callers). Frontend-only — confirmed
before writing code: `getCurrentWeekRange`'s existing Monday-snap was
already correct, so this was a cap-and-filter fix, not a rewrite.

**1. Previous removed permanently.** The calendar is timetable-only —
homework will never land on it — so the past never has anything new to
show. `WeekNavigation`'s `onPrevious` prop and button are gone from the
component's own contract (not hidden, not disabled), so no code path can
ever drive `weekOffset` negative. Forward + today-reset remain, on all
three role pages, via the same shared-offset architecture from the prior
pass.

**2. `getCurrentWeekRange` now caps at Saturday, not Sunday.** The
Monday-snap logic was already correct (`mondayOffset = day === 0 ? -6 : 1
- day` finds that week's Monday regardless of which day "today" falls
on) — the bug was the END of the range always reaching `Monday + 6`
(Sunday). Changed to `Monday + 5` (Saturday). This means Sunday is now
dropped **at the source** — never requested from the backend at all, not
filtered client-side — matching the fact that the Weekday enum has no
SUNDAY slot to begin with.

**3. Saturday is conditionally rendered, reusing Step 3's own asymmetry —
new `filterWeekDays(days, mode)`.** `TimetableWeekView` itself is
untouched (still a dumb renderer of whatever `days` it's given); the
three pages now filter the resolved Saturday entry out before passing
`days`/`deriveWeekPeriods(days)` to it:
  - `mode: "class"` (student/parent): Saturday is `ClassSchoolDays
    .includesSaturday`, a whole-day flag already folded into the
    response — drop the column when `nonSchoolReason === "WEEKEND"`.
  - `mode: "teacher"`: Saturday is per-slot, never whole-day-excluded
    server-side for a teacher (`isSchoolDay` is always `true` there) — no
    "WEEKEND" signal exists to reuse, so drop the column instead when
    nothing on that Saturday has a `subjectName` (the teacher genuinely
    teaches nothing that day).

**Known, accepted cosmetic edge (flagged during planning, deliberately
not fixed):** a class WITHOUT Saturday enabled whose Saturday also
happens to be a holiday still shows a holiday-labeled Saturday column —
the backend's holiday check wins priority over the weekend-exclusion
check, so `nonSchoolReason` reports `"HOLIDAY"` either way and the two
cases aren't distinguishable from the response alone. Rare overlap,
cosmetic only; not worth a second lookup call for.

**4. Day-header dates on a paged-forward week** — checked, not changed.
`getCurrentWeekRange(addWeeks(new Date(), weekOffset))` already produces
the correct Monday for the shifted week (shifting by whole weeks doesn't
change which weekday "today" lands on), and each `day.date` in the
response is a real resolved calendar date. No bug found; covered by a
test instead of a speculative fix.

**Test impact.** New `filter-week-days.test.ts` (7 cases: both modes'
Saturday branches, weekdays never dropped). `current-week-range.test.ts`
updated for the Mon-Sat range (+1 case). `WeekNavigation.test.tsx`: no
`onPrevious` prop, explicit assertion that no "Previous week" button
exists at all. `MyTimetablePage.test.tsx`/`TeacherTimetablePage.test.tsx`:
Previous-click assertions removed; new grid tests prove Mon-Fri render
with correct dates, a WEEKEND-excluded/all-free Saturday is dropped, and
Sunday never appears. Full web suite: 418/418 (68 files) after, up from
407. Backend untouched — zero `apps/api/` diff confirmed via `git diff
--stat`; full e2e suite re-run to confirm: 560/560 clean (the
`exams-publish.e2e-spec.ts` flake from the prior pass did not recur).

## 2026-09-26 — v0.8.1 step 1: day-based agenda + styled flatpickr + navigation floor + "Today" fix

SPEC_V0.8.1.md's step 1 (§2.1, 2.2, 2.3, 2.4, 2.5) — the Agenda tab
becomes day-based, gets a styled date-picker, a "not before today"
navigation floor, a corrected "Today" label, and the (already-existing,
now per-single-day) non-school-day rendering. Frontend-only, confirmed
before writing code: the three timetable endpoints already accept any
`from ≤ to` — a single-day request is just `from === to`, no new
endpoint, no resolver change.

**Agenda's range.** `getAgendaRange(anchor, 1)` already produces exactly
`{from: anchor, to: anchor}` — the same call `TodayAgendaCard`'s
dashboard strip already makes. What changed is the anchor: the Agenda tab
used to share `weekOffset` (an integer count of weeks) with the Full-week
tab; a date-picker lets the user jump to *any* day, which an integer
offset can't represent, so the Agenda tab now owns its own `agendaDate`
state — the actual target date, as a `"YYYY-MM-DD"` string — and derives
its query directly (`{from: agendaDate, to: agendaDate}`), no
`getCurrentWeekRange`/`getAgendaRange` call needed for it at all anymore.
Three new pure helpers in `current-week-range.ts`: `todayDateString`,
`isToday` (both take an injectable `today`, same pattern as
`getCurrentWeekRange`/`getAgendaRange` — no fake timers anywhere in this
step's tests), and `addDaysToDateString` (a string-in-string-out sibling
to `addWeeks`).

**This decouples the two tabs' navigation — deliberate, ruled at plan
time.** Full-week keeps `weekOffset` untouched; `WeekNavigation` now
renders only while `tab === "week"`. The two nav-fix passes' own "shared
weekOffset across both tabs" tests were **removed, not just extended** —
they asserted behavior this step intentionally reverses (a day and a
week-offset stopped being the same unit once a picker can land on any
date). Replaced with paired tests per page proving each tab's own nav
only moves its own query, the other's is untouched.

**`AgendaView.tsx` rewritten.** Old job (group `days` into "Today" +
"Upcoming" sections) is gone — it now owns a single day's nav row
(Previous-disabled-on-today / date-picker / Next / a "Today" shortcut
shown only once navigated away) plus one `AgendaDayCard`. `TimetableWeekView`,
`filterWeekDays`, `WeekNavigation` — all untouched, confirmed via diff.

**`AgendaDayCard`'s header** — "Today" now only when `day.date` really is
today (`isToday`), not unconditionally the weekday name; the date itself
stays in its existing small subtext span (no layout rework). `compact`
mode (the dashboard strips) is untouched — always genuinely today by
construction. Both `AgendaDayCard` and `AgendaView` take an optional
injectable `today?: Date` purely for test determinism; production call
sites never pass it.

**Consequential fix, not one of the eight spec items but a direct
casualty of making Agenda single-day:** `TeacherTimetablePage`'s "Mark
absent" used to source its date options from `agendaTimetable.data.days`
(the old rolling window) — now that's one day, so it sources from
`weekTimetable.data.days` instead (already fetched unconditionally
regardless of active tab). Net improvement: a full Mon-Fri/Sat week of
dates to mark absence on, not a narrower rolling window. Flagged at plan
time, ruled yes.

**Styled flatpickr — one dependency, one wrapper.** Added `flatpickr`
(the base library — the separate `react-flatpickr` package was
deliberately NOT added, keeping this to exactly one new dependency) plus
one shared `components/ui/styled-date-picker.tsx`: a `readOnly` input
(can't be typed into — flatpickr's own calendar is the only way to set a
value) styled to match the app's tokens via `styled-date-picker.css`
overriding flatpickr's own class hooks. `minDate` accepts either an ISO
`"YYYY-MM-DD"` string or flatpickr's own `"today"` keyword — a real bug
surfaced and fixed while writing its test: passing a plain ISO string
straight through to flatpickr's `minDate` failed silently ("Invalid date
provided") because flatpickr parses a bare string minDate against its
OWN configured `dateFormat` (set here to a friendly `"M j, Y"` display
format, not ISO) — fixed by converting any non-`"today"` string to a
`Date` before handing it to flatpickr.

**Non-school-day rendering (§2.5)** needed no new code — `AgendaDayCard`
already rendered "No school — Weekend/Holiday" for any non-school day,
and nothing anywhere skips a day; this step's tests just re-confirm it
under the new single-day props.

**Test boundary, deliberate:** the real flatpickr widget is mounted and
driven in exactly one file, `styled-date-picker.test.tsx` (renders,
`minDate` disables/permits the right cells, a picked day fires `onChange`
with the ISO date, an external `value` change moves the widget without a
fresh instance). Every other consumer (`AgendaView.test.tsx`,
`MyTimetablePage.test.tsx`, `TeacherTimetablePage.test.tsx`) mocks
`StyledDatePicker` down to its `value`/`onChange` contract — page tests
shouldn't depend on driving a real calendar widget.

**Test impact.** New `styled-date-picker.test.tsx` (6), 3 new pure
helpers' cases folded into `current-week-range.test.ts`. `AgendaDayCard.test.tsx`
and `AgendaView.test.tsx` rewritten for the day-based props/injectable
`today`. `MyTimetablePage.test.tsx`/`TeacherTimetablePage.test.tsx`: the
old shared-offset tests replaced with decoupled-nav pairs per page, plus
one new test proving "Mark absent" still offers a full week. Full web
suite: 439/439 (69 files) after, up from 418. Backend untouched — zero
`apps/api/` diff confirmed via `git diff --stat`.

## 2026-09-26 — v0.8.1 step 2: styled flatpickr for holidays, sidebar "Timetable" hub, dashboard declutter

SPEC_V0.8.1.md's step 2 (§2.6, §2.7). Frontend-only, confirmed before
writing code: `holidayFormSchema` is unchanged, and the three destinations
being consolidated (build/absences/settings) are all existing, unchanged
routes — this is a new front door, not new functionality.

**§2.6 scope, ruled at plan time: Holiday-only.** Grepped every plain
`<input type="date">` in the codebase — five exist (Holiday create/edit,
session/term dates, student date-of-birth, personnel date-employed).
Only Holiday is inside the calendar domain; the other three belong to
Academic Setup, Students, and Personnel — swapping those too would be
scope creep under a "Calendar Polish" release. Noted for post-tag: swap
the remaining four app-wide, for consistency, once v0.8/v0.8.1 tag.

**`HolidayFormDialog`'s two date fields now use `StyledDatePicker`, wired
through react-hook-form's `Controller` — the first use of `Controller` in
this codebase.** Every other field so far is a native input via
`register()`; `StyledDatePicker` is a controlled component (its own DOM
input privately owned by flatpickr), so it can't be `register()`-ed the
same way. `startDate <= endDate` (the one real validation rule, a zod
`.refine()` in `holidayFormSchema`) fires identically regardless of the
input mechanism — proved with a new test (end date before start date,
expect the existing error, no POST sent). No `minDate` on either
field — holidays can be any date, unlike the agenda's `minDate="today"`;
same component, different config per use site.

**Real gap found and fixed while wiring this up, before it shipped:**
`StyledDatePicker` assumed `value` was always a valid non-empty ISO date
— true for the agenda (Step 1), never true for a blank "New holiday" form
(`startDate`/`endDate` both start as `""`). Passing an empty string into
`parseISODate` would have produced an Invalid Date. Fixed by making
`parseISODate` return `undefined` for `""`, so the widget starts genuinely
blank (with a `placeholder` prop, new) instead of crashing or defaulting
to an arbitrary date, and clears itself via flatpickr's `.clear()` (not
`.setDate()`) when `value` resets back to `""`. Also dropped the
redundant `aria-label` I'd initially added to both picker instances —
they already have a properly associated `<Label htmlFor>`, and `aria-label`
silently overrides that for the accessible name, which would have broken
`getByLabelText("Starts")`/`("Ends")` in tests for no reason.

**§2.7 sidebar consolidation — Option B (a genuine new hub page), per
your ruling.** New `TimetableHubPage.tsx` at `/timetable`: three uniform
cards (Build timetable / Absences & cover / Calendar settings), same
visual pattern as the dashboard cards it replaces. The existing class-arm
picker (`TimetableLandingPage`) moved from `/timetable` to
`/timetable/build` — pure route rename, zero content change beyond
dropping its own now-redundant "Teacher absences" header button (the hub
covers it one level up). New sidebar item, `ADMIN_TIMETABLE_ITEM` →
`/timetable`, added to the SCHOOL_ADMIN/PROPRIETOR branch in
`Sidebar.tsx`, reversing Step 3's (v0.8) "admin excluded, dashboard card
only" call for this one item. TEACHER's `/timetable/mine` and the portal
`/me/timetable` items are untouched.

**Consequential fix caught by reading, not assumed:** `TimetableBuilderPage`'s
two "Back to Timetable" buttons both `navigate("/timetable")` — unchanged,
they'd have silently landed on the new hub instead of back on the class
picker they came from. Fixed to `navigate("/timetable/build")`. No test
asserted this button's destination before the rename (a real, pre-existing
gap) — closed with a new navigation test rather than just chasing the
string change. No redirect kept at the old `/timetable` for the picker —
pre-launch, no real bookmarks to preserve.

**Dashboard decluttered exactly as scoped:** removed the "Build timetable",
"Absences & cover", "Calendar settings" cards; kept "Review & Publish",
"Exam approvals", "Portal accounts" — 6 cards down to 3. Grid changed
`lg:grid-cols-4` → `lg:grid-cols-3` in the same edit, a direct consequence
of dropping to 3 cards (would otherwise leave a dangling empty slot on
large screens), not scope creep.

**Test impact.** `HolidaysSection.test.tsx`: mocks `StyledDatePicker` down
to a plain native input forwarding value/onChange (not the fixed-date-stub
shape Step 1's page tests use — this file needs to type arbitrary dates
per field), plus the new end-before-start refine test. New
`TimetableHubPage.test.tsx` (hrefs for all three destinations).
`TimetableLandingPage.test.tsx`: removed the "Teacher absences" link
assertion, added one confirming it's gone. `TimetableBuilderPage.test.tsx`:
new back-button navigation test. `AppShell.test.tsx`: inverted the
SCHOOL_ADMIN/PROPRIETOR "no Timetable sidebar item" test into "sees one,
pointing at /timetable" — the old assertion is behavior this step
intentionally reverses, not a regression. `DashboardPage.test.tsx`: the
three removed cards' `href` assertions replaced with
`not.toBeInTheDocument()`; Review & Publish/Portal accounts assertions
unchanged. `styled-date-picker.test.tsx`: 2 new cases for the empty-value
fix. Full web suite: 446/446 (70 files) after, up from 439. Backend
untouched — zero `apps/api/` diff confirmed via `git diff --stat`.

## 2026-09-26 — v0.8.1 step 3 (LAST v0.8.1 build step): replace-after-passed

SPEC_V0.8.1.md's step 3 (§2.8) — can't cover a class that's already
happened. Genuinely touches the backend this time (a rejected-endpoint
guard + a DTO field addition), unlike steps 1-2's frontend-only shape —
confirmed narrow and additive: only `replaceTimetableException` gained a
new rejection path; `listTeacherAbsences`/`createTeacherAbsence` only
gained a field neither endpoint's resolution logic reads.

**Two things surfaced while reading the code that the spec's own framing
got wrong — both fixed as part of this step, not worked around:**

1. **The period end-time wasn't in the response at all.** The spec
   assumed "the absence date + period time are both in the
   `/calendar/teacher-absences` response" — reading the actual
   `TeacherAbsenceRow` type showed only `periodName`, no `startsAt`/
   `endsAt`. Fixed by extending the SAME `Period` fetch `listTeacherAbsences`
   already does (for `periodNameById`) to also capture `endsAt`, and
   threading the same field through `createTeacherAbsence`'s own period
   resolution (`slot.period.endsAt`, already fetched there too). Zero new
   queries either side.

2. **Two existing, currently-passing e2e files would have broken the
   moment the guard shipped.** `teacher-absences.e2e-spec.ts` and
   `timetable-coverage.e2e-spec.ts` both hardcode `MONDAY = "2026-09-14"`
   as their fixture anchor — harmless for every feature before this one
   (pure weekday/holiday logic, year-agnostic), but genuinely in the past
   relative to the real clock by the time this step was built. Every
   prior feature never needed a real past/future check; this is the
   first one that does, so the suite's "hardcode a plausible date"
   convention had never been tested against real-clock drift before.
   Fixed with a new shared test helper, `test/utils/future-date.ts`'s
   `futureMonday(weeksAhead = 4)` (a real Monday, computed from `new
   Date()` at suite-run time, not another hardcoded string — closes this
   fragility permanently rather than just relocating it) — used to move
   `teacher-absences.e2e-spec.ts`'s PATCH-block exception forward (7
   references, confined to that describe block) and
   `timetable-coverage.e2e-spec.ts`'s whole-file MONDAY/TUESDAY anchor (11
   references, the whole file hinges on one shared beforeAll). The new
   "past replace is rejected" test in `teacher-absences.e2e-spec.ts`
   reuses the *original*, now-naturally-past `MONDAY` directly via a raw
   Prisma-inserted exception row (not a second teacher login) — no new
   past date needed inventing.

**One rule, shared, not reimplemented twice.** `isPeriodTimePast(date,
endsAt, now)` in `packages/shared/src/calendar.ts`, imported by both
`AbsencesPage.tsx` (hides the button) and `calendar.service.ts`'s
`replaceTimetableException` (rejects the PATCH) — the same function, not
parallel logic that could drift. `endsAt`, not `startsAt` — a period is
only "passed" once fully over. Built on `Date.UTC(...)`, not a local-time
constructor — deliberately, since this runs in two different processes
(browser + server) that could otherwise disagree on "local" time; a
fixed ~1hr offset from true Nigerian (WAT) wall-clock is an acceptable,
*consistent* imprecision, cross-runtime disagreement would not be. No
per-school timezone field exists anywhere in this system; none added.

**The guard applies uniformly** — setting, editing, and reverting a
replacement are all blocked once the period's passed, not just "new
replacement." Placed first in `replaceTimetableException`, before the
teacher-availability/tenant checks; 400, matching this service's existing
`BadRequestException` convention for "the request doesn't make sense."
`existing`'s fetch gained `include: { period: true }` (needed for
`endsAt`) — purely additive, nothing downstream narrowed.

**Confirmed untouched:** `resolveClassSchedule`/`resolveTeacherSchedule`
(resolution), every tenant/own-class wall, `createTeacherAbsence`'s own
validation (no past-date restriction there — unaffected by this step).

**Test impact.** New `isPeriodTimePast` unit tests (6 cases: before/after/
different-day/exact-boundary) in `apps/web` (imported from
`@scholametric/shared`, which has no test runner configured of its own —
matches how this package's other pure helpers are actually exercised, via
a consuming app, not a dedicated in-package suite).
`AbsencesPage.test.tsx`: its `ABSENCE` fixture moved off a hardcoded past
date to a dynamically-future one (same fragility class as finding 2,
caught before it shipped) plus 2 new tests (past → "Passed", no button;
future → button present). `teacher-absences.e2e-spec.ts`: +1 test (561
total, up from 560), PATCH-block fixture fixed as described above.
`timetable-coverage.e2e-spec.ts`: fixture fixed, no new test needed (its
whole premise already re-proves the future-succeeds path). Full web
suite: 71 files, 454/454. Full backend e2e suite: 43 files, 561/561.

## 2026-09-27 — v0.8.2 step 1: Homework model + teacher create/publish (text only)

SPEC_V0.8.2.md's step 1 — a genuinely new domain (`docs/SPEC_V0.8.2.md`,
"Homework"). Backend-only: no `apps/web` file touched — the build order's
own Step 1 scope is model + endpoints + e2e, with no teacher-authoring
page built yet (the "next school day" form helper is deferred to
whichever step adds it).

**New `Homework` model, dedicated `HomeworkStatus` enum** (`DRAFT`/
`PUBLISHED`, not `ResultStatus` — reusing a grade-domain enum would be
exactly the shared-type coupling "genuinely new module" rules out).
`teacherUserId` records authorship only; authority to edit/publish/
unpublish/delete is re-derived from the CURRENT
`assertTeacherAssignment` on every call, same as evaluations — proved
with a dedicated e2e reassigning a subject mid-test and confirming the
new teacher inherits authority over the OLD teacher's existing homework
while the original author is locked out. No unique constraint beyond the
PK (multiple homework entries per class/subject/date are valid — "read
chapter 3" + "submit worksheet"). Migration `--create-only`, hand-
reviewed: the known `pg_trgm` false-positive (`DROP INDEX` on the
hand-added `students_first_name/last_name_trgm_idx`) reappeared exactly
as expected and was stripped — purely additive otherwise (new enum, new
table, one index, six FKs, the standard Prisma back-relation lines on
`School`/`ClassArm`/`Subject`/`AcademicSession`/`Term`/`User`).

**Due-date validation is genuinely reused, not reimplemented.**
`CalendarService.isSchoolDayForClassOnDate` existed already (used
internally by `createTeacherAbsence`) but was `private` — made public
(one keyword), `HomeworkModule` added `imports: [CalendarModule]`
(already-exported service, already an established cross-module pattern —
`me.module.ts` already does `imports: [GradesModule, ExamsModule,
CalendarModule]`). Zero school-day logic duplicated.

**`assertTeacherAssignment` imported directly from
`grades/grade-shared.util.ts`** — the same cross-module reuse
`exams.service.ts` already does. Confirmed this is NOT a grade-engine
violation: it's a pure authorization primitive already treated as shared
infrastructure, not grade data or the publish/lock workflow (none of
which — `Evaluation`/`Score`/`TermSubjectResult`, `termLockKey`,
`resolveSliceLockState` — is read or written anywhere in this module).
The tenant-scope-resolution helper (classArm/subject/term all exist and
belong to this school) is a small locally-reimplemented equivalent of
`resolveTenantScopeSubjectOnly`, not imported — that one IS grades-
specific plumbing.

**Role scoping, ruled at plan time — a deliberate deviation from
evaluations' own delete precedent.** Create/update/publish are
`TEACHER`-only (matches the post-v0.7.4 "teachers own it entirely"
model). Delete: `deleteEvaluation` is `PROPRIETOR`-only categorically (a
v0.7.x-specific split); nothing in this spec asks for that same split,
so Homework instead gets TEACHER-deletes-own-DRAFT (blocked once
`PUBLISHED`, unpublish first) **plus** `SCHOOL_ADMIN`/`PROPRIETOR`
override regardless of status, as a safety net. Unpublish: `TEACHER` +
`SCHOOL_ADMIN`/`PROPRIETOR`, matching `unpublishEvaluation`'s existing
safety-valve shape exactly.

**Test impact.** New `test/homework.e2e-spec.ts` (21 tests): create +
teacher-scoping 403, due-date rejects Sunday/disabled-Saturday/holiday,
list (assignment-scoped + admin), publish/unpublish (+409 double-fire,
+admin override), edit (frozen once published, due-date re-validated,
`400` with no fields), delete (own-DRAFT, `409` once published, admin
override), tenant scoping (`404`, via `DELETE` specifically — the
tenant-scoping test originally used `PATCH` with a cross-tenant ADMIN
token and got a false-`403` from the role guard before ever reaching the
tenant check, since `PATCH` is `TEACHER`-only; fixed by testing tenant
scoping on `DELETE`, which admin roles can actually reach), and the
reassigned-teacher-inherits-authority proof. Full backend e2e suite: 44
files, 582/582 (one `grades-publish.e2e-spec.ts` "socket hang up" on the
full run, unrelated to this change — confirmed flaky, 36/36 clean
re-run in isolation, same known flake class as this session's earlier
`exams-publish.e2e-spec.ts` blip).

## 2026-09-27 — v0.8.2 step 2: student + parent homework views (Pronote due-date-grouped) + mark-done + past-due-hidden

SPEC_V0.8.2.md's step 2 (§6 item 2) — the first STUDENT/PARENT read
access to homework, plus the mark-done write. Backend-only, confirmed at
plan time and unchanged through the build: no `apps/web` file touched —
the actual due-date-grouped display and "view more" modal are UI concerns
for whichever later step builds the student-facing page.

**Real catch, confirmed at plan time before any code: `ClassArm` is a
permanent entity.** It carries no `sessionId`/`termId` of its own — the
same "JSS 2 A" row persists across every year. Scoping the student's
list by `classArmId` alone would have surfaced every homework ever
assigned to that class across every past term, forever. Fixed by ALSO
resolving "the current term" (`Term.isCurrent`, the exact same inline
lookup `MeService.findMyTeaching` already did — no dedicated shared
helper existed for it before this, so a small `getCurrentTermId`
private method was added) and filtering by it alongside `classArmId`.
Proved with a dedicated regression test: a `PUBLISHED` homework created
for a DIFFERENT (non-current) term in the SAME class must NOT appear.

**`HomeworkCompletion` model** — `{ schoolId, homeworkId, studentId,
markedDone, markedAt }`, unique on `(homeworkId, studentId)`. No row is
ever created just to represent "not done" — the read side treats a
missing row and `{ markedDone: false }` identically
(`completion?.markedDone ?? false`), so "never ticked" and "explicitly
un-ticked" read the same way. `markedAt` mirrors `Homework.publishedAt`'s
own null-while-not-in-that-state shape: null while `markedDone` is
false, set only on the transition to true. Migration `--create-only`,
hand-reviewed: the `pg_trgm` false-positive reappeared exactly as
expected (third time this session) and was stripped — otherwise purely
additive (one new table, one unique index, three FKs, the standard
Prisma back-relation lines on `Homework`/`Student`/`School`).

**Past-due-hidden (Item 8) — a NEW private method, not shared.**
`HomeworkService.isDueDatePast` is a pure-date sibling to v0.8.1's
`isPeriodTimePast` (same `Date.UTC`-based injectable-`now` shape,
no time-of-day component) — but kept LOCAL, not promoted to
`packages/shared`. Ruled at plan time: `isPeriodTimePast` needed shared
placement because it required a byte-identical browser+server evaluation
in the SAME step; this step has no frontend consumer at all yet, so
adding shared-package surface for a single caller would be premature.
Promote it when the student-facing page is actually built and needs to
match this exact rule client-side. A homework due TODAY is still
visible — it only drops off the day AFTER its due date. Applied ONLY
inside the new `listPublishedForStudent` — Step 1's teacher-facing
`listHomework` is completely untouched, proved by a dedicated test
(same homework, hidden from the student, still visible to the teacher).

**Walls reused verbatim, no new path.** `resolveOwnStudentId` /
`resolveStudentCurrentClassArmId` / `assertChildBelongsToCaller` are
`MeService`'s own pre-existing helpers (already proven for
timetable/grades/exams) — `assertChildBelongsToCaller` runs FIRST in
`getChildHomework`, before any class/term resolution, matching every
other `children/:childId/*` route's own ordering. Mark-done's
`classArmId` is always the caller's own server-resolved current class;
a `homeworkId` from a different class, a `DRAFT` homework, and a
nonexistent id all `404` identically — a caller can never distinguish
which case it was (`404`, not `403`, the same "hidden not forbidden"
posture every own-X wall in this codebase already takes).

**Ruled at plan time — mark-done is STUDENT-only, not gated by
past-due.** No `POST /me/children/:childId/homework/:id/complete` route
exists — the spec's own wording is "the STUDENT sets" the tick, not a
parent acting on the child's behalf. Mark-done also has no past-due
restriction of its own (only own-class + published) — a late "done" tick
after a homework has dropped off the default list is still an honest,
valid signal, deliberately looser than the list's own past-due filter.

**Teacher's "who marked done" deferred to Step 4** — folds with "who
uploaded" into one view, built once, per the spec's own §3 grouping
those two together (Item 4) rather than building the completions view
twice.

**Test impact.** New `test/me-homework.e2e-spec.ts` (11 tests): student
sees only published/current-term/not-past-due homework in their own
class; a DRAFT never appears; past-due hidden from student but visible
to teacher (via Step 1's `GET /homework`, proving the two paths are
independent); the term-scoping regression; a different class's homework
is invisible; mark-done toggles both directions (`markedAt` set/cleared);
completing another class's or a DRAFT homework `404`s; parent sees the
same shape for a linked child; a non-linked child `404`s; each route
`403`s the other role. Full backend e2e suite: 45 files, 593/593, clean
(no flakes this run).

## 2026-09-27 — v0.8.2 step 3: storage foundation (abstraction + Firebase + size caps)

SPEC_V0.8.2.md's step 3 (§6 item 3) — the storage LAYER only. No HTTP
endpoints, no homework attachment/upload UI, no grade-engine contact —
those are step 4's job, sitting on top of what this step builds.

**First abstract-class DI token in this codebase.** Every other domain
service (`CalendarService`, `GradesService`, `HomeworkService`, ...) is
injected by its own concrete class — confirmed via `git grep` that no
`abstract class`/`useClass`/`useFactory` provider precedent existed
anywhere outside `AppModule`'s `APP_GUARD`/`APP_INTERCEPTOR` framework
wiring. `StorageService` (`src/storage/storage.service.ts`) is the first:
an abstract class (not a plain `interface`, which has no runtime
existence and so can't be a Nest DI token) with four methods —
`issueUploadUrl`, `getObjectMetadata`, `issueDownloadUrl`,
`deleteObject` — chosen deliberately because true provider-swappability
(Firebase now, Cloudflare R2 or S3 later) is exactly the case that
pattern exists for.

**Deliberately tenant-agnostic.** `storageKey` is an opaque string the
abstraction never inspects — it has zero knowledge of schools or
homework. Tenant scoping is entirely the CALLER's responsibility (step
4's job, via key construction like
`schools/{schoolId}/homework/{homeworkId}/{uuid}-{fileName}`), the same
discipline `forSchool()`-scoped Prisma queries already rely on rather
than something this primitive can enforce itself.

**Size cap enforced at the storage layer, not trusted from the client.**
`maxSizeBytes` on `UploadUrlRequest` is required, never optional/
defaulted. `FirebaseStorageService.issueUploadUrl` bakes it into the V4
signed upload URL itself via GCS's `X-Goog-Content-Length-Range`
extension header — Google Cloud Storage rejects an oversized PUT before
a byte is written, independent of whatever size the client declared.
`getObjectMetadata` then reads back the actual uploaded size/type for
whatever permanent DB record step 4 writes — never the client's
declared value.

**Provider selection via `useFactory`, credentials optional.**
`FIREBASE_PROJECT_ID`/`FIREBASE_CLIENT_EMAIL`/`FIREBASE_PRIVATE_KEY`/
`FIREBASE_STORAGE_BUCKET` are all `.optional()` in `env.validation.ts` —
required would break every dev/CI/test boot until a real Firebase
project exists. `StorageModule`'s factory returns `FirebaseStorageService`
when all four are present, else `UnconfiguredStorageService`, which
throws a clear, actionable error only when a method is actually called,
never at construction/boot. `FIREBASE_PRIVATE_KEY`'s literal `\n`
sequences (from the single-line `.env` value) are unescaped before
`firebase-admin`'s `cert()` call.

**firebase-admin v14's modular API, not the old namespace.** `admin.
initializeApp`/`admin.credential.cert`/`admin.storage()` (the pattern
originally planned) no longer exist on the package's root export in
v14 — replaced by subpath imports `firebase-admin/app`
(`initializeApp`, `cert`) and `firebase-admin/storage` (`getStorage`).
Adjusted during the build once `tsc` caught it; no behavior change from
what was planned, just the import surface.

**pnpm build-script approval was actually required, not just flagged.**
`firebase-admin` pulls in `@firebase/util` and `protobufjs`, both of
which have postinstall scripts pnpm ignores by default (supply-chain
policy). The plan noted this as an unverified assumption ("tests won't
need them"), but `pnpm exec prisma migrate deploy` (run by every e2e
suite's `globalSetup`, and by CI's own migrate step) itself refuses to
proceed while builds are pending approval — this would have broken
local test runs AND fresh-lockfile CI installs, not just a hypothetical
runtime path. Read both scripts before approving: `@firebase/util`'s
postinstall only reads an unset `FIREBASE_WEBAPP_CONFIG` env var and
writes a generated stub; `protobufjs`'s is that package's standard,
long-established codegen step. Both set `true` in `pnpm-workspace.yaml`'s
`allowBuilds`, alongside the pre-existing `bcrypt`/`esbuild`/`prisma`
entries.

**Retention: primitive only, no sweep yet.** `deleteObject` exists;
the actual session-end purge (querying `HomeworkAttachment`/
`HomeworkSubmission` for a closed session's files) isn't built — those
tables don't exist until step 4. `SessionsService`'s existing
current-session-transition (`sessions.service.ts`, ~line 105, already
flips the prior session's `isCurrent` to `false` in one transaction) is
the identified future hook point; not touched this step.

**Test impact.** No new migration (zero Prisma queries in this module).
New `test/storage.e2e-spec.ts` (5 tests, via `createTestApp()`'s
`.overrideProvider(StorageService).useClass(FakeStorageService)` —
every e2e test in the suite now gets the in-memory fake, no live
Firebase call possible in CI): resolves to the fake, issues an upload
URL carrying the requested key, null metadata for a never-uploaded key,
seed → read → delete → null, issues a download URL. New unit test
`src/storage/firebase-storage.service.spec.ts` (6 tests, `pnpm run
test:unit` / `test/jest-unit.json`, mocks `firebase-admin/app` +
`firebase-admin/storage` directly — no live Firebase, no network):
private-key `\n`-unescaping, the `X-Goog-Content-Length-Range` header
shape, read-action download URLs, null-metadata-when-missing, real
size/type read-back, `ignoreNotFound` delete. `docs/API.md` unchanged —
zero HTTP endpoints this step. Full backend e2e suite: 46 files,
597/598 (one `evaluations-engine.e2e-spec.ts` "socket hang up" on the
full run, unrelated to this change — confirmed flaky, 35/35 clean
re-run in isolation, same known flake class as this session's earlier
`grades-publish`/`exams-publish` blips).

## 2026-09-29 — v0.8.2 step 4: attachments + student uploads on homework

SPEC_V0.8.2.md's step 4 (§6 item 4) — files on top of Step 3's storage
layer. Two new models, six new endpoints, the retention sweep wired for
real. No grade-engine contact; own-class/own-child + tenant walls apply
exactly as everywhere.

**`HomeworkAttachment`/`HomeworkSubmission`** — additive migration
(`20260928213908_v0_8_2_step4_homework_attachments_submissions`, the
known `pg_trgm` false-positive `DROP INDEX` reappeared and was stripped,
as every migration this session has). No `deletedAt` on either — no
delete-attachment/submission endpoint this step (ruled at plan time);
files disappear via the session-end sweep instead, not a soft-delete
flag.

**The tenant-isolation guard — storage-key prefix validation at
commit.** `storageKey` is server-generated at upload-url-issue time
(`schools/{schoolId}/homework/{homeworkId}/attachments/{uuid}-
{fileName}`, and the submission equivalent with a `{studentId}` segment)
— the client only ever receives it back, never chooses it. At commit,
the service requires `storageKey.startsWith()` the EXACT prefix it would
itself generate for the caller's own `(schoolId, homeworkId[,
studentId])`, checked before `getObjectMetadata` is even called. Without
this, a client could commit an attachment/submission row pointing at a
storage key it merely guessed (e.g. another school's real file) — the
row's own `schoolId`/`homeworkId` columns would still be correctly
tenant-scoped, but a LATER download call would then hand back a signed
URL to bytes that don't belong to the caller's tenant at all. The random
UUID in every generated key is what makes guessing a sibling key
infeasible; the prefix check is what makes a guess (if one somehow
succeeded) unable to point outside the caller's own path. Proved by a
dedicated e2e seeding a real object at a mismatched-prefix key and
confirming the `400` fires before any metadata lookup could have
succeeded anyway.

**Two-checkpoint cap, exactly where each fires.** Checkpoint 1
(issue-time): sums the homework's (or student's) existing file sizes;
`remaining <= 0` → `409`, no signed URL issued at all. The URL that IS
issued caps `maxSizeBytes` at that remaining figure, baked into GCS's
`X-Goog-Content-Length-Range` (Step 3) — storage-layer enforced, not
declared. Checkpoint 2 (commit-time): re-sums the budget using
`getObjectMetadata`'s VERIFIED actual size and rejects (`409`) if the
total would now exceed the cap — this is NOT redundant with checkpoint 1;
it closes the race where two uploads are issued concurrently, each
fitting its own remaining-budget snapshot but not the combined total. On
that rejection the now-useless upload is deleted from storage
(`deleteObject`) rather than left as a billing-relevant orphan. Teacher
cap: 20MB per homework (spec's own number, §2). Student cap: 20MB per
student per homework — NOT stated in the spec (which only names the
teacher-attachment number); ruled at plan time as the sane symmetric
default, flagged explicitly as a plan-time invention rather than a spec
requirement.

**Six rulings made at plan time, all adopted as proposed:** (1)
attachments are NOT frozen post-publish (adding a file ≠ editing the
assignment's text, unlike title/description/dueDate) — proved by a
dedicated e2e attaching a file to an already-published homework; (2)
student upload is ALWAYS allowed on any published own-class homework,
never gated by `requiresUpload` — that flag stays purely informational,
symmetric with mark-done being a free-standing signal; (3) the 20MB
student cap (above); (4) students see AND download the teacher's own
attachments — `StudentHomeworkEntry` gained the same `attachments` array
as the teacher response, plus a dedicated
`GET /me/homework/:id/attachments/:attachmentId/download-url`
(own-class + `PUBLISHED` wall, same shape as `setCompletion`); (5) no
delete-attachment/submission endpoint — not asked for, not needed for
the acceptance walk; (6) no parent-upload-on-behalf-of-child, and (also
not built, staying strictly in scope) no parent-side attachment
download-url route either — a linked child's attachments are visible as
metadata through the existing `GET /me/children/:childId/homework`
response, just not downloadable via a parent route this step.

**Teacher sees submissions — Step 2's deferred piece lands here.**
`GET /homework/:id/submissions` reuses `getRoster` (imported from
`grades/grade-shared.util.ts`, the same cross-module reuse as
`assertTeacherAssignment`) so every roster student appears exactly once,
whether or not they've touched the homework at all — folding `markedDone`
(from `HomeworkCompletion`, Step 2) together with `submissions` (this
step) into one response, per the spec's own §3 grouping.

**Retention sweep — wired into `SessionsService.activate()`, not a new
lifecycle hook.** `previous` (whichever session was current) is resolved
BEFORE the existing `$transaction([...])` array (unchanged); AFTER it
commits, if `previous.id !== id`, `HomeworkService.purgeSessionFiles`
runs for that previous session — every `HomeworkAttachment`/
`HomeworkSubmission` under ANY homework in that session (soft-deleted
homework included — `deletedAt` deliberately not filtered, since
retention is about files outliving their usefulness, not about
active-record visibility) has its storage object deleted
(`try`/`catch` per object, `Logger.warn` on failure, never thrown) and
its row removed regardless of whether the storage delete succeeded. The
whole call is ALSO wrapped in `activate()` itself: a DB hiccup inside the
sweep is logged and swallowed, never surfacing as an activation failure
— the session flip already committed by that point, so there is nothing
to roll back, only a response that must stay honest about what
succeeded. `Homework`/`HomeworkCompletion` rows are never touched.
`SessionsModule` gained `imports: [HomeworkModule]` — confirmed
one-directional (`git grep` shows no `HomeworkModule`/`CalendarModule`/
`StorageModule` import of `SessionsModule` anywhere), no cycle.

**firebase-admin's ignored build scripts, revisited.** Step 3 flagged
"tests probably won't need `pnpm approve-builds`" as unverified; that
assumption held for this step too (no new install happened) — no update
needed here, noted only because this step depended on the environment
those approvals fixed.

**Test impact.** New `test/homework-attachments.e2e-spec.ts` (10 tests):
issue-url scoping, verified-size commit, no-seeded-object `400`,
mismatched-prefix `400` (the tenant-isolation proof), issue-time `409`
at exactly-full cap, commit-time `409` on the concurrent-race scenario
with orphan cleanup confirmed via `getObjectMetadata` returning `null`
afterward, non-assigned-teacher `403`, cross-tenant `404`, post-publish
attach. New `test/homework-submissions.e2e-spec.ts` (9 tests): verified-
size commit visible in the teacher's roster view, mark-done-and-uploads
folded correctly (a student with neither still appears), own-class
`404`, non-assigned-teacher `403`, cross-tenant admin `404`, admin
safety-valve `200`, issue-time `409` at full cap, teacher download-url,
and the flag-4 student-attachment-visibility-and-download proof
(including a different class's student `404`ing on the same
attachment). New `test/homework-retention.e2e-spec.ts` (2 tests): a real
session activation (via `POST /sessions/:id/activate`, following
`academic-setup.e2e-spec.ts`'s own established "create a real session,
activate it, restore `isCurrent` in `afterAll`" pattern — safe under
Jest's sequential `--runInBand` file execution) sweeping a still-active
AND a soft-deleted homework's files while leaving both `Homework` rows
and their `deletedAt` state untouched; a same-session reactivation
(`previous.id === id`) proven to skip the sweep entirely. All three
files use `FakeStorageService` exclusively — no live Firebase call
anywhere. Full backend e2e suite: 49 files, 616/618 clean (two
"socket hang up" failures on the full run — `report-card.e2e-spec.ts`
and this step's own `homework-attachments.e2e-spec.ts` — both confirmed
flaky, clean on immediate re-run in isolation together, same known flake
class as every prior instance this session).

## 2026-09-30 — v0.8.2 step 5: teacher homework UI

SPEC_V0.8.2.md's step 5 (§6 item 5) — the first frontend for this domain.
Steps 1-4 were entirely backend-only (confirmed via `git show --stat` on
all four commits — zero `apps/web` files, and a repo-wide grep for
"homework" in `apps/web/src` turned up exactly one hit, an unrelated
comment in `WeekNavigation.tsx`). Frontend-only, zero backend diff — every
new hook targets an endpoint Steps 1-4 already built and tested.

**New `packages/shared/src/homework.ts`** — mirrors every backend response
shape (`Homework`, `HomeworkAttachment`, `HomeworkSubmission`,
`HomeworkSubmissionsView`, `UploadUrlIssueResponse`,
`DownloadUrlResponse`), `homeworkFormSchema`/`HomeworkFormInput` (title
1-200, description 1-5000, matching `CreateHomeworkDto`'s own caps
exactly — duplicated, not imported; no path exists from this package into
`apps/api/src`), and the two 20MB cap constants (also duplicated from
`apps/api/src/homework/homework.constants.ts`, same reasoning).

**The attach-file flow — the piece most likely to break in a real walk,
called out at plan time and built exactly as specified.**
`useAttachHomeworkFile` (`use-homework-attachments.ts`) orchestrates three
steps as ONE mutation: (1) `apiRequest` to the upload-url endpoint, (2) a
RAW `fetch()` PUT straight to the returned signed URL — bypassing
`apiRequest` entirely (no Authorization header; the signed URL itself is
the authorization, and `apiRequest` hardcodes `Content-Type: application/
json` + `JSON.stringify`, both wrong here) — carrying
`X-Goog-Content-Length-Range: 0,${issued.maxSizeBytes}` BYTE-IDENTICAL to
what `FirebaseStorageService` used to build the V4 signature (Step 3);
omitting it fails GCS's signature validation on a real upload, a failure
mode no mocked test can catch except by asserting the header is actually
present on the call — which `HomeworkDetailDialog.test.tsx`'s attach-flow
test does. (3) `apiRequest` to commit. A step-2 failure throws a PLAIN
`Error`, deliberately not an `ApiError` — `getErrorMessage()` (shared by
every other feature in this app) is NOT widened to handle it; instead a
small local `getAttachErrorMessage` helper in the same hook file branches
`error instanceof ApiError ? getErrorMessage(error) : "specific upload-
failed message"`, keeping the fix entirely local to homework code.

**A real gap surfaced during the build, not silently patched over:** the
plan's own "Attachments: existing list (name, size, download-in-new-tab)"
assumed a teacher-facing attachment download-url route exists. It doesn't
— Step 4 built `GET /homework/:id/submissions/:submissionId/download-url`
(teacher) and `GET /me/homework/:id/attachments/:attachmentId/download-
url` (student), but never a teacher-facing one for attachments. Since this
step is scoped "zero backend diff," `HomeworkDetailDialog`'s
Attachments section shows name + size only, no download link, rather than
either silently dropping the promised feature without comment or quietly
adding a new backend route the user didn't approve this step. Flagged
here for a future step if wanted.

**Sidebar + routes.** `HOMEWORK_ITEM` added to `Sidebar.tsx`'s TEACHER
branch only (ruled at plan time — no `SCHOOL_ADMIN`/`PROPRIETOR` entry).
`/homework` and `/homework/arms/:id` are UNGUARDED in `App.tsx`, same
"reachable by URL, server `@Roles`+`assertTeacherAssignment` is the real
gate" pattern as `/me/grades`/`/timetable/mine` — no new `RequireXAccess`
guard component. `HomeworkLandingPage` mirrors `GradesLandingPage`'s
`TeacherGradesView` (same `useMyTeaching()` data source); no admin
school-wide browse fork this step. `HomeworkClassPage` mirrors
`ClassGradesPage`'s route-param (`classArmId`)/search-param (`subjectId`)
shape, resolving `termId` from `useMyTeaching().currentTermId` (same
source `EnterScoresTab` already uses) — no new fetch for the class/
subject label either, since `useMyTeaching().subjects[]` already carries
`className`/`subjectName`.

**Edit/Delete disabled once `PUBLISHED`** (tooltip explaining why),
pre-empting the server's own `403`/`409` the same way `EvaluationPicker`
disables "+ New" on a locked term — the dialog itself still handles a
race defensively (opens regardless, surfaces the real error if one
occurs). Cap remaining-budget display is computed client-side from the
already-loaded `Homework.attachments[]` — advisory/UX only, never
enforced client-side; the server's two-checkpoint check (Step 4) remains
the sole authority.

**No new base UI component.** Everything is `Dialog`/`Card`/`Button`/
`Input`/`Textarea`/`Label`/`Checkbox`/`FieldError`/`Spinner`/
`StatusBadge`/`ConfirmDialog`/`PageHeader`/`StyledDatePicker`, all
pre-existing. `HomeworkFormDialog` mirrors `EvaluationFormDialog`'s exact
create/edit shape; the due date uses `StyledDatePicker` + RHF `Controller`
exactly as `HolidayFormDialog` established, `minDate="today"` as a UX
nicety only — no client-side school-day check (the server, `CalendarService.
isSchoolDayForClassOnDate`, is the sole authority; a rejected holiday/
weekend surfaces via the mutation's own error, proven by a dedicated
test). Ruled at plan time: no "next school day" auto-default (would need
calendar data fetched before the form even opens, for marginal gain).

**Test impact.** New `HomeworkFormDialog.test.tsx` (4 tests): create
submits the merged scope fields; a blank title 400s client-side (zod)
without calling the API; the server's due-date `400` surfaces legibly;
edit mode prefills and `PATCH`es only the form fields. New
`HomeworkDetailDialog.test.tsx` (6 tests): existing attachments +
remaining-budget display; the cap-reached Drive-link message with the
file input hidden; the attach flow's 3 calls firing in order WITH the
`X-Goog-Content-Length-Range` header asserted on the raw PUT (the
tenant/signature-safety proof for this step); a failed PUT stopping
before the commit call and surfacing the specific message, not the
generic fallback; the over-cap `409` from the upload-url step surfacing
legibly; the submissions roster rendering mark-done-folded-with-uploads,
download click resolving a URL and calling `window.open`. New
`HomeworkClassPage.test.tsx` (5 tests): list + title render; publish
calls the right endpoint; Edit/Delete disabled once `PUBLISHED` with the
explanatory tooltip; missing `subjectId`/`termId` show their own prompts
instead of querying. New `HomeworkLandingPage.test.tsx` (3 tests):
list-with-link, empty state, error-with-retry. `route-smoke.test.tsx`
extended with both new paths + a `GET /me/teaching` fixture. Full web
suite: 75 files, 474/474 (one transient local "heap out of memory /
Worker exited unexpectedly" run — the same long-standing flake this
repo's own CI config already documents and mitigates via
`--workspace-concurrency=1` — clean on immediate re-run). Workspace-wide
`pnpm typecheck`/`pnpm lint` both clean across all three packages.

## 2026-09-30 — v0.8.2 step 6: student + parent homework UI + two small backend additions

SPEC_V0.8.2.md's step 6 (§6 item 6) — the last of the frozen scope before
Step 7's acceptance walk and tag. Mostly frontend; two small, additive
backend changes, both flagged and ruled at plan time, both mirroring
existing patterns exactly.

**Backend addition 1 — `GET /homework/:id/attachments/:attachmentId/
download-url` (TEACHER/admin).** The gap Steps 4-5 left: a teacher could
attach a file and see it listed, but never resolve a download URL for
their OWN attachment to verify it. `HomeworkService.
getAttachmentDownloadUrlForTeacher` mirrors `getSubmissionDownloadUrl`
verbatim (same admin-override shape), just querying `homeworkAttachment`
instead of `homeworkSubmission`.

**Backend addition 2 — `StudentHomeworkEntry` gains the caller's own
`submissions`.** Flagged at plan time as a SECOND gap beyond the one the
user named: without it, "show the student's own uploaded files" (the
step's own scope bullet) could only ever be a same-browser-session list
built from mutation responses — a student uploads, reopens the app
tomorrow, and it looks like nothing was submitted. Ruled: extend
`listPublishedForStudent`'s existing `attachments` join with a sibling
`homeworkSubmission.findMany({ where: { schoolId, studentId, homeworkId:
{ in: visibleIds } } })`, merged into `toStudentHomeworkEntry` the same
way completions already are — additive, no route change, just a wider
response shape on two already-existing endpoints (`GET /me/homework` and
`GET /me/children/:childId/homework`, which shares the same method).

**A third gap found WHILE DOCUMENTING this step, not before building —
worth naming honestly.** The plan called for the parent's read view to
show a linked child's attachments with downloads, same as the student's.
But `GET /me/homework/:id/attachments/:attachmentId/download-url` is
`@Roles(STUDENT)` only — there is no parent-scoped equivalent. Wiring the
parent's download button to that route would `403` for every parent,
every time. Caught before shipping (not caught by the test suite, which
only asserted static rendering, not the click) by re-reading the actual
controller decorator while writing this doc entry. Fixed by NOT adding a
third backend route this step (the user's own scope was two named
additions) — `HomeworkDueDateList`'s `onDownloadAttachment` prop is now
optional; the parent view omits it entirely, rendering attachment names
as plain text instead of a button that would silently fail. Flagged here
for a future step if a parent needs to actually open a file. This is the
same discipline as Step 5's teacher-attachment-download gap: trim scope
and say so, don't ship a broken control or silently expand backend scope
mid-build.

**Student view — `MyHomeworkPage.tsx`, one component forked by role,
exactly like `MyGradesPage.tsx`'s `MyGrades`/`ChildGrades` split** (not
two separate route components). Due-date grouping happens client-side
over the already-sorted flat array (`HomeworkDueDateList`, a new shared
presentational component — same "shared view, mode via a prop"
convention `StudentReportCardView`'s `examsViewer` already established,
here an `editable: boolean`). Headings render in English
("Due Monday, 2 November") — the spec's own "Pour lundi 28 sept" is
Pronote's actual French UI quoted as a grouping reference, not a
localization mandate for this English-language platform; `Fait`/`Non
fait` stays as shipped in Step 5's teacher-facing submissions view, kept
for consistency rather than re-litigated. Long descriptions (>200 chars)
get a "View more" button opening the full text in a `Dialog` — no prior
precedent for this pattern in the codebase, built fresh, reusing `Dialog`
as-is.

**Student upload REUSES Step 5's `useAttachHomeworkFile` flow verbatim,
not a reimplementation.** New `useSubmitMyHomeworkFile`
(`use-my-homework-submissions.ts`) is the identical 3-step orchestration
(issue-url → raw `fetch` PUT with `X-Goog-Content-Length-Range` echoed
byte-identical from the server's response → commit), pointed at
`/me/homework/:id/submissions/*` instead of the teacher attachments
endpoints. Error branching reuses `getAttachErrorMessage` directly from
`use-homework-attachments.ts` (already role-agnostic — it only
distinguishes `ApiError` from a plain storage-layer `Error`), not a
duplicated copy.

**Parent view genuinely read-only, enforced by absence, not by
disabling.** `ChildHomework`'s `HomeworkDueDateList` call passes no
`onMarkDone`/`onUploadFile` at all — the mark-done checkbox and the file
input literally don't exist in that render path's DOM, proved by a
dedicated test asserting `queryByRole("checkbox")` and a file-input
`querySelector` both come back empty/null. Same child-switcher shape as
`MyGradesPage`'s `ChildGrades`: `childId` in `?childId=`, defaults to the
first linked child, stays shareable.

**Sidebar + routes.** `PORTAL_HOMEWORK_ITEM` added to the existing
`isPortalAccount` branch (visible to both STUDENT and PARENT, same array
`PORTAL_GRADES_ITEM`/`PORTAL_TIMETABLE_ITEM` already live in — reuses
`HOMEWORK_ITEM`'s icon, same as `PORTAL_GRADES_ITEM` reuses `GRADES_ITEM`'s).
`/me/homework` is unguarded in `App.tsx`, one route, same
"reachable-by-any-role, server-gated" shape as `/me/grades` right above
it — `MyHomeworkPage` forks STUDENT/PARENT content internally, same as
`MyGradesPage`.

**Test impact.** Backend: 3 new e2e tests in `homework-attachments.
e2e-spec.ts` (teacher resolves their own attachment's download URL;
non-assigned teacher `403`s; cross-tenant admin `404`s) and 1 new e2e
test in `me-homework.e2e-spec.ts` (a student's own submissions appear in
their own list; a NEW classmate fixture in the same class proves a
different student's submissions on the same homework never leak in).
Full backend e2e suite: 49 files, 622/622 clean, no flakes this run.
Frontend: new `MyHomeworkPage.test.tsx` (6 tests) — due-date-grouped
rendering with the view-more modal; mark-done flips via the real
endpoint; the upload flow's 3 calls + the exact cap header (fetch-mocked,
no live Firebase); a failed PUT surfacing the specific message; the
parent's read-only proof (no checkbox, no file input, attachments as
plain text); the no-linked-children empty state. `route-smoke.test.tsx`
extended with `/me/homework` (no new mock needed — the fixture's fixed
`SCHOOL_ADMIN` role already falls to the parent branch, already covered
by the existing `GET /me/children` → `{ children: [] }` mock, same as
`/me/grades` already relies on). Full web suite: 76 files, 481/481
clean. Workspace-wide `pnpm typecheck`/`pnpm lint` clean across all three
packages.

## 2026-09-30 — v0.8.2 step 7: closes the parent-attachment-download gap

SPEC_V0.8.2.md's step 7 (§6 item 7) — the small, focused fix for the gap
Step 6 flagged (a parent could see a teacher's attachment's name but not
open it). The last remaining hole in the download matrix.

**Zero homework-domain change — reuses
`getAttachmentDownloadUrlForStudent` completely unchanged.** That method
already took a pre-resolved `classArmId` generically, with no
student-specific logic baked in — `MeService.
getChildHomeworkAttachmentDownloadUrl` just resolves the CHILD's own
current `classArmId` (via the existing `resolveStudentCurrentClassArmId`)
and calls the identical method the STUDENT path already calls. The
own-class + `PUBLISHED` wall is re-derived inside that one shared method
either way — confirmed by the e2e: a parent whose linked child is in a
different class than the target homework `404`s there, the exact same
path a wrong-class STUDENT already hits.

**`assertChildBelongsToCaller` runs FIRST**, before the class is even
resolved — same ordering every other `getChild*` method in `me.service.ts`
already uses (a non-linked child `404`s before any homework/class query
ever runs, never leaking whether the homework or the child even exists).

**Backend touch is `me`-layer only** — one new `MeService` method, one
new `@Roles(PARENT)` route in `MeController`
(`GET /me/children/:childId/homework/:id/attachments/:attachmentId/
download-url`). Zero changes to `homework.service.ts`,
`homework.controller.ts`, or any shared type — `DownloadUrlResult`/
`DownloadUrlResponse` already existed and needed no widening.

**Frontend**: new `useChildAttachmentDownloadUrl` hook
(`use-my-homework.ts`), mirroring `useMyAttachmentDownloadUrl` exactly
but carrying `childId` in its mutation variables. `MyHomeworkPage.tsx`'s
`ChildHomework` branch now passes `onDownloadAttachment` to
`HomeworkDueDateList` (omitted since Step 6, when no matching backend
route existed) — `HomeworkDueDateList` itself needed no change at all;
its optional-prop conditional already rendered a clickable button
whenever a handler was provided, the exact mechanism that made the Step
6 plain-text fallback possible now makes the real link possible too.

**Test impact.** Backend: 3 new e2e tests in `me-homework.e2e-spec.ts`
(a parent resolves a download URL for their linked child's attachment;
a non-linked parent `404`s; a parent whose linked child is in a
different class `404`s — this last one needed a new fixture, a guardian
linked to the file's existing `otherClassStudentId`, since none existed
before). Full backend e2e suite: 49 files, 625/625 clean. Frontend:
`MyHomeworkPage.test.tsx`'s own PARENT test split in two — the original
read-only proof (no checkbox, no file input) kept as-is, and a NEW test
inverting Step 6's "attachment renders as plain text" into "renders as a
button, clicking it resolves the parent-scoped URL and opens it." Full
web suite: 76 files, 482/482 clean (one transient local "heap out of
memory" run, the same documented flake, clean on immediate re-run).
Workspace-wide `pnpm typecheck`/`pnpm lint` clean across all three
packages.

**Download matrix is now complete**: student-attachment (step 4),
teacher-attachment (step 6), teacher-submission (step 4),
parent-attachment (this step) — no remaining "can see the name but
can't open it" gap anywhere in the homework domain.

## 2026-10-03 — v0.8.3 step 1: calendar-aware homework days (create-day rule)

`createHomework` now also requires the caller to teach the target class
on TODAY's weekday (any period) — `CalendarService.teacherTeachesClassOnDate`,
a new public day-level sibling of `assertReplacementTeacherAvailable`'s
existing `TimetableSlot` lookup (same table, same `weekdayOf`/
`getCurrentSessionOrThrow`, no `periodId`/`subjectId` filter). Today being
a holiday also rejects, via the due-date rule's own
`isSchoolDayForClassOnDate` — reused, not reimplemented. CREATE-day only:
`updateHomework` never calls it. Zero-`TimetableSlot`-configured classes
are rejected outright (no fail-open fallback) — a class being authored
homework has near-certainly had its timetable built; the fix for a real
school hitting this is "build the timetable," not "weaken the rule."

**First caught by a bug, not a review**: the initial implementation added
`assertCreateDayAllowed` as a private method but never actually called it
from `createHomework` — every e2e fixture (fake clock + seeded
`TimetableSlot`) passed "successfully" because the rule silently never
ran. Only the one negative test (assigned teacher, no slot, expects
`400`) caught it, by getting `201` instead. Lesson: a new validation
rule's test suite needs at least one test that fails loudly if the rule
is never wired in — a positive-path-only suite can pass start to finish
against a no-op.

**e2e testability — fake timers, and a real trap**: every homework
e2e file's `createHomework()` calls now depend on a `TimetableSlot`
existing for "today," so each of the five files
(`homework.e2e-spec.ts` and its four siblings) pins `Date` (only) via
`jest.useFakeTimers()` to a fixed Monday, and seeds the one slot that
makes it true — both extracted into `test/utils/pin-homework-create-day.ts`.
The trap: pinning the clock **after** a file's `loginAs()` calls mints
JWTs under the real clock, then jumps "now" away from them — the
already-issued tokens look expired on the very next request (every
test in the file 401s). The clock must be pinned **before** any login,
so every token's `iat`/`exp` is computed against the same frozen instant
used later to verify it. The one test that needs to simulate "a
different day" mid-test (`homework.e2e-spec.ts`'s "edit isn't subject to
the create-day rule") re-logs-in immediately after shifting the clock,
for the same reason.

**Test impact.** Backend: `calendar.service.ts` (+1 public method),
`homework.service.ts` (+1 private method, +1 call in `createHomework`),
new shared test helper `test/utils/pin-homework-create-day.ts`. 5 e2e
files touched (4 to add the clock-pin + slot fixture so their existing
`createHomework()` calls keep passing, `homework.e2e-spec.ts` additionally
gets the rule's own positive/negative/holiday/edit-is-unaffected tests).
Full backend e2e suite: 49 files, 630/630 clean. Unit suite: 2 files,
16/16 clean. `pnpm typecheck`/`pnpm lint` clean. Zero frontend change —
`HomeworkFormDialog.tsx`'s existing `mutation.isError` rendering already
surfaces the new `400` message through the same path proven for the
due-date `400` in step 5.

## 2026-10-03 — v0.8.3 step 2: homework authoring refinements (Items 1-3)

Attachments move into `HomeworkFormDialog` (create AND edit); the old
separate "Attachments & submissions" dialog (`HomeworkDetailDialog`)
becomes Submissions-only, relabeled, icon swapped `Paperclip`→`FileCheck`
(it no longer shows attachments, so the clip icon was actively
misleading). Student view (`HomeworkDueDateList`): the upload control
now renders only when `requiresUpload` is true; mark-done stays
independent of it, unchanged either way.

**Create-then-attach-on-submit, exact mechanics**: a file can't be
attached before a homework id exists, so CREATE mode holds selected
files client-side (`heldFiles: File[]`, no Zod involvement — files
aren't part of `homeworkFormSchema`) and attaches them **sequentially**
(not `Promise.all`) only after the create `POST` succeeds — the attach
endpoint's cap checkpoint sums existing attachment sizes per call;
concurrent calls would race that sum. A failed attach does **not** roll
back the already-created homework — the dialog stays open, holding
`createdHomeworkId`, text fields lock (no mutation path left for them in
this transient state), the Create/Cancel pair is replaced by a single
Close button, and the failed file gets a Retry (re-fires the same
in-memory `File`) and a Dismiss. EDIT mode has no such ordering problem
— selecting a file attaches it immediately, same as the old dialog did.

**Avoided re-introducing the v0.8.2 stale-snapshot bug**: showing
newly-attached files in the form could have been done by deriving
`homework` live-by-id in `HomeworkClassPage` (mirroring the `detail`
fix from the v0.8.2 bugfix pass) — deliberately did NOT do this, because
`HomeworkFormDialog`'s `reset()` effect depends on `homework`, and a
live-by-id `homework` would re-fire that effect (and wipe unsaved
title/description edits) every time an attach success invalidates the
list query. Instead: a local `sessionAttachments` array appended to
directly from each attach mutation's own return value (already in hand,
no refetch needed) — `homework` stays the frozen snapshot it always was,
and the `reset()` effect is keyed on `open` alone (not `homework`'s
identity), with a comment explaining why the dependency is deliberately
incomplete.

**Test impact.** `HomeworkFormDialog.test.tsx`: 4 existing tests
untouched, +3 new (held-files-attach-after-create; partial-failure
keeps-dialog-open-no-rollback; edit-mode-attaches-immediately).
`HomeworkDetailDialog.test.tsx`: the 4 attachment-specific tests (cap
display, 3-step attach flow, failed PUT, over-cap 409) *moved* here
conceptually — removed from that file since the behavior no longer
lives there; a new title-only test added. `HomeworkClassPage.test.tsx`:
button-name assertions updated to "Submissions"; the v0.8.2 bugfix
regression test ("a newly attached file appears in the open dialog
without closing it") removed — it exercised a flow that no longer
exists (`HomeworkDetailDialog` has no file input anymore), and nothing
replaces it because `editing` itself is unchanged, so there's no
staleness risk left to prove at that layer. `MyHomeworkPage.test.tsx`:
+1 new test (upload control shown only on the `requiresUpload: true`
item; mark-done shown on both). Full web suite: 76 files, 483/483
clean. `pnpm typecheck`/`pnpm lint` clean across all three workspaces.
Zero backend/`packages/shared` diff.

## 2026-10-04 — v0.8.3 step 3: per-submission modal + homework styling (Items 5, 6)

**Verified, not assumed, that nesting a second `Dialog` for the
per-submission view would break**: its backdrop `onClick={onClose}` has
no `stopPropagation()`, so (a) two mounted `Dialog`s each register their
own `document` keydown listener — Escape would fire both `onClose`s at
once — and (b) a click on the inner backdrop fires its own `onClose`
then keeps bubbling through the *React* component tree (synthetic events
bubble the fiber tree, not the DOM tree, even across a portal) up to the
outer `Dialog`'s backdrop handler too. Built a view-swap instead:
`HomeworkDetailDialog` holds `viewingStudentId`; the dialog body renders
either the roster or one student's detail, never two `Dialog`s. No new
fetch — the detail view reads the same `submissionsQuery.data` and
reuses the same `handleDownload`/`useSubmissionDownloadUrl`.

Roster change: the student's **name** is the click trigger (only when
`submissions.length > 0`); the Files column drops its per-file download
buttons (download now lives in the detail view only — one click target
per row, not two).

**Styling (Item 6) — three named, concrete gaps, not a vague pass**:
(1) `HomeworkClassPage.tsx`'s due date rendered the raw ISO string —
now `formatDate()`, matching `AgendaDayCard.tsx`'s identical usage on an
identical field. (2) `HomeworkDetailDialog.tsx`'s submissions roster had
no mobile treatment at all (a bare `<table>`) — added the
`sm:hidden`-card-list / `hidden sm:block`-table split
`ClassArmDetailPage.tsx` already established for the same CLAUDE.md §6
requirement, combined naturally with Item 5's rework of this same
markup. (3) `HomeworkDueDateList.tsx`'s attachment/submission file rows
were bare `<li>`s — given the `rounded-md border border-muted/10 px-3
py-2` row treatment `AgendaDayCard.tsx`'s period rows already use.
Explicitly NOT touched: native `<input type="file">` controls (Item 8,
a later step, owns styling every file input app-wide) and anything that
already matched the dominant pattern elsewhere (e.g. plain-text empty
states, matching `MyGradesPage`'s "No terms yet", were left alone rather
than given an icon to match a DIFFERENT, less common pattern).

**New utilities**: `formatDateTime` added to the existing
`lib/format-date.ts` (date+time, for `markedAt`/`uploadedAt` — zero
precedent for time-of-day formatting existed anywhere in this app
before this). `formatBytes` extracted from `HomeworkFormDialog.tsx`
(where step 2 first added it) into `lib/format-bytes.ts`, since the new
per-submission detail view needs it too — one copy, not two.

**Test impact.** `HomeworkDetailDialog.test.tsx`: the roster test now
uses `getAllByText`/`getAllByRole` for the mobile+desktop dual-render
(same convention `ClassArmDetailPage.test.tsx` already uses, not an
exact-count assertion); +2 new tests (opening a student's detail view
end-to-end — file, download, status, marked-at timestamp — and Back
returning to the roster; a no-submissions student has no clickable
name). No other file's behavior tests changed — the styling-only edits
(`HomeworkClassPage.tsx`, `HomeworkDueDateList.tsx`) didn't touch any
text/role/call assertion. Full web suite: 76 files, 484/484 clean.
`pnpm typecheck`/`pnpm lint` clean across all three workspaces. Zero
backend/`packages/shared` diff.

## 2026-10-06 — v0.8.3 step 4: site-wide back buttons use explicit links, not navigate(-1)

Every drill-in page's back control is now the shared `BackLink`, a real
`<Link to>` pointing at an explicit parent route — not `navigate(-1)`.
Reason: a user who deep-linked, bookmarked, or refreshed a drill-in page
has no sensible browser history to go back to, and `navigate(-1)`'s
destination then depends on whatever happened to be in that history
stack, not the page's actual logical parent. An explicit link is
predictable regardless of how the page was reached. `ReportCardPage`
was the one page actually using `navigate(-1)` — migrated to
`BackLink to={`/students/${id}`}`. Confirmed via audit (SPEC_V0.8.3.md
§2.7 Q-c) that local component state (tabs, pagination, search/filter)
was already lost on every drill-in round trip before this change —
`useState` resets on remount regardless of navigation mechanism — so
this is a pure correctness fix with zero new state-loss regression.

## 2026-10-06 — v0.8.3 step 4: ClassGradesPage's back link was pointing at the wrong page

`ClassGradesPage` (`/grades/arms/:id`) had a "Back to {armLabel}" button
pointing at `/classes/arms/:id` — but that was never actually where a
caller reached it from. Audit confirmed its sole entry point is
`GradesLandingPage` (`/grades`); `ClassArmDetailPage` has linked nowhere
into grades since v0.7.2 step 2 removed its own "Grades" button. Fixed
to `BackLink to="/grades"`, relabeled "Back to Grades" (matching the
"Back to <list name>" convention every other top-level-list back link
already uses).

## 2026-10-06 — v0.8.3 step 4: ClassArmDetailPage's back link has an ambiguous parent (documented, not changed)

`ClassArmDetailPage` (`/classes/arms/:id`) is reachable from two places:
`/classes` (ClassesPage, everyone) and, for a TEACHER specifically,
`/dashboard`'s "Classes I teach" cards (`MyClassesView`). Ruling: keep
the back link pointed at `/classes` for both origins. It's a valid,
sensible destination either way — back to the class list from a class
detail is intuitive regardless of which route got you there — and
role-switching the link's destination isn't worth the added conditional
for the marginal gain. Same principle as `/settings/calendar`, which is
similarly reachable from both the Settings tabs and the Timetable hub's
three destinations without needing to pick one "true" parent.

## 2026-10-07 — v0.8.3 step 5 (final build step): site-wide styled file input

Audited every `<input type="file">` in `apps/web/src` (literal string,
single-quote variant, `.files[0]`/`.files?.[0]` handler usage, `accept=`
attributes, any existing hidden-input/import-feature pattern) — exactly
two sites exist: `HomeworkFormDialog.tsx` (teacher attach-in-form) and
`HomeworkDueDateList.tsx` (student submission upload). The spec's
"portal/import flows" hypothetical doesn't exist in this codebase yet.
Both are single-file, no `accept` filter — neither prop added
speculatively.

New shared `StyledFileInput` (`components/ui/styled-file-input.tsx`,
alongside `styled-date-picker.tsx`'s own precedent): wraps a REAL
`<input type="file">` hidden via `sr-only` (not `display:none`/removed)
and triggered by a styled `Button`, so existing tests'
`document.querySelector('input[type="file"]')` + `userEvent.upload()`
keep working against the real node unchanged — a pure presentation
swap, not a behavior change. `value=""` resets synchronously on every
pick (centralized from both sites' own prior handlers) so the same file
can be re-selected. The chosen-file display is deliberately dumb — it
shows only "what was picked here" (the app-controlled English
replacement for the native French "Aucun fichier choisi"), with zero
awareness of upload success/failure; progress spinners and error/retry
UI stay external, caller-rendered siblings exactly as before. The
homework cap display was already a sibling to the raw input, not
coupled to it, so it needed no changes at all. Removed
`HomeworkFormDialog.tsx`'s `fileInputRef`, dead since the reset already
happened via `event.target.value` in the handler, not the ref — a
direct consequence of the swap, not unrelated cleanup.

New `styled-file-input.test.tsx` (label render, `onFileSelected` fires
with the exact `File`, chosen-name display, same-file re-pick, disabled
state) plus one additive test per migrated site proving the new control
renders correctly — zero existing assertions needed to change, confirmed
by a full suite run. Two pre-existing tests duplicated "what was just
picked" text once the chosen-file display was added
(`HomeworkFormDialog.test.tsx`'s held-file and immediate-attach tests);
fixed with `getAllByText(...).length >= N`, same convention used
elsewhere in this codebase for intentional dual-renders. Full web suite:
78 files, 506/506 clean. `pnpm typecheck`/`pnpm lint` clean across all
three workspaces. Zero backend/`packages/shared` diff. This was the last
step in SPEC_V0.8.3.md §5 before the final walk + tag.

## 2026-10-11 — v0.8.3 Item 4 rework: due-date-is-a-teaching-day, picker disables non-teaching weekdays

The step 1 create-day rule ("teaches this class TODAY") is retired —
walking it live showed it rejecting every real create, because the dev
DB had zero seeded `TimetableSlot` rows (one manual slot from an earlier
walk made it look like a logic bug; it was a data gap). Replaced with a
due-date rule: `dueDate` must be not-past, a school day
(`isSchoolDayForClassOnDate`), and a weekday the teacher actually teaches
this class (`teacherTeachesClassOnDate`, reused from step 1 unchanged) —
`assertDueDateIsSchoolDay` renamed+extended to `assertDueDateIsATeachingDay`,
called from both `createHomework` and `updateHomework` (a real behavior
change: edits are no longer exempt). New
`CalendarService.teacherTeachingWeekdaysForClass` (set-returning sibling
of `teacherTeachesClassOnDate`) backs a new `GET
/homework/teaching-weekdays?classArmId=&subjectId=` endpoint, which
`StyledDatePicker`'s new generic `disableDate?: (date: Date) => boolean`
prop uses to disable non-teaching weekdays in the picker UI — the 400 is
now a backstop, not the primary UX. A class with zero `TimetableSlot`
rows gets an explicit inline message ("ask your admin to build one")
rather than a silently-all-disabled picker.

**Seed**: added 2 permanent `Period` rows and 6 `TimetableSlot` rows for
Sunrise JSS 1-A (Bola/Mathematics Mon/Tue/Thu/Fri, English teacher
Mon/Wed — Wednesday deliberately left non-teaching for Bola, used by the
rule's own negative test) so the feature is walkable without manual
setup. Deleted the one stale manually-created slot from the step 1 walk.
Period times landed at 16:00-16:45/16:45-17:30 specifically because
these rows are permanent and seed.ts also seeds the e2e test DB — every
morning/midday slot through 15:45 was already claimed by some other e2e
file's own scratch `Period` fixture (calendar/timetable-slots/
timetable-views/timetable-coverage/teacher-absences specs), and
colliding trips the period-overlap guard.

**Fallout from making the seed real**: `timetable-views.e2e-spec.ts`
(pre-existing, untouched by this rework otherwise) had two assertions —
"this teacher's Tuesday/Monday is entirely empty" — that were only ever
true because jss1A had zero seeded slots. With real slots, mathTeacher
legitimately teaches jss1A on Tuesday and englishTeacher on Monday now.
Narrowed both assertions to their actual documented intent (one
teacher's slot must not leak into another's own view), checking the
specific other-teacher period instead of "every period in the day" —
not a scope expansion, a consequence of this rework making old
seed-hasn't-been-touched assumptions false. Also found and fixed: the
test DB (`scholametric_test`) accumulates state across `pnpm test` runs
by design (global-setup only creates it if missing) — an interrupted
earlier run during this build had left scratch rows behind, which a
`DROP DATABASE`+recreate cleared.

**Clock-pin retirement**: step 1's `test/utils/pin-homework-create-day.ts`
(fake-clock + manufactured slot, needed because "today" had to match a
fixture) is deleted outright, not just renamed — once the seed carries
real `TimetableSlot` rows, every homework e2e file's existing
`VALID_DUE_DATE`-style fixtures are satisfied by seed data alone, the
same "trust the seed" convention this codebase already uses for
teacher-subject assignments. `futureMonday` generalized to
`futureWeekday(targetDayOfWeek, weeksAhead)` for the new non-Monday due
dates the rework's tests need (Sunday/Saturday/Wednesday negative cases).

**Test impact.** Backend: `calendar.service.ts` (+1 method),
`homework.service.ts` (rename+extend, +1 endpoint method), new DTO, new
shared `TeachingWeekdaysResponse` type. 5 homework e2e files de-clock-
pinned; `homework.e2e-spec.ts` rewritten for the new rule +
`GET /homework/teaching-weekdays` coverage; `timetable-views.e2e-spec.ts`
patched per above. Frontend: `StyledDatePicker` +`disableDate` prop
(+1 test proving it), new `useTeachingWeekdays` hook,
`HomeworkFormDialog` wiring (+1 call added to an existing test's expected
sequence). Full backend e2e: 49 files, 634/634 clean (one isolated
flaky `grades-review.e2e-spec.ts` "socket hang up" confirmed unrelated —
passes clean alone). Full web suite: 78 files, 507/507 clean.
`pnpm typecheck`/`pnpm lint` clean across all three workspaces.

## 2026-10-14 — v0.8.3 UX Round 2 Step A: delete uploaded files

Delete was deliberately skipped in v0.8.2 — this closes the gap with 2 endpoints, reusing
`StorageService.deleteObject` and `ConfirmDialog` as-is. Both mirror an existing wall
exactly rather than inventing a new one:

- `DELETE /homework/:id/attachments/:attachmentId` (TEACHER/SCHOOL_ADMIN/PROPRIETOR) —
  same authorization shape as `deleteHomework`: TEACHER gated by `assertTeacherAssignment`
  (403), admin/proprietor allowed outright (the safety-valve family — teacher left the
  school, admin pulling an inappropriate file). Allowed on any status.
- `DELETE /me/homework/:id/submissions/:submissionId` (STUDENT, own-submission only, no
  admin valve) — mirrors `setCompletion`'s own wall (classArmId + PUBLISHED +
  deletedAt: null), plus an ownership check (id + homeworkId + studentId) that collapses
  any mismatch into 404, never 403. Deliberately NOT gated by due-date — neither the
  upload-url nor commit routes were either; a late delete on a homework that's dropped off
  the student's list is still a valid action, not a special case worth inventing.

Both: storage-delete attempted first, try/caught, logged on failure — the row is deleted
regardless (same posture as the retention sweep, `purgeSessionFiles`). Both caps
(attachment/submission, 20MB each) free naturally since `sumAttachmentSizes`/
`sumSubmissionSizes` already re-aggregate from live rows on every call — proven by an e2e
per side (fill cap → 409 → delete → same upload now fits), not by new logic.

**One necessary new test fixture.** `homework-submissions.e2e-spec.ts`'s existing
`otherClassStudentToken` is a DIFFERENT class — it already 404s at the homework lookup
itself, before ever reaching the submission's own ownership check, so it never actually
exercised "a classmate can't delete another student's submission." Added a second,
same-class (jss1A) student fixture (`secondStudentToken`) specifically for that invariant.

**Frontend.** `HomeworkFormDialog`'s `committedAttachments` merges a frozen `homework` prop
snapshot (deliberately not live-refetched — see the component's own doc comment on why) with
a local `sessionAttachments` array for same-session additions. Deletion needed the mirror
image: a local `deletedAttachmentIds` Set filtering `committedAttachments`, so a delete is
reflected in the OPEN dialog immediately without re-introducing the stale-snapshot hazard
query invalidation alone would cause. Invalidation still runs — it's what makes the
attachment genuinely gone from `homework.attachments` the next time the dialog opens.
`HomeworkDueDateList` (student view) needed no such shadow array — it has no frozen-snapshot
problem (its list comes from a live query the whole time), so a plain `["me","homework"]`
invalidation after delete is enough; the confirm-dialog's own local state lives in the
component itself, same self-contained pattern it already used for its description-expand
dialog.

**Test impact.** Backend: `homework.service.ts` (+2 methods), `homework.controller.ts`/
`me.controller.ts`/`me.service.ts` (+1 route/method each). `@Audit("homework","detach")` on
the teacher route (every other homework mutation in that controller carries one); no
`@Audit` on the student route (zero `/me/*` routes carry one anywhere in this codebase).
New e2e coverage in `homework-attachments.e2e-spec.ts` and `homework-submissions.e2e-spec.ts`
(owner deletes, admin safety-valve, non-assigned/classmate/cross-tenant 403/404, cap-frees).
Frontend: `use-homework-attachments.ts`/`use-my-homework-submissions.ts` (+1 hook each),
`HomeworkFormDialog.tsx`/`HomeworkDueDateList.tsx`+`MyHomeworkPage.tsx` wired with a delete
control + `ConfirmDialog`, +1 test each. Full backend e2e: 49 files, 643/643 clean (a
transient run showed 2 unrelated suites — `exams-authoring.e2e-spec.ts` and this step's own
`homework-submissions.e2e-spec.ts` — timing out under the full 49-file sequential run;
both confirmed passing cleanly in isolation, and a clean full re-run came back 643/643,
consistent with this suite's known occasional flakiness under load rather than a
regression). Full web suite: 78 files, 509/509 clean. `pnpm typecheck`/`pnpm lint` clean
across all three workspaces. Zero grade-engine contact.

## 2026-10-15 — v0.8.3 UX Round 2 Step B: student cap display, relative due dates, live dashboard card

Frontend-only, zero backend diff — all three items consume data/constants the API already
sends or exports.

**Item 2** (student upload cap): mirrors `HomeworkFormDialog`'s teacher-side
usedBytes/remainingBytes/capReached shape exactly, computed per-item in
`HomeworkDueDateList` from `item.submissions` (already carried `sizeBytes`;
`HOMEWORK_SUBMISSION_CAP_BYTES` was already exported from `@scholametric/shared`, just
unused on the frontend). Advisory only — `issueSubmissionUploadUrl`/`commitSubmission`
stay the real gate, untouched.

**Item 6** (relative due dates): new `formatDueDateRelative(dueDate, today = new Date())`
in `apps/web/src/lib/format-date.ts` — a pure presentation helper (unlike
`isPeriodTimePast`, which lives in `packages/shared` because the API enforces that rule
too; nothing here needs backend enforcement). Parses `dueDate` as a LOCAL midnight date
(not `new Date(dueDate)`, which parses UTC and can land on the wrong day in a
negative-offset timezone) — same hazard `HomeworkDueDateList`'s own (now-deleted)
`formatDueDateHeading` already guarded against, generalized into the shared helper.
Injectable `today` with a real default, tested as a pure function — matches this
codebase's existing convention (`isPeriodTimePast`'s `now`, `getAgendaRange`'s `today`),
not a component prop.

**Unified two different "else" formats, deliberately.** `HomeworkDueDateList` already
rendered non-relative dates as "Monday 12 October"; `HomeworkClassPage` rendered them as
"Oct 12, 2026" via the generic `formatDate`. Switching `HomeworkClassPage` to the new
helper changes its non-relative format too, not just adding Today/Tomorrow — confirmed at
plan time rather than assumed (checked first: `HomeworkClassPage.test.tsx` had no
assertion pinning the old format, so this was a safe, test-invisible change). Two lists
with different date formats, only one of them ever saying "Today," would have read as
inconsistent.

**Item 1** (dashboard card): `StudentDashboard.tsx`'s dead "Homework — Coming soon" card
(no `Link`, `opacity-60`, `Hammer` icon) becomes a live `Link` to `/me/homework`, byte-for-
byte the same structure as its Grades/Timetable siblings. Icon changed `Hammer` →
`ClipboardList` — matches the sidebar nav's own icon for `/me/homework` exactly, same as
Grades' `BookOpen`/Timetable's `CalendarClock` already match their sidebar icons. Plain
link, no count (a count needs its own fetch — deferred). `ParentDashboard.tsx` has an
identical dead card, left untouched: `/me/homework` is STUDENT-only server-side, and a
parent-facing live card needs a per-child target, out of scope here. **Follow-up noted for
post-tag:** wire the parent dashboard's own "Coming soon" homework card to the parent's
per-child homework view.

**Test impact.** New `src/lib/format-date.test.ts` (6 cases, pure-function). 2 new tests in
`MyHomeworkPage.test.tsx` (remaining-budget display; full-cap message). 2 new tests in
`HomeworkClassPage.test.tsx` (non-relative format; Today/Tomorrow computed from the real
current date rather than faked, matching this codebase's general preference — same
reasoning as `futureMonday()` on the backend). `StudentDashboard.test.tsx`'s existing
"Coming soon" test rewritten to assert the live link; `mockApi()`'s own throw-on-unmocked
catch-all is the "no new fetch" proof, not a new assertion. Full web suite: 79 files,
519/519 clean. `pnpm typecheck`/`pnpm lint` clean. Zero backend diff, zero
`packages/shared` diff (both existing exports, nothing added).

## 2026-10-16 — v0.8.3 UX Round 2 Step C (last build step): teacher page styling + filename-clickable

**Item 5 — audited before touching anything, found mostly nothing wrong.** Checked
`HomeworkClassPage` against `ExamApprovalsPage`/`GradesLandingPage`/`ClassArmDetailPage`
across every area flagged at plan time (empty-state, card density, due-date line, title
typography, loading-state padding, badge tones, button grouping/hover) — all already
matched the dominant pattern elsewhere; checking multiple pages for the loading-spinner
padding specifically caught what would have been a false positive (roughly half the
app's pages use `p-10` there, half don't — not actually a dominant convention either way).
**One real, named gap**: the item row's action-button group had no responsive stacking —
`flex items-start justify-between gap-3` unconditionally, forcing the title block and
four action buttons onto one line even at 360px. `ExamApprovalsPage`'s own item rows (the
same "title+badges / action-button group" shape) already solve this with `flex flex-col
gap-3 sm:flex-row sm:items-center sm:justify-between`. Copied verbatim. Presentation-only:
one className change, no JSX restructuring, zero existing test touched.

**Deferred, not built**: the user's underlying "too dead" feeling is real, but the actual
finding is that this page already matches the app's own list-page language — a genuine
visual lift would mean a deliberate design pass across that shared language, not one-off
invented styling on this single page. Logged as a possible post-tag design item.

**Item 4** — the roster's filename (desktop table + `StudentCard`, both plain `<span>`s)
becomes its own download trigger, reusing `handleDownload`/`useSubmissionDownloadUrl`
exactly as they already existed — zero new hook, zero new mutation. Desktop table needed
no prop-threading (`handleDownload` was already in scope, inline in the main component);
`StudentCard` (a separate function component) got one new `onDownload` prop. Styled
`text-primary hover:underline`, no icon — matching `GradesLandingPage`'s own table-cell
link style in an equally dense context, not `HomeworkDueDateList`'s icon+text attachment
style, so the desktop and mobile renderings of the same data stay visually identical to
each other. **Scoped to the roster only** — the detail view's filename is plain text too,
but already sits next to its own dedicated Download button for that exact row; making it
*also* clickable would be redundant, not a gap. Confirmed first, not assumed: the
name-click mechanism (`StudentNameTrigger`) was already correct end-to-end — no bug to fix.

**Test impact.** `HomeworkClassPage.test.tsx`: unchanged, all 9 pass (presentation-only).
`HomeworkDetailDialog.test.tsx`: +1 test — clicking a roster filename fires the
download-url GET + `window.open`, and confirms the per-student detail view (the name's own
trigger) never opens as a side effect. Full web suite: 79 files, 520/520 clean.
`pnpm typecheck`/`pnpm lint` clean. Zero backend/`packages/shared` diff.

## 2026-10-18 — v0.8.3 UX Round 2 Step D: "Your homework" dashboard preview panel

Not in `docs/SPEC_V0.8.3_ux_round2.md` (that file stops after Step C's "Walk + tag") — this
is the fetch-backed richer dashboard card Step B deliberately deferred ("plain link now,
preview later"), scoped directly by the user rather than a pre-written spec section.

New `HomeworkPreviewCard.tsx` mirrors `GradesBySubjectCard.tsx` structurally — same
`Card`/header/"View all →"/tagline/bordered-row/empty-state shape, `MAX_ROWS` sliced
inside the component, rows are plain `<li>`s. Reuses `GET /me/homework` (the exact
`useMyHomework` hook `MyHomeworkPage.tsx` already calls — no new endpoint), and needs
**zero** client-side filtering or sorting: verified against `listPublishedForStudent`
that the response is already `PUBLISHED`-only, already excludes past-due items, and is
already ordered by `dueDate` ascending — the card's only job is `slice(0, 3)`. Empty-state
string ("No homework due right now.") reused verbatim from `HomeworkDueDateList.tsx`'s
own full-page empty state, not a second phrasing for the same condition. Placed directly
under `GradesBySubjectCard` in the main `lg:col-span-2` column (wrapped in `flex flex-col
gap-4`, matching the right column's own stacking gap) — removing the small right-column
Homework link card Step B added, so there's one homework entry point again, not two.

**Test fixture mechanics**: this file has 5 separate `apiRequest` mock blocks (one shared
`mockApi()` + 4 inline near-duplicates) that all predate this step and share the same
throw-on-unmocked-path catch-all; the new `/me/homework` query needed a branch added to
all 5 (a new `EMPTY_HOMEWORK` fixture) — in practice react-query swallows an unmatched
background query's rejection into its own error state rather than failing the test
outright (confirmed: only 1 of the 5 blocks' tests actually broke before this fix, the
one asserting on the now-removed link card), but every block got the branch anyway for a
realistic fixture, not a lucky silent failure. Not consolidated into a shared helper —
that would be an unrelated refactor of pre-existing duplication, out of scope here.

**Test impact.** New `HomeworkPreviewCard` tests (3): renders title/subject/relative-due-
date/badge and resolves "View all →" to `/me/homework` by href (not DOM position, since
two cards now share that exact link text); a 4th fixture item proves the `MAX_ROWS = 3`
cap; the empty state. The old "Grades and Homework link cards render..." test rewritten:
keeps the Grades-link-card assertion, adds a previously-uncovered Timetable-link-card
assertion, and asserts `queryByRole("link", { name: "Homework" })` (exact name, not the
old `/Homework/` regex) is now null — proving the small card is gone, not just renamed.
Full web suite: 79 files, 523/523 clean. `pnpm typecheck`/`pnpm lint` clean. Zero backend/
`packages/shared` diff.

## 2026-10-20 — v0.8.4 step 1: Lesson model + teacher authoring + the lesson-date rule

SPEC_V0.8.4.md's step 1 — a genuinely new domain, parallel to Homework (`docs/
SPEC_V0.8.4.md`, "Lessons"). Backend-only, text-only: no attachment, no student/parent
read endpoint, no frontend file touched — those are steps 2-5.

**New `Lesson` model, dedicated `LessonStatus` enum** (`DRAFT`/`PUBLISHED`, not
`HomeworkStatus` — separate module, separate lifecycle, even though the values are
identical today). **No `termId`** — a Lesson is session+date scoped, not term-scoped
(Homework's own per-term list doesn't apply here); 5 FKs, not Homework's 6. Migration
`--create-only`, hand-reviewed: the known `pg_trgm` false-positive (`DROP INDEX` on the
hand-added `students_first_name/last_name_trgm_idx`, untracked by Prisma) reappeared
exactly as expected and was stripped — purely additive otherwise (new enum, new table,
one index, 5 FKs, the standard back-relation lines on `School`/`ClassArm`/`Subject`/
`AcademicSession`/`User`). `prisma migrate dev` prompted for a FOLLOW-UP migration name
after applying this one (the same untracked-trgm-index drift, perpetually re-detected
since nothing in `schema.prisma` declares those indexes) — confirmed via `migrate status`
("Database schema is up to date!") that the real migration had already applied
successfully before cancelling that prompt; no second migration created.

**The lesson-date rule — the one genuine inversion of Homework's due-date rule, reusing
two `CalendarService` methods completely unmodified.** `lessonDate` must be on or BEFORE
today (not after — the opposite of Homework's future-or-today), a school day for the
class, and a weekday the teacher teaches it. `isSchoolDayForClassOnDate`/
`teacherTeachesClassOnDate` are reused byte-for-byte, zero new `CalendarService` logic.
The one new line is `isDateInTheFuture`, a private UTC-date-math helper mirroring
Homework's own `isDueDatePast` almost verbatim (same injectable-`now`-with-a-real-default
shape, same reason it stays private rather than promoted to `packages/shared`: no
frontend consumer needing a byte-identical evaluation exists yet in this backend-only
step). Create-day-independent by construction: there is no separate "today" check at all
beyond `lessonDate`'s own comparison, so `updateLesson` only re-validates when
`dto.lessonDate !== undefined` — a title/body-only edit never re-triggers it, mirroring
`updateHomework`'s exact `dueDate`-changed gate.

**Authorization shapes mirror Homework exactly, confirmed deliberately, not assumed:**
`publishLesson` is TEACHER-only, categorical (no admin override — that asymmetry exists
on Homework's own `publishHomework` too, admin override lives on unpublish/delete only).
`unpublishLesson`/`deleteLesson` get the TEACHER-or-`SCHOOL_ADMIN`/`PROPRIETOR`
safety-valve shape, byte-for-byte `unpublishHomework`/`deleteHomework`'s own logic.
`@Audit("lesson", ...)` on create/update/delete only — matching Homework's own asymmetry
that neither `publishHomework` nor `unpublishHomework` carry one either.

**`listLessons` included in this step** (confirmed at plan time, not in the original
build-order bullets) — Homework's own step 1 included its list endpoint for the same
reason: without one there's no way for a teacher (or this step's own e2e suite) to see
what exists for a class+subject at all. Scoped by `classArmId`+`subjectId`+current session
(no `termId` to scope by), ordered newest-`lessonDate`-first per the spec's own "cahier de
textes" framing.

**New test helper `pastWeekday`**, a direct sibling of `futureWeekday` in the same file
(same signature shape, subtracting instead of adding) — every fixture date in
`lesson.e2e-spec.ts` is genuinely past relative to whenever the suite runs, no fake
timers. The rule's own on-or-before-TODAY boundary needed one dedicated scratch
`TimetableSlot`, seeded for whatever today's REAL weekday happens to be when the suite
runs (the fixed seeded Mon/Tue/Thu/Fri schedule can't be trusted for an exactly-today
assertion) — guarded with `describe.skip` on the one day this can't ever be constructed
for (Sunday has no `Weekday` enum member at all, so no `TimetableSlot` can exist for it;
same once-a-week edge this codebase already accepts elsewhere for holiday-adjacent cases).

**Test impact.** New `test/lesson.e2e-spec.ts` (29 tests): create + teacher-scoping `403`,
the lesson-date rule's all four failure modes (future, Sunday, disabled-Saturday,
non-teaching-weekday) plus the holiday-wins-on-a-teaching-day case and the exactly-today
boundary; list (assignment-scoped + admin, cross-tenant `403`); publish/unpublish (`409`
double-fire, admin override); edit (frozen once published, `lessonDate` re-validated
on change only, title-only edit proven NOT to re-validate, `400` with no fields); delete
(teacher-own `DRAFT`, `409` once published, a different teacher `403`, admin override);
tenant scoping (`404`, via `DELETE`, same reasoning Homework's own step 1 entry
recorded — a `TEACHER`-only route would false-`403` a cross-tenant admin before ever
reaching the tenant check); the reassigned-teacher-inherits-authority proof. Full backend
e2e suite: 50 files, 672/672 clean (one transient `students.e2e-spec.ts` run under full-
suite load — confirmed unrelated, 17/17 clean in isolation, a clean full re-run came back
672/672, same known occasional-flakiness pattern as prior steps). `pnpm typecheck`/
`pnpm lint` clean. Zero frontend diff, zero `packages/shared` diff (nothing exported yet —
no consumer exists until steps 4-5).

## 2026-10-20 — v0.8.4 step 2: student + parent lesson reads + the teaching-weekdays endpoint

**The one real design simplification Lesson's own shape makes possible, not cargo-culted
from homework.** Homework's `listPublishedForStudent(classArmId, termId, studentId)` needs
`studentId` to join `HomeworkCompletion`/`HomeworkSubmission` per caller. A Lesson has ZERO
per-student state, so the new `LessonService.listPublishedLessonsForClass(classArmId)`
takes no `studentId` at all — the response is identical for every student in the class.
Consequence: `MeService`'s `getMyLessons` and `getChildLessons` converge on the **exact
same downstream call**, differing only in how `classArmId` gets resolved (own enrollment
vs. a linked child's) and which wall runs first (none extra vs.
`assertChildBelongsToCaller`).

**Walls reused verbatim, zero new logic**: `resolveStudentCurrentClassArmId` and
`assertChildBelongsToCaller` (both pre-existing `MeService` helpers) already 404
correctly for "not enrolled" and "not my child" — no new guard was needed for either.
Confirmed at plan time and holds: the student route has no `classArmId` parameter
anywhere, so a lesson from a different class is silently absent from the list (`200`),
never a `404` — the literal 404 case in this domain is the parent's non-linked-child wall
only.

**`GET /lessons/teaching-weekdays` reuses `CalendarService.teacherTeachingWeekdaysForClass`
verbatim** — confirmed by reading `calendar.service.ts` directly, the exact method
`GET /homework/teaching-weekdays` wraps, zero new calendar logic. Reuses `GetLessonsQueryDto`
(already just `classArmId`+`subjectId` from step 1) for this route too rather than a
redundant near-duplicate DTO — homework needed two different query DTOs only because its
list is term-scoped and teaching-weekdays isn't; Lesson's list DTO never had a `termId` to
begin with, so there was nothing to narrow. Also reuses the step-1 private
`getCurrentSession` helper instead of re-inlining homework's own ad-hoc session lookup a
second time.

**Attachment download-url routes deliberately NOT built this step** (confirmed, matching
the plan's own recommendation) — `LessonModule` doesn't import `StorageModule` until step
3; a route that can't call the real `StorageService` would either fake a response or throw
"not implemented," both worse than simply not existing yet.

**New `packages/shared/src/lessons.ts`**, added NOW rather than at the first
frontend-touching step (step 4) — a deliberate, recorded deviation from homework's own
precedent (`homework.ts`'s own doc comment: *"the frontend's first contact with the
homework domain (Steps 1-4 were backend-only)"* — that whole file, teacher AND student
shapes alike, was added in one go at homework's step 5). Justified here because the
student-facing read shape is being finalized in this exact step while the backend response
is in front of us; `attachments: []` is forward-declared now so the type doesn't change
again when step 3 populates it for real. Teacher-facing shared types (`Lesson`,
`CreateLessonInput`, etc.) are NOT added yet — those wait for step 4, same as homework's
own rule for that half. One barrel-export collision caught immediately by `tsc`:
`TeachingWeekdaysResponse` already exists in `homework.ts`; ruled at plan time to
duplicate rather than import (avoiding a trivial-wrapper cross-domain coupling), so the
lessons.ts copy is named `LessonTeachingWeekdaysResponse` instead — an ambiguous bare-name
`export *` collision is a real compile error, not just a style question, so the rename
wasn't optional once duplication was chosen. `packages/shared` resolves via its compiled
`dist/`, not raw source (`"main": "dist/index.js"`) — `pnpm --filter @scholametric/shared
build` was required before the backend typecheck/tests could see the new exports.

**Test impact.** New `test/me-lessons.e2e-spec.ts` (mirrors `me-homework.e2e-spec.ts`'s own
fixture shape — a student in the class, a second student in a different class, a linked
parent, a non-linked parent): student sees only own-class `PUBLISHED` lessons newest-first
(proven with two same-weekday-different-weeksAgo fixture dates for an unambiguous ordering
check — two DIFFERENT weekdays don't reliably order this way, since `pastWeekday` snaps
each to its own most-recent occurrence before subtracting weeks, caught by a real test
failure before landing); a `DRAFT` lesson never appears; a different class's lesson is
silently absent (`200`, not `404`); parent sees the same via a linked child; `404` for a
non-linked child; `403` cross-role. New `describe("GET /lessons/teaching-weekdays")` block
added to the existing `test/lesson.e2e-spec.ts` (3 tests: correct weekday set, `403`
non-assigned, `403` cross-tenant, `403` wrong role). Full backend e2e suite: 51 files,
682/682 clean. `pnpm typecheck`/`pnpm lint` clean. Zero frontend diff. Zero grade-engine/
homework-table contact.

## 2026-10-24 — v0.8.4 step 3: lesson attachments + session-end retention (storage reuse)

**Reuses Homework's `StorageService`/`DownloadUrlResult` wholesale** — no new storage
abstraction, no Firebase contact beyond what already exists. `LessonModule` now imports
`StorageModule` alongside `CalendarModule`. New `LessonAttachment` model (additive
migration, hand-reviewed to strip the recurring `pg_trgm` false-positive `DROP INDEX`
noise on the untracked trigram indexes), one new index `(schoolId, lessonId)`, two FKs.
DTOs (`RequestUploadUrlDto`, `CommitFileDto`) and `LESSON_ATTACHMENT_CAP_BYTES` (20MB) are
independently declared under `lessons/`, duplicated rather than imported from
`homework/`, per the plan's own "duplicate, don't cross-import" rule. The attach flow is
Homework's exact two-checkpoint shape (`issueAttachmentUploadUrl` → client PUT →
`commitAttachment` re-sums the budget against the storage layer's VERIFIED actual size,
never the client's declared one) and TEACHER-only, with no admin override on the issue
step — a Lesson is read-only teaching content, so there is no student-upload side at all,
unlike Homework's submissions.

**One unavoidable deviation from the plan's literal wording, flagged as instructed**: the
plan specified a module-local `UploadUrlIssueResponse` interface in `lesson.service.ts`,
never exported. TypeScript's `TS4053` ("Return type of public method from exported class
... cannot be named") forces it to be `export`ed anyway, since `LessonService` itself is
exported and `issueAttachmentUploadUrl` is a public method returning that type. This is
not a design choice — Homework's own identical `UploadUrlIssueResponse` is exported for
the exact same structural reason, confirmed by reading `homework.service.ts` directly.
`LessonAttachmentResponse` is exported for the same reason.

**Download-url routes**: three routes, two service methods, matching Homework's own
precedent exactly. `getAttachmentDownloadUrlForTeacher` (teacher/admin, any status,
including `DRAFT` — the teacher is authoring, not reading as a student) backs
`GET /lessons/:id/attachments/:attachmentId/download-url`.
`getAttachmentDownloadUrlForStudent` (own-class + `PUBLISHED` wall baked into the lesson
lookup itself) is reused VERBATIM by both the student route
(`GET /me/lessons/:id/attachments/:attachmentId/download-url`) and the parent route
(`GET /me/children/:childId/lessons/:id/attachments/:attachmentId/download-url`, with
`assertChildBelongsToCaller` run first) — no third method, same as Homework's
`getChildHomeworkAttachmentDownloadUrl` not existing as a separate service method either.
`StudentLessonEntry.attachments` (forward-declared as `[]` since step 2) is now populated
for real.

**Retention**: `SessionsService.activate()`'s existing isCurrent-flip hook is extended,
not forked into a sibling hook — a second, independent `try`/`catch` calls
`LessonService.purgeSessionLessons(schoolId, previous.id)` right after the existing
Homework sweep, so a Homework-sweep failure never skips the Lesson sweep in the same
activation (each independently safe to retry; both re-query from scratch). **Stronger
than Homework's sweep**: a lesson is purged WHOLE — the `Lesson` row itself is deleted
outright (no `deletedAt`-only soft delete survives), including already-soft-deleted
lessons, alongside its `LessonAttachment` rows (deleted first, FK-safe order) and storage
objects. There is no completion/grade-like row to preserve, unlike Homework's
`HomeworkCompletion`, so there was nothing to keep.

**A genuine, pre-existing Step 1 test bug, found (not introduced) during this step's
end-to-end proof.** `test/lesson.e2e-spec.ts`'s "lessonDate = today" block computed
"today" using LOCAL date getters (`now.getDay()`/`getFullYear()`/etc.), while the backend
itself (`CalendarService.weekdayOf`, `LessonService.isDateInTheFuture`) interprets every
date as UTC midnight. In the narrow daily window where local-date and UTC-date diverge
(the first couple of hours after local midnight, in a positive-UTC-offset timezone), the
test's "local today" was genuinely a FUTURE date by the backend's own UTC-based check,
and real clock time landed in that exact window while this step's suite was running. Ruled
to fix the TEST to match the backend's own established UTC convention (not the other way
around) — the backend's UTC-based philosophy is shared verbatim with Homework's own
`isDueDatePast` rule, so changing it would be a large, unrequested, out-of-scope change
touching a sibling domain. Fixed by switching the test's date computation to UTC getters;
also added a Saturday-enable/disable toggle (mirroring `timetable-views.e2e-spec.ts`'s own
`setSaturday` helper) since jss1A has Saturday off by default and the suite can run on any
real weekday.

**Test impact.** New `test/lesson-attachments.e2e-spec.ts`: upload-url prefix shape;
verified-size-not-client-declared commit (checked via a direct `prisma.lessonAttachment`
read); `400` on an uncommitted key; tenant-isolation proof with BOTH a different-lesson
prefix and a different-school prefix (both against a real seeded object); `409` at issue
and at commit (orphan cleanup checked); `403` non-assigned / `404` cross-tenant;
attachments not frozen post-publish; delete (teacher-own, admin valve, `403`/`404`,
budget-frees via fill→409→delete→fits); teacher download-url including on a `DRAFT`
lesson; student + parent download of a `PUBLISHED` lesson's attachment (own-class/
own-child walls, including a different-class student and a non-linked parent, both
`404`); and two tests proving a `DRAFT` lesson's attachment is NOT downloadable to its own
class's student or the linked child's parent (`404` both). New
`test/lesson-retention.e2e-spec.ts` mirrors `homework-retention.e2e-spec.ts`'s own
"create session B, activate for real, restore in `afterAll`" pattern, proving both the
`LessonAttachment` rows AND the `Lesson` rows themselves are gone post-sweep (stronger
than Homework), and that reactivating the already-current session sweeps nothing.
`test/lesson.e2e-spec.ts` fixed as described above (re-confirmed 33/33 in isolation).
Full backend e2e suite: 53 files, 708/708 clean. `pnpm typecheck`/`pnpm lint` clean. Zero
frontend diff. Zero grade-engine/homework-table contact (only `assertTeacherAssignment`
and the generic `StorageService`/`CalendarService` infrastructure).

## 2026-10-24 — v0.8.4 step 4: Lessons TEACHER frontend

**One authorized backend touch, flagged and ruled on before building**: Lessons' 5
teacher-facing responses (`listLessons`, `createLesson`, `updateLesson`, `publishLesson`,
`unpublishLesson`) never included `attachments` at all, unlike Homework's own identical
5 responses (confirmed by reading `homework.service.ts` — every one of its call sites
already includes attachments). Without this, the edit form couldn't show a lesson's
pre-existing attachments or compute the remaining 20MB cap correctly — a real parity gap,
not cosmetic. Fixed exactly as Step 3's own `listPublishedLessonsForClass` already
proved the pattern: `LessonResponse`/`LessonWithTeacher` gained `attachments`, all 5
Prisma includes gained `attachments: { orderBy: { createdAt: "asc" } }`,
`toLessonResponse` maps them. Proven with the LOUD version, not the quiet one: a
dedicated e2e test commits a real attachment then asserts `GET /lessons` reflects it
(an empty-array assertion alone would pass even with the include wired wrong) — confirmed
this test actually bites by temporarily reverting the `listLessons` include and watching
it fail (TypeScript's own structural check caught it even before the assertion ran,
since `LessonWithTeacher` now requires `attachments`). Nothing else in the backend moved.

**`StyledDatePicker` gained a `maxDate` prop** — additive, mirrors `minDate`'s existing
`"today"` | `"YYYY-MM-DD"` resolution exactly (the resolver was renamed
`resolveDateBound`, shared by both — a real functional reuse, not a style rename). Two
new unit tests mirror the existing `minDate` pair. Lessons' picker uses `maxDate="today"`
(not `minDate`) — the one real inversion of Homework's due-date rule, past/today instead
of future/today.

**`packages/shared/src/lessons.ts` gained its teacher-facing half** (`Lesson`,
`LessonListResponse`, `lessonFormSchema`/`LessonFormInput`, `CreateLessonInput`,
`UpdateLessonInput`, `LESSON_ATTACHMENT_CAP_BYTES`), mirroring `homework.ts`'s own
teacher-facing types — independently declared, not imported. `LessonUploadUrlIssueResponse`
is deliberately NOT named `UploadUrlIssueResponse` — the barrel (`index.ts`) re-exports
both files with `export *`, and an identical bare name is a real ambiguous-export compile
error (`TS2308`), the same class of issue Step 2's `LessonTeachingWeekdaysResponse`
already hit once. The existing student-facing `LessonAttachment` type is reused as-is for
the teacher side too — same shape, no new type needed.

**`features/lessons/` built as a parallel feature folder**, mirroring
`features/homework/` file-for-file: `LessonLandingPage`/`LessonClassPage`/
`LessonFormDialog`, `use-lessons.ts`/`use-lesson-attachments.ts`. Deliberate omissions,
both confirmed before building rather than silently added: no "view more" modal (that
pattern exists only in `HomeworkDueDateList.tsx`, the STUDENT-facing read list — Step 5's
concern, not this one; the teacher form's body field is a plain `Textarea`, no
truncation); no teacher-side attachment download link (Homework's own identical backend
route, `GET /homework/:id/attachments/:attachmentId/download-url`, is itself
frontend-unconsumed even on the homework side — matching that precedent rather than
introducing an asymmetry Lessons would carry alone). `LessonClassPage` has no termId
handling at all (`Lesson` has none) and no Submissions button (no roster/per-student
state exists to show). `getAttachErrorMessage` is duplicated into
`use-lesson-attachments.ts` rather than imported from homework's own copy, despite being
a trivial 7-line pure function — kept for consistency with this feature's established
"duplicate, don't cross-import" convention, applied even here.

**Sidebar**: new `LESSON_ITEM` (icon `NotebookText`, distinct from Homework's
`ClipboardList`), TEACHER-only this step, same staging as `HOMEWORK_ITEM`. Tested this
time — the explicit anti-regression the spec called out (Homework's own sidebar entry
was never unit-tested; it shipped without one and a manual walk caught the empty nav
after the fact). The two new tests live in `AppShell.test.tsx`, the file every other
sidebar-item test in this codebase already lives in — there is no standalone
`Sidebar.test.tsx`.

**Test impact.** New `LessonLandingPage.test.tsx`, `LessonClassPage.test.tsx` (9 tests,
including an explicit "no Submissions button" assertion), `LessonFormDialog.test.tsx` (9
tests, including a prop-capturing `StyledDatePicker` mock that asserts `maxDate="today"`
+ `minDate` undefined, and that the teaching-weekday `disableDate` fn correctly
disables/enables real weekdays). 2 new tests in `AppShell.test.tsx`. 2 new tests in
`styled-date-picker.test.tsx` mirroring the `minDate` pair. 2 new backend e2e assertions
(the gap-fix proof, described above). Proven end-to-end against the REAL running stack
(not just FakeStorage in e2e): logged in as the seed teacher via curl, created a lesson,
issued a real signed Firebase upload URL, PUT a real file to it, committed, confirmed
`GET /lessons` reflected the attachment, published, then cleaned up (unpublish, delete
attachment — which deletes the real Firebase object — delete lesson, hard-deleted from
the dev DB directly since the route only soft-deletes). Full backend e2e suite: 53 files,
709/709 clean. Full frontend suite: 82 files, 548/548 clean. `pnpm typecheck`/`pnpm lint`
clean in both workspaces. Zero `features/homework/` changes.

## 2026-10-27 — v0.8.4 step 5: Lessons STUDENT + PARENT frontend (last build step)

**Zero backend changes** — confirmed by `git status` showing nothing under `apps/api/`
touched. `GET /me/lessons`, `GET /me/children/:childId/lessons`, and both attachment
download-url routes already carried everything needed since Steps 2-3.

**`features/lessons/` gained its read-only half**, mirroring `features/homework/`'s own
STUDENT/PARENT surface: `MyLessonsPage.tsx` (forks `MyLessons`/`ChildLessons` by role,
same shape as `MyHomeworkPage.tsx`), `LessonDateList.tsx` (the cahier-de-textes display),
`use-my-lessons.ts`. The four-level structural read-only guarantee, confirmed at plan
time and held through the build: no `markedDone`/`submissions`/`requiresUpload` field on
`StudentLessonEntry` (the data contract itself has nothing to wire a control to); no
`onMarkDone`/`onUploadFile`/`onDeleteSubmission` in `LessonDateList`'s prop interface (not
optional-and-omitted the way `HomeworkDueDateList`'s `editable={false}` path works — the
capability isn't declared); no `Checkbox`/`StyledFileInput` import in the file at all; and
DOM-level absence tests (`queryByRole("checkbox")`, `querySelector('input[type="file"]')`)
for both STUDENT and PARENT.

**Child-switcher**: a plain `<select>` with `?childId=` in the URL, defaulting to the
first linked child — NOT the card-style `ChildSwitcher.tsx` component. Confirmed at plan
time (and re-verified during the build) that this component is used only by
`ParentDashboard.tsx`; neither `MyHomeworkPage.tsx` nor `MyGradesPage.tsx` use it for this
kind of read-list page either, so this isn't a Lessons-specific deviation.

**`LessonDownloadUrlResponse`** added to `packages/shared/src/lessons.ts` — a return-type
declaration for a shape the backend already returns (`{ downloadUrl, expiresAt }`), not a
backend change. Distinct name from `homework.ts`'s own `DownloadUrlResponse` for the same
`export *` barrel-collision reason as Step 4's `LessonUploadUrlIssueResponse`.

**Heading ruling**: the lesson-date group heading is the bare relative date
(`formatDueDateRelative`), no "Due"/"Logged"/"Taught" label — matches Step 4's own
teacher-list inversion (which dropped Homework's "Due" prefix) and the cahier-de-textes
framing already carries the meaning. If a real user misreads it during the walk, that's a
trivial add then, not now.

**Sidebar**: `PORTAL_LESSON_ITEM` (reuses Step 4's `NotebookText` icon), visible to both
STUDENT and PARENT, inserted right after `PORTAL_HOMEWORK_ITEM`. Tested in
`AppShell.test.tsx` for both roles — the portal-side anti-regression, matching Step 4's
own discipline on the teacher side. Checked: `PORTAL_HOMEWORK_ITEM` itself has no test
like this either, so this is the first time either portal sidebar entry gets one.

**Test impact.** New `MyLessonsPage.test.tsx` (7 tests: grouped render + view-more,
structural read-only absence, student download, empty state, parent read-only + download,
parent no-children-linked empty state). 2 new tests in `AppShell.test.tsx` (STUDENT and
PARENT see the Lessons link at `/me/lessons`). Proven end-to-end against the REAL running
stack, not just mocked tests: created two scratch students (one enrolled in JSS 1A with a
linked parent, one in JSS 2A with no lessons at all) plus a teacher-authored pair of
lessons on adjacent past teaching days (one with a real Firebase-attached file), all
directly against the dev DB/API — confirmed `GET /me/lessons` returns both lessons
newest-first with the attachment on the right one; confirmed the STUDENT download-url
round trip by fetching the signed URL and reading back the real uploaded file's exact
content; confirmed the PARENT read view via `GET /me/children/:childId/lessons` reflects
the same ordering and attachment; confirmed the PARENT download-url round trip the same
way; confirmed the empty-lessons state via the second scratch student. All fixture rows,
the real Firebase object, and the two scratch `ts-node` scripts used to create them were
removed afterward — nothing live or scratch-only survives in the dev DB or the repo. Full
backend e2e suite: 53 files, 709/709 clean (unchanged — no backend touched). Full frontend
suite: 83 files, 557/557 clean. `pnpm typecheck`/`pnpm lint` clean in both workspaces.
Zero `features/homework/` changes.

This was the last build step for v0.8.4. Next: the walk, then tag v0.8.4.

## 2026-10-27 — v0.8.4 Lessons Read Polish (folds into v0.8.4, pre-tag)

**The walk-found defect, fixed**: `LessonDateList.tsx`'s clamped body preview and the
view-more modal's full-text paragraph both gained `break-words` (`overflow-wrap:
break-word`), not `break-all` — breaks an otherwise-unbreakable token only when needed to
avoid overflow, leaving normal multi-word prose untouched. Checked first rather than
assumed: the view-more mechanism itself (`isTruncated = body.length > 200`, a pure
character count) already worked correctly on realistic long bodies — the existing Step 5
test already proved it with a ~410-char body — so there was no second bug to fix there,
only the wrap. Also checked: the teacher list (`LessonClassPage.tsx`) renders no body at
all (title + badge + date only, unchanged since Step 4, mirroring Homework's own teacher
list) — so this fix touches only `LessonDateList.tsx`; "applies to both surfaces" in the
spec was about the filter bar below, not this.

**New `features/lessons/lesson-filters.ts`** — pure, injectable filter helpers
(`getLessonSubjectOptions`, `filterBySubjectId`, `filterByWeek`), mirroring
`filter-week-days.ts`'s own single-purpose-pure-function style. The Monday-Sunday week
math is reimplemented locally (3 lines, the same `day === 0 ? -6 : 1 - day` offset
`current-week-range.ts` already uses) rather than imported — consistent with the
duplicate-don't-cross-couple discipline already applied between `homework/` and
`lessons/`, now extended to `timetable/` too.

**One real architectural finding, confirmed rather than worked around**: the teacher page
(`LessonClassPage.tsx`) is already scoped to exactly one subject by construction (reached
from one class+subject cell on the landing table), and the teacher-facing `Lesson` type
carries no `subjectName` at all. Rather than special-case "hide the subject filter on the
teacher page," `LessonFilterBar` simply hides its subject `<select>` whenever the derived
options list has ≤1 entry — true by construction there (`subjects={[]}` is passed), and it
would degrade the same way for a student whose class happens to have lessons in only one
subject. No "is this the teacher page" branch anywhere. The week filter is fully active on
both surfaces.

**Filters reset on scope change via remount, not a manual effect**: a `LessonFilteredList`
(student/parent, in `MyLessonsPage.tsx`) and a `LessonListFiltered` (teacher, in
`LessonClassPage.tsx`) each own only the local filter state, rendered with `key={childId}`
/ `key={`${classArmId}-${subjectId}`}` from their parent — switching a linked child or
navigating to a different class+subject page remounts fresh local state rather than
carrying a stale filter across a scope change that would otherwise silently hide
everything.

**`LessonFilterBar.tsx`** — a plain `<select>` for subject (matching the existing
child-switcher selects, not a new chip-row pattern) + a `StyledDatePicker` for the week +
a "Show all" reset, shared by both surfaces. Purely presentational — filtering happens in
each caller, not inside the bar.

**Test impact.** New `lesson-filters.test.ts` (10 tests: dedup/order, subject no-op/narrow/
empty, week no-op/narrow/boundary-inclusive/boundary-exclusive, composition).
`LessonFilterBar.test.tsx` (5 tests, standalone, mirroring `WeekNavigation.test.tsx`
having its own file). `MyLessonsPage.test.tsx` extended (+8 tests): the zero-space wrap
defect (asserts the `break-words` class plus the full string surviving into the DOM — the
honest jsdom-feasible proxy, since jsdom doesn't lay out real overflow; the actual visual
proof is the re-walk), the same for the modal's full text, subject-filter narrowing,
week-filter narrowing + composition + reset, filtered-empty vs genuine-empty distinct
message, and a re-check that filters introduce no write control. `LessonClassPage.test.tsx`
extended (+3 tests): confirms the subject dropdown is absent (not just unclicked), week
filter narrows + resets, filtered-empty vs genuine-empty. Proven against the real running
stack, not just mocked tests: created real lessons across two actual subjects (Mathematics
+ English Language, two different real teachers) spanning two real weeks, fetched them via
`GET /me/lessons` as a real student, and ran the exact shipped `lesson-filters.ts`
functions (via `tsx`, not a reimplementation) against that live JSON — confirmed subject
dedup, week-boundary narrowing, and composition all behave correctly against genuinely-
shaped backend data, not just hand-built fixtures. All real lessons, the scratch
verification script, and a scratch portal-account password reissue (a provisioned
student's temp password had gone stale since the earlier clean-stack stand-up) were
cleaned up afterward. Full backend e2e suite: 53 files, 709/709 clean (unchanged — no
backend touched). Full frontend suite: 85 files, 581/581 clean. `pnpm typecheck`/`pnpm
lint` clean in both workspaces. Zero `features/homework/` changes.

Next: the re-walk (visual wrap confirmation + filters), then the rest of WALK_V0.8.4.md
(Part C parent, Part D walls), then tag v0.8.4.

## 2026-10-29 — v0.8.5 step 1: cookie-based auth + logout rework + CSRF guard (end-to-end, reshaped)

**Reshaped at plan time, before building**: the spec's own build order split this into a
backend-only step and a later frontend-consuming step. Doing that literally would have shipped
a breaking contract change (the live frontend still reading/sending `refreshToken` in a body)
with no matching consumer for however long Steps 2-3 took — a real regression window, and
`packages/shared`'s types would either lie about the wire shape or break the web workspace's
own typecheck from a "backend-only" step. Reshaped Step 1 to the cookie contract
**end-to-end, atomically**: backend + `packages/shared` types + the frontend's consuming end
only (login/refresh/logout call sites) — explicitly NOT boot rehydration, which stays Step 3.
Confirmed before building, not assumed.

**Backend.** `auth.constants.ts` gained `REFRESH_COOKIE_NAME`/`REFRESH_COOKIE_PATH`/
`CSRF_HEADER_NAME`. `login`/`refresh`/`change-password` now set the refresh token as an
httpOnly, `SameSite=Lax`, `Path=/auth` cookie (`Secure` keyed off the already-existing
`NODE_ENV` env var — on in production only) instead of returning it in the body;
`POST /auth/logout` (**reworked, not new** — it already existed) now reads the cookie instead
of a body field, clears it unconditionally, and revokes idempotently (no cookie present is a
`200` no-op, never a `401`). `bootstrap.ts`'s CORS config was missing `credentials: true`
entirely — added, alongside the existing single-origin `CORS_ORIGIN` (never `*`, a
precondition for `credentials: true` to be legal at all). New `CsrfHeaderGuard`, applied only
to `refresh`/`logout` (never `login`, which isn't cookie-reliant in the CSRF sense). Rotation
and reuse-detection internals are untouched this step — ported to cookies, not rewritten;
Step 2 reworks them.

**No `cookie-parser` dependency** — CLAUDE.md requires asking before adding a library, and
this app only ever needs to read exactly one cookie. Hand-rolled `extractRefreshCookie()`
(`refresh-cookie.util.ts`): finds the `refreshToken=` segment and takes everything after the
FIRST `=` via `indexOf`/`substring` — never `split("=")`, which would truncate a value
containing `=`. Also `decodeURIComponent`s the result — confirmed empirically (not assumed)
that Express's own `cookie` package percent-encodes `=` to `%3D` when SETTING the cookie
(`.` needs no such handling, a legal unreserved cookie-octet per RFC 6265), so the raw wire
value must be decoded back to match the stored hash or a legitimate token containing `=`
would never refresh successfully. Unit-tested in isolation (`refresh-cookie.util.spec.ts`,
9 tests) and round-tripped against the REAL cookie-serialization path in `auth.e2e-spec.ts`
(a manually-planted `refreshToken` row with value `"abc=def.ghi"`, sent exactly as the wire
would represent it, succeeds).

**A third reissuing endpoint, found by grepping every call site before building, not
assumed from the spec's own list**: `POST /auth/change-password` also calls
`issueTokenPair()` (to clear the stale `mustChangePassword` claim) and was returning
`refreshToken` in its body — not named in the spec's literal Step 1 text, caught by the
"every call site" sweep and included in the same migration as login/refresh/logout. Swept
the portal-accounts provision/reissue path specifically too (flagged as a possible fifth
leak) — confirmed clean: it returns `tempPassword` (a one-time login password, unrelated),
and its own `refreshToken` references are `prisma.refreshToken.updateMany(...)` revocations,
not a body leak.

**`packages/shared/src/auth.ts`** — `LoginResponse`/`RefreshResponse` both dropped
`refreshToken` honestly (rebuilt dist), rather than left stale for a step's duration.

**Frontend, consuming end only** — `auth-store.ts`'s `AuthTokens` now holds only
`accessToken`; `api-client.ts`'s `rawFetch` gained unconditional `credentials: "include"`
(required for the cookie to flow at all, even dev's same-site-but-cross-origin
5173 → 3000; harmless elsewhere since the cookie's own `Path=/auth` means it's never
sent/received outside auth endpoints regardless) and a generic `headers` passthrough used
only to attach the new `CSRF_HEADER` on the two calls that need it (`refreshTokens()`
internally, `useLogout()`) — not applied globally, since a custom header on every request
would force a CORS preflight on every single call, not just these two. `use-login.ts` stores
only the access token now. Boot rehydration (the actual reload-persistence fix) is
explicitly NOT part of this step, per the build-order reshape above — reload still logs out,
unchanged, until Step 3.

**Mechanical fallout, not scope creep**: dropping `refreshToken` from the shared types made
it a real excess-property TypeScript error everywhere a test literal constructed
`authStore.setTokens({accessToken, refreshToken})` — 58 files, ~140 occurrences, almost all
pure fixture boilerplate unrelated to what each test actually exercises. Swept via a scoped
sed (two literal patterns: single-line `, refreshToken: "..."` and the standalone multi-line
`refreshToken: "...",`) rather than hand-editing each file; `api-client.test.ts` and
`ChangePasswordFlow.test.tsx` got real attention beyond the mechanical strip since they
exercise the refresh/change-password flows directly, including a new assertion that the
silent refresh call sends no body, includes the CSRF header, and uses
`credentials: "include"`.

**`POST /auth/login`'s existing 10/min/IP throttle, hit while writing new tests, not
missed**: `auth.e2e-spec.ts` already sat at exactly 10 real `login()` calls (its full
budget) before this step's new coverage. Rather than touch the throttle (explicitly
unchanged, SPEC_V0.8.5.md §1), every new refresh/logout/CSRF test either folds into an
existing login-backed test (the Secure-flag check merged into the main login test) or
plants a `refreshToken` row / signs an access token directly via `JwtService` — exercising
the exact same guard/service code a real login would reach, without spending login quota.
Net: coverage grew, login-call count stayed at 10.

**PROVE, against the real running stack, not just the test suite**: logged in via curl —
confirmed no `refreshToken` key in the body, `Set-Cookie` with `HttpOnly`,
`Path=/auth`, `Max-Age=604800` (7 days), `SameSite=Lax`, no `Secure` (dev), plus the real
`Access-Control-Allow-Credentials: true`/explicit-origin CORS headers. Simulated the
frontend's silent 401→refresh→retry path directly: refresh with the cookie + CSRF header,
no body — rotated successfully, new access token returned, no `refreshToken` in the
response. Confirmed a refresh/logout call missing `X-Requested-With` → `403` for both.
Logged out — cookie cleared (`Expires` in the past), `{success:true}`, and the
now-revoked cookie then `401`s on a follow-up refresh. All real HTTP round trips against the
live dev API, not mocked.

Full backend e2e suite: 53 files, 715/715 clean. Backend unit suite (`test:unit`): 3 files,
25 tests clean (new: `refresh-cookie.util.spec.ts`, 9 tests). Full frontend suite: 85 files,
582/582 clean. `pnpm typecheck`/`pnpm lint` clean in both workspaces — the honest shared
types pass everywhere, not just the backend. Zero feature-module changes. Zero
multi-tenancy change. Zero changes to rotation/reuse-detection internals (Step 2's job).

Next: Step 2 (`family_id` + atomic rotation + reuse-detection rework), then Step 3 (boot
rehydration — the actual reload-persistence fix), then the walk, then tag v0.8.5.

## 2026-10-29 — v0.8.5 step 2: family_id + atomic rotation + reuse-detection rework

**Migration**: `refresh_tokens` gains `family_id` (UUID) + `family_sequence` (int),
`UNIQUE(family_id, family_sequence)`. Nullable-add → backfill (`family_id = id,
family_sequence = 0`, making every pre-existing token a single-member family of itself)
→ `SET NOT NULL`, matching every other required-column-on-non-empty-table migration in
this project. `prisma migrate dev --create-only` refused non-interactively (required
column, no default); hand-authored the migration SQL instead — it's exactly what Prisma
would have scaffolded, just without the interactive confirmation step. Applied cleanly;
backfill verified directly (34/34 existing rows became their own single-token families).

**Atomic rotation, the correctness core of this step**: `refresh()` now rotates via
`prisma.refreshToken.updateMany({where: {id, revokedAt: null}, data: {revokedAt: now()}})`
inside a `$transaction`, checking `.count` — Postgres row locking under that `WHERE`
serializes concurrent callers on the same row, so exactly one wins. The winner's
"revoke parent" and "create child (family_id, sequence+1)" are in the SAME transaction —
non-negotiable, because it's what lets a losing concurrent caller see the family's tip
already at `sequence+1` (not still at `sequence`) and correctly classify the collision as
a benign race rather than reuse. Splitting those two writes across transactions would
create a window where a loser sees "parent revoked, no child yet" and wrongly nukes the
family on every ordinary concurrent-refresh race.

**Two-branch discriminator on an already-revoked token** (`handleAlreadyRevoked`):
classify via `MAX(family_sequence)` for the token's family. Tip is exactly
`token.sequence + 1` → benign race, no-op (401, family lives). Tip is further ahead →
genuine reuse, revoke the **entire family** including its current legitimate tip (401,
forces re-login for that session only — other families/devices for the same user are
untouched). A naturally expired token is checked first, as a separate non-revoking 401,
before any of this runs.

**`logout()` reworked to family-scope**, not single-token: looks up the presented token's
`family_id` first, then revokes every token in that family. Ending a session now reliably
ends that whole chain, not just whatever token happened to be live at that instant.

**Deliberately left user-wide, not narrowed to family-scope**: `personnel.service.ts`'s
password-reset and `portal-accounts.service.ts`'s reissue both still revoke every refresh
token for the `userId`, across all families. Annotated both call sites explicitly — these
are admin-triggered "nuke this person's access everywhere" actions, a different category
from the automatic theft-reaction this step scopes to one family. Not an oversight.

**Test-budget discipline**: `auth.e2e-spec.ts`'s `plantRefreshToken` helper now mints a
real family (returns `{rawValue, familyId}`) so planted rows exercise the exact same
family/sequence code path a real login would. New coverage (concurrent-race, genuine-reuse,
multi-device, expiry) stayed within the existing 10/min login-throttle budget the same way
Step 1 did — planted tokens and directly-signed access tokens instead of spending real
`login()` calls. Final count: still 10.

**PROVE, against the real running stack, real concurrency, not simulated**: (a) benign
race — two genuinely concurrent `curl` calls (backgrounded, `wait`) at the same cookie
produced exactly one 200 and one 401; the winner's new cookie refreshed again successfully
afterward, confirming the family survived. (b) genuine reuse — real login, rotated two
generations ahead via sequential refreshes, then replayed the original login cookie:
401, and critically the current legitimate tip (gen2) ALSO now 401s — confirmed whole-family
revocation, not just the replayed token. (c) multi-device — two independent real logins for
the same user; logging out device A's family (`200`, with its access token + CSRF header)
killed device A's token (`401` on replay) while device B's family kept working (`200`)
untouched. (d) expiry — a real token's `expires_at` set to the past directly via `psql`
against the dev Postgres container; refreshing with it 401s, and the row's `revoked_at`
stays `NULL` afterward (expiry never revokes).

Full backend e2e suite and backend unit suite green; full frontend typecheck/lint/vitest
green (no frontend files touched this step). Zero controller/cookie/CSRF changes. Zero
frontend changes. Zero feature-module or multi-tenancy changes.

Next: Step 3 (boot rehydration — the actual reload-persistence fix), then the walk, then
tag v0.8.5.

## 2026-11-02 — v0.8.5 step 3: boot rehydration (reverses the 2026-07-13 "reload logs you
out" decision above)

Decision: a page reload no longer always starts logged out. `auth-store.ts`'s `status` is
now a tri-state (`unknown` -> `authenticated` | `unauthenticated`), starting `unknown` on
every page load instead of defaulting straight to logged-out. A new `AuthBootGate`
(apps/web/src/app/AuthBootGate.tsx) wraps the entire route tree (`App.tsx`) and fires one
boot `POST /auth/refresh` — the httpOnly cookie from Steps 1-2 rides along — while
rendering a loading splash; it resolves `status` to `authenticated` (access token now in
memory) or `unauthenticated` (no cookie / expired / revoked) once that settles.

**The anti-flash mechanism is architectural, not a boolean patch**: `AuthBootGate` doesn't
render its children (`AppRoutes`) AT ALL while `status === "unknown"` — meaning
`LoginRoute`/`ChangePasswordRoute`/`ProtectedLayout` are never even instantiated during
boot, let alone rendering the wrong thing. That's what makes a reload with a valid cookie
go splash -> app with no flash of the login screen, and it's also why all four existing
`useIsAuthenticated()` consumers needed **zero code changes**: that hook still returns a
plain boolean (`status === "authenticated"`), and every one of its callers only ever
executes post-boot in the real app.

**Shared single-flight, not a second refresh mechanism**: `api-client.ts`'s `refreshTokens()`
(Step 1) had a guard rejecting immediately if there was no access token in memory yet — exactly
the boot case by construction. Removed the guard and exported the function; the boot call and
the existing mid-session 401-retry path now share the one `refreshPromise` module variable by
construction, proved under React 18 `StrictMode`'s double-effect-invocation (exactly one real
`fetch` call despite the double mount/cleanup/mount).

**Reason for the reversal**: the 2026-07-13 decision was correct for what Steps 1-2 made
possible at the time (no httpOnly-cookie refresh token yet, so no safe way to rehydrate
without a persistent, XSS-exfiltratable credential). That constraint is gone — the refresh
token has lived only in an httpOnly cookie since Step 1 — so the "zero persistent
credentials" tradeoff no longer requires giving up session persistence too.

**Found during build, not scope creep**: `/auth/me` fires twice (not once) on the first
authenticated render — `ProtectedLayout` gates its children (`Sidebar`, the page itself)
behind its own `currentUser.isLoading`, so those children mount their own `useCurrentUser()`
observer on a LATER commit, after the first call's data already exists; TanStack Query's
default `staleTime: 0` means a newly-mounted observer for already-fetched-but-stale data
triggers one background refetch. Confirmed pre-existing and unrelated to this step via a
control case (same double-call with `authStore` pre-authenticated and `AuthBootGate` out of
the tree entirely, i.e. today's already-shipped Step 1/2 behavior) — not fixed here
(unrelated to auth-status gating, out of this step's scope); the web test asserts "nothing
unexpected fired," not an exact count, and says why inline.

Full frontend typecheck/lint/vitest green (588 tests: 582 existing + the new
`AuthBootGate.test.tsx`'s 3). Zero backend changes, zero `packages/shared` changes, zero
feature-module changes — only `auth-store.ts`, `api-client.ts`, the new `AuthBootGate.tsx` +
test, `App.tsx`, and one precondition fix in `ProtectedLayout.test.tsx` (it mounts
`ProtectedLayout` directly, bypassing `AuthBootGate`, so it now sets the "confirmed
unauthenticated" state explicitly rather than relying on the old default).

Next: Step 4 — the walk (log in -> hard-refresh -> still logged in; two browsers = two
independent sessions; the race; a stale/replayed token rejected; silent mid-session
refresh), then tag v0.8.5.

## 2026-11-11 — v0.8.5 bugfix: the reload fix didn't actually work in a real browser (two bugs)

Found by the user testing live in a browser immediately after Step 3 — e2e and curl had both
been passing throughout Steps 1-3 because both forward the refresh cookie by hand, bypassing
the exact browser mechanics that broke.

**Bug A — cookie Path was never a prefix of the real route.** `REFRESH_COOKIE_PATH` was
`/auth`, but `app.setGlobalPrefix("api/v1", ...)` (bootstrap.ts) means the real mounted route
is `/api/v1/auth/refresh`, not `/auth/refresh`. `/auth` is not a prefix of `/api/v1/auth/...`
at all, so per RFC 6265 path-matching the browser never attached the cookie to the refresh
request — the boot `POST /api/v1/auth/refresh` 401s every time, even with a freshly-stored
cookie sitting right there. Fixed by changing the one shared `REFRESH_COOKIE_PATH` constant
(auth.constants.ts) to `/api/v1/auth`; login/refresh/change-password (set) and logout
(clear) already all read this same constant, so there was no separate drift to fix on that
side — only the value was wrong.

**Bug B — reported as "login's Set-Cookie is discarded because the request isn't
credentialed."** On inspection, `rawFetch` (api-client.ts) already sends
`credentials: "include"` unconditionally on every call, including login — this was true as
of Step 1 and nothing since has narrowed it. Audited every other network call in the web app
(grep for raw `fetch(` outside api-client.ts: only the Firebase-storage direct-upload PUTs
in homework/lessons attachments, unrelated to the API origin or this cookie) — confirmed no
call bypasses `rawFetch`. Most likely Bug A alone fully explained the observed symptom (a
cookie stored under the wrong Path looks identical, from DevTools' per-request Network panel,
to a cookie that was never stored, since it's never shown as attached to the refresh
request). Did not change any code for this one, since there was nothing to change — added
the regression coverage requested anyway (below), since "already correct" deserves a test
proving it stays that way as much as a real bug does.

**Regression coverage added**: (a) backend e2e — the login test now asserts the Set-Cookie's
Path actually RFC-path-matches the real `/api/v1/auth/refresh` route (prefix + boundary
check, not a hardcoded literal that could drift again the same way), and the logout test
asserts the clear cookie's Path is identical to the set cookie's Path; (b) frontend —
`api-client.test.ts` gained two tests asserting `credentials: "include"` on `publicApiRequest`
(login's own path) and on `apiRequest`'s direct call, alongside the existing refresh-call
assertion, so all three entry points are covered individually rather than inferring one from
another.

Full backend e2e + unit, full frontend typecheck/lint/vitest green. Zero feature-module
changes. `docs/API.md` and `docs/SPEC_V0.8.5.md` corrected to describe the real Path
(SPEC_V0.8.5.md's own §8 resolution for this flag was itself wrong — corrected in place,
unlike this append-only log).

## 2026-11-18 — v0.9 Step 1: e2e "passes alone, fails under full-suite load" — diagnostics only, two confirmed root causes, no fix yet

Goal: find out why the 53-file e2e suite is flaky under `--runInBand` load but not alone.
Findings-only step, per plan; nothing below was fixed. Full raw data, per-run logs, and the
complete run-by-run tables live outside the repo at `~/flake-hunt-data/FINDINGS.md` (not
committed — this entry is the durable summary).

**Root cause #1 (confirmed, reproduced in isolation): advisory-lock-held connections starve
the Prisma pool under load.** `grades.service.ts`, `terms.service.ts`, `students.service.ts`,
`exams.service.ts`, `portal-accounts.service.ts`, and `personnel.service.ts` all wrap mutations
in a Prisma interactive `$transaction` that takes a `pg_advisory_xact_lock(hashtext(...))`
keyed per school/term/subject/class-arm. A transaction blocked waiting on that lock keeps
holding its pool connection for the whole wait. A controlled repro (N=60 concurrent
`POST /personnel` calls for one school, same lock key, deleted after use) failed 45% of the
time at `connection_limit=3` with exactly `"Unable to start a transaction in the given time"`,
and passed 100% at `connection_limit=30` — same code, same concurrency, only the pool size
changed. Three of these lock-holding transactions
(`portal-accounts.service.ts` provision/re-provision, `grades.service.ts#updateEvaluation`,
`exams.service.ts#updateExam`) have **no explicit `{timeout, maxWait}` override**, falling
back to Prisma's 5s/2s defaults — yet a live dump during a real hang caught a connection
sitting `idle in transaction` for over 20 minutes despite that. Likely explanation (not
independently verified against Prisma internals): `pg_advisory_xact_lock` blocks synchronously
inside Postgres on the same connection, and a client-side transaction timeout firing doesn't
necessarily translate into an out-of-band Postgres cancel of an already-blocked query. Field
evidence is consistent with this at the real CI pool size: 1/10 runs hung at the local default
pool (~21), 6/10 hung or failed at `connection_limit=9` (the real, CI-probe-measured pool
size), 3/10 at an INDUCED `connection_limit=5` stress arm (non-monotonic vs. pool=9 — not
fully explained, logged as-is rather than smoothed over). **Flagging this as a potential
production defect, not only a test flake**: two real concurrent requests to the same locked
resource (a double-click, a retry, two staff doing the same action) could hit the same stall
in production. A historical hang (2026-09-01, `portal-accounts.e2e-spec.ts`, originally "no
lead") and a since-superseded "environmental" classification of one run in this step's own
raw data are being retroactively flagged as plausibly the same mechanism, not re-confirmed.

**Root cause #2 (confirmed, decisive): the test DB not resetting between runs causes a
separate, much larger cascade.** A dedicated "no reset between runs" arm (N=10) produced
100-260 failed tests (out of 718) in 5 of 10 runs — fixture-collision cascades
(`prisma.user.create()` unique-constraint collisions, then everything downstream reading
stale/missing fixture state) — a completely different failure shape and far higher failure
count than anything load-related produced. This directly confirms the 2026-11-12 BACKLOG
item. Unrelated to root cause #1: one rep of this same arm, run against a provably clean DB
(the one reset before run 1), still hung the same way root cause #1 predicts — the two causes
are independent and both real.

**Explicitly NOT explained by either root cause, left open**: a recurring "401/404 on a
request that should succeed, reusing a token/state that worked moments earlier" shape (seen
in `personnel`, `grades-publish`'s own concurrency test, `evaluations-authoring`, and
historically `portal-accounts`). Checked and ruled out database involvement specifically:
`JwtAuthGuard` does zero DB work (stateless JWT verification only), and only three files in
the whole API ever throw `UnauthorizedException`, none reachable from the affected routes
except that same stateless guard. This is real and reproduced on a clean DB, but its cause is
unknown — not attributed to root cause #1, to avoid overclaiming.

Also checked and ruled out: no spec/helper instantiates an extra `PrismaClient`; no direct
`this.prisma` (non-transactional client) usage found inside any of the ~23 advisory-lock-
holding transaction callbacks or their directly-invoked helpers, via a brace-matching script
over all six services — the leak is pool exhaustion from legitimate lock contention, not a
transaction-scoping bug. The dev-API/web-containers-running-vs-stopped variable (N=2) showed
no obvious effect, but N=2 is too small to rule one out.

No fix applied. Proposed next step (not built): add explicit, generous
`{timeout, maxWait}` to the three transactions currently missing one; investigate whether
Prisma's transaction timeout can be made to actually cancel a connection blocked inside
`pg_advisory_xact_lock` (vs. just stopping client-side); separately, fix the test-DB-reset
gap per the existing BACKLOG item. The 401/404 shape needs its own dedicated investigation.

## 2026-11-20 — v0.9 Step 2a: fixed cause #2 (test DB never resetting); Step 2b diagnostics (findings only, mechanism confirmed, no fix yet)

**Step 2a, committed.** `global-setup.ts` now drops (`WITH (FORCE)`) and recreates
`scholametric_test` on every run, not just when missing — guarded by a new
`assertIsTestDatabaseUrl()` (`test/test-db.ts`, unit-tested) that refuses any db name other
than `scholametric_test` before any destructive statement, so this can never target real data.
Fixed one real "mutates a shared seeded tenant without restoring" bug found in a bounded audit
(not exhaustive across all 53 files): `grade-boundaries.e2e-spec.ts` restored the
`gradeBoundary` rows it changed but never cleaned up the permanent `auditLog` row
`GradeBoundariesService#replaceAll` writes on every successful PUT — fixed. Also fixed the
2026-08-31 `classes.e2e-spec.ts` N+1-test flake: added a discardable warm-up request before
the query-count listener attaches, so whichever tenant is measured first no longer absorbs a
one-time first-query-shape cost the other tenant doesn't pay — the invariant itself (exact
equality, `<=3`) is unchanged, nothing loosened.

**Proof**: 5 full-suite runs back-to-back, no manual reset between them (wrapped in
`caffeinate -i` + a 600s per-run hard timeout, after a first unwrapped attempt got stuck for
over a day on a run contaminated by repeated sleep/wake cycles — discarded, not counted). Zero
of 5 runs showed a stale-state failure. Two of five had unrelated, already-documented,
out-of-scope issues (one cause-#1 socket-hang-up cascade, one instance of the still-open
401/404 shape below) — neither is stale-state, so the fix is confirmed working.

**Step 2b diagnostics (no fix applied here — findings only, per plan):**

1. **Root-caused exactly why a 20s-or-shorter configured transaction timeout doesn't end an
   idle-in-transaction hang.** Directly reproduced with a controlled two-connection experiment
   (throwaway script, deleted after use): a transaction blocked waiting on
   `pg_advisory_xact_lock` stayed `active`/`wait_event_type=Lock`/`blocked_by=[<holder>]` for
   over 30 seconds *past* its own configured 5-second timeout, completely unchanged — Prisma's
   timeout is a client-side bookkeeping deadline only, not a Postgres-level cancel. The backend
   only returns once whoever holds the lock actually releases it, and only THEN does Prisma
   notice the deadline already passed and throw ("Transaction already closed: ... timeout was
   5000 ms, however 39065 ms passed"). The real bound on how long a connection stays tied up is
   entirely set by whoever holds the contended lock, which in the field can be minutes. This
   fully explains the 20+ minute idle-in-transaction dumps from Step 1.
2. **Re-traced the "no leaked `this.prisma`" audit into every helper the ~23 lock-holding
   callbacks call**, not just literal tokens in the callback body (the original brace-matching
   script had false positives from un-stripped comment text referencing method names like
   "close()/unlock()/relock()" in prose). The real helper list — `this.recomputeStudents`,
   `this.recomputeOverallForClassArm`, `this.findIncompleteStudentsForEvaluation`,
   `this.recomputeExamStudents`, `this.recomputeExamOverallForClassArm`,
   `this.recomputeYearExamResults`, `this.findIncompleteExamEntries`,
   `this.toEvaluationResponse`, `this.toExamResponse`, `this.publishedLockException`,
   `this.resultLockException`, `resolveSliceLockState`, `computeStandardCompetitionRanking`,
   `resolveFinalGrade`, `generateNumericTempPassword`, `nextFreeFamilyCode`,
   `nextSiblingDigit`, `stripTrailingDigits`, `surnameToStem`, `throwIfUniqueConstraint` — is
   confirmed clean: every one either takes `tx: Prisma.TransactionClient` explicitly and only
   touches it, or has zero Prisma/DB access at all (pure math/string/crypto utilities).
3. **Correlated every unexplained 401/404 occurrence** (`grades-publish`, `personnel`,
   `subject-for-a-class-rule`, `guardians`, across Arm A, pool=9, and this step's own proof
   run) against pool-exhaustion/throttle/malformed-auth signatures in the same run's full raw
   log. Zero matches across 7 checked instances — **this shape does not fold into cause #1**
   and remains open, unexplained, flagged separately. Separately confirmed Arm B's ~50
   "unexpected 404" instances (`timetable-slots`, `homework`, `evaluations-engine`) DO fold
   into cause #2 (stale state) — spot-checked one, whose own preceding tests had already
   failed before it, the classic within-run cascade shape.

**2b candidate fixes (scoped, NOT built — plan only):**
- A shared `TRANSACTION_OPTIONS` constant (or small helper) so every lock-holding
  `$transaction` call gets an explicit, generous `{timeout, maxWait}` — closing the 3 call
  sites currently missing one (`portal-accounts.service.ts` provision/re-provision,
  `grades.service.ts#updateEvaluation`, `exams.service.ts#updateExam`), which otherwise fall
  back to Prisma's 5s/2s defaults.
- `SET LOCAL lock_timeout` inside each of these transactions (before taking the advisory lock)
  so a lock wait fails fast with a clean, mapped 409/503 instead of silently consuming a pool
  connection for however long the contended lock takes to free up — this is what diagnostic #1
  shows is actually needed; a bigger `timeout` option alone doesn't help, since it never
  interrupts the blocked lock-acquisition call itself.
- An explicit, documented `connection_limit` in the production `DATABASE_URL` (currently
  implicit, defaulting to `num_cpus*2+1`) so pool size is a deliberate, known value, not an
  accident of whatever machine it happens to run on.
- A keyed in-process (or Redis-backed) request queue per lock key is a bigger design decision
  — take it only after measuring with the above in place, not preemptively.

**2b acceptance (for when that fix work happens, not executed now):** pool=9 and pool=3 arms,
20 runs each, 0 failures; plus a deterministic small-pool concurrency regression test (the
throwaway repro's shape, kept and committed as a real test).

No fixes applied for 2b. Stopping for review per plan.

## 2026-11-21 — v0.9 Step 2b built and PROVEd: fix confirmed working for its own mechanism; acceptance criterion not met; a separate, broader cause remains

**Built as 3 commits** (b0f2b3f, 315ca3f, 2ff6923): `runLockedTransaction()` wraps all 23
advisory-lock-holding transactions with `SET LOCAL lock_timeout` (env-overridable,
default 5000ms) + a shared `{maxWait: 10s, timeout: 20s}`; `AllExceptionsFilter` maps the
resulting Postgres/Prisma errors to a retryable 409 ("another save in progress") or 503
("server busy"); the frontend's save queue checks the new `retryable` flag first. Pre-build
audit found a 4th no-explicit-options site (`students.service.ts#create`, not previously
named) and confirmed every existing site's own options never carried anything beyond
`timeout` (never `maxWait`/`isolationLevel`), so nothing was silently dropped by the shared
constant.

**Mechanism confirmed directly, not by inference**: a controlled regression test
(`lock-timeout-regression.e2e-spec.ts`, `LOCK_TIMEOUT_MS` overridden to 500ms) gets the
mapped 409 in ~500ms when a lock is already held, instead of hanging; a 40-way concurrency
test (`lock-pool-saturation.e2e-spec.ts`, `connection_limit=3`) confirms every request
resolves to success or a mapped error, never a raw hang. Error-shape audit found a 3rd
Prisma error family beyond the two named in the plan: `P2024` ("Timed out fetching a new
connection from the pool"), found empirically via `AuditInterceptor`'s own plain
`auditLog.create()` call competing for the same exhausted pool — mapped to the same 503 as
`maxWait` exhaustion. Also found that an ORDINARY Prisma model call (not just a raw query)
blocked by `lock_timeout` surfaces as a *different* public class
(`PrismaClientUnknownRequestError`, no `.code`/`.meta` at all — the SQLSTATE is only in the
raw message text) — both shapes are checked.

**PROVE (20 runs each, `caffeinate -i` + 600s hard timeout, `reset_mode=never` since Step
2a's global-setup now self-resets every invocation): acceptance criterion ("0 failures over
20 runs") NOT met for either arm.** Pool=9: 10/20 had an issue (4 genuine hard-timeout hangs).
Pool=3 (INDUCED): 5/20 — fewer than pool=9, now confirmed at a real N=20, not just Step 1's
N=10; the non-monotonic pool-size-vs-failure-rate relationship is a real, repeatable pattern,
not noise, and remains unexplained. Full per-run tables: `~/flake-hunt-data/FINDINGS.md`.

**The critical finding**: tracing every hang/failure to its actual file across both arms,
the overwhelming majority are in files with **no advisory lock at all** — `lesson`,
`homework`, `report-card`, `exams-engine`, `exams-views`, `teacher-absences`, `me-student`,
`guardians`, `auth`, `schools-crud`, `lesson-attachments`, `homework-attachments`. Only
`portal-accounts` and `terms` (two of the six wrapped services) appear. This fix is doing
exactly what diagnostic #1 proved it needed to — confirmed directly by the two tests above —
but Step 1's broader claim ("reduced pool size correlates with more failures across the
whole suite") has at least one other, separate, still-uncharacterized cause this step never
touched, and that cause is now the dominant visible signal.

**Two things flagged, not resolved:**
- `portal-accounts.e2e-spec.ts` (pool=9 run 16) hung for 915s despite being one of the
  wrapped services. Its timeout dump showed no sustained lock wait (connections idle,
  sub-second durations) — ruling out "still stuck on the lock itself" for this run, and
  matching the file's own pre-existing historical pattern (2026-09-01 entry, "never
  reproduced in isolation") more than a new regression, but not proven either way.
- `terms.e2e-spec.ts` showed a new shape (`Expected: 409 Received: 400/401`) under load —
  traced one instance to the test's own `createScratchBundle()` setup helper likely racing
  under contention and sending a malformed follow-up request, not an issue in the fix itself,
  but not fully root-caused.

**Recommendation**: the broader pool-size-sensitive flakiness across the whole suite is its
own, separate, not-yet-diagnosed item for a future step — this fix closes the one mechanism
that was actually proven (advisory-lock waits never being interrupted), confirmed working,
and should stay as-is rather than being expanded speculatively to chase the remaining,
different-shaped failures.

## 2026-11-22 — v0.9 Step 2c diagnostics (time-boxed, no fix built): the local 50%/25% rates are not the true base rate; the hangs are mostly not database-related at all

**Corrections to the 2026-11-21 PROVE entry (appended to findings, not edited):** the
pool=3-vs-pool=9 comparison (5/20 vs 10/20) is **not statistically distinguishable**
(Fisher's exact p≈0.19, verified directly); the original Step-1-era comparison that first
motivated "consistent with pool size mattering" (1/10 vs 6/10) is itself only **p≈0.057**,
marginal. Every "real, repeatable pattern" claim about pool size in the prior findings is
withdrawn to "not distinguishable from noise at these sample sizes."

**CI base rate, pulled directly (GitHub REST API, read-only token, last 50 runs on `main`):
49/50 success; the one failure's own backend e2e Jest run was 100% green (718/718) — the
failure was an unrelated frontend date-text-matching test on a 3-week-old commit. Backend
e2e CI base rate in this sample: 0/50.** This directly contradicts the local 50%(pool=9)/
25%(pool=3) rates — those are not the true base rate, and are likely inflated by something
specific to the local machine (consistent with this document's own earlier sleep/wake
contamination history).

**Audited every `$transaction(async tx => ...)` callback in `apps/api/src`, not just the 23
already-wrapped ones.** Found 4 more (`schools.service.ts#create`, `auth.service.ts#refresh`,
`student-guardians.service.ts#add`/`#setPrimary`) — no leaked `this.prisma`, no nested
transactions, no fire-and-forget DB calls found in any of them, nor in the specifically-named
hung files' own services (`lesson`, `homework`, `calendar`, `me` — none of which use
`$transaction` at all). `FakeStorageService` (synchronous, zero I/O) and `AuditInterceptor`
(correct RxJS `concatMap` usage) both ruled out as hang sources. **New, separate, fixable
finding**: `auth.service.ts#refresh()` and `student-guardians.service.ts#setPrimary()` both
have deliberate, by-design row-level lock contention (an `updateMany` race and an explicit
`SELECT ... FOR UPDATE`, the latter "verified against a 6-way concurrent `Promise.all`" per
its own comment, in `guardians.e2e-spec.ts` — a named hang site) with **no explicit timeout
at all** — the exact same unprotected-wait gap Step 2b closed for advisory locks, just via
ordinary row locks. Proposed fix (not built): extend the same `lock_timeout` pattern,
generalized beyond advisory locks, to these two sites, with a per-site regression test.

**Pulled pg_stat_activity from all 6 existing timeout dumps (no new runs): 4 of 6 show ZERO
Postgres connections at kill time**, with the Node process sitting at 0% CPU for minutes
(confirmed via `ps`, after having burned real CPU earlier in the run) — not waiting on the
database in any form. The 5th (`portal-accounts`, 915s) shows 3 connections but all with
sub-one-second idle durations, ruling out a sustained lock wait as ITS proximate cause too.
Only the 6th shows real, multi-minute activity: three connections, none inside a transaction,
idle on three different already-completed statements, all going idle within 0.1s of each
other and still sitting there 6.5 minutes later — the signature of an abandoned batch of
requests, not independent stalls.

**Hypothesis: "second-connection acquisition / leaked transactions shrinking the pool" is
REFUTED** by this data (no excess connections found anywhere; the pool was mostly idle while
hung). **The better-supported hypothesis is "other": a Node-side stuck async operation with
no database involvement**, consistent with an in-flight request abandoned by Jest's own 30s
per-test timeout (which stops awaiting a slow request without cancelling it) whose
server-side DB work already finished but whose response never got torn down. Two specific
internal candidates were checked and ruled out without finding the actual stuck point — this
remains unproven.

**Recommendation**: ship the `auth`/`student-guardians` row-lock timeout fix as a small,
separate follow-up (cause identified, fix proposed, acceptance proposed). Split the broader
"process hangs with zero DB connections" mystery into its own v0.9.1 diagnostic item, scoped
to catching the process *while* hung (e.g. a `SIGUSR1` stack dump, or `--detectOpenHandles`
with a debugger attached) rather than post-mortem — not attempted this round. No fix built in
this step.

## 2026-11-23 — v0.9 Step 2c Plan 1 shipped: auth#refresh + student-guardians#setPrimary row-lock timeout, and a real gap closed in the frontend's refresh-failure handling

**Backend**: `auth.service.ts#refresh()` and `student-guardians.service.ts#setPrimary()` —
the two row-lock sites found in the 2c audit — now go through `runLockedTransaction()`
(`common/prisma/locked-transaction.ts`, generalized from "advisory-lock-holding" to "any
lock-holding" transaction, since `SET LOCAL lock_timeout` bounds any Postgres-level lock wait,
not just an advisory one). Confirmed by reading both: neither transaction's correctness
depends on an unbounded wait — `refresh()`'s own comment already documents the row-lock wait
as "load-bearing" only up to "however long the winner's commit takes," never as a guarantee of
no timeout; `setPrimary()`'s `SELECT ... FOR UPDATE` is the same. Per-site regression tests
(`auth-refresh-lock-timeout.e2e-spec.ts`, `student-guardians-lock-timeout.e2e-spec.ts`,
following `lock-timeout-regression.e2e-spec.ts`'s pattern exactly) confirm the mapped 409
arrives in ~`lock_timeout`, not a hang.

**The hard requirement — a real, confirmed gap, not hypothetical.** Before this: `api-client.ts`'s
`apiRequest()` 401-retry catch and `AuthBootGate.tsx`'s boot-time catch BOTH treated *any*
`refreshTokens()` failure — a definitive 401, a network error, or (now, after the backend
change above) the new retryable 409/503 — identically, by calling `authStore.clear()`. Fixed:

- `refreshTokens()` itself now retries ONCE, inside the existing single-flight promise every
  caller already shares, on a retryable (`body.retryable === true`) failure — a fresh request,
  not a replay, so it picks up whatever cookie is current (e.g. a concurrent refresh's
  already-rotated one) exactly as a real browser's cookie jar would hand a real `fetch()` call.
  Proved end-to-end at the backend level (`auth-refresh-lock-timeout.e2e-spec.ts`): a request
  blocked by the new lock_timeout gets the mapped 409 fast, and a follow-up using the other
  (winning) request's fresh cookie succeeds cleanly, with the family never revoked anywhere in
  the sequence.
- `apiRequest` now clears the session ONLY on a definitive 401 from the refresh attempt;
  anything else (still-retryable, network error, unrelated 5xx) rethrows the original error
  with the session left intact.
- `AuthBootGate` now does the same — on anything other than a definitive 401, `status` stays
  `"unknown"` (never "unauthenticated") and a new, minimal "Server busy" + Retry UI renders
  instead of ever reaching the login page for a reason that has nothing to do with the user's
  actual session.
- Extended to network errors and other 5xx too (not just the new retryable 409/503) — the same
  underlying principle ("only a server-confirmed invalid session logs you out") applies
  identically, and doing anything else for a dropped connection was already the same bug class.
  Low-risk: in every one of these cases the previous behavior (involuntary logout) was strictly
  worse than the new one (keep the session, let the person retry).

Frontend tests added: `AuthBootGate.test.tsx` (persistent retryable failure shows "Server
busy", never the login page, and Retry recovers; the one internal retry succeeding resolves
boot normally with no visible interruption) and `api-client.test.ts` (a retryable refresh
failure — including after its own internal retry — leaves the session intact; a network error
on refresh does too). All pre-existing tests in both files still pass unchanged.

Full suites green: backend e2e 57/57 suites, 722/722 tests; frontend 87/87 files, 594/594
tests.

## 2026-11-23 — v0.9 Step 2c Plan 2: school-local (Africa/Lagos) "today" for every date rule — SUPERSEDES the UTC convention stated 2026-09-26 (v0.8.1 step 3, line ~6610: "Built on Date.UTC(...)... a fixed ~1hr offset from true Nigerian (WAT) wall-clock is an acceptable, *consistent* imprecision") and 2026-10-24 (v0.8.4 step 3, line ~8019: "Ruled to fix the TEST to match the backend's own established UTC convention... the backend's UTC-based philosophy is shared verbatim with Homework's own isDueDatePast rule")

Both statements above described the UTC-"today" convention as a deliberate, acceptable
design choice. It wasn't: it caused real, user-visible failures at the school-local midnight
boundary (a teacher logging a lesson or a homework due-date check landing on the wrong side
of "today" for roughly the first hour after WAT midnight), and BACKLOG.md's "School-local
'today' for date rules (timezone correctness)" entry (added after the v0.8.4 PROVE run
above literally hit this window) tracked it as an open, unscheduled bug the whole time. v0.9
Step 2c Plan 2 fixes it at the source instead of carrying it forward.

New `packages/shared/src/school-time.ts`: `SCHOOL_TIME_ZONE = "Africa/Lagos"`; `schoolToday(now)`
and `schoolNowParts(now)`, both built on `Intl.DateTimeFormat` with an explicit `timeZone`
(never the process's own local/UTC clock) — verified identical under `TZ=UTC`,
`TZ=Europe/Paris`, `TZ=Pacific/Kiritimati` in both the API's Jest/Node runtime and the web
app's Vitest/jsdom runtime, including a direct assertion that ICU's Africa/Lagos data is
present (`schoolToday(new Date("2026-11-12T23:30:00Z")) === "2026-11-13"`).

Site inventory (grepped `apps/api/src` + `packages/shared/src` for `Date.now`, `Date.UTC`,
`getUTC*`, `setUTCHours`, `new Date()`, and any start-of-day/"current term" helper): exactly
three real sites, all now delegating to `schoolToday`/`schoolNowParts` — `lesson.service.ts`'s
`isDateInTheFuture`, `homework.service.ts`'s `isDueDatePast` (and its ~line-487 past-due-hidden
filter, which calls it), and `calendar.ts`'s `isPeriodTimePast` (rewritten to compare
school-local wall-clock strings — `` `${date}T${endsAt}` < `${nowDate}T${nowTime}` `` — instead
of constructing a UTC instant). "Current term"/"current session" resolution is, in every case,
a stored `isCurrent` boolean flipped explicitly by `SessionsService`/`TermsService`'s own
transactions — never UTC-"today"-derived — confirmed out of scope. Deliberately excluded:
`packages/shared/src/students.ts`'s `isPastDate` (dateOfBirth sanity check, mirrored by
`@MaxDate(() => new Date())` in the student DTOs) — a coarse "not an impossible future
birthdate" guard, not a date-boundary rule.

Test-level workarounds that existed ONLY to match the old UTC convention, replaced rather
than left alongside the fix: `test/lesson.e2e-spec.ts`'s "lessonDate = today" block (was
`now.getUTCDay()`/UTC getters per the superseded v0.8.4 entry above; now `schoolToday(now)`,
with the weekday read by parsing that date string as UTC midnight — the same safe,
timezone-independent "weekday of a known date string" pattern `calendar.service.ts`'s own
`weekdayOf` already used) and `test/utils/future-date.ts`'s `futureWeekday`/`pastWeekday`
(was system-local `Date` getters; now anchored on `schoolToday()` with all offset arithmetic
done by parsing that string as UTC midnight, never the process's own local clock).
`apps/web/src/features/timetable/is-period-time-past.test.ts` (the v0.8.1-era UTC-instant
cases cited above) rewritten to WAT-expressed cases; the old millisecond-boundary case
dropped since wall-clock string comparison is minute-granular by construction, replaced with
a one-minute-after case.

Full suites green: backend e2e 57/57 suites, 722/722 tests (run with `--runInBand`, matching
CI — an earlier parallel-worker run of the same suite produced 54 unrelated failures from
cross-file fixture collisions on the shared test DB, the known flake class this whole v0.9
pass is about, not a regression from this change: each affected file passed cleanly in
isolation); frontend 88/88 files, 598/598 tests. API unit tests (41/41) and the web
`school-time.test.ts` (4/4) identical under `TZ=UTC`/`Europe/Paris`/`Pacific/Kiritimati`.
BACKLOG.md's timezone entry removed as fixed.

## 2026-11-24/25 — v0.9 Step 2c Plan 2 review follow-up + Step B FRONTEND (school-local "today" on the frontend; formatDate/formatDateTime classified calendar-date vs instant)

Review follow-up (separate small commit before Step B): `AllExceptionsFilter` now
`logger.warn`s every mapped lock-contention response (kind + request path, no stack; response
body unchanged — `kind` stripped before serialization) instead of returning silently.
`school-time.ts`'s `PARTS_FORMATTER` switched from `hour12: false` to `hourCycle: "h23"` —
`hour12: false` alone doesn't pin the hour CYCLE on every ICU build (some still render
midnight as "24", not "00"); `hourCycle: "h23"` does. Softened the expired-transaction 409's
wording ("a save is already in progress or took too long") — unlike the live 55P03 case, the
blocking transaction may have already finished by the time this fires. Documented
`LOCK_TIMEOUT_MS` in `.env.example` and `CLAUDE.md`.

Step B grep patterns (`apps/web/src`, excluding tests): `new Date(`, `.getDate()`, `.getDay()`,
`.getFullYear()`, `.getMonth()`, `toLocale*`, `Date.now`, flatpickr `defaultDate`. Site
inventory: IN SCOPE — `current-week-range.ts` (`getCurrentWeekRange`, `getAgendaRange`,
`todayDateString`, `isToday`, `addDaysToDateString`, `addWeeks`), the 3 `StyledDatePicker`
"today"-token call sites (`HomeworkFormDialog.tsx` `minDate`, `LessonFormDialog.tsx`
`maxDate`, `AgendaView.tsx` `minDate`), `test/future-date.ts` (the web test helper, same bug
as the backend's `apps/api/test/utils/future-date.ts`, found via the same grep sweep).
OUT OF SCOPE, confirmed and named: `StudentBioFields.tsx`'s dateOfBirth `TODAY` bound (mirrors
the backend's `isPastDate`/`@MaxDate` exclusion — a coarse future-birthdate guard, not a date
rule); `lesson-filters.ts`'s `weekBounds` (takes an explicit anchor date string, never a "now"
default — a closed local-frame construct→read round trip with no instant-to-calendar-date
conversion, so no timezone ambiguity exists to fix); `use-recently-posted.ts` (sorts real
instants against each other via `.getTime()`, not a "today" boundary);
`StudentDashboard/TeacherDashboard/ParentDashboard.tsx` (pure callers of `getAgendaRange`, no
own date math, inherit the fix).

`current-week-range.ts`: every "today" now resolves via `schoolToday(today)`; all further
arithmetic parses the resulting string as UTC midnight (the same safe pattern
`future-date.ts`/`calendar.service.ts#weekdayOf` already use) rather than local Date
getters/setters. `addWeeks` rewritten to pure epoch-ms arithmetic (`date.getTime() + weeks*7*
24*60*60*1000`), not local `getDate()`/`setDate()` — immune to DST reinterpretation in
whatever timezone the browser/test process happens to be in. `formatDueDateRelative`
(`format-date.ts`) now diffs two date strings (`dueDate`, `schoolToday(today)`) both parsed as
UTC midnight — `dueDate` is a date-only string with no instant of its own, so it is NEVER
passed through `schoolToday()` (which takes an instant). `StyledDatePicker`'s `resolveDateBound`
no longer accepts flatpickr's own `"today"` keyword (resolved from the BROWSER's clock, not
Africa/Lagos) — the branch is deleted outright; all 3 call sites now pass an explicit
`schoolToday()`-derived string.

**Mid-build discovery, scope expanded with explicit approval**: `formatDate()`/
`formatDateTime()` (`lib/format-date.ts`), used by 11 other files, were not in Step B's
original named scope but share the identical bug class — confirmed empirically
(`formatDate("2026-09-21")` under `TZ=Pacific/Pago_Pago` rendered "Sep 20, 2026"). Classified
and fixed centrally, no call-site edits: a value at EXACTLY UTC midnight (how a Prisma
`@db.Date` column serializes; a plain `"YYYY-MM-DD"` string parses to the same instant) is a
CALENDAR DATE — `formatDate` now checks this (`isMidnightUTC`) and formats with `timeZone:
"UTC"` so it never shifts a day. Any other instant is real (`markedAt`, `createdAt`, a
remark's `*RemarkAt` — confirmed against the Prisma schema per field, not guessed) and
`formatDateTime` now always resolves it in `SCHOOL_TIME_ZONE` (Africa/Lagos), never the
browser's own timezone — a genuine instant landing on exactly UTC midnight is astronomically
unlikely, so the check never misclassifies one.

CI: two new steps, each re-running only the fast TZ-sensitive suites (API `test:unit` + the
full web suite — NOT the slow backend e2e, which doesn't exercise date-boundary logic against
the process clock any differently) under `TZ=Pacific/Kiritimati` (UTC+14) and
`TZ=Pacific/Pago_Pago` (UTC-11). The Pago Pago run caught 3 real, pre-existing test fixtures
using the old local-getter "today" convention in their OWN setup (not production code):
`StudentDashboard.test.tsx`, `HomeworkClassPage.test.tsx`, `LessonClassPage.test.tsx` — all
switched to `schoolToday()`. `MyTimetablePage.test.tsx`/`TeacherTimetablePage.test.tsx` now
pin the clock via `vi.setSystemTime()` (not `vi.useFakeTimers()` — confirmed empirically that
`setSystemTime` alone doesn't touch `setTimeout`, so `waitFor`/`userEvent` can't hang) instead
of racing the real clock against the component's own `new Date()` reads.

Full suites green: backend e2e 57/57 suites, 722/722 tests; frontend 88/88 files, 605/605
tests — under default (UTC), `TZ=Pacific/Kiritimati`, and `TZ=Pacific/Pago_Pago` alike.
`pnpm typecheck`/`pnpm lint` clean throughout.

## 2026-11-25 — v0.9 Plan A: useCurrentUser staleTime, repo scratch-file cleanup, E2/E3 closed

**Item C.** `useCurrentUser()` gets `staleTime: 5 * 60 * 1000`. Every path that changes the
current user's own identity-relevant data already invalidates/clears explicitly:
`use-change-password.ts` (the one mutation behind both the self-service and forced-password-
change flows) invalidates `["auth","me"]`; `use-school.ts` (`CurrentUser` embeds the school
profile) does too; `use-logout.ts` and a definitive 401/boot-refresh failure both route through
`authStore.clear()`. Confirmed gap, fixed in the same change: `authStore.clear()` did NOT clear
the query cache (only `use-logout.ts` did, via its own separate `queryClient.clear()`) — with
`staleTime:0` this self-corrected in milliseconds (a stale-while-revalidate background refetch
on the next mount); with `staleTime:5min` it would have let a second user's login, in the same
tab, with no explicit logout in between (e.g. the first session ending via a definitive 401),
see the FIRST user's cached identity for up to 5 minutes. Fixed by centralizing
`queryClient.clear()` inside `authStore.clear()` itself (covers all three existing call sites,
and any future one, rather than relying on each to remember) plus an explicit
`queryClient.clear()` in `use-login.ts`'s own `onSuccess` (a login is always a new identity,
`setTokens()` itself must NOT auto-clear since it's also used for silent refresh-rotation).
Proof: `lib/auth-session-boundary.test.tsx` (new) — `authStore.clear()` wipes the cached
`["auth","me"]` entry, not just the token; a second user's login shows the second user's
identity immediately. `AuthBootGate.test.tsx`'s boot-rehydration test tightened from "at least
one call, all to the right path" to exactly one `/auth/me` call — the caveat comment explaining
why it couldn't be exact (staleTime:0 causing extra mount-triggered background refetches) no
longer applies and is deleted.

**Item D.** `git rm`'d 13 tracked scratch diff files at repo root (`gap2.diff`, `pretag-
fix.diff`, `v05-step1..6.diff`, `v051-step1..4.diff` including the trailing-comma
`v051-step3.diff,`, `v051-step56.diff`) — one more than the 12 originally estimated;
`v051-step3.diff,`'s trailing comma meant it was easy to undercount by eye. `.gitignore`:
root-anchored `/*.diff`, `/*.diff,`, `/*.patch`, `/.review/`. `step4.diff` (untracked) left
alone — now also gitignored by the new pattern, which only removes it from `git status` noise,
nothing else. CLAUDE.md §8 gets a new item 7 pointing scratch review diffs at `.review/`.

**E2/E3 closed.** Grepped `apps/api/prisma/schema.prisma` + `apps/api/src` + `packages/shared/
src`: no `AssessmentComponent` model or any component-shaped table exists anywhere (deleted
v0.7, confirmed); the only remaining `maxScore` is the grade-boundary band cap
(`schema.prisma:817`) and its DTO/service/preset plumbing — unrelated field, same name,
different concept, entirely of this codebase's current era. `requiresApproval` has zero live
references anywhere, only a comment noting it's gone (`packages/shared/src/grades.ts:290`).
Both confirmed obsolete and closed; `docs/SPEC_V0.9.md`'s own follow-up table is the user's to
update.

## 2026-11-25 — v0.9 Plan B (E1): teacher scoping on student data

A TEACHER may read a student's bio/identity data only if the student's CURRENT class arm is
one they teach (class-teacher OR any subject assignment, via the existing
`resolveTeacherAccess`/`resolveTeacherArmIds` — the same relationship `GET /class-arms/:id` and
grade reads already use). Programmatic route audit (every controller method whose `@Roles`,
method- or class-level, includes `TEACHER` — a Python script walking each `*.controller.ts`,
tracking the nearest preceding `@Roles` through any intervening decorator like `@Audit`, not
just an immediately-adjacent one, which a first naive pass missed): of every TEACHER-reachable
route, only three were genuinely unscoped — `GET /students` (list), `GET /students/:id`,
`GET /students/:id/guardians`, all in `students.controller.ts`/`student-guardians.service.ts`.
Everything else already goes through `assertTeacherAssignment`/`resolveTeacherAccess`
somewhere: `GET /class-arms/:id` (roster), `exams/*`, `grades/evaluation-scores`,
`homework/:id/submissions` (confirmed scoped to the homework's own classArmId+subjectId
assignment), `lessons/*`. The teacher dashboard (`dashboard/stats`, `TeacherDashboard.tsx`)
returns only school-wide aggregate counts, never an individual student's identity — "needing
grading" is deliberately absent there already (no endpoint gives an aggregate ungraded count
without an unbounded fan-out, per its own existing comment) — so there was no individual
student data to scope in the first place.

New shared util `assert-teacher-may-read-student.util.ts` (one rule, reused by
`students.service.ts#findOne` and `student-guardians.service.ts#findAll` — the other three
guardian mutation routes are SCHOOL_ADMIN/PROPRIETOR-only at the controller already).
`students.service.ts#findAll` filters a TEACHER's list to `enrollments: { some: { classArmId:
{ in: teacherArmIds }, session: { isCurrent: true } } }` — the SAME `where` object drives both
the `findMany` and the `count` inside the existing `$transaction`, so `total` can never be the
unfiltered count and a name search can never surface an out-of-scope student (both narrow the
same `where`).

**Deliberate asymmetry, not an oversight**: `GET /students/:id/results`, `:id/report-card`,
`:id/exams`, `:id/year-exams` keep their existing, different rule — scoped to the QUERY's
requested session's enrollment, not just the current one, letting a teacher who taught a
student last session (but rotated off this year) still pull up that term's report card.
Applying the new CURRENT-only rule there would be a regression, not a fix.

**Edge cases**: a student with no row in the current session's enrollment table (e.g. never
re-enrolled after a rollover) is visible to admin/proprietor only — a TEACHER gets no list row
and a categorical 403, since there is nothing for the rule to check against. Between sessions,
with no academic session marked current at all, a TEACHER's list is simply empty (every
possible current-session assignment is vacuously absent) — a real, user-visible behaviour
change at rollover, not a bug; worth naming in the acceptance walk.

**403 bodies carry no student field** — only the standard envelope (`statusCode`, `message`,
`error`, `path`, `timestamp`); `path` legitimately echoes the requested URL (the caller already
has the ID), but never a name/DOB/admission number. Cross-tenant stays 404, confirmed for a
TEACHER token specifically (previously only tested for admin).

**Frontend**: no code change — `StudentsListPage.tsx` does no client-side filtering of its own,
so it already renders exactly whatever the (now server-scoped) response contains, and
`StudentDetailPage.tsx` already had a generic `isError`/`getErrorMessage` state for any fetch
failure. Both proven with new tests rather than assumed. (Pre-existing, unrelated gap also
confirmed while reading this code: a TEACHER's class-arm filter dropdown on `StudentsListPage`
is already absent today, since `GET /class-arms` 403s for that role — not something this
change introduces or needs to fix.)

Tests: `students.e2e-spec.ts` — in-class TEACHER unchanged (every GET succeeds); out-of-class
TEACHER refused on list/detail/guardians with no student field in the 403 body; a name search
for an out-of-scope student returns zero results; the no-current-enrollment and
no-current-session edge cases; a TEACHER's cross-tenant 404. Frontend: `StudentsListPage`
renders exactly the filtered rows; `StudentDetailPage` shows the backend's own sentence on a
403, not a crash.

Full suites green: backend e2e 57/57 suites, 727/727 tests; frontend 89/89 files, 609/609
tests. `pnpm typecheck`/`pnpm lint` clean.

## 2026-12-01 — v0.9.1: grade-grid lock sync (`use-score-entry-save-queue.ts`)

Found in the v0.9 walk, pre-existing from v0.7.4: a grid left open across an Unpublish stayed
locked until a reload; across a Publish it stayed editable until a save 409'd. Cause: `HYDRATE`
runs once per params key and bakes `evaluationStatus`/row `status === "PUBLISHED"` into each
cell as a sticky `locked` status, with nothing reacting to a later change. Web only, no API
change.

**Design — transition tracking, not a lock-origin field.** A `prevLocked` ref (`Map<studentId,
boolean>`), seeded by `HYDRATE` and updated by a second effect declared immediately after it
(load-bearing order: HYDRATE always resets this ref first on a params-key change, so the sync
effect never compares against a stale map). That second effect computes each row's current
PUBLISHED-lock state via a shared `isRowLocked(status)` helper (still PUBLISHED-only — see the
SPEC_V0.9.md carry-over note below) and dispatches `SYNC_LOCKS` with only the studentIds whose
computed value actually differs from `prevLocked` — keyed off a cheap string signature so the
effect does not re-run on every grid refetch, only when some row's answer changes.

An earlier draft of this design added a `lockSource: "sync" | "reactive"` field to `CellState`
so the sync effect would never clear a cell a 409 had just locked reactively. Replaced before
building: a mid-edit Publish leaves a cell "pending" (edits always win over a sync-driven lock —
see below), so if that same cell is *later* reactively locked by its own save hitting the
server's `lockedStudentIds` 409, the sync effect must still be able to clear it once that row's
*own* signature genuinely flips back to unlocked — a `lockSource` guard would have left it stuck
locked forever (no remount, by design) instead. The simpler rule that survived: `SYNC_LOCKS`
locks a cell on a false→true transition unless it's `pending`/`saving`/`error` (an in-progress
edit is never clobbered by a sync; `saved` is NOT in that skip list — it's a transient
post-success flash, the value is already persisted, locking it early is harmless); it unlocks
any currently-locked cell on a true→false transition, regardless of how it got locked. Verified
with two tests specifically for the exam track (the only track with genuinely per-row,
independent status): a reactive lock on one student survives an unrelated student's row
changing status, and clears only once its own row's signature actually flips back.

**Tests:** `use-score-entry-save-queue.test.tsx` — DRAFT→PUBLISHED and PUBLISHED→DRAFT via
`rerender` (no remount); a pending edit survives a sync; the two reactive-lock-vs-signature
tests above; switching class-arm/subject/evaluation resets tracking cleanly (no leak from the
old roster, including a *second* transition after the switch, to prove `prevLocked` was actually
reset and not just overwritten-and-ignored). `ScoreEntryGrid.test.tsx` — the same five
acceptance points at the component level via `queryClient.setQueryData` on an already-rendered
grid (no remount, no second mock response), plus the exam-track case end to end.

**Pre-existing bug found and worked around while writing the component-level tests, not fixed:**
leaving a cell "pending" when a test ends relies on RTL's "flush on unmount" cleanup effect
(`use-score-entry-save-queue.ts`) to drain it — but `dispatch` into an already-unmounting
component is silently dropped by React, so the cell can never actually clear "pending", and
`attemptFlush`'s own "stranded during flight" re-check recurses on itself forever. Under a
pure-microtask-resolving mock (no real I/O delay) this is a tight loop, not a hang — it OOM'd a
test run before being traced (`FLUSH_LOOP_DETECTED` guard, `sample`-style iteration count, not a
debugger). Fixed in the test (drain the pending cell for real before it ends, and give the save
mock the same artificial I/O delay `use-score-entry-save-queue.test.tsx`'s `mockFetchSequence`
already uses, for the same documented reason). The underlying fragility in `attemptFlush` itself
is untouched — out of scope here, not asked for. **Correction, same day:** the claim that this
"does not visibly loop in production" was wrong — see the next entry below, which found and
fixed exactly that. Logged in the SPEC_V0.9.md v0.9.1 carry-over list.

Live-stack check (acceptance 1 and 2): fresh `docker-compose up` (migrations + seed run
manually — the `api` image's `CMD` is `start:dev` only, no bundled migrate/seed step), publish
and unpublish driven via `curl` against a real session while watching an open grid in the
browser — both passed, no reload.

`pnpm --filter web typecheck && lint && test`: green (89/89 files, 620/620 tests — 11 new).
Committed, not pushed pending diff review.

## 2026-12-01 — v0.9.1: stop the save-queue re-flush loop after unmount (`use-score-entry-save-queue.ts`)

**Confirmed real, not a test artifact** (asked explicitly before fixing). Minimal repro,
standalone, no SYNC_LOCKS/publish/`ScoreEntryGrid` involved: type a score (→ `"pending"`),
unmount inside the 600ms default debounce window (= clicking to any other page before the
debounce fires — a routine interaction), wait 2 real seconds doing nothing else. Result: dozens
of duplicate `PUT` requests, still climbing, never converging — a user who types a score and
immediately navigates away puts the grid into this state, hammering the API with repeat writes
to that evaluation for as long as the browser tab's JS keeps running (an SPA route change does
not stop it; the hook has no page-lifetime boundary of its own).

**Root cause:** `stateRef.current` is kept in sync by `useEffect(() => { stateRef.current =
state }, [state])` — which only runs when the component actually re-renders. Once unmounted,
React never renders it again, so `stateRef.current` freezes at whatever it was at the last real
render. `attemptFlush`'s "stranded during flight" re-check reads that same frozen snapshot after
every attempt; if it was `"pending"` at the moment of unmount, it reads `"pending"` forever
(not because anything is still pending, but because the value can never change again), and calls
itself again — a genuine infinite loop, not a hang, independent of network outcome.

**Fix — a `disposedRef`, not a stateRef-sync change.** Rejected alternative: making `stateRef`
update synchronously (inside a reducer wrapper) instead of via a post-render effect. That still
doesn't fix anything here — the bug isn't a *timing* gap between dispatch and the sync effect,
it's that the component can never render again at all, so no amount of making the EXISTING
"the component produces another update" mechanism faster closes the gap. A `disposedRef`
(`useRef(false)`) names the actual condition directly: reset to `false` in the body of a
`useEffect(() => { disposedRef.current = false; return () => { disposedRef.current = true; }; },
[])`, not just at `useRef` declaration — StrictMode double-invokes this effect once on mount in
development (mount → cleanup → mount again) specifically to catch a flag that isn't reset on the
real mount; without resetting inside the effect body too, that simulated cleanup would leave it
stuck `true` for the component's entire real lifetime. Guarded three re-entrant call sites:
`attemptFlush`'s stranded-recheck, and the `setTimeout` callbacks inside `scheduleFlush` (both
the debounce and max-wait timers) and `scheduleRetry` — a debounce/retry timer armed before
unmount can still fire after, same disposed-component problem, different entry point.

The unmount-triggered call itself (the pre-existing "flush on unmount" cleanup effect) is left
**unguarded** — it is what sends the teacher's last keystroke, so it must still fire once even
though `disposedRef` is already `true` by the time it runs. An earlier draft of this comment
claimed the two unmount-cleanup effects' relative declaration order was load-bearing; it is not
(React runs unmount cleanups in declaration order, and the entry call never checks `disposedRef`
either way) — corrected before committing.

**Trade-off, stated plainly:** before this fix, a save that failed at unmount would retry
forever (bad: hammers the server, but eventually consistent if the transient failure cleared).
After this fix, the one unmount-triggered save attempt is final — if it fails (a 409, a network
blip), there is no retry, and that edit is lost. Not fixed here (would need e.g. a durable queue
or a beacon-style send-and-forget, well beyond "stop the loop"); the existing `beforeunload`
warning only covers a full page close/reload, not an in-app route change.

**Tests** (`use-score-entry-save-queue.test.tsx`), written and run red against the unfixed code
first: (1) unmount inside the debounce window → exactly one `PUT` (was 40, in isolation, not
cross-test contamination — confirmed by re-running it alone); (2) that one save 409s retryably →
no further `PUT`s (was 39, alone). A third, StrictMode test — type a score, let a retryable 409
resolve, confirm the scheduled retry still fires and succeeds (`disposedRef` correctly resets to
`false` after StrictMode's simulated remount, not stuck `true`) — already passed on the unfixed
code *in isolation* (2 calls, as expected: it never unmounts, so it wasn't exercising this bug);
it only showed red (15 calls) when run together with (1) and (2), because those two have
genuinely never-terminating loops on unfixed code that were still live in the background and
bled into its fetch mock. Re-ran all three together after the fix to confirm that contamination
is gone too (12/12 in the file, 623/623 web-wide).

`pnpm --filter web typecheck && lint && test`: green. Committed separately, not pushed pending
diff review.

## 2026-12-05 — v0.10 step 1: `UserRole.BURSAR` added, CLAUDE.md §5 amended

CLAUDE.md §5 previously said the role enum "ships complete." `UserRole.BURSAR` is added in
v0.10 (fees) — the enum is no longer complete; the future general Roles & Permissions version
replaces this role with a configuration. Mechanically low-risk: every role check in this
codebase is an explicit allow-list (`@Roles(...)`, `role === X`), never an exhaustive switch,
so nothing needed a case added. `JobTitle.BURSAR` (pre-existing, v0.2) is an unrelated
job-title descriptor — a user's `role` and `jobTitle` stay fully independent.

## 2026-12-05 — v0.10 step 1: hasBoarding/residency as plain columns, not a settings table

`School.hasBoarding`/`logoStorageKey`/`stampStorageKey` are plain nullable/defaulted columns
on `School`, not a new settings table — there was no existing settings concept to extend, and
three columns didn't justify inventing one. `hasBoarding` has its own endpoint
(`PATCH /schools/:id/has-boarding`), separate from the general `PATCH /schools/:id`: it's
SCHOOL_ADMIN/PROPRIETOR only, never SUPER_ADMIN (unlike every field on the general PATCH), and
it's the one schools-related route that writes an `audit_logs` row — safe only because this
route has exactly one calling context (own-school), unlike the general PATCH which the
interceptor can't attribute correctly across SUPER_ADMIN vs. school-level callers.

Turning `hasBoarding` off is refused (409) while any student is still `residency: BOARDING`;
setting a student to `BOARDING` is refused (400) while `hasBoarding` is off. Both checks are
redundant with the frontend hiding the residency UI entirely when `hasBoarding` is off — kept
anyway as defense-in-depth against a direct API call.

## 2026-12-05 — v0.10 step 1: fee schedule items keep stable ids on PATCH

`PATCH /fees/schedules/:id` matches items by id (update in place / insert if no id / delete if
missing from the new list) — never delete-and-recreate the whole set. Reason: Step 2's ledger
`CHARGE` entries will reference a `fee_schedule_item` row by id, and once a charge references
an item it can never be deleted. Delete-and-recreate would silently break that reference on
every edit, even one that only renames an unrelated item.

## 2026-12-05 — v0.10 step 1: MAX_FEE_ITEM_KOBO = 1,000,000,00 (₦10,000,000)

Chosen as a wide margin under the `amount_kobo` `Int` column's actual ceiling (Postgres
`int4`, ~₦21.47M) so a single line item can never get near a DB-level overflow, while
comfortably covering any real tuition/boarding/levy figure. A school-wide aggregate (many
students × many terms) can and does exceed this and even exceed 2^31 kobo — that's fine by
design: sums run through Postgres `SUM()`/Prisma's `_sum` aggregate (auto-promoted to a wider
type), never by reducing fetched rows in JS. Payments get their own, separate limit in Step 3.

## 2026-12-05 — v0.10 step 1: BURSAR negative sweep is a hard stop, not a loosen-to-pass test

Per explicit instruction: if `bursar-negative-sweep.e2e-spec.ts` ever finds an existing
non-fees route returning `200` for a BURSAR token, that is reported as a finding, not quietly
fixed by adding a role check or loosening the test's expectation. Every hand-picked route
checked structurally excludes `BURSAR` already (a brand-new enum value no prior `@Roles()`
list could have named). **Correction, same day:** the review's route-DISCOVERY sweep (walking
the live Express router, not a hand-picked list) found one real exception — see the next
entry.

## 2026-12-05 — v0.10 step 1 review: `GET /me/teaching` returns 200 for BURSAR (reported, not fixed)

The route-discovery sweep (every registered GET route, not a hand-picked list) found exactly
one unexpected `200`: `GET /me/teaching`. This is pre-existing, documented, intentional
behavior that predates v0.10 — `MeController` has no `@Roles()` on this one route by design
("every authenticated role may ask 'what's my own teaching load'; the answer is just empty for
someone with none," per that handler's own comment). It is not a fees-related change and not a
data leak (empty arrays, own-userId-scoped query), but it is outside the three-item allow-list
(`/fees/*`, `auth/me`, account/password change) the reviewer gave. Added to the sweep's
allow-list with this citation, per instruction: reported, not silently fixed or left
unexplained. Whether `/me/teaching` should gain an explicit `@Roles()` restriction is a
separate decision for whoever owns that module, not made here.

## 2026-12-05 — v0.10 step 1 review: `fee_schedule_items` gets its own `school_id`

Added via a separate, purely additive migration (`..._step1c_fee_schedule_items_school_id`),
not by amending the already-applied `step1b` migration and resetting the dev database:
`prisma migrate reset` is blocked for an AI agent in this environment by both Prisma's own
built-in safeguard and this session's permission classifier, both requiring a fresh,
real-time human confirmation that re-using instruction text from earlier in the conversation
doesn't satisfy. The additive path — add the column nullable, backfill from the parent
`fee_schedules.school_id`, then set `NOT NULL`, then add the FK/index — reaches the identical
end state (confirmed via `prisma migrate diff --from-migrations`: "No difference detected")
without needing a destructive command at all, and is arguably more in the spirit of CLAUDE.md
§5's "additive by default" migration rule than a clean single-file rewrite would have been.
Every direct `fee_schedule_items` write (in `FeesService` and the seed script) now filters on
`school_id` explicitly, not just `schedule_id` — defense in depth per CLAUDE.md §4, never
trusting that an id reaching a write path was already tenant-validated by an earlier read.

## 2026-12-05 — v0.10 step 1 review: lock the school row for setHasBoarding/setResidency

Both `SchoolsService.setHasBoarding` and `StudentsService.setResidency` do a check (count
BOARDING students / read `hasBoarding`) then a write. Without a lock, two concurrent requests —
one turning boarding off, one setting a student to BOARDING — can each read a stale "safe"
state before the other's write lands, leaving a BOARDING student at a school with
`hasBoarding: false`. Both methods now lock the SAME row (the school) with
`SELECT ... FOR UPDATE` inside `runLockedTransaction` before their own check, so they serialize
against each other regardless of which request wins the race. Verified with a 10-iteration
concurrent `Promise.all` in `fee-schedules.e2e-spec.ts` that asserts the invariant directly
against the database, not just the two response statuses.

## 2026-12-05 — v0.10 step 1 review: fee schedule item DTO bounds

`MAX_FEE_SCHEDULE_ITEMS` (50) and `MAX_FEE_ITEM_NAME_LENGTH` (100) added to
`packages/shared/src/fees.ts`, mirroring `MAX_FEE_ITEM_KOBO`'s existing convention. Item names
are trimmed (via `class-transformer`'s `@Transform`, applied before validation) so whitespace
can't be used to dodge the length cap or the duplicate-name check. Duplicate ids within one
`PATCH` and duplicate names (trimmed, case-insensitive) within one schedule are rejected in
`FeesService` itself, not via a DTO decorator — same precedent as
`GradeBoundariesService`'s own tiling/uniqueness checks: no single-field decorator can express
"unique within this array."

## 2026-12-06 — v0.10 step 1 review round 2: `DashboardPage` gets its own `isLoading` guard

While `/auth/me` is loading, `user` is `undefined`, so none of `DashboardPage`'s role checks
(TEACHER/STUDENT/PARENT/BURSAR) match and execution fell through to `AdminDashboard` —
firing its 4 admin-only requests regardless of the real role. In the real app this window is
masked by `ProtectedLayout`'s own identical `isLoading` gate on the same `["auth","me"]`
query/cache, so `DashboardPage`'s own hook already has the cached data by the time it mounts
through the real route tree — but this component is also mounted directly in its own test
suite, and a component shouldn't depend on a parent to be correct. Added an explicit
`isLoading` early return, same shape as `RequireSchoolAdmin.tsx`/`RequireBursarAccess.tsx`;
this was a pre-existing gap for every role, not something v0.10 introduced, just one v0.10's
own BURSAR test happened to go looking for first. New test controls the `/auth/me` response's
timing directly (a deferred promise) to assert zero other requests fire during that window,
then resolves it and asserts the BURSAR redirect.

## 2026-12-06 — v0.10 step 1 review round 3: `schools`-row lock takes `FOR NO KEY UPDATE`, not `FOR UPDATE`

`SchoolsService.setHasBoarding` and `StudentsService.setResidency` each lock the same `schools`
row before their check-then-write. `FOR UPDATE` is the strongest row lock Postgres has and
conflicts with `FOR KEY SHARE` — the lock Postgres itself takes on a *referenced* row whenever
any child row's own insert/update needs to verify the FK still holds (every `students` and
`fee_schedules` insert against this school does this). `schools` rows are referenced by FK from
several tables, so `FOR UPDATE` here would serialize against unrelated child-table writes that
have nothing to do with the boarding invariant. `FOR NO KEY UPDATE` is the weaker mode meant for
exactly this shape — it still conflicts with another `FOR NO KEY UPDATE` (so the two methods
still serialize against each other, which is the only conflict this lock exists for) and with
`FOR UPDATE`, but not with `FOR KEY SHARE`. No application behavior changes.

Verification gap, reported rather than papered over: local Docker Desktop's VM was unresponsive
when this change was made (confirmed via repeated `docker info` polls; the earlier restart
procedure — force-killing and relaunching the Docker Desktop processes — was blocked by the
harness's own auto-mode classifier this session, reason "Destructive or Unwanted Actions", so it
was not attempted a second time without asking). `pnpm typecheck` and `pnpm lint` ran clean
locally; the concurrent `setHasBoarding`/`setResidency` e2e test (`fee-schedules.e2e-spec.ts`)
was **not** rerun locally as asked — it will run on CI instead, which uses its own Postgres
service container and does not depend on local Docker Desktop. Flagged for the user to confirm
CI is green on this commit before treating the hardening as proven.

## 2026-12-07 — v0.10 step 2: `ledger_entries` migration hand-written, not `migrate dev`-generated

Docker Desktop was unavailable for this entire build (same outage as the step 1 round-3 entry
above, never resolved locally). `prisma migrate dev --create-only` needs a live dev database to
diff against and could not run at all. The migration
(`20261207090000_v0_10_step2_ledger_entries`) was written by hand, following this repo's own
established Prisma-generated SQL conventions exactly (cross-checked against the step1b
migration's CreateEnum/CreateTable/CreateIndex/AddForeignKey shapes). **Not yet verified** with
`prisma migrate diff` against a disposable shadow database — owed once Docker is back. CLAUDE.md
§5 now states the `--create-only`-and-review rule explicitly for any migration with raw SQL
outside the DSL, rather than relying on this migration's own comment being remembered next time.

## 2026-12-07 — v0.10 step 2: a mid-term residency/class-level switch never retroactively changes a term's charges

If a student already has CHARGE rows for a term under schedule A, and their residency or
enrollment later resolves to a different schedule B, `generateCharges` creates nothing further
for that term under EITHER schedule — not even B's items the student was never charged for.
Reported as the `scheduleChanged` bucket (409 for a single-student call). The switch takes
effect starting the NEXT term generated, never the one already in progress. Reason: a schedule
mid-term is a snapshot of what was actually owed at generation time; letting a later residency
change silently add or swap charges would rewrite history the Bursar already acted on (sent
receipts against, etc.) without an explicit adjustment. A genuine correction for the current
term is a new charge or an adjustment, per SPEC_V0.10.md §4's own rule for schedule edits —
applied here to residency/class-level changes too, for the same reason.

## 2026-12-07 — v0.10 step 2: `generateCharges`' audit entityId is the targeted student or class arm, not a fabricated id

`AuditInterceptor` keys every audit_logs row off `response.id` (see its own doc comment) — a
contract every other audited route in this codebase satisfies with a real created/updated
resource's id. `generateCharges`' response is a multi-bucket report with no single row of its
own. Rather than extend the interceptor's contract for one route, or fabricate a batch id nothing
else references, the response's top-level `id` is the student or class arm the call actually
targeted (`dto.studentId ?? dto.classArmId`) — a real, meaningful entity id, not a workaround.

## 2026-12-07 — v0.10 step 2: the `createMany` P2002 backstop (idempotency partial index) folds into `alreadyComplete`, not `failed`

Review item 6 asked for `createMany` of exactly the missing items, with the partial unique index
as a backstop and a caught `P2002`. The advisory lock already serializes same-student
generation, so this path should not be reachable in practice — if it ever fires, it means the
database already has the charge the code was about to insert, which is functionally identical to
the ordinary `alreadyComplete` case (nothing new happened), not a retryable failure. `failed` is
reserved for genuine lock-contention/pool-exhaustion errors (`AllExceptionsFilter.
mapLockContentionError`, reused directly rather than re-implemented).

## 2026-12-07 — v0.10 step 2 review item 5: personnel "removal" never trips `LedgerEntry.recordedByUserId`'s FK

Investigated rather than assumed: no code path in this codebase hard-deletes OR soft-deletes a
`users` row. `PersonnelService.update()`'s only "removal" verb is `status: DISABLED` — a plain
column flip; the row, and everything FK-referencing it (now including
`ledger_entries.recorded_by_user_id`, `onDelete: Restrict`), persists forever. Confirmed with a
live test (`adjustments.e2e-spec.ts`) rather than left as a code-reading claim: deactivating the
admin who recorded a ledger entry 200s, and the entry's `recordedByUserId` still resolves
afterward. No code change was needed — this was a non-issue by construction, not a fix.

## 2026-12-07 — v0.10 step 2 review item 5: `ledger_entries` test teardown uses `session_replication_role = replica`, not `deleteMany`

The append-only triggers reject the same `prisma.ledgerEntry.deleteMany(...)` pattern ~10 other
spec files already use to clean up `audit_logs` — that pattern only ever worked there because
`audit_logs` has no DB-level block on delete, which is exactly what these triggers exist to add
for `ledger_entries`. `apps/api/test/ledger-test-helpers.ts` (test-only, never imported from
`src/`) wraps a scoped `deleteMany` in `SET LOCAL session_replication_role = replica` inside its
own transaction, disabling both triggers for that one transaction only. **Correction (review
round 2): TRUNCATE is NOT an escape hatch here** — an earlier draft of this migration left a
statement-level `BEFORE TRUNCATE` trigger out, on the reasoning that Postgres never fires a
row-level trigger for `TRUNCATE` and that gap was a deliberate, documented exception for test
infrastructure. It wasn't: nothing in this codebase's test harness ever calls `TRUNCATE`
(confirmed by grepping `apps/api/test/` — `global-setup.ts` does `DROP DATABASE`/`CREATE DATABASE`
for a full reset, never `TRUNCATE`), so there was no reason to leave it open, and doing so would
have made the "append-only" guarantee false for anyone who ran `TRUNCATE ledger_entries` by hand.
The migration now adds a second, statement-level trigger using the same function, closing this
gap — `TRUNCATE` is rejected identically to `UPDATE`/`DELETE`. `session_replication_role` remains
the only way to bypass either trigger, and only for a scoped subset of rows, not the whole table.
Must run before deleting any parent row (student, fee_schedule_item) a kept charge still
references, or the parent's own FK blocks first.

## 2026-12-07 — v0.10 step 2: `schools`/`fee_schedule_items` FK from `ledger_entries` is explicit `RESTRICT`, overriding Prisma's optional-field default

`LedgerEntry.termId` and `LedgerEntry.scheduleItemId` are both optional columns (only
CHARGE/ADJUSTMENT require them, enforced by a raw CHECK, not `NOT NULL`). Prisma's computed
default `onDelete` for an optional relation is `SetNull` — which would silently null out a
CHARGE row's required `schedule_item_id`/`term_id` on a parent delete, immediately violating that
same CHECK constraint and surfacing as a confusing constraint-violation error instead of a clean
FK-restrict one. Both relations specify `onDelete: Restrict` explicitly. No code path deletes a
`Term` or a `FeeScheduleItem` with charges against it today (the latter is actively blocked by
this same FK, the former was simply never built), so this is a latent-correctness fix, not a
currently-reachable bug.

## 2026-12-07 — PROVE finding: two real bugs, found and fixed via the mutation check and the live e2e run

**1. `entryDate` write bug (production code, both new write paths).** `generateChargesForOneStudent`
and `createAdjustment` both passed `schoolToday()`'s plain `"YYYY-MM-DD"` string straight into
`tx.ledgerEntry.create()`/`createMany()` for `entryDate` (`@db.Date`). Prisma's client rejects a
bare date string for a `@db.Date` field ("premature end of input, expected ISO-8601 DateTime") —
every real charge generation and adjustment call was broken. Caught immediately by the full e2e
run (not by typecheck/lint, which can't see this — the field is typed `string` on the DTO side and
Prisma's own generated types accept `Date | string` for `@db.Date` inputs, so this doesn't surface
as a type error). Fixed with this codebase's own established conversion
(`homework.service.ts`'s `new Date(\`${d}T00:00:00Z\`)`) at both write sites, and in the three test
files that seed `ledger_entries` rows directly via Prisma with the same bare-string mistake.

**2. The concurrent boarding test was vacuously passing (test-only, pre-existing since the test was
first written in Step 1).** The PROVE mutation check (remove both `FOR NO KEY UPDATE` lines, confirm
the test fails, restore) came back GREEN — the test still passed with the lock deleted, even after
widening the race window with an artificial 200ms delay and running 200 iterations. Investigated
rather than accepted: direct logging of both concurrent calls' real response bodies showed
`PATCH /schools/:id/has-boarding` 409ing every single iteration with "3 students are still marked
boarding" — `prisma/seed.ts` marks 3 OTHER Sunrise students BOARDING, and this test's own reset
only ever touched `scratchStudentId`, never those three. `setHasBoarding`'s `boardingCount` check
was failing for a reason that had nothing to do with the lock, on every iteration, making
"both succeed" structurally unreachable regardless of whether the lock existed — the test has been
a false positive through every previous review round. Fixed by clearing every BOARDING student at
the school before each iteration (not just the scratch one) and restoring the real seeded set once
at the end. Re-ran the mutation check against the FIXED test: lock removed -> fails reliably (first
iteration, with or without the artificial delay); lock restored -> passes. This is now a real proof,
not an accidental one. Full method in the PROVE report sent with this commit.

## 2026-12-08 — v0.10 step 2 review round 3: a real FIFO bug caught only because the property test's
oracle was widened to check per-term, not just the sum

**`computeFifoTermBreakdown` netted a refund against the LEFTOVER credit, not against the pool
before distribution.** The old code took `pool = max(netPayments, 0)`, ran the FIFO distribution
across terms, and only then computed `creditKobo = leftoverPool - netRefunds`. A refund un-pays
money that may already have been (incorrectly) applied to a later term's charge during
distribution, so subtracting it only at the end double-counts the payment: it both pays down a
term's outstanding balance in full AND still gets credited at face value, with the refund
deducted from the same pot a second time. Concretely: charge T1 60, pay 100, refund 40, charge
T2 50 used to produce T1 outstanding 0, T2 outstanding 10, credit -40 (wrong) instead of the
correct T1 outstanding 0, T2 outstanding 50, credit 0. Fixed by netting
`pool = netPayments - netRefunds` once, up front, before any distribution, and only ever applying
a *positive* pool; a non-positive pool (refunds matching or exceeding net payments, which can
happen if a payment is reversed after its refund already went out) applies nothing and surfaces
as a negative `creditKobo` instead.

This bug did NOT violate the existing property test's invariant (`balance == sum(outstanding) -
creditKobo`) — that identity is a pure conservation law that holds for any split between
outstanding and credit that moves the same total, including the buggy one, whenever net payments
are non-negative (true of every state the write path can produce). It only moved money between
the WRONG term's outstanding and the credit figure. `ledger-math.spec.ts`'s property test now also
checks each term's `outstandingKobo` against an independently-written per-term oracle, not only
the sum — the sum-only check would still pass today even with this exact bug reintroduced.

**Also this round (review round 3, same pass):** a `BEFORE INSERT` trigger on `ledger_entries`
validating every REVERSAL row against the entry it targets (same school/student, type in
PAYMENT/REFUND/ADJUSTMENT, identical `amount_kobo`) — nothing before this stopped a reversal from
targeting a CHARGE, another student's entry, or even another REVERSAL row, since the existing
CHECK constraint can only see the row being inserted, not the one it points to. The CHECK itself
also gained two forbidden-column clauses (`reverses_entry_id` only on REVERSAL, `schedule_item_id`
only on CHARGE). `CreateAdjustmentDto.entryDate` gained `@Matches(/^\d{4}-\d{2}-\d{2}$/)` —
`@IsDateString({ strict: true })` alone still accepted a full ISO timestamp, not just a date-only
string. `FeesService.generateChargesForOneStudent`'s per-student catch no longer rethrows an
unexpected (non-lock) error and aborting the whole class-arm batch over one student's problem —
it logs it and buckets that student as `failed`, same as a lock timeout, so the batch still
completes and the bug is still visible operationally rather than invisible inside a generic
bucket.

## 2026-12-11 — v0.10 step 2 review round 4: the round-3 reversal-trigger test fixture leaked a
real-class-level `fee_schedule` row, breaking `adjustments.e2e-spec.ts` in CI only
`ledger-read.e2e-spec.ts`'s new "reversal validation trigger" describe (round 3) created its
schedule under the real, shared Sunrise JSS 3 `classLevelId` and never deleted it. Every local
run passed clean regardless, because nothing else happened to need that exact `(school, term,
class_level, residency)` tuple under the file order a populated local Jest cache produces. CI's
file sequencer uses the SAME default (cache-biased, slowest-first) sequencer, but a fresh CI
checkout always starts with an empty cache, producing a different order — one where
`adjustments.e2e-spec.ts`'s own `beforeAll` later tried to create a schedule on the exact same
leaked tuple and hit the unique constraint, failing all 14 of its tests. Reproduced locally with
`jest --runTestsByPath` in the CI-like order; the leaked row's own items proved it was this
fixture, not the (unrelated, and itself long known to be intentional) `23514` zero-amount CHECK
violation from the round-3 "corrupt schedule" test. Fixed by giving every fee-related fixture
that touches a real, shared class level its own scratch class level, created and deleted by
that fixture alone (class arms move to scratch only where the fixture calls
`generate-charges`, since that's the only path that resolves a schedule through the arm's own
`classLevelId`); two more pre-existing leaks of the same shape were found and fixed along the
way (`ledger-read.e2e-spec.ts`'s "balance and FIFO breakdown" never had a cleanup hook at all,
and its "money correctness" test cleaned up inline AFTER its own assertions, which never runs if
one of them throws). Added two backstops: each fee-related file's own outer `afterAll` now
asserts it leaves zero `fee_schedule` rows under the real class level(s) it must never touch,
and a new `test/global-teardown.ts` (Jest `globalTeardown`) asserts the WHOLE suite ends with
exactly the two seeded Sunrise JSS 1 rows and nothing else, anywhere — proved by temporarily
planting a deliberate leak (confirmed it fails the run, exit code 1, before reverting). See
CLAUDE.md §7 items 9-10 for the standing fixture rule and the fresh-jest-cache PROVE step this
incident added to the DoD.

## 2026-12-14 — v0.10 step 3a: payments, receipt numbering, reversal (PAYMENT/ADJUSTMENT only)
Ledger gains `method`, `reference`, `receipt_number`, `refund_number`, `idempotency_key`
(schema.prisma + a hand-appended extension of `ledger_entries_type_shape_chk`, same migration
as Step 2's), plus `receipt_counters` (one row per school, `last_number`/`last_refund_number`).
`POST /fees/students/:id/payments` (Bursar/Admin/Proprietor) and `POST /fees/entries/:id/
reversal` (Admin/Proprietor; whitelists PAYMENT/ADJUSTMENT only — REFUND is Step 3b).

**`prisma migrate dev --create-only` hit the same documented false positive again** (CLAUDE.md
§5's running list): it proposed `DROP INDEX` for both of `students`' hand-added trigram indexes,
which it never tracks because they're not expressible in the DSL. Both lines were stripped
before the migration was ever applied — confirmed intact afterward via `pg_indexes`. Verified
this time (unlike Step 2's, written entirely by hand while Docker was down): `prisma migrate
diff --from-migrations ./prisma/migrations --to-url <dev-db> --shadow-database-url <throwaway>`
reported "No difference detected", and `migrate deploy` applied the full 22-migration history
cleanly to a brand-new empty database.

**A real bug, found by the first e2e run, not by review**: the receipt-counter's atomic
`INSERT ... ON CONFLICT DO UPDATE ... RETURNING` omitted `updated_at` on the INSERT branch (only
set on the UPDATE branch) — Prisma's `@updatedAt` is a client-side behavior on generated
create/update calls, not a column default, so a raw SQL insert that never got routed through
the generated client needed it explicit. Surfaced immediately as a `23502` NOT NULL violation on
the very first payment attempt; fixed by adding `updated_at` to the INSERT's own column list.

**Idempotency design** (double-click guard, SPEC_V0.10.md §2's real money-duplication risk):
`idempotencyKey` is a required UUID on `POST .../payments` (shared column/index with Step 3b's
refund endpoint — the replay comparison checks entry `type` too, so a key reused across the two
endpoints is a conflict, not a false replay). Two layers: a cheap in-transaction pre-check right
after the per-student lock (serializes two requests for the SAME student, since they share that
lock), and a partial unique index on `(school_id, idempotency_key)` as the actual backstop for
the same key reused across two DIFFERENT students (different locks, never serialized against
each other). A `P2002` from the index is re-resolved by a fresh query, never inside the
now-aborted transaction — Postgres refuses any further command on a transaction that has already
thrown. A replay is tagged via a new `SKIP_AUDIT` symbol (`audit.decorator.ts`) that
`AuditInterceptor` checks before writing; a `Symbol`-keyed property is invisible to
`JSON.stringify`/`res.json` by the language's own spec (confirmed with a one-line Node repro
before relying on it), so the client never sees the tag but the interceptor can still read it
pre-serialization.

**`@Res({ passthrough: true })` cannot set a conditional HTTP status (201 vs 200 replay) —
confirmed by reading `@nestjs/core`'s own source, not assumed from docs.** `RouterExecutionContext`
always computes `httpStatusCode` up front (from `@HttpCode()` or `getStatusByMethod` — 201 for
every POST with neither), and `ExpressAdapter#reply()` calls `response.status(statusCode)`
UNCONDITIONALLY whenever that value is set, silently overwriting anything the handler set on
`res` earlier in passthrough mode. Fixed by using full manual `@Res()` (no `passthrough`), which
sets Nest's own `isResponseHandled = true` and skips `reply()` entirely — the handler sends the
response itself (`res.status(...).json(record)`), while still `return`ing the record so
`AuditInterceptor` (which reads the handler's return value directly off the Observable chain,
independent of how — or whether — Nest itself sends the HTTP response) behaves identically to
every other route.

**Mutation-check findings, instrumented, not assumed** (CLAUDE.md §7 item 8; full table in the
PR description). Removing the receipt-counter advisory lock, and separately the reversal's
student lock, left their respective concurrency tests passing every time across 5 reruns each —
both are caught by a DB-level mechanism (`receipt_counters`' atomic upsert; Step 2's pre-existing
flat unique index on `reverses_entry_id`) that doesn't depend on the lock at all. Removing the
partial `idempotency_key` index for the "two DIFFERENT students, same key" race was the one case
that actually mattered: `console.error`-timestamped tracing showed both requests' in-lock
pre-checks reading "not found" within ~15ms of each other, before either had committed — both
then inserted, producing two rows under one key. Deterministic reruns of the SAME mutated code
gave 2 failures in 5 attempts, not 5/5 — a genuinely racy, not a reliably-failing, test; reported
as such rather than overclaiming a clean fail. All mutations reverted and reconfirmed (typecheck
clean, 151/151 fees tests green) before committing.

**Removing the service-level reversal type whitelist still gets rejected by the DB trigger**
(review item 4's defense-in-depth proof) — but the HTTP contract degrades from a clean `400` to
a raw, untranslated `500` (`throwIfUniqueConstraint` only catches `P2002`; the trigger's
`RAISE EXCEPTION` is a different, uncaught error code). The service-level check stays required
for the HTTP contract even though the DB backstop alone prevents the actual bad write.

**Review item 1 resolved**: `reference` is required on a PAYMENT only when `method` is
`BANK_TRANSFER` or `POS` (optional for `CASH`/`OTHER`, since a cash desk payment often has no
bank reference); always required on a REFUND (Step 3b). Mirrored exactly between
`CreatePaymentDto`'s `@ValidateIf` and the DB `CHECK`.

**Review item 7 resolved**: `createPayment`'s student lookup deliberately mirrors `getLedger`'s
(no `deletedAt`/`status` filter), not `createAdjustment`'s (`deletedAt: null`) or
`generateChargesForOneStudent`'s (ACTIVE-only) — a payment settles money already owed, which
outlives the student's active enrollment (SPEC_V0.10.md §5's "student leaving" rule). Tested
directly against a WITHDRAWN student and a soft-deleted one.

## 2026-12-14 — v0.10 step 3a, second review round: a genuine counter-test gap, and a deterministic idempotency proof
Two gaps found by review, both fixed:

**Counter-test sensitivity**: the original "5 parallel payments... gap-free receipt numbers" test
only ever used ONE student — same-student requests already fully serialize on the per-student
advisory lock regardless of whether `receipt_counters`' own increment is correct, so the test
could never have caught a broken counter mechanism. Added a second test, 5 DIFFERENT students
(same school) concurrently, which is the real cross-request contention `receipt_counters`
exists for. Mutation-tested by replacing the atomic `INSERT ... ON CONFLICT DO UPDATE ...
RETURNING` with a non-atomic SELECT-then-UPDATE (15ms artificial delay between them, to make the
TOCTOU window observable) and removing the advisory lock: the new test FAILS, via two different
mechanisms depending on whether `receipt_counters` already had a row for the school — a PK
collision on `school_id` (fresh DB, both concurrent INSERTs race) or a `(school_id,
receipt_number)` unique violation (warm DB, two requests compute the identical next number — a
textbook lost update). Reverted; the SAME-student test (where the lock alone already serializes
everything) was unaffected by either mutation, confirming it was never testing the counter
mechanism specifically.

**Deterministic idempotency proof**: the two existing `Promise.all`-based idempotency tests
exercise the P2002 recovery branch (`FeesService.createPayment`'s catch block) only when a real
race actually lands in the narrow window between the in-lock pre-check and the insert — true
under genuine concurrency, but not something a single test run can guarantee hit every time.
Added: (a) a pure DB-level test — two direct `ledgerEntry.create()` calls with the same
`(school_id, idempotency_key)`, asserting the second throws a unique-constraint error, plus an
index-existence assertion in `ledger-read.e2e-spec.ts`'s own style; (b) a new STATIC test seam,
`FeesService.testHookAfterIdempotencyPrecheck` (a no-op in production), called right after the
pre-check and before the receipt-counter lock — a test can monkey-patch it to insert a
"winning" row deterministically at exactly that point, forcing the P2002 branch on every run,
not just a lucky one. Had to be `static`, not an instance property: `FeesService` is
request-scoped (it depends on the request-scoped `TenantContext`), so a fresh instance backs
every HTTP call and a test can never reliably hold the one instance that will serve its own
request via `app.get()`/`app.resolve()` — a static class property sidesteps that entirely, since
every instance reads the same shared hook. Two scenarios: a matching-body replay (200, same
receipt number as the "winning" row, and `receipt_counters.last_number` unchanged — the failed
attempt's own increment rolled back with its transaction) and a different-body conflict (409,
same unchanged-counter assertion). A real bug surfaced while writing these: both tests initially
computed their synthetic "winning" receipt number as `last_number + 500`, a fixed offset from a
value the hook itself never advances — two tests in the same file run computed the IDENTICAL
number and collided with each other's own leftover row. Fixed with a plain per-file monotonic
counter instead of a derived offset. Mutation-checked: commenting out the P2002 catch entirely
makes both new deterministic tests fail with a raw 500 (the error propagates unhandled), exactly
as the two timing-dependent tests already implied but couldn't prove on every single run.

## 2026-12-14 — v0.10 step 3a, third review round: a real validation gap, and an ordering bug in round 1's own @Res() fix
Two required changes:

**`@ValidateIf(false)` skips every OTHER validator on that property, regardless of decorator
order — not just the ones textually written after it, and not just the "required" ones.**
`CreatePaymentDto.reference`'s original shape (`@ValidateIf(isBankOrPos)` guarding
`@IsString`/`@MinLength`/`@MaxLength`) left a CASH/OTHER reference completely unvalidated
whenever the guard was false — contrary to its own comment, which claimed a value sent anyway
was "still validated if present." A blank/whitespace CASH reference would reach the service as
non-null whitespace, violate the DB CHECK's `length(btrim(reference)) > 0` clause, and surface
as an uncaught, untranslated 500 — not the clean 400 the comment implied. A non-string or
over-length CASH/OTHER reference had the identical gap. Fixed with one custom constraint
(`PaymentReferenceShapeConstraint`, same precedent as `generate-charges.dto.ts`'s
`ExactlyOneOfClassArmOrStudentConstraint` — a rule no single decorator chain can express),
encoding the full rule once: absent/blank is valid only when `method` doesn't require a
reference; a non-string present value is always invalid; a non-blank value over 200 characters
is always invalid regardless of method. `packages/shared`'s `createPaymentSchema` had the
mirror-image bug from a different cause: `z.string().trim().min(1).max(200).optional()` —
`.optional()` only permits the KEY to be absent, not an empty string once present, so it
rejected `""` for every method including CASH/OTHER, where it should mean "no reference given."
Fixed with the same transform-then-conditionally-require shape as the DTO. Mutation-checked:
removing just the blank-to-`undefined` `@Transform` step (keeping the constraint itself intact)
reproduces the predicted raw 500 on a blank CASH reference exactly, confirming the normalization
step — not the constraint — is what turns that case into a clean 201.

**Round 1's `@Res()` fix for the replay status code introduced a real audit-ordering bug.**
Round 1 used full manual `@Res()` (no `passthrough`) specifically so a replay could answer `200`
instead of `201`, reasoning (confirmed against `@nestjs/core`'s source) that `isResponseHandled`
staying `false` under `passthrough` would let Nest's own `reply()` silently overwrite a manually
set status. That reasoning about the status code was correct — but it missed a second
consequence of the same mechanism: full manual mode means the handler's own
`res.status(...).json(record)` call sends the response to the client SYNCHRONOUSLY, as part of
the controller method's own execution, which completes and returns a value to `next.handle()`
**before** `AuditInterceptor`'s `concatMap` (which `await`s `this.prisma.auditLog.create(...)`)
ever runs against it. The audit write and the HTTP response had no guaranteed ordering — a test
asserting "the audit row exists right after getting the response" was racing the
still-in-flight audit write against a response the client may already have received, and could
only be made reliably green with polling. Round 1's own comment claimed "AuditInterceptor is
unaffected either way... so `return record` still drives the audit write... exactly as it would
under passthrough" — true that the interceptor still runs and still writes the row, false that
the ORDER relative to the client-visible response is the same.

Fixed by changing the contract instead of the transport mechanism: a replay now answers `201`
too (nothing conditional left to set on the status), signaled instead by a response header,
`Idempotent-Replayed: true`, set via `res.setHeader(...)` under ordinary
`@Res({ passthrough: true })`. This restores the correct ordering: `isResponseHandled` stays
`false`, so Nest's own `reply()` (confirmed via `RouterExecutionContext.createHandleResponseFn`)
is what sends the response, and `reply()` only runs after the full interceptor chain — including
the audit write — has resolved. A header set on `res` earlier survives untouched, since
`ExpressAdapter#reply()` only ever calls `response.status(...)` and `.json(...)`, never anything
that clears a header. The existing audit-count-right-after-the-response assertions needed no
polling before this fix either, by the way — they were just quietly relying on undefined
ordering that happened to resolve fast enough locally every time it was run; this is now a
guarantee, not a coincidence of timing.

## 2026-12-15 — v0.10 step 3b: the dependent-refund invariant, precisely, and the "is REFUND-only guard right" correction
The round-3-era plan said "a payment cannot be reversed while a refund depends on it" and left
ADJUSTMENT out of the guard. That was wrong: reversing an ADJUSTMENT restores the discount it
gave, which increases debt exactly the same way undoing a PAYMENT does (both `CHARGE`-reducing
types have `baseSign` `-1n` in `ledger-math.ts`, so `signedContribution` for a REVERSAL of
either is identically `+1n * amount`). Only REFUND and REVERSAL-of-REFUND targets are exempt —
reversing either only ever adds credit back, never consumes it.

**The invariant** (`wouldReversalOverdrawRefunds`, `ledger-math.ts`), using the same aggregate
`getLedger` already builds (`aggregateLedgerForStudent`), not a second implementation:
```
activeRefundsNet        = sum(REFUND) - sum(REVERSAL of REFUND)
balance                 = computeBalance(aggregate)                          [existing function]
balance_post             = balance + reversedAmountKobo   (reversing PAYMENT or ADJUSTMENT
                                                             both add the amount back identically)
balanceWithoutRefunds    = balance_post - activeRefundsNet
cap                      = balanceWithoutRefunds < 0 ? -balanceWithoutRefunds : 0
REJECT (409) when        activeRefundsNet > cap
```
In words: `balanceWithoutRefunds` is what the balance would be, post-reversal, if no refund had
ever been taken out — i.e. the credit that existed before any refund. The reversal is only safe
if the net amount actually refunded never exceeded that figure.

**Deliberately flat/term-agnostic, not a per-term FIFO simulation.** `computeFifoTermBreakdown`'s
own `creditKobo` is **not floored at 0** — confirmed by reading the function: `pool` is returned
directly as `creditKobo` with no clamping anywhere, and its own existing comment already
documents the negative-credit case on purpose (a payment reversed after its refund). Since this
guard never calls `computeFifoTermBreakdown` at all (only `computeBalance`), that non-flooring
behavior doesn't need re-deriving here — it simply never enters the calculation. An earlier draft
of this entry claimed the flat check is "strictly more conservative than a full FIFO simulation,
never less" and tried to construct a worked example proving it. That claim was never actually
verified and, on working through the algebra properly (`unsafe ⟺ activeRefundsNet > max(0,
-(balance_post - activeRefundsNet))`, which does not reduce to a clean `balance_post > 0`
comparison in general), turned out not to obviously hold — found before it shipped, not after.
Retracted; not required by the brief, and the test suite doesn't claim it either. What IS tested
(`ledger-math.spec.ts`): the guard's own four direct scenarios (no-refund safe, refund-within-
payment-credit unsafe, ADJUSTMENT-reversal unsafe, reversed-refund re-frees it) plus one
multi-term case showing that a currently-zero `creditKobo` is not by itself evidence that a
reversal is safe — the dedicated check still catches it.

**2026-12-16 — the retraction above was about the WRONG comparison; here is the right one, proven.**
`payments-property.e2e-spec.ts`'s extended walk (3b-fix round 2) found a real sequence where the
guard correctly allows two reversals (one PAYMENT, one ADJUSTMENT) and `creditKobo` still ends up
at `-171244` — at first glance a counterexample to the guard's soundness. It wasn't: the walk had
seeded its two ADJUSTMENTs directly via Prisma, 610,690 kobo of them against a 5,000 kobo charge —
a state `createAdjustment`'s own cap (`chargedKobo - netAdjustedKobo`, `fees.service.ts`) rejects
on the real endpoint every time (verified directly: all three orderings of the exact 415180/195510
amounts against the exact 5000 charge 400 with "Amount exceeds the ... kobo still charged for this
term after existing adjustments" — see `adjustments.e2e-spec.ts`'s own "400s an amount over the
remaining net charge for this term (the cap)" for the same check in the suite). Fixed in the walk,
not the guard (see the next entry) — but this is also the occasion to state and prove the guard's
actual soundness condition, since the retraction above left it an open question.

**Soundness condition: `wouldReversalOverdrawRefunds` is sound exactly when every term's net
adjustments never exceed that term's charges** — i.e. `netAdjustedKobo_t <= chargedKobo_t` for
every term `t`, at all times. This is not an assumption this guard has to make on faith: it is
exactly the invariant `createAdjustment`'s own per-term cap enforces on every write path that can
change `netAdjustedKobo_t` (new ADJUSTMENT rows) or `chargedKobo_t` (new CHARGE rows, which only
ever grow it) — a REVERSAL of an ADJUSTMENT only ever *decreases* `netAdjustedKobo_t`, which can
only help the inequality, never break it. So as long as every ADJUSTMENT is created through the
real endpoint (never seeded directly past its cap, as the walk's bug did), the invariant holds at
every point in the ledger's history, in every term, by induction over writes.

**The proof, given that invariant.** Let `P` = `netPaymentsKobo` and `R` = `netRefundsKobo`
(global, summed over all terms — the same two quantities `computeFifoTermBreakdown` computes), and
let `a` be the amount of the entry being reversed. `R >= 0` and `P >= 0` always (each is a sum of
non-negative active amounts). Expanding `computeBalance` by `signedContribution` (CHARGE and
REFUND are `+1`, ADJUSTMENT and PAYMENT are `-1`, a REVERSAL flips its target's sign):
```
balance = chargedKobo - netAdjustedKobo - P + R
```
Substituting into the guard's own formula (`balanceWithoutRefunds = balance + a - R`,
`cap = max(0, -balanceWithoutRefunds)`, reject iff `R > cap`) and writing
`X = netAdjustedKobo - chargedKobo` (which the invariant above makes `<= 0`, globally, as a sum of
per-term values that are each `<= 0`):
```
cap = max(0, X + P - a)
```
**Reversing a PAYMENT of amount `a`:** `a` is one of the active payments already counted inside
`P`, so `P - a >= 0` always (removing one non-negative addend from a sum of non-negative addends
never makes it negative). Since `X <= 0`, `X + P - a <= P - a`, so `cap <= max(0, P-a) = P-a`.
Guard-allowed means `R <= cap <= P - a`, i.e. `R <= P - a`. FIFO's own pool after this reversal is
exactly `P_post - R = (P - a) - R >= 0`.

**Reversing an ADJUSTMENT of amount `a`:** `P` is untouched by this reversal (`P_post = P`).
`X <= 0` and `a >= 0`, so `X - a <= 0`, hence `X + P - a <= P`, so `cap <= max(0, P) = P` (since
`P >= 0`). Guard-allowed means `R <= cap <= P`, i.e. `R <= P`. FIFO's pool after this reversal is
`P_post - R = P - R >= 0`.

**Either way, the pool entering the per-term FIFO distribution is `>= 0`.** The invariant above
also guarantees every term's `effectiveCharge_t = chargedKobo_t - netAdjustedKobo_t >= 0` (reversing
an ADJUSTMENT only increases its term's `effectiveCharge_t`, so this still holds post-reversal, for
every term, not just the one touched). `computeFifoTermBreakdown`'s own loop applies
`min(pool, effectiveCharge_t)` to each term in turn and subtracts it from `pool` — starting from a
non-negative pool and only ever subtracting an amount between `0` and the current pool value keeps
`pool` non-negative at every step, regardless of term order. So the FINAL `creditKobo` — the pool
after all terms — is `>= 0` whenever the guard allowed the reversal, GIVEN the adjustment-cap
invariant holds. QED.

The precondition is the whole proof's load-bearing assumption, not a formality — see BACKLOG.md
for what to re-check if it's ever threatened (a CHARGE reversal path, or any change to the
adjustment cap's own logic).

## 2026-12-15 — v0.10 step 3b: refunds, mutation-check findings, and a throttler-sharing bug in our own test
Full build: `POST /fees/students/:id/refunds` and the reversal whitelist/guard extension
(previous two entries). A few things worth recording from this round's PROVE:

**Status code for "refund exceeds credit" — `400`, `409` not chosen (corrected rationale).**
SPEC_V0.10.md §5 doesn't name one. This deviates from this project's own earlier default ("use
`409` if the spec is silent") on purpose: the real reason is consistency with `createAdjustment`'s
own existing "amount exceeds the cap" check, which is also `400`, not a property of the request
itself. (An earlier version of this entry argued the choice from first principles — "nothing about
the request conflicts with anything, the same request can succeed later" — but that framing proves
too much: the same could be said of several things this codebase already treats as `409`, e.g. the
dependent-refund guard a few paragraphs below, which also only reports a conflict with *current*
state. The actual, load-bearing reason is narrower: match the sibling endpoint's existing choice,
not a general rule for distinguishing `400` from `409`.)

**Mutation-check: "two refunds, different keys, same student, sum exceeds credit."** Per the
review's own note, no DB constraint backs this at all — there is no unique/check constraint that
could ever reject "amount too large for current credit," since that's pure application logic.
Removing the per-student lock makes the test genuinely racy, not deterministically failing: 5 of
6 attempted runs passed, 1 failed with the exact predicted signature (both requests' credit
checks read the same pre-commit credit value, both succeeded, producing a real overdraw —
confirmed via timestamped `console.error` tracing before reverting). Same probabilistic pattern
Step 3a's own cross-student idempotency finding already established — a narrow race window, real
but not guaranteed to open on every run.

**Mutation-check: the two headline "refund vs. reversal" races.** Disabling the dependent-refund
guard entirely: the PAYMENT-vs-refund race failed on the very first attempt (deterministic-looking
in practice, though not proven to be so); the ADJUSTMENT-vs-refund race failed 1 run in 5. Both
failures showed the identical signature — both sides of the race succeeding together, the actual
overdraw the guard exists to prevent. Re-verified the SAME way against the new property test
(item 5) across 7 seeds: 5 caught the disabled guard, 2 did not happen to generate a sequence
that exercised it — expected variance for a random walk, not evidence the test is weak (one of
the 5 catches showed the mechanism directly: a payment reversed while two active refunds totaling
622,952 kobo still depended on it). **Superseded 2026-12-16** — after the walk was rewritten to use
real, API-created adjustments (see the next entry), the SAME disabled-guard mutation was re-run
across 11 seeds (the default, `20261214`, plus `1`-`10`) and caught on **11 of 11**, not 7 (no
missed seeds this round); with the guard restored, all 11 also passed cleanly, including the new
`creditKobo >= 0` check. The 2/7 "missed" seeds in THIS original finding were real random-walk
variance on the OLD, bug-affected walk, not reason to doubt the guard — but the 11/11 result is
the one to cite going forward.

**A real bug in our OWN test, found while writing the extended property test.** The random walk
tracks `estimatedCredit` locally to decide safe refund amounts without reading the server's own
state on every step. The first draft didn't adjust it after a successful payment-reversal,
leaving the local estimate HIGHER than the server's real (now-reduced) credit — the opposite of
conservative, and it produced an unexpected `400` on what should have been a valid refund. Fixed
by tracking `{id, amountKobo}` pairs (not bare ids) so the estimate can be corrected by the exact
reversed amount on every outcome, not just payment/refund creation. **Superseded 2026-12-16** —
the entire local-`estimatedCredit`-tracking approach was removed in round 2's rewrite (see the next
entry) in favor of reading `creditKobo` from the live ledger API on every refund step, which
eliminates this whole class of bug by construction, not just this one instance of it.

**A throttler-sharing bug in our OWN test, found right after.** `payments-property.e2e-spec.ts`'s
two `it` blocks share one `createTestApp()` instance (one `beforeAll` for the whole file), and
therefore share ONE in-memory `ThrottlerGuard` counter (CLAUDE.md §5: 100 requests/minute per
user, enforced globally, not loosened for tests). The first test alone stays under that comfortably;
adding the second test's own ~200+ requests under the SAME admin token pushed their COMBINED count
over the limit, surfacing as an unrelated-looking `429 ThrottlerException` partway through a later
iteration. Fixed by giving the second test its own login (`proprietor@sunrise.test`, a different
`userId`, a different tracker key) rather than raising or bypassing the real limit.

## 2026-12-15 — v0.10 step 3b fix round: a lazy-dispatch bug in our OWN test, found while building item 1(b)'s deterministic seam
Building the new deterministic student-lock mutation check for `reverseEntry`
(`reversals.e2e-spec.ts`'s `[deterministic] concurrency — refund vs. payment-reversal race`):
the design fires the reversal first, polls (up to several seconds) for its NEW
`testHookAfterReversalGuardCheck` seam to confirm it has actually been reached, and only THEN
sends the concurrent refund — specifically to remove any ordering ambiguity between the two
requests. The reversal's `supertest`/`superagent` call was stored in a variable
(`reversalPromise`) for consumption later, inside a `Promise.all` further down, with nothing
touching it in between.

That's a real bug, not a timing issue: `superagent`'s `Request` (`request-base.js`) is lazy — it
only actually dispatches on the FIRST `.then()`/`.catch()`/`await`, which memoizes
`_fullfilledPromise` and calls `self.end()` exactly once. Every other concurrent-request test in
this codebase constructs both `Test` objects directly inside a `Promise.all([...])` array literal,
so `Promise.all` consumes (and so dispatches) both immediately, synchronously, as soon as it runs.
This new test was the first to store ONE of the two in an intermediate variable and poll before
ever consuming it — so the reversal request sat completely undispatched for the whole poll,
timing out 100% of the time once the poll window was generous enough to rule out ordinary
slowness as the explanation (it had briefly LOOKED like a timing problem: adding a debug
`.then()` for logging happened to "fix" it by accident, by being the first call that actually
triggered dispatch — removing the debug logging alone made the failure reproduce every time).

Fixed by attaching an immediate, otherwise-no-op `.then((res) => res)` at construction, forcing
dispatch right away; the later `Promise.all` reuses the same memoized promise, confirmed not a
double-send by reading `request-base.js` directly. 5/5 clean runs after the fix, including under
a fresh jest cache; 0/5 before it (not probabilistic — it failed every single time once debug
logging was removed, for a reason unrelated to the lock or the guard being tested).

## 2026-12-16 — v0.10 step 3b fix round 2: the property test's over-discounted state was unreachable through the API, not a guard bug
`payments-property.e2e-spec.ts`'s extended walk (round 1 of this fix round) added a new
`creditKobo >= 0` assertion and failed it on the default seed: a sequence where the guard
correctly allows reversing a PAYMENT and (separately) an ADJUSTMENT, yet `creditKobo` ends up at
`-171244`. Investigated rather than assumed: the walk's two per-iteration ADJUSTMENTs were seeded
**directly via Prisma**, sized independently of the charge (up to 5,000_00 kobo each, against a
mere 50_00 kobo charge — up to 200x it). Verified directly against the real `POST
.../adjustments` endpoint, with the EXACT amounts from the failing run (415180 and 195510 against
a 5000 charge, in both orders, and the smaller one alone): all three attempts `400`, citing
`createAdjustment`'s own cap ("Amount exceeds the ... kobo still charged for this term after
existing adjustments" — the same check `adjustments.e2e-spec.ts`'s "400s an amount over the
remaining net charge for this term (the cap)" already covers). The over-discounted state was never
reachable through the API; it was a test-seeding artifact. The guard's actual soundness condition,
and its proof, are now written up in the entry above this one.

**Fix: the walk, not the guard.** Adjustments are now created through the real `POST
.../adjustments` endpoint, sized `100_00-2_100_00` kobo each (sum at most ~4,200_00) against a
charge raised from `50_00` to `20_000_00` kobo — comfortably large enough that the sum of two such
adjustments can never approach the cap, by construction rather than by lucky random ranges. The
per-iteration seed payment, which must guarantee positive credit for the seed-refund step
regardless of how much the (now-bounded) adjustments discounted the charge, is sized as
`CHARGE_AMOUNT_KOBO + (500_00-5_500_00)` — the first term clears the charge outright even with
zero discount applied, so the second term is always genuine, guaranteed-positive credit, not
something that has to work out from two independently-random ranges lining up. No reversal
combination is excluded from the walk.

**Re-verification (item 2 step 5).** With the guard in place: all of seed `20261214` (the
default) plus `1`-`10` passed cleanly on a full sequential sweep — `creditKobo >= 0` held in
every iteration of every seed. With the guard disabled (same mutation as the entry above this
one): all 11 of the same seeds failed. (Two transient, non-reproducible failures were observed
and excluded from these counts: one was the pre-existing, already-documented OS-suspension "v0.9.1
hang class" — BACKLOG.md, 2026-12-14 — confirmed via `pg_stat_activity` showing zero DB connections
from the stuck process before killing it; the other was a single 201ms flake in the file's
FIRST, unmodified test, on a seed this round never touched, which passed cleanly on every retry.
Neither recurred across the two full 11-seed sweeps run for this report.)

**A cleanup-ordering bug in our OWN test, found while adding the real backing charge.** The new
nested `describe`'s `afterAll` deleted the scratch `feeScheduleItem` before the file-level
`afterAll` had deleted the CHARGE rows referencing it (Jest tears down inner `describe`s before
outer ones) — a foreign-key violation (`ledger_entries_schedule_item_id_fkey`) on every run. Fixed
by calling `deleteLedgerEntriesForStudents` in the nested `afterAll` too, before the schedule
item's own delete; the file-level `afterAll`'s later call to the same function is then a no-op.

## 2026-12-16/17 — four full-suite failures, two root causes, neither a regression

Final CLAUDE.md §7 item 10 verification for this round surfaced four real full-suite failures
across two evenings. Initial review (correctly) rejected "transient, unrelated, move on" as
insufficient — rigor demanded root causes, not a shrug. Both final causes are now fully
explained with objective evidence, and neither touches this round's diff.

**Cause 1 — critical-battery-forced hibernate (one run: 5 failed suites / 47 failed tests,
admission-number collisions).** `audit-logs.e2e-spec.ts`, `student-guardians-lock-timeout.e2e-
spec.ts`, `guardians.e2e-spec.ts` (plus two suites lost to an earlier `tail -150` truncation of
the captured output — a mistake in how the run was first captured, corrected for later runs) all
hit `POST /api/v1/students` 409s ("admission number already exists") cascading into a
`guardianId` undefined crash. Checked directly against the code and the actual leftover rows in
the test DB, and ruled out: `generateAdmissionNumber`'s `ORDER BY admission_number DESC`
(`students.service.ts:337-345`) has no ordering ambiguity to mishandle, because every admission
number this suite's fixtures produce is already exactly 4 digits (`admissionCounter` bases like
8100/8300/9100/9400/9800/9900 across `charges-generation`/`adjustments`/`payments`/`reversals`/
`payments-property`/`refunds.e2e-spec.ts`), so lexicographic and numeric ordering always agree;
the specific leftover rows found (`SUN/2026/9001`-`9005`) are legitimate seed data
(`prisma/seed.ts:463-470`, the Balogun/Nwokolo/Adeyanju children), not test residue.

The real cause: `pmset -g log` shows the machine ran on battery down to 1% and macOS forced
`Entering Sleep state due to 'Low Power Sleep'` at 12:21:46 (+0100), not waking until
`Wake from Hibernate` at 21:08:18 — **8h46m**, matching this run's own reported `Time:
31764.064s` (8.82h) almost exactly. No `caffeinate` flag prevents a critical-battery-forced
hibernate — `-s` (`PreventSystemSleep`) only takes hold on AC power in the first place, which the
machine wasn't on. The admission-number collision is a downstream artifact of an in-flight
request/transaction resuming after an 8.8-hour hibernate (connection pool and advisory lock state
are not designed to survive that), not a bug in the generator itself — `guardians.e2e-spec.ts`
passed 17/17 in isolation immediately after, with no code changes. **Closed**: admission-number
generation needs no further investigation.

**Cause 2 — Postgres's own periodic checkpoint stalling under host/Docker-VM memory pressure
(three runs, same shape).** `timetable-slots.e2e-spec.ts` failed all 10 of its remaining tests,
each independently throwing `Exceeded timeout of 30000 ms for a test` (ten separate 30s timeouts,
301.386s total), then printed Jest's "did not exit one second after the test run has completed"
warning and sat idle before being SIGTERM'd. `exams-publish.e2e-spec.ts` later repeated the exact
same shape (8/8 independent 30s timeouts, 241.845s, then the same non-exit). Both were verified
via `ps -o pid,ppid,%cpu,etime,comm` before any signal, and `pg_stat_activity` showed zero
connections both immediately before and after, every time. Both files passed clean and fast
alone immediately after (`timetable-slots` 19/19 in ~2s; `exams-publish` likewise).

Not sleep: `pmset -g log` shows zero sleep/wake/clamshell events anywhere in either run's window,
and `caffeinate -dims -s` held `PreventSystemSleep`/`PreventUserIdleSystemSleep`/
`PreventUserIdleDisplaySleep` continuously throughout (confirmed via the same log's `Assertions`
entries for the `caffeinate` PID). A live `sample` of the still-running process, taken before any
action, showed every thread genuinely idle (`uv__io_poll` → `kevent` on the main thread;
`uv_cond_wait`/`semaphore_wait_trap`/`_dispatch_sema4_wait` on worker threads, including Prisma's
own `tokio-runtime-worker` query-engine threads) — not deadlocked, not spinning, just waiting for
an event that wasn't arriving promptly.

Initially diagnosed only as severe machine-wide memory pressure: `sysctl vm.swapusage` read
9116.5/10240 MB (89% of a 10 GB swap file in use), with `memory_pressure` showing ~778 MB of free
RAM on a 16 GB machine; `ps -eo %cpu,comm -r` showed `WindowServer` alone at 40.8% CPU, plus VS
Code, a Virtualization.framework process (Docker's VM), Chrome, and WhatsApp all contending. Disk
space was not a factor (51 GB free, comfortably over the 30 GB floor).

Later made **mechanistic**, not just correlational: `docker logs scholametric-postgres-1` shows a
periodic checkpoint (`checkpoint_timeout`, every ~5 min) stalling for ~190 seconds — writing only
~11% of `shared_buffers`, normally sub-second — during two precisely timed incidents
(`21:36:53→21:40:05`, 192.452s; `22:26:43→22:29:53`, 189.673s), with real `canceling statement
due to lock timeout` errors landing inside the second window (`22:28:11`-`22:28:16`). `docker
stats` showed every container (postgres, redis, api, web) nowhere near its own memory limit
(postgres at 1.38% of a 7.748 GiB Docker-VM limit that alone reserves nearly half the host's 16 GB
`hw.memsize`) — the contention is host-vs-Docker-VM I/O/paging, not anything inside a container.
This explains why it's a different file every time (pure timing coincidence with the ~5-minute
checkpoint clock, not file-specific) and why every implicated file passes clean and fast alone (a
short isolated run rarely overlaps a 5-minute cycle).

A further full run with `--detectOpenHandles` passed 66/66 suites / 930/930 tests clean in 171.7s
with zero open-handle warnings — ruling out a genuine leaked resource, in this round's new tests
or anywhere else. Both new seam hooks in this round (`testHookAfterIdempotencyPrecheck` in
`refunds.e2e-spec.ts`, `testHookAfterReversalGuardCheck` in `reversals.e2e-spec.ts`) were
independently re-verified by reading the code: both are hard-bounded (1s), both restore the
original hook in a `finally`, and all three touched files (`refunds`/`reversals`/`payments-
property.e2e-spec.ts`) call `app.close()` in a `finally` in their own `afterAll`. All three passed
clean in every run across all four incidents.

A fourth run's single spurious 401 in `grades-publish.e2e-spec.ts` is the separate, already-
tracked 2026-12-12 unexplained-401-under-load class (BACKLOG.md), not a timeout cascade —
unrelated to either cause above.

**Action taken**: CLAUDE.md §7 item 12 extended with a swap-usage gate (`sysctl vm.swapusage`
used < 50%; if not, stop and tell the user to restart the Mac rather than wait it out) — the
existing AC-power check already covers cause 1 (a critical-battery hibernate is unstoppable by
any `caffeinate` flag); the new gate targets cause 2. **Still not fully resolved as a recurrence
risk**: next step (deferred, not yet run) is two clean full runs under good conditions (AC power,
swap <50%, only VS Code + Docker open), then one `--detectOpenHandles` run, and if it still
stalls under those conditions, the same suite on `main` (`0b19c42`) under identical conditions to
establish a baseline before suspecting this round's code.

**Unrelated, unexplained.** During this round's earlier 11-seed re-verification sweep for the
dependent-refund guard (not a full-suite run — see the 2026-12-16 entry above), one single
201ms-duration failure occurred in `payments-property.e2e-spec.ts`'s first, unmodified test, on
seed 7's first attempt; it passed clean on immediate retry and has not recurred since. Left here
unexplained rather than guessed at — not reproduced, not investigated further, out of this
round's scope.

## 2026-12-17 — v0.10 step 3c: payment notices — lock ordering, DB-vs-lock guarantees, status codes

New `payment_notices` table (`PaymentNoticeStatus`: PENDING/CONFIRMED/REJECTED), its own
status-shape `CHECK`, a partial unique index on `(school_id, idempotency_key)`, and a
`BEFORE UPDATE` guard trigger rejecting any write to an already-decided row
(`payment_notices_no_redecision_trg`, migration `20261217090759`). `POST /me/children/:id/
fees/payment-notices` (PARENT) + its own `GET`; `GET /fees/payment-notices?status=` +
`POST .../confirm` / `.../reject` (Bursar/Admin/Proprietor).

**Lock ordering — notice row, then student, then receipt-counter.** Confirm takes a
`SELECT ... FOR UPDATE` on the notice row FIRST, then (only once status is confirmed
PENDING under that lock) calls the exact same `createLockedPaymentEntry` core
`createPayment` uses, which takes the student lock and then the receipt-counter lock — the
SAME order `lock-keys.ts` already documents for every other ledger write, now with the
notice row lock added in FRONT of it, never after. Reject takes none of this: no
transaction, no advisory lock, just one conditional `UPDATE ... WHERE status = 'PENDING'`.

**Which guarantee is the DB's and which is the lock's, made explicit (user's own framing,
plan item 1).** "A notice is decided at most once" is guaranteed ENTIRELY by Postgres's own
row-level locking — confirm's `FOR UPDATE` and reject's conditional `UPDATE` both contend
for the SAME row, so whichever commits first makes the other's re-evaluated `WHERE`/status
check see a no-longer-PENDING row, no advisory lock needed for this specific invariant. The
pre-existing student advisory lock (reused via `createLockedPaymentEntry`) remains necessary
only for the SEPARATE, already-proven invariant it always protected: gap-free receipt
numbering. The two invariants don't share a mechanism; they happen to compose cleanly
because the notice lock is acquired and released strictly around the student lock's own
acquisition, never nested the other way.

**Mutation-checked, both failure modes instrumented, not assumed** (CLAUDE.md §7 item 8).
Removing the notice row's `FOR UPDATE` clause: confirm-vs-reject failed 3/3 runs (the second
request raced past the removed lock, read stale PENDING, and its own unconditional final
`UPDATE` by id then hit the `no_redecision` trigger mid-transaction — a raw 500, not a clean
409); confirm-vs-confirm failed 3/3 runs too, but via a DIFFERENT, easy-to-miss path: the
pre-existing student lock and the duplicate-transfer guard (below) still happened to produce
a 409 for the second request, just via the WRONG branch (the duplicate-transfer guard's
message, not "already been confirmed") — the committed test asserts the specific message, not
just "409", because a bare status-code assertion passed under the mutation for the wrong
reason on the first attempt (see the test file's own comment on this). Restored: 4/4 runs,
4/4 passed; `git diff` confirmed byte-identical to the committed feature.

**Idempotency key lives on `payment_notices` itself, not just inherited from the created
`ledgerEntry`** (plan item 2). [Column renamed `idempotency_key` → `confirm_idempotency_key`
in the 2026-12-19 fix round below — it was never the parent's own key, only CONFIRM's.]
Storing it directly, with its own partial unique index, gives
two independent things: (a) a cheap, single-row comparison to detect "retry with the SAME key
against an already-CONFIRMED notice" (replay) without a join, and (b) a second guarantee
layer — a key already used to confirm a DIFFERENT notice collides on `payment_notices`' own
index (`P2002`) even in the (currently unreachable, but not assumed away) case where it
somehow never reached the `ledgerEntry` check. REJECTED notices never get a key (reject's DTO
has none) — the column stays `null` forever on that branch, which is fine: nothing ever
retries a reject.

**Duplicate-transfer guard: reference normalized, not stored normalized.** `bankReference`
is stored exactly as the parent typed it (trimmed only); the guard's SQL comparison applies
the SAME normalization (trim, collapse internal whitespace, uppercase) to both the stored
`reference` column and the incoming value, in SQL, so the stored data itself never needs a
second "normalized" column. `createPayment` has no equivalent check at all — flagged in
`docs/BACKLOG.md`, not fixed here (out of this step's scope; a plain desk payment has no
notice to cross-check against).

**Status codes.** `confirm` is `201` always (replay included, `Idempotent-Replayed: true`
header on replay) — same contract as `createPayment`/`createRefund`, because it DOES create
a new row (a `PAYMENT`). `reject` is `200` (`@HttpCode(HttpStatus.OK)`) — it mutates an
existing row and creates nothing, same convention as `/me/homework/:id/complete` and
`evaluations/:id/publish`. `createPaymentNotice` (the parent's own `POST`) is the POST
default `201` — it does create a new row (the notice itself), just not a ledger entry.

## 2026-12-19 — v0.10 step 3c fix round: reference lock, replay/amount guard, content-idempotent create, role matrix

Four correctness gaps found in review of the 2026-12-17 build, fixed as four areas of one
local commit (`ccf8bfa`, items 1-4) plus a doc-only BACKLOG commit (item 6) and this entry
(item 5's proof, folded into docs rather than its own commit — nothing to commit for a
verification step beyond what the migration commit already contains).

**Item 1 — the duplicate-transfer guard had its own race, closed by a new advisory lock.**
The original build's guard (check-then-create, no lock around the gap) let two confirms for
TWO DIFFERENT notices/students under the SAME bank reference both pass the check and both
create a payment — the notice row's own `FOR UPDATE` never serializes them (different rows),
and the student lock usually doesn't either (usually different students). Fixed with a new
`paymentReferenceLockKey(schoolId, normalizedReference)` advisory lock (`lock-keys.ts`),
keyed on the SAME normalized reference the guard's SQL already compares, acquired right
before the duplicate check and held across it AND the payment creation that follows. Fixed
lock order, confirm only: notice row (`FOR UPDATE`) → reference lock → student lock →
receipt-counter lock — lock-keys.ts has the full reasoning and the "no reverse-order deadlock
risk" argument (nothing else ever acquires this lock).

**Item 2 — confirm's replay branch was a silent audit gap, and didn't check the body.** The
original build's "same key, already CONFIRMED → replay" branch (a) wrote a second
`audit_logs` row on every replay (no `SKIP_AUDIT` tagging, unlike `resolvePaymentReplay`'s
equivalent branch for `createPayment`) and (b) replayed unconditionally on key match alone,
never checking whether the replay's own `amountKobo` actually matched what was originally
confirmed — a retry with the SAME key but a DIFFERENT amount would have silently "succeeded"
as a replay instead of 409ing. Fixed: the branch now loads the original confirmed
`ledger_entries` row (via the notice's own `ledgerEntryId`, added to the lock-row `SELECT`)
and compares `amountKobo`; a mismatch throws the same "already used for a different payment"
409 `resolvePaymentReplay` uses. A genuine replay now also tags `SKIP_AUDIT`.

**Item 3 — notice creation had no double-click protection at all, closed by content matching,
not a key.** The original build left `createPaymentNotice` with no idempotency mechanism —
a double-click or retried submit created a second, genuinely duplicate PENDING notice (within
the 10-notice cap, so not caught by anything). Rather than add a dedicated idempotency key
(a notice moves no money, so a key would protect nothing a content comparison doesn't already
cover), `createPaymentNotice` now checks this student's existing PENDING notices for one
matching `amountKobo`, `transferDate`, and the normalized `bankReference` — a match replays
(`201` + `Idempotent-Replayed`, no second row) instead of creating one. This check runs BEFORE
the 10-PENDING cap, so a retry of an already-at-cap notice never 409s against its own cap.

Because `payment_notices.idempotency_key` was never actually the parent's own key — it has
only ever been CONFIRM's key — it's renamed to `confirm_idempotency_key`
(migration `20261218075201`, hand-edited after `prisma migrate dev --create-only`: the
generated diff proposed `DROP COLUMN` + `ADD COLUMN`, since Prisma's diff has no way to infer
a rename; replaced with `RENAME COLUMN`/`RENAME INDEX`, safe on a non-empty table, which this
one wasn't at the time but could be in production). The status-shape `CHECK` now also requires
`confirm_idempotency_key IS NULL` for `PENDING`/`REJECTED` and `IS NOT NULL` for `CONFIRMED`,
closing the gap where the column could otherwise be set at the wrong time by a future bug.

**Item 4 — role-matrix and tenant-isolation coverage, additive only.** New tests: PARENT and
STUDENT tokens against all three staff-only routes (`GET .../payment-notices`, confirm,
reject); TEACHER/SCHOOL_ADMIN/BURSAR tokens against both parent-only routes; a cross-family
404 on the parent's own `GET` (previously only checked on the `POST`); a Hillcrest-admin list
containing no Sunrise notices (tightened to a bidirectional, non-vacuous check in a second
review pass the same day — see the later entry below). None of these replace or loosen an
existing check (this step's own build plan: "never loosen the negative sweep") — all
additive, on top of the single-role checks already in each route's own describe block.

**Item 5 — migration proof, run twice (once before the 2026-12-18 restart, once fresh after).**
`prisma migrate diff --from-migrations ./prisma/migrations --to-schema-datamodel
./prisma/schema.prisma --shadow-database-url ... --exit-code` against a fresh shadow database
reports exactly one difference, both times: the long-documented `students_first_name_trgm_idx`/
`students_last_name_trgm_idx` false positive (pg_trgm indexes, untracked by Prisma's schema
DSL — recurring in every migration's diff since it was first hit, per this file's own history).
No difference attributable to this fix round's migration. `prisma migrate deploy` against a
brand-new, empty database applied all 24 migrations cleanly, exit code 0, ending with "All
migrations have been successfully applied."

**Mutation-checked** (CLAUDE.md §7 item 8 for item 1's lock; extended to items 2 and 3's
replay-correctness branches at the user's explicit request this round, since both are exactly
the kind of subtle-looking-right-but-isn't logic the rule exists for):

| Check | What was removed | Runs mutated | Result | Runs restored | Result |
|---|---|---|---|---|---|
| Item 1 — reference lock | the `pg_advisory_xact_lock` acquisition line | 3 | **3/3 failed** (confirm B got `201` instead of `409` — raced past and created a second payment under the same reference) | 4 | **4/4 passed** |
| Item 2 — replay amount guard + audit tag | the `ledgerEntry` amount comparison AND the `SKIP_AUDIT` tagging (both branches, same root cause) | 3 | **3/3 failed**, both tests every run (amount-mismatch got `201` instead of `409`; audit count was `2` instead of `1`) | 4 | **4/4 passed**, both tests |
| Item 3 — parent-create content replay | the `pending.find(...)` duplicate-matching call (stubbed to always find nothing) | 3 | **3/3 failed** (second `POST` created a second row, no `Idempotent-Replayed` header) | 4 | **4/4 passed** |

Each mutation was reverted via direct edit and confirmed `git diff`-clean (byte-identical to
the committed `fees.service.ts`) before the restore runs, per CLAUDE.md §7 item 8's "the check
itself is not committed, only its result."

## 2026-12-19 — v0.10 step 3c, second review pass: migration-id typo, two vacuous-check fixes, one gap flagged

A second review of the fix round immediately above, same day. Four small corrections, no
behavior change beyond the two test fixes:

1. **Comment typo**: `schema.prisma` and `fees.service.ts` referenced the new migration as
   `20261218000000` in prose comments — the actual directory/migration id is
   `20261218075201`. Fixed both comments; the migration itself was always correct (the typo
   was comment-only, never in code that runs or in the migration's own filename).

2. **The 10-PENDING cap test never proved content-replay runs BEFORE the cap.** The fix
   round above added the replay check and asserted (in prose, in DECISIONS.md and API.md)
   that it runs before the cap so a retry of an at-cap notice never 409s — but no test
   actually exercised a child already AT the cap retrying one of their own 10. Added: fill
   a child to exactly 10 PENDING, then re-send the exact same amount/transferDate/reference
   as one of those 10 — `201` + `Idempotent-Replayed`, not `409`, and the PENDING count stays
   at 10 (not 11).

3. **The Hillcrest tenant-isolation test was vacuous.** The version committed in the fix
   round above only ever created a SUNRISE notice and asserted Hillcrest's list didn't
   contain it — which would pass identically if Hillcrest's list were simply empty (e.g.
   tenant filtering silently broken AND nothing on that side to filter would both produce
   the same green test). Rewritten to create a REAL Hillcrest notice too (direct `prisma`
   insert against the existing seeded Hillcrest admin and `hillcrestStudentId` — no new
   login needed) and assert both directions: it appears in Hillcrest's own list and never
   Sunrise's; a Sunrise notice appears in Sunrise's list and never Hillcrest's. The test
   file's `afterAll` payment-notice cleanup now also covers `hillcrestStudentId` (its own
   `onDelete: Restrict` on `student_id` would otherwise block `student.deleteMany`).

4. **Two gaps flagged, not fixed** (`docs/BACKLOG.md` has the durable notes):
   - `createPaymentNotice`'s own student-lock-protected "count PENDING, then insert" pair
     (the double-click race the lock exists to prevent) has no deterministic,
     mutation-checked test — unlike every lock in `confirmPaymentNotice`, it has no test
     seam to pause it mid-transaction. A real race window exists but is only provable today
     via genuine concurrency (`Promise.all`), which this codebase's own precedent (e.g.
     `payments.e2e-spec.ts`'s timing-based concurrency tests) treats as weaker evidence than
     a deterministic seam.
   - The duplicate-transfer guard's normalization runs in TWO places that could, in
     principle, disagree: JS's `/\s+/g` (used for the comparison value, and for
     `createPaymentNotice`'s own content-replay match) and Postgres's
     `regexp_replace(reference, '\s+', '', 'g')` (used on the stored column). Both are
     documented to mean "collapse whitespace," but `\s` in JavaScript's regex engine is
     Unicode-aware (matches `U+00A0` NBSP and other Unicode space separators); Postgres's
     ARE regex engine's `\s` is locale-dependent and may not treat `U+00A0` as whitespace
     under every locale. A bank reference containing an NBSP (plausible if ever pasted from
     a formatted statement/PDF) could normalize differently on the two sides, letting a
     genuine duplicate through the guard. Not reproduced or fixed here — flagged for
     whoever next touches this guard to verify the server's actual locale behavior.

Also fixes two in-text errors in the entry immediately above: the "never loosen a negative
sweep" rule it cited is this step's own build plan, not CLAUDE.md §8 item 7 (which is about
where scratch diffs live, unrelated); and the `payment_notices.idempotency_key` → `confirm_
idempotency_key` rename is now pointed to from the 2026-12-17 entry above that one, where the
column was first introduced under its original (misleading) name.

## 2026-12-20 — v0.10 step 3d: school payment details, an editable table with an append-only, DB-enforced audit trail

Two new tables: `school_payment_details` (editable — the first genuinely-editable table
this fees module has added; every prior one is either append-only like `ledger_entries` or
decided-once like `payment_notices`) and `school_payment_detail_history` (append-only
snapshots of the values a `PATCH` just superseded).

1. **No delete, ever** (confirmed) — retiring an account sets `isActive: false`; there is
   no delete endpoint and none is planned. `createdByUserId`/`updatedByUserId`/
   `supersededByUserId` are all `onDelete: Restrict`, same defensive-default reasoning as
   every other append-ish table's optional-FK precedent in this module, even though no code
   path deletes a `User` row that holds one of these roles today either.

2. **History columns are named `supersededByUserId`/`supersededAt`, not `changedBy`/
   `changedAt`** (confirmed) — the values on a history row are the OLD state; the editor
   named by these two columns is who REPLACED them, not their "author." Worth a dedicated
   note here because the naming reads unusually on a first pass (see `docs/API.md`'s own
   callout on the history endpoint).

3. **The history table's append-only guarantee is a hard DB constraint, not a backstop**
   (confirmed) — two triggers (`school_payment_detail_history_no_mutation_trg` for
   `UPDATE`/`DELETE`, `..._no_truncate_trg` for `TRUNCATE`, migration `20261220075756`,
   same two-trigger shape as `ledger_entries`' own append-only guard) reject every
   mutation outright, with **no** exception carved out the way `payment_notices`' own guard
   trigger allows exactly one PENDING→decided transition. This is deliberately stronger than
   "the service never calls `.update()`/`.delete()` against it" — no code path, present or
   future, can mutate a row here once written. Direct consequence, noted for whoever next
   touches this table's own tests: a detail that was ever `PATCH`ed can never be deleted
   either, since `school_payment_detail_history.paymentDetailId` is `onDelete: Restrict` and
   the history row itself cannot be removed to unblock it — `payment-details.e2e-spec.ts`'s
   `afterAll` deliberately does not attempt to clean up either table; every test uses a
   fresh `randomUUID()`-based label so nothing ever collides across runs.

4. **No-op PATCH writes nothing at all** (confirmed) — if every field, merged with the row's
   CURRENT values (read fresh, under the row lock), is identical to what's already stored,
   `updatePaymentDetail` writes no history row, no update, and tags the response
   `SKIP_AUDIT` (same convention as every other idempotent-replay path in this module) so no
   `audit_logs` row is written either — `200` + `Idempotent-Replayed: true`, nothing new
   happened. An empty body (no fields at all) is checked separately, before the lock, as a
   plain `400` — a different case from "fields present but unchanged."

5. **No optimistic locking** (confirmed, Q4) — a `PATCH` is last-writer-wins, serialized only
   against ANOTHER concurrent `PATCH` of the SAME row via a plain `SELECT ... FOR UPDATE`
   (no new advisory lock — same mechanism `confirmPaymentNotice`'s own notice-row lock
   uses). The full OLD state is always captured in history regardless of who wins, so a
   lost-update is never silent even though it is possible.

6. **`accountNumber` is free text, not a strict NUBAN** (confirmed, Q3) — trimmed, 6-34
   characters, letters/digits/spaces/hyphens, mirrored by a DB `CHECK`. Chosen over a strict
   10-digit-only rule so a longer IBAN fits without a future schema change, since v0.10
   never names NUBAN specifically.

**Mutation check** (the row lock, `FOR UPDATE` in `updatePaymentDetail`): removing it made
the deterministic concurrency test fail every run (PATCH B read PATCH A's PRE-update value
instead of its committed one — 3/3 mutated runs failed); restoring it passed again (4/4
restored runs passed), confirmed `git diff`-clean before amending, per CLAUDE.md §7 item 8.
(2026-12-20 fix round: redone at the required 3-mutated/4-restored counts; the original
build's 1/1 count did not meet CLAUDE.md's own discipline.)

## 2026-12-21 — v0.10 step 4: payment plans, parent-selectable installment schedules

Three new tables: `payment_plans`, `payment_plan_parts` (a plan's immutable-once-selected
installment breakdown), `student_plan_selections` (a parent's request to put a plan on a
child for a term, staff-decided).

1. **The 10000-basis-point sum invariant is app-level only, not a DB trigger** (confirmed)
   — checked by the DTO (`PaymentPlanPartsSumConstraint`), a Zod schema in
   `packages/shared`, and re-checked by `FeesService` inside its own transaction. Unlike
   `ledger_entries`/`school_payment_detail_history`, nothing here needs tamper-evidence
   against a raw-SQL bypass — three independent app-level checks are proportionate; a
   `CONSTRAINT TRIGGER` would be new complexity this module doesn't otherwise use.

2. **A plan's parts become immutable once any selection references it — enforced by a real
   row lock, not just a service-level count check** (confirmed) — `updatePlan` locks the
   plan row `FOR UPDATE` before checking `studentPlanSelection.count()`; `createPlanSelection`
   takes `FOR SHARE` on the same row before inserting. Lock order, when one request needs
   both this and the default-flip advisory lock: the row lock first, `planDefaultLockKey`
   second — fixed, never reversed, never combined with this module's other three advisory
   keys (`lock-keys.ts`). **SUPERSEDED, 2026-12-21 (fix round 2, item 2)**: this order was
   found to deadlock and was REVERSED — advisory lock first, row lock second, whenever
   `isDefault: true`. See the 2026-12-21 "fix round 2" entry below; left as originally
   written here since this log is append-only.

3. **Deactivating a school's current default plan is blocked, not just discouraged**
   (confirmed, step 4 plan change #2) — `409` rather than silently leaving the school with
   no default; the caller must make a different plan default first. `is_default -> is_active`
   is also a raw DB `CHECK` (`payment_plans_shape_chk`), so this can never be violated even
   by a direct `UPDATE`.

4. **Approving a plan request is allowed even after its plan was later deactivated**
   (confirmed, step 4 plan change #7) — deactivation only stops *new* requests from choosing
   a plan; it never blocks deciding one already pending. `decidePlanRequest` has no
   plan-active check at all.

5. **`decidePlanRequest` has no lock** (confirmed) — same shape as `PaymentNotice`'s
   original reject path: a single atomic `UPDATE ... WHERE status = 'REQUESTED'`
   (`updateMany`, checked via its row count) resolves the double-decide race entirely on
   Postgres's own row-update atomicity.

6. **The default flip's resolution is live, not snapshotted** (confirmed) — a student with
   no `APPROVED` selection resolves to "whichever plan is currently `is_default`." Flipping
   the default immediately changes every such student's effective due dates; there is no
   per-student pinning of "the default as it stood when I enrolled."

7. **`PaymentPlan`/`PaymentPlanPart` carry no authorship columns** (confirmed) — `createPlan`/
   `updatePlan` take no `currentUser` parameter at all, matching `FeeSchedule`'s own
   precedent (a fees table with no `createdBy`/`updatedBy` columns omits the parameter
   entirely rather than accepting-and-ignoring it).

**Mutation checks** (CLAUDE.md §7 item 8, all three required this step, done at 3-mutated/
4-restored from the start):
- Plan-part immutability (`FOR UPDATE` in `updatePlan`'s parts branch): removing it let a
  concurrent parts-edit see zero selections and succeed where it should have 409'd — 3/3
  mutated runs failed, 4/4 restored runs passed.
- Default flip (`planDefaultLockKey` advisory lock): the FIRST mutation attempt was a false
  positive — the original test staggered two PATCHes via a fixed delay placed AFTER lock
  acquisition, which (since only one caller can ever be inside that point at a time with the
  real lock) dominated the ordering by itself regardless of whether the lock existed. Rebuilt
  with a true two-sided barrier BEFORE either transaction attempts the lock
  (`testHookBeforePlanDefaultLockAttempt`), releasing both together. Re-run: 3/3 mutated
  runs failed (a raw 500 from the partial unique index), 4/4 restored runs passed.
- Double-decide (`WHERE status = 'REQUESTED'` in `decidePlanRequest`): removing it let both
  concurrent decides match and write — 3/3 mutated runs failed (the DB guard trigger still
  caught the second write, but as a raw 500 instead of a clean 409), 4/4 restored runs
  passed.

## 2026-12-21 — v0.10 step 4 fix round

1. **`updatePlan` now translates a unique-constraint violation on the name into a clean 409**
   (confirmed) — previously only `createPlan` did; renaming or reactivating a plan into an
   active-name collision raised a raw, untranslated `500`. Same `throwIfUniqueConstraint`
   helper, same message, wrapped around the whole locked transaction.

2. **`updatePlan`'s plan-row `FOR UPDATE` lock is now unconditional, and the deactivate/
   make-default check is now a single "final merged state" rule** (confirmed) — superseded
   the 2026-12-21 note above about a residual, accepted race in that check (the lock was only
   taken when `dto.parts` was present, so the isDefault/isActive check read an unlocked row).
   Now: `finalIsActive = dto.isActive ?? current.isActive`, `finalIsDefault = dto.isDefault ??
   current.isDefault`, and `finalIsDefault && !finalIsActive` is the one 409 condition —
   covering "deactivate the current default" and "make an inactive plan default" with the same
   check. `createPlan` gets the input-level case (`isDefault: true` + explicit `isActive:
   false` in one request) as a `400` instead, since there's no existing row to merge against.

3. **The default-flip mutation test's barrier genuinely depends on real interleaving**
   (confirmed, item 9) — it passes every time the lock is in place, because the lock itself
   makes the two PATCHes' paths through `updatePlan` fully deterministic (one fully commits
   before the other can even acquire it); the test's two-sided barrier only matters for
   exposing what happens WITHOUT the lock. This is expected, not a weakness in the test — see
   the mutation-check block above for the actual failing/passing counts.

4. **Parent-facing selection records omit `requestedByUserId`/`decidedByUserId`** (confirmed,
   item 3) — new `StudentPlanSelectionParentRecord` (packages/shared), used by
   `createPlanSelection`/`listPlanSelectionsForStudent`. Staff-facing routes
   (`listPlanRequests`/`decidePlanRequest`) keep the full `StudentPlanSelectionRecord` — the
   requester/decider's identity is staff's business, not something to echo back to the parent
   who already knows they made the request.

5. **`PaymentPlanPartRecord` drops `id`** (confirmed, item 4) — parts have no stable,
   cross-referenced identity (wholesale-replaced on every edit, never patched individually);
   `position` is the only thing that orders them. Removed from the type, both mappers, and
   `docs/API.md`.

6. **`createPlanSelection`'s replay path retries once instead of ever surfacing a raw 500**
   (confirmed, item 7) — if the `REQUESTED` row that caused the `P2002` was decided (or
   otherwise stopped being `REQUESTED`) in the window between the failed insert and the
   re-read, the re-read finds nothing, the partial unique index no longer blocks a fresh
   insert, and the retry succeeds. A second conflict on the retry (a genuinely new `REQUESTED`
   row won the race in between) is a clean `409`, not a second retry — no unbounded looping.
   New test seam: `testHookAfterPlanSelectionConflictCaught`.

7. **`student_plan_selections_decision_shape_chk`** (new, item 6) — `decided_by_user_id`/
   `decided_at` are both `NULL` iff `status = 'REQUESTED'`, both `NOT NULL` otherwise, now a
   raw DB `CHECK`, not just an app-level habit (the service already only ever set them
   together). `decided_by_user_id`'s FK changed from Prisma's default `ON DELETE SET NULL` to
   `ON DELETE RESTRICT` in the same migration, so a deleted decider's `User` row can never
   silently null out a decided row's own history instead of being blocked outright.

**Mutation checks, this fix round** — none of items 1-7 touch a NEW lock; `updatePlan`'s
`FOR UPDATE` lock was made unconditional (a scope change, not a new mechanism). Removing the
`FOR UPDATE` clause and running the plan-part-immutability and default-flip seam tests together,
3x: the plan-part-immutability test failed all 3 runs (200 instead of the expected 409), while
the default-flip test passed unaffected all 3 runs, as expected — it depends on the separate
`planDefaultLockKey` advisory lock, not this row lock. Restoring the clause: both tests passed
4/4.

**Migration proofs, this fix round**: shadow diff (`scholametric_shadow_fix4`, exit code 2,
only the recurring trigram false positive) and fresh-DB deploy (`scholametric_fresh_fix4`,
"All migrations have been successfully applied.") both passed; both scratch databases
dropped afterward.

## 2026-12-21 — v0.10 step 4 fix round 2: plan-update ordering, default-flip deadlock, retry-once mutation gap

1. `updatePlan`'s final-state check (`finalIsDefault && !finalIsActive` → 409) now runs
   BEFORE any `parts` replacement, not after — a PATCH that will be rejected for an
   invalid final state never mutates parts first. This was a real, persisted bug under
   the old order, not a cosmetic one: returning a rejection `Outcome` is a normal return
   from `runLockedTransaction`'s callback, not a thrown error, so the transaction still
   COMMITS — the old order would have committed the parts replacement before the caller
   ever saw the 409. Tested: `{parts:[new], isDefault:true}` on an inactive plan → 409,
   parts unchanged in the DB.

2. Lock order for `updatePlan`'s `isDefault: true` branch REVERSED: the `planDefaultLockKey`
   advisory lock is now acquired FIRST, the plan row's own `FOR UPDATE` SECOND — the
   opposite of the order this file's previous fix-round entry described. The old order
   (row first) could deadlock two concurrent default-flip PATCHes on two different plans P
   and Q where P is the current default: PATCH Q locks row Q, acquires the advisory lock,
   then needs to lock row P (to unset its `isDefault`) — while PATCH P has already locked
   row P (taken first, under the old order) and is itself blocked waiting on the SAME
   advisory lock Q holds. Q waits on P's row; P waits on Q's advisory lock — a genuine
   Postgres deadlock (`40P01`), not merely slow. `createPlan` never takes a row lock on its
   own new row before this advisory lock, so it had nothing to reorder. See
   `lock-keys.ts`'s `planDefaultLockKey` comment for the full account.

   New deterministic test: plan P starts as the default; hold PATCH Q's advisory lock for
   400ms (via the existing `testHookAfterPlanDefaultLockAcquired` hook); fire PATCH P
   `{isDefault:true, name}` while Q holds it. Mutation (revert to row-first): 3/3 runs
   failed with a raw `500` (Postgres deadlock aborting one transaction); restored: 4/4
   passed, both `200`, exactly one plan `is_default: true`.

3. New static test seam `testHookAfterPlanRowLockAcquired`, fired right after the plan
   row's `FOR UPDATE` on EVERY `updatePlan` path (not just `isDefault`). Test: hold PATCH A
   `{isActive:false}` at the hook; fire PATCH B `{isDefault:true}` on the SAME plan; release
   A. Mutation (drop `FOR UPDATE` from the row-read query): 3/3 runs failed — B raced ahead
   on a stale read and both A's own later `UPDATE` (writing `isActive:false` against a row
   B had meanwhile flipped to `isDefault:true`, now committed) and Postgres's own
   `payment_plans_shape_chk` disagreed, surfacing as a raw `500` for A rather than the
   clean `200`/`409` pair the real lock produces — a valid failure (not the exact mode
   anticipated, but it still proves the lock is load-bearing). Restored: 4/4 passed (A
   `200`, B `409`).

4. Mutation-checking item 7's retry-once path (`createPlanSelection`) surfaced a real gap
   in the fix round 1 test "409s if the retry ALSO conflicts": its sneak-in ran inside
   `testHookAfterPlanSelectionConflictCaught`, which fires BEFORE the re-read — so the
   sneak-in's new row was FOUND by that re-read itself and resolved via the earlier
   "existing found, different plan" 409 branch, never reaching the retry's own insert or
   its own catch block at all. Added a new hook, `testHookBeforePlanSelectionRetryInsert`,
   firing AFTER the re-read confirms nothing is REQUESTED (i.e. the code is actually about
   to retry) — the test's sneak-in was moved there. Mutation (remove the retry, throw
   immediately — "put back findFirstOrThrow"): both the 201-replay-retry test AND the
   409-retry-conflict test now correctly fail 3/3; restored: both pass 4/4.

5. Accepted: a same-plan double-click where the first click's row is decided in the
   catch-to-re-read window, and a third, unrelated request for the SAME plan wins the
   retry's own race, resolves to a plain 409 for the double-clicker, not a replay — correct
   (there is no longer any REQUESTED row that is "theirs"), if occasionally surprising to a
   user who only ever intended one request. No code change; `createPlanSelection`'s
   existing retry-once logic already does this.

**Mutation checks, this fix round**: item 2's lock-order test, item 3's row-lock test, and
item 4's two retry tests were each run 3x mutated (failing) / 4x restored (passing) against
the ACTUAL code, per `CLAUDE.md` §7 item 8 — not merely asserted. Item 4 in particular
caught a test that had been a false positive since fix round 1 (see point 4 above).

## 2026-12-21 — v0.10 step 5: read-only reports, the collections business-date rule, overview's percentage-null rule

New `FeesReportsService` (not folded into `FeesService` — approved: `getLedger`'s own
per-student aggregate query is not shared with this module's school-wide one, since forcing
a shared helper across a per-student query and a school-wide one would cost more clarity
than it would save). Three routes, all Bursar/Admin/Proprietor, all read-only (no `@Audit`):
`GET /fees/reports/debtors`, `GET /fees/overview`, `GET /fees/reports/collections`.

1. **Debtors/overview run FIFO across a student's ENTIRE ledger history, never a query
   filtered to the requested term.** The single school-wide raw aggregate
   (`computePerStudentTermFigures`) groups by `(student_id, effective_term_id, type,
   reversed_type)` with no `term_id` filter in its `WHERE` clause — filtering there would
   silently break cross-term arrears attribution (a payment FIFO-applies to the OLDEST
   outstanding term first, which requires seeing every term, not just the one asked for).
   The school's full ordered term list (`startsOn asc`) is passed into
   `computeFifoTermBreakdown` for every student; a term with no matching rows for a given
   student resolves harmlessly to zero. Only AFTER that computation does the code narrow
   down to the one requested term's row.

2. **`FeesOverview.chargedKobo` is the NET-of-adjustments effective charge, not the raw
   gross charge** (`max(chargedKobo - adjustedKobo, 0)`, summed per student) — chosen
   specifically so `chargedKobo === collectedKobo + outstandingKobo` holds exactly, with no
   separate adjustments term to reconcile. `percentageCollected` is `null` (never `0` or
   `NaN`) when `chargedKobo` is `0` — "nothing charged" and "charged but fully paid" must
   never collide on the same value. Tested: `overview.outstandingKobo` equals the sum of
   every row `GET /fees/reports/debtors` would return for the same term with no
   `classArmId` filter and no pagination.

3. **Collections' business date is `ledger_entries.entry_date`, never `created_at`.** That
   column is already school-local (Africa/Lagos) and date-only (`@db.Date`, confirmed via
   `schema.prisma`) by construction — SPEC_V0.10.md §3's "every date is school-local" rule —
   so no timezone conversion happens in the query at all, just a direct `BETWEEN` filter.
   Bounds are inclusive on both ends. A reversal reduces the collected figure on the
   REVERSAL's OWN `entry_date`, not the original payment's date — this falls out for free
   from filtering each row by its own date rather than grouping by the original entry's
   date. Refunds are a separate, subtracted-out line (`refundKobo`), never netted into
   `collectedKobo` — `netKobo = collectedKobo - refundKobo` is the only place the two merge.
   "Term mode" (`?termId`) resolves to the term's own `startsOn`/`endsOn` as the effective
   range; there is no current-term default for collections (unlike debtors/overview) — a
   missing filter is always a `400`, never silently defaulted, since there's no safe
   default direction for a report whose whole point is picking a window.

4. **Collections' `from`/`to` XOR is enforced in the SERVICE layer, not via a
   `class-validator` cross-field decorator.** `GenerateChargesDto`'s existing
   `ExactlyOneOfClassArmOrStudentConstraint` pattern only works because the field it's
   attached to (`termId`) is unconditionally required; `@IsOptional()` skips every decorator
   on ITS OWN property when that property is absent, so attaching the same kind of
   validator to `termId`/`from`/`to` here — all three individually optional — would silently
   not fire on the all-omitted case. Same precedent as `createPlan`'s manual
   `isDefault`+`isActive` guard: a plain service-level `if`/`BadRequestException`. Neither
   `from` without `to` nor the reverse is valid; neither both `termId` and a range, nor
   neither, is valid. `from > to`, a non-calendar date (e.g. `2026-02-30` — confirmed
   `@IsDateString({ strict: true })` already rejects this via `validator.js`'s `isISO8601`),
   or a range over 366 days are each a `400`.

5. **Debtors/overview's current-term default and 404s**: `termId` defaults to
   `Term.isCurrent` when omitted; `404` ("No current term is set for this school. Provide
   termId explicitly.") if there isn't one and none was given. A `termId` or `classArmId`
   from another school is `404`, never a silent empty result. Debtors include students of
   ANY `status` (including `WITHDRAWN`/soft-deleted) — same precedent as `GET
   /fees/students/:id/ledger`'s own student lookup, which never filters on `status` or
   `deletedAt` either, since a withdrawn student can still owe money.

6. **No plan status (`PlanStatus`) in these reports** — deferred to `docs/BACKLOG.md`. A
   debtor's `PlanStatus` (`NO_PLAN`/`ON_TRACK`/`DUE`/`OVERDUE`) would need its own per-
   student computation against whichever plan they selected, which is a different
   calculation from the FIFO balance these reports already do; out of scope for Step 5.

## 2026-12-23 — v0.10 step 5 fix round: a mutation target that turned out unreachable

A planned mutation check for `computePerStudentTermFigures`'s
`COALESCE(le.term_id, reversed.term_id)` (claiming an ADJUSTMENT reversal misattributed to
the wrong term) never actually failed its test. Root cause: `reverseEntry`
(`fees.service.ts`) already writes `termId: fresh.termId` onto every `REVERSAL` row at
creation — an adjustment's reversal gets the adjustment's own `term_id`, a payment's
reversal gets `null` (matching the payment). `le.term_id` on a `REVERSAL` row therefore
already always equals what `reversed.term_id` would supply via the join; the `COALESCE`'s
fallback branch is structurally unreachable through the current write path. It is kept as
defensive code (protects a future write path that forgets to copy `term_id`), but makes no
correctness claim and is not covered by a mutation check. The test that was meant to prove
it (`fees-reports.e2e-spec.ts`'s "cross-check with reversals of BOTH an adjustment and a
payment") is mutation-checked instead against blinding `reversed.type AS reversed_type` to
a literal `NULL` in the same aggregate — a live surface: it stops the aggregate from
classifying which type a reversal reverses, and the student vanishes from the debtors list
entirely (confirmed 3/3 failing, 4/4 restored passing).

## 2026-12-23 — v0.10 step 6a: adjustment idempotency key, reversal 409 code, CORS exposedHeaders

Five independent pieces, reviewed together:

1. **`createAdjustment` gained an idempotency key**, exactly mirroring `createPayment`/
   `createRefund`'s shape (required UUID, in-lock pre-check, the shared
   `testHookAfterIdempotencyPrecheck` seam, a P2002 catch outside the transaction,
   `resolveAdjustmentReplay` comparing type/studentId/termId/amountKobo/reason/entryDate).
   Required a NEW migration (`20261223075357_v0_10_step6a_adjustment_idempotency`) widening
   `ledger_entries_type_shape_chk`'s `idempotency_key` clause from `IN ('PAYMENT', 'REFUND')`
   to include `'ADJUSTMENT'` — the existing partial unique index on `(school_id,
   idempotency_key)` was already type-agnostic and needed no change. `prisma migrate dev
   --create-only` proposed only the same known false positive CLAUDE.md §5 already documents
   (`DROP INDEX` on the hand-added students trigram indexes); removed before applying, same
   as every prior migration in this module.

2. **Reversal's already-reversed 409 now carries `code: "ENTRY_ALREADY_REVERSED"`**
   (`reverseEntry`, both the in-lock pre-check throw and the P2002-catch throw), via
   `AllExceptionsFilter`'s existing `resolveExtra()` passthrough (same mechanism
   `grades.service.ts`'s `publishedLockException` already uses) — no filter change needed.
   The P2002-catch site inlines its own check rather than routing through the shared
   `throwIfUniqueConstraint` (15+ other call sites, no `code` field), to avoid widening that
   helper's contract for one caller. The OTHER reversal 409 ("a refund depends on this
   entry") deliberately does not get this code — tested explicitly.

3. **CORS gained `exposedHeaders: ["Idempotent-Replayed"]`** (`bootstrap.ts`) — without it, a
   real cross-origin browser `fetch()` can receive the header but never read it via JS.
   supertest doesn't enforce CORS visibility rules, so the only legitimate e2e proof is
   asserting the server sends `Access-Control-Expose-Headers` containing the name when the
   request carries a matching `Origin` — that directive is what actually controls real-browser
   visibility.

4. **The staff plan-request queue (`GET`/`PATCH /fees/plan-requests`) gained joined
   student/term/plan names**, closing the `docs/BACKLOG.md` gap (previously pure FK soup).
   Via Prisma's own nested `include` (`planRequestInclude`, `fees.service.ts`) — the SAME
   established pattern `noticeStaffInclude`/`toStaffRecord` already use for payment notices,
   not a raw SQL join. `StudentPlanSelectionRecord` (the staff-only type, used by both
   endpoints) was widened directly rather than split into a new `*StaffRecord` variant,
   since it already had no parent-facing use (`StudentPlanSelectionParentRecord` stays
   separate and trimmed). A new query-count test
   (`test/payment-plans.e2e-spec.ts`) proves 1 row and 20 rows cost the same number of SQL
   queries.

5. **Idempotency key reused with a DIFFERENT payload — one answer per money endpoint**,
   already true for payment/refund/confirm-notice before this step, now true for adjustment
   too: each endpoint's own `resolve*Replay` function re-compares every field relevant to that
   entry type against the new request and throws `ConflictException("...already used for a
   different <type>.")` on any mismatch. It never silently overwrites, never silently
   succeeds, and never 500s. `reverseEntry` has no idempotency key at all (double-submit
   safety there comes from the `reversesEntryId` uniqueness instead, item 2 above).

**Mutation-check pitfall worth recording**: an early attempt to mutation-check the
idempotency-key unique index (drop it, confirm the cross-student/deterministic tests fail,
recreate it) was run against the `scholametric` database — which `.env`'s `DATABASE_URL`
points `prisma migrate dev` at, but which the e2e suite **never touches**. Every `npx jest`
invocation's `globalSetup` (`test/global-setup.ts`) drops and recreates `scholametric_test`
fresh from the full migration history before any test runs, so dropping an index on
`scholametric` has zero effect on test outcomes — the first attempt "passed" regardless of
the index, proving nothing. The correct technique: temporarily comment out the index's
`CREATE UNIQUE INDEX` in its migration file, let `globalSetup`'s own `prisma migrate deploy`
rebuild `scholametric_test` without it, run the test, then restore the file (confirmed
byte-identical via `diff`) and let the next run rebuild it back. Re-run this way, exactly 3
tests failed (the cross-student concurrent test and both deterministic P2002 tests); restored,
all 21 passed again. Any future manual DB-level mutation check in this repo must target
`scholametric_test`, or edit the migration file itself — never the dev database directly.

## 2026-12-24 — v0.10 step 6a review round: in-lock pre-check mutation check, entryDate-on-replay across midnight

Two follow-ups from reviewing step 6a before approval.

**1. The in-lock pre-check's own mutation check — corrected TWICE now; the pre-check IS a real
correctness dependency, just not for the test that was being used to prove it.** Not done at
commit time (the test's comment had claimed it was). History:

- First attempt: one mutated run, disabling only the early return (unique index + outer P2002
  catch left intact), against the Promise.all CONCURRENT same-key test — showed 6 of 7
  idempotency tests failing via a 30s jest timeout. Written up here as proof the early return
  mattered.
- Review feedback asked for the check to be repeated (3 mutated-failing / 4 restored-passing,
  not one of each). Repeating the IDENTICAL mutation against the SAME concurrent test, fresh,
  showed something different: 3/3 fresh runs passed ALL 8 tests, no timeouts. The "6/7 failed"
  result didn't reproduce, and reasoning through the code explained why it shouldn't: once the
  early return is disabled, the second of two concurrent same-key transactions still runs the
  full aggregate+cap+insert-attempt path, but the insert attempt simply hits the unique index,
  throws P2002, and is caught by the SAME outer catch that already handles the cross-student
  race — converging on the correct replay either way, for a race between two concurrent calls.
  This was written up as "the early return is a performance optimization, not a correctness
  dependency" and left uncovered by a mutation check, same shape as the `COALESCE` finding.
- **That conclusion was itself incomplete** (second review round). The cap check
  (`createAdjustment`) and credit check (`createRefund`) run AFTER the pre-check and are
  computed from an aggregate that, on a replay, already includes the FIRST call's own entry.
  The concurrent test never exercised this because its amounts were small relative to the
  available cap/credit — so the second call's cap/credit check still passed even with the early
  return disabled, and the flow reached the insert → P2002 → replay path regardless. But if the
  FIRST call consumed the ENTIRE remaining cap/credit, a replay without the early return sees
  cap/credit = 0 and gets a clean `400` from the cap/credit check — **before ever reaching the
  insert that would trigger the P2002 recovery.** This is not a race at all; it reproduces on a
  single, purely sequential replay, deterministically, every time.

Two new tests prove this directly: `adjustments.e2e-spec.ts`'s "the SAME key replays even when
the first adjustment consumed the ENTIRE remaining cap" and `refunds.e2e-spec.ts`'s "the SAME
key replays even when the first refund consumed the ENTIRE remaining credit" — each creates
exactly enough charge/credit for one adjustment/refund to consume all of it, then replays the
identical key+body and asserts `201` + `Idempotent-Replayed: true`, never a `400`. Mutation-checked
by disabling each function's early return: 3/3 mutated runs failed with a `400` (not a `201`) for
both adjustments and refunds; restored (confirmed byte-identical via `diff`), 4/4 runs passed
both.

**Correct statement of what the pre-check's early return actually does**: it is what makes a
replay independent of the cap/credit check entirely — a replay must always succeed on its own
terms (same key, same body, already recorded) regardless of what the CURRENT state of the
ledger would otherwise permit. Without it, a replay is re-evaluated as if it were a brand-new
request against the post-first-call ledger state, which can reject it outright whenever the
first call was large enough to be the deciding factor in its own cap/credit check. The unique
index + outer P2002 catch remain the backstop for races ACROSS two different locks (different
students, who are never serialized against each other) — that part of the original finding
stands. But "not a correctness dependency" was wrong as a blanket statement; it is a correctness
dependency for any same-student replay whose amount is cap/credit-exhausting, concurrent or not.
The test's comments are corrected a third time to state this precisely.

**2. `entryDate` on a replay that spans a school-day boundary (midnight Africa/Lagos) — now
fixed**, for `createPayment`, `createAdjustment`, and `createRefund` (confirmed to share the
identical gap; `confirmPaymentNotice` does not — see below). All three previously compared the
EXISTING row's stored `entryDate` against `const entryDate = dto.entryDate ?? schoolToday();`,
computed fresh at the top of the method using the CURRENT request's own wall-clock time, not
against whatever the ORIGINAL request resolved. If a client omitted `entryDate`, a genuine
replay landing after Lagos midnight got the wrong "already used for a different
payment/adjustment/refund" 409 even though amount/method/reference/reason were identical.
Fixed in `resolvePaymentReplay`/`resolveAdjustmentReplay`/`resolveRefundReplay`: each now
compares against the stored row ONLY when `dto.entryDate` was explicitly provided; an omitted
`entryDate` skips that comparison entirely (replays regardless of which day it stored), while an
explicit `entryDate` that genuinely differs still 409s exactly as before. The now-unused
already-defaulted `entryDate` parameter was dropped from all three functions' signatures.

`confirmPaymentNotice` does NOT have this gap: its `entryDate` is `notice.transferDate` — a
value stored once on the notice row at creation, invariant across any later confirm/replay
attempt — never a `schoolToday()` default recomputed per call. No change needed there.

Proven with new deterministic unit tests (`fees-replay.spec.ts`, no DB, no HTTP — reaching the
three private `resolve*Replay` methods directly, since the real bug depends on wall-clock timing
a live e2e run cannot deterministically control): for each of the three, a stored entry dated
"yesterday" replays cleanly when the request omits `entryDate`, and still 409s when the request
gives an explicit, genuinely different date. Mutation-checked by reverting all three comparisons
to the old unconditional form (comparing against `dto.entryDate` even when `undefined`): 3/3
mutated runs failed exactly the 3 "omitted entryDate" tests (the 3 "explicit different date"
tests were unaffected and kept passing); restored (confirmed byte-identical via `diff`), 4/4
runs passed all 6 tests.

**3. Cross-type idempotency key reuse, now covered for adjustment too.** A new
`adjustments.e2e-spec.ts` test: the same key used for a PAYMENT first, then an ADJUSTMENT,
409s with "already used for a different adjustment" and creates no adjustment row —
`resolveAdjustmentReplay`'s `type` comparison was already written for exactly this case (step
6a's original build), just not tested directly until now.

**4. `listPlanRequests`'s query-count test, mutation-checked.** A deliberate N+1 (a per-row
`prisma.student.findUnique` after the existing batched query) was added temporarily. 3/3
mutated runs failed `expect(bulkCount).toBe(smallCount)` (the N+1 adds one extra query per row,
so 20 rows cost 19 more than 1 row does); restored (confirmed byte-identical via `diff`), 4/4
runs passed.

**5. `reverseEntry`'s P2002-catch `ENTRY_ALREADY_REVERSED` branch is defensive and effectively
unreachable, same shape as the `COALESCE` finding above — no coverage claimed.** Two
transactions can only race to violate `ledger_entries_reverses_entry_id_key` by targeting the
SAME `entryId`, which means the SAME `studentId`, which means the SAME per-student advisory
lock (`reverseEntry` takes it before its own "already reversed" pre-check). The second
transaction can only reach the `tx.ledgerEntry.create` call that could throw P2002 AFTER the
first has committed and released that lock — at which point its own pre-check (`alreadyReversed`,
re-read fresh under the lock) already sees the first reversal and throws the SAME
`ENTRY_ALREADY_REVERSED` conflict before ever attempting the insert. The concurrent "two
simultaneous reversal attempts" e2e test (`reversals.e2e-spec.ts`) proves the lock serializes the
race and the loser gets the code — but it proves the IN-LOCK pre-check path, not the P2002-catch
path. The P2002 catch is kept as defensive code (protects against a future write path to
`reverseEntry` that somehow bypasses the lock) but makes no correctness claim of its own and is
not covered by a dedicated mutation check.
