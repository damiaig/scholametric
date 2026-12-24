# API reference

Base URL: `http://localhost:3000` (all endpoints below `/api/v1` except
`/health`, which is intentionally unprefixed and public).

Unless marked **Public**, every endpoint requires `Authorization: Bearer
<accessToken>` — the global `JwtAuthGuard` 401s everything else. Errors use
one envelope everywhere:

```json
{
  "statusCode": 401,
  "message": "Unauthorized",
  "error": "Unauthorized",
  "path": "/api/v1/auth/me",
  "timestamp": "2026-07-12T10:00:00.000Z"
}
```

---

## Auth

**v0.8.5 step 1 (SPEC_V0.8.5.md §2) — the refresh token moved into an
httpOnly cookie.** It never appears in a request or response BODY anywhere
in this section anymore — login/refresh/change-password set it via
`Set-Cookie`, refresh/logout read it back from the `Cookie` header. Cookie
attributes, every time it's set: `HttpOnly`, `SameSite=Lax`, `Secure` in
production only (env-keyed off `NODE_ENV`, never set over local http in
dev), `Path=/api/v1/auth` (sent only to this section's own endpoints, never
on every API call — this must include the global `api/v1` prefix the real
routes are mounted under; a bugfix on 2026-11-11 corrected this from a
bare `/auth`, which was never actually a prefix of the real route and so
was silently never sent back at all, see docs/DECISIONS.md), `Max-Age` = 7
days (the refresh lifetime). The access token is unaffected — still a
normal JSON body field, still 15 minutes.

**CSRF**: `POST /auth/refresh` and `POST /auth/logout` (never login) also
require a custom `X-Requested-With` header on every call (any non-empty
value) — defense-in-depth on top of `SameSite=Lax`. Missing it → `403`,
before the database is touched.

**CORS**: the API sets `Access-Control-Allow-Credentials: true` (with an
explicit single origin, never `*`). A client must send `credentials:
"include"` on every one of these calls — without it, the browser won't
send or store the cookie at all, even same-site across ports (dev's
5173 → 3000).

### `POST /auth/login`

Public. Rate limited: 10 req/min per IP.

**Body**
```json
{ "identifier": "admin@sunrise.test", "password": "...", "schoolSlug": "sunrise" }
```
`identifier` (v0.6 step 2, SPEC_V0.6.md §2.2) is staff email OR a
`STUDENT`/`PARENT` portal username (`"OKAFOR1"`) — resolved against either
within the school `schoolSlug` scopes to. Unambiguous by construction: a
staff email always contains `@`; a provisioned username never does
(`family-coding.util.ts`). `schoolSlug` scopes the lookup (the same email
may exist at two schools; usernames are only unique per school too).

**Response `200`** — body carries only the access token + user; the
refresh token is set as the httpOnly cookie described above, never here:
```json
{
  "accessToken": "...",
  "user": {
    "id": "...",
    "email": "admin@sunrise.test",
    "firstName": "Adaobi",
    "lastName": "Nwachukwu",
    "role": "SCHOOL_ADMIN",
    "mustChangePassword": false,
    "schoolId": "...",
    "school": { "id": "...", "name": "Sunrise College", "slug": "sunrise" }
  }
}
```
`mustChangePassword` added in v0.3 (SPEC_V0.3.md §2) — see "Forced password
change" below. `email` is `null` for a `STUDENT`/`PARENT` portal account.

**Response `401`** — wrong password, wrong `schoolSlug`, unknown
identifier (email or username), a disabled/soft-deleted user, AND a
valid username+password submitted against a *different* school's
`schoolSlug` all return the exact same generic message (no distinguishing
responses, no timing side-channel — this is deliberate: a distinguishable
"wrong school" response would leak cross-tenant information, so a real
Sunrise username+password against Hillcrest's slug fails identically to
every other wrong combination, not with its own signal):
```json
{ "statusCode": 401, "message": "Invalid email/username, password, or school.", "error": "Unauthorized", ... }
```

### `POST /auth/refresh`

Public (no access token needed) — but CSRF-guarded (see above) and reads
its refresh token from the cookie, never a body field. **No body at all.**

**Response `200`**: `{ "accessToken": "..." }` — the rotated refresh token
is set as a fresh cookie, not returned here. The presented refresh token
is revoked on use (rotation).

**Response `401`**: missing cookie, unparseable cookie value, unknown
token, naturally expired token, or an already-revoked token.

**v0.8.5 step 2** (SPEC_V0.8.5.md §5) — rotation is now atomic (an
`updateMany` conditioned on `revoked_at IS NULL`, so under concurrent
calls on the same token exactly one wins the row) and every token
belongs to a `family_id` (the chain started at login, one per device/
login session) with a per-family `family_sequence`. Presenting an
already-revoked token is **not** automatically treated as reuse — it is
classified against the family's current tip (`MAX(family_sequence)`):
- **Benign race** (two concurrent requests both presented the same
  now-superseded token): the family's tip is exactly one generation
  ahead of the presented token. No-op — the family stays alive, the
  caller just gets `401` and should use the winning cookie it already
  has.
- **Genuine reuse** (the presented token is two or more generations
  stale — i.e. it was already rotated away from before this replay):
  the **entire family** is revoked, including its current legitimate
  tip, forcing re-login for that session. Other families for the same
  user (other devices/logins) are untouched.

A naturally expired token is checked before rotation and always `401`s
without revoking anything.

**Response `403`**: missing the `X-Requested-With` header.

### `POST /auth/logout`

Requires a valid access token (unchanged — the cookie alone doesn't carry
`userId`, so the access token is still what identifies whose chain to
revoke) + the `X-Requested-With` header. Reads the refresh token from the
cookie — **no body**. Reworked this step (SPEC_V0.8.5.md §2), not new: it
already existed, only the token's source/transport changed.

Clears the cookie (`Set-Cookie` with an already-past `Expires` — Express's
own `res.clearCookie()` behavior) and revokes the **entire family** of
the refresh token found in the cookie, if any (v0.8.5 step 2 — logout
ends that whole login session, not just its current token; other
families for the same user, e.g. other devices, are untouched).
**Idempotent**: no cookie present (already logged out, or never had
one) is a harmless no-op, never a `401` — logging out twice, or with a
stale/absent cookie, always succeeds.

**Response `200`**: `{ "success": true }`

**Response `403`**: missing the `X-Requested-With` header.

### `GET /auth/me`

Requires a valid access token.

**Response `200`**
```json
{
  "id": "...",
  "email": "admin@sunrise.test",
  "firstName": "Adaobi",
  "lastName": "Nwachukwu",
  "role": "SCHOOL_ADMIN",
  "status": "ACTIVE",
  "lastLoginAt": "2026-07-12T10:00:00.000Z",
  "mustChangePassword": false,
  "school": {
    "id": "...",
    "name": "Sunrise College",
    "slug": "sunrise",
    "type": "SECONDARY",
    "status": "ACTIVE",
    "address": null,
    "phone": null,
    "email": null
  }
}
```
`school.address`/`phone`/`email` added in step 8 (nullable) so the
read-only `/settings/school` profile page has data to show — see
docs/DECISIONS.md.

### `POST /auth/change-password` (v0.3, SPEC_V0.3.md §2)

Requires a valid access token. Any authenticated role.

**Body**: `{ "currentPassword": "...", "newPassword": "..." }` —
`newPassword` must be at least 8 characters.

Verifies `currentPassword`, sets `newPassword` (bcrypt cost 12), and clears
`mustChangePassword`. Audited (`user.changePassword`) with empty metadata —
deliberately not the standard `@Audit()`/`AuditInterceptor` path, which logs
`request.body` verbatim and would otherwise put both passwords in
`audit_logs`.

**Does NOT revoke the caller's other active sessions/families** — this
call mints a brand-new family for the caller (same v0.8.5-step-2 family
concept `POST /auth/refresh` uses) rather than touching any existing
one, deliberately leaving the caller's other devices/logins alone. It
DOES reissue a fresh token pair for the caller (same shape as `POST
/auth/refresh`), so their own client can swap tokens and immediately
stop being blocked by the guard below — without this, the caller's own
pre-existing access token would keep the stale `mustChangePassword:
true` claim until it naturally expired.

**v0.8.5 step 1** — a third reissuing endpoint caught by sweeping every
call site that touched a refresh token: this one also moved to the cookie,
same as login/refresh. **Response `200`**: `{ accessToken }`, with the
fresh refresh token set as the httpOnly cookie — never in this body.

**Response `401`**: `currentPassword` doesn't match.

**Response `400`**: `newPassword` under 8 characters.

### Forced password change (guard, v0.3)

`users.must_change_password` (set by personnel creation and password
reset — see Personnel below) is embedded as a claim in the access token
itself (`mustChangePassword`), read by a global `PasswordChangeRequiredGuard`
with **no extra DB query per request** — same stateless-token design as the
rest of `JwtAuthGuard`. Registered right after `JwtAuthGuard` in the guard
chain (before rate limiting/role checks), so a flagged user is blocked
regardless of role.

While the flag is true, every endpoint **except** `POST
/auth/change-password`, `GET /auth/me`, and `POST /auth/logout` returns
`403` using the unchanged standard error envelope, plus a response header:
```
X-Password-Change-Required: true
```
The frontend should key off `mustChangePassword` from login/`/auth/me`
directly (always fresh — that endpoint does its own DB read) rather than
waiting to hit this 403; the header is a defensive backstop for any request
made before the frontend has synced.

Because the claim is read from the JWT and not the DB, it can lag up to the
access token's remaining lifetime if some OTHER action flips it after the
token was issued (e.g. an admin resets a *different* user's password while
that user is mid-session) — accepted the same way `JwtAuthGuard` already
accepts staleness for disabled/deleted users.

v0.6 step 2: this guard is entirely role-agnostic and required zero
changes to cover `STUDENT`/`PARENT` portal accounts — provisioning (v0.6
step 1) always sets `mustChangePassword: true`, so the very first login
is hard-blocked from every route except the three exempted above,
exactly like a new staff account.

---

## Schools

List endpoints below use the shared pagination shape: query `?page=&pageSize=`
(`pageSize` ≤ 100, default 20), response `{ items, total, page, pageSize }`,
ordering always tiebreaks on `id`.

### `GET /schools/search?q=`

Public. Rate limited: 30 req/min per IP. Used by the login page's school
picker.

Returns up to 10 `ACTIVE` schools matching `q` on name (ILIKE) or slug —
`{ id, name, slug }` only, nothing else. Queries under 2 characters return
`[]`.

**Response `200`**
```json
[{ "id": "...", "name": "Sunrise College", "slug": "sunrise" }]
```

### `POST /schools`

`SUPER_ADMIN` only.

Creates the school and its first `SCHOOL_ADMIN` user in one transaction. If
the slug already exists, nothing is created (409) — not even the admin user.

**Body**
```json
{
  "name": "Riverside Academy",
  "slug": "riverside",
  "type": "SECONDARY",
  "admin": { "email": "admin@riverside.test", "firstName": "...", "lastName": "...", "password": "..." }
}
```

**Response `201`**: the school row plus `{ admin: { id, email, firstName, lastName, role } }`.

**Response `409`**: slug already in use.

### `GET /schools`

`SUPER_ADMIN` only. Paginated list of every school (not just `ACTIVE` ones —
this is the platform directory, distinct from the public `/schools/search`).

### `GET /schools/:id`

`SUPER_ADMIN` only. `404` if the id doesn't exist.

### `PATCH /schools/:id`

`SUPER_ADMIN`, `PROPRIETOR`, or `SCHOOL_ADMIN` (RBAC split added in v0.2,
SPEC_V0.2.md §2). `SUPER_ADMIN` may PATCH any school with the full body:
`name`, `type`, `address`, `phone`, `email`, `status` (`slug` is immutable
and not accepted here, by anyone).

`PROPRIETOR`/`SCHOOL_ADMIN` may only PATCH **their own** school — `:id` must
equal their JWT `schoolId`, else `404` (not `403`, same cross-tenant
convention as everywhere else) — and only `name`/`address`/`phone`/`email`;
sending `type` or `status` is `400`. No `audit_logs` row is written for this
endpoint by anyone, including the school-level path: the interceptor logs
under the actor's own `schoolId`, which is right when a school user patches
themselves but wrong when `SUPER_ADMIN` patches some other school (same
reason the whole controller was excluded from auditing originally).

### `PATCH /schools/:id/has-boarding` (v0.10 step 1, SPEC_V0.10.md §4)

`PROPRIETOR` or `SCHOOL_ADMIN` only — **never** `SUPER_ADMIN`, unlike every
field on the general `PATCH /schools/:id` above. `:id` must equal the
caller's JWT `schoolId`, else `404`. Body: `{ hasBoarding: boolean }`.

Turning it **off** while any student at the school still has
`residency: BOARDING` is `409` with a message naming the count (e.g. "Cannot
turn off boarding while 3 students are still marked boarding..."). This is
the one `schools`-related route that **does** write an `audit_logs` row
(`"school"`/`"setHasBoarding"`) — safe here, unlike the rest of this
controller, because this route has exactly one calling context (the
caller's own school), so the actor's `schoolId` is always correct to log
under.

---

## School setup

`PROPRIETOR` and `SCHOOL_ADMIN` (added in v0.2 — PROPRIETOR is a superset of
SCHOOL_ADMIN within their school per SPEC_V0.2.md §2). Every resource is scoped to the
caller's own school via the access token's `schoolId` — never from the
request body/query/params. Fetching or patching another school's resource by
its real ID returns `404`, not `403`. Every mutation below writes an
`audit_logs` row automatically (actor + school from the JWT).

### `GET /sessions`

Paginated, ordered by `startsOn` descending.

### `POST /sessions`

Body: `{ name, startsOn, endsOn }` (dates as `YYYY-MM-DD`). `409` on a
duplicate `name` within the school.

### `PATCH /sessions/:id`

Body: any of `name`, `startsOn`, `endsOn`. `isCurrent` is not settable here —
only `/activate` changes it.

### `GET /sessions/:id/activation-preview`

Added in v0.2 (SPEC_V0.2.md §2 — the acceptance run showed activating an
empty session silently was a real footgun). Response:
```json
{
  "targetSession": { "name": "2027/2028", "enrollmentCount": 0 },
  "currentSession": { "name": "2026/2027", "enrollmentCount": 125 }
}
```
`currentSession` is `null` if the school has no current session yet.
`enrollmentCount` is the raw `student_enrollments` row count for that
session (not filtered by student status).

### `POST /sessions/:id/activate`

Body: `{ confirmName }`, added in v0.2 — must equal the **target** session's
(`:id`'s) `name` exactly, or `400` with a clear message naming the required
value. Sets `isCurrent: true` on this session and `false` on every other
session in the school, atomically (deactivate-then-activate in one
transaction, so the one-current-per-school constraint is never violated
mid-flight). Term activation is unchanged — no confirmation required there.

**Response `200`**: the activated session.

### `GET /terms?sessionId=`

`sessionId` (query, required) scopes the list to one session. Paginated,
ordered by `startsOn` ascending.

### `POST /terms`

Body: `{ sessionId, name, startsOn, endsOn }` — `name` is one of `FIRST`,
`SECOND`, `THIRD`. `404` if `sessionId` doesn't belong to the caller's school.
`409` on a duplicate `name` within the session.

### `POST /terms/:id/activate`

Same atomic deactivate-then-activate pattern as sessions, scoped to the
term's session (one current term per session).

### `GET /class-levels`

Paginated, ordered by `rank` ascending.

### `POST /class-levels`

Body: `{ name, rank }`. `409` on a duplicate `name` within the school (the
same name in a different school is fine).

### `PATCH /class-levels/:id`

Body: any of `name`, `rank`.

### `POST /class-levels/:id/arms`

Added in v0.2 (SPEC_V0.2.md §2) — the natural "add arm B to JSS 1" flow.
Body: `{ name }`; `classLevelId` comes from the path, wraps the same
`POST /class-arms` logic (`409` on a duplicate name within the level).

### `GET /class-arms?classLevelId=`

`classLevelId` (query, optional) filters to one class level. Paginated,
ordered by `name` ascending.

### `POST /class-arms`

Body: `{ name, classLevelId }`. `404` if `classLevelId` doesn't belong to the
caller's school. `409` on a duplicate `name` within the class level.

### `PATCH /class-arms/:id`

Body: any of `name`, `classLevelId`. If `classLevelId` is provided, it must
belong to the caller's school (`404` otherwise).

### `PUT /class-arms/:id/class-teacher`

Added in v0.2 step 2. Body: `{ teacherUserId }`. Upsert-replace for the
**current session** — reassigning simply overwrites the existing row (no
`409`, unlike subject assignments below). `teacherUserId` must resolve to a
`TEACHER` with a `staff_profile` in the caller's school (`404` otherwise,
same as any other cross-tenant foreign key in this API).

### `DELETE /class-arms/:id/class-teacher`

Unassigns the current session's class teacher. `404` if the arm has none
this session (including a second `DELETE` in a row).

### `GET /class-arms/:id`

Added in v0.2 (SPEC_V0.2.md §2) — arm detail for the Classes tab. Unlike the
plain list above, also readable by `TEACHER` (RBAC matrix "View
teachers/classes/subjects"). Query: `page`/`pageSize` for the students list.

**Response `200`**
```json
{
  "id": "...", "name": "A",
  "classLevel": { "id": "...", "name": "JSS 1", "rank": 1 },
  "classTeacher": { "userId": "...", "firstName": "Bola", "lastName": "Ogundare" },
  "subjectTeachers": [{ "id": "...", "subjectId": "...", "subjectName": "Mathematics", "teacherUserId": "...", "teacherFirstName": "Bola", "teacherLastName": "Ogundare" }],
  "students": { "items": [...], "total": 5, "page": 1, "pageSize": 20 }
}
```
`classTeacher`/`subjectTeachers`/`students` all reflect the **current
session** only; if the school has none yet, `classTeacher` is `null` and
`subjectTeachers`/`students.items` are empty rather than erroring.
`subjectTeachers[].id` (the assignment's own id) was added in v0.2 step 6
so the arm page's remove action can target
`DELETE /subject-assignments/:id` directly — mirrors the same fix already
made to `GET /teachers/:userId`'s `subjectsTaught` in step 5.

**Response `403`** (SPEC_V0.5.1.md §2.4, v0.5.1 step 2): a `TEACHER` who is
neither the class-teacher of this arm nor holds any subject assignment in
it this session — `"You are not assigned to this class."`, same rule and
same wording `GET /class-arms/:id/results` already used for this exact
situation. `SCHOOL_ADMIN`/`PROPRIETOR` unaffected, any arm in their school.

### `GET /class-arms/:id/results?termId=` (v0.4 step 5, SPEC_V0.4.md §2)

Grades overview — same role list as the plain `:id` GET above
(`PROPRIETOR`/`SCHOOL_ADMIN`/`TEACHER`), but `TEACHER` gets a
**row-filtered** response, computed by the same rule `GET
/students/:id/results` below uses: class-teacher of this arm+session sees
every subject and the `overall` column; a subject-only teacher sees just
their own subject(s) and `overall: null` (that column aggregates data
across subjects they don't teach). A teacher with no relationship to the
arm at all gets `403`.

```json
{
  "classArmId": "...", "termId": "...",
  "students": [{ "studentId": "...", "firstName": "...", "lastName": "...", "admissionNumber": "..." }],
  "subjects": [{
    "subjectId": "...", "subjectName": "Mathematics", "needsTeacherAssignment": false,
    "averageScore": 68.8, "averageGrade": "B3",
    "results": [{ "id": "...", "studentId": "...", "totalScore": 56, "autoGrade": "C5", "overrideGrade": null, "finalGrade": "C5", "subjectPosition": null, "status": "DRAFT" }]
  }],
  "overall": [{ "studentId": "...", "averageScore": 80, "averageGrade": "A1", "overallPosition": 1, "status": "PUBLISHED", "subjectsCount": 3 }]
}
```

`needsTeacherAssignment` (SPEC_V0.5.1.md §2.1, v0.5.1 step 1): `true` when
no `subject_teacher_assignment` currently exists for this (subject, class
arm, session) — a subject only ever appears here because it already has
real results, so it's never hidden for lacking one, only flagged. Same
field, same meaning, on `GET /grades/review` below and on
`GET /students/:id/results`/`GET /students/:id/report-card` (the report
card route predates this doc's Students section — see docs/DECISIONS.md).

`results[].id` is the `term_subject_result` id — lets an admin/owner
viewer target this exact row for `PUT /grades/override` without a second
lookup. `subjectPosition`/`overallPosition` are `null` until published
(same gate as everywhere else in `/grades/*`); a student with no row for
a subject at all just doesn't appear in that subject's `results` array
(the entry grid's "row absence = untouched" convention, one level up).
`overall` is `null` (not `[]`) specifically when the caller is a
subject-only `TEACHER` — distinct from "no one has any results yet" (an
empty array, which is what admin/owner/class-teacher get before any
`publish()`/`unpublish()` has ever run for this arm/term, since only
those two actions write `term_overall_results`).

Every read here is a fixed, small number of batched queries regardless of
roster size or subject count — one `findMany` for the whole class arm's
`term_subject_results` (grouped by subject in application code), one for
`term_overall_results`, one for the roster — never a query per subject or
per student.

**Response `403`**: a `TEACHER` with no class-teacher/subject-teacher
relationship to this arm+session at all. **Response `404`**: `id` (the
class arm) or `termId` don't resolve within the caller's tenant.

---

## Students

`PROPRIETOR`/`SCHOOL_ADMIN` full access; `TEACHER` read-only (every mutation `403`s);
`SUPER_ADMIN` has no access at all (`403`, not `404` — see docs/DECISIONS.md).
Every resource is scoped to the caller's school via the access token, same as
School setup above. Every mutation writes an `audit_logs` row automatically
(actor + school from the JWT, `metadata` = the raw request body).

### `GET /students?search=&classArmId=&status=&page=&pageSize=`

Paginated, ordered by `lastName`, `firstName`, tiebreak `id`.

- `search` — ILIKE (trigram-indexed) against first name, last name, **or**
  admission number.
- `classArmId` — filters to students currently enrolled (current session) in
  that class arm.
- `status` — one of `ACTIVE`, `SUSPENDED`, `GRADUATED`, `TRANSFERRED`,
  `WITHDRAWN`. Omitted: defaults to everything **except** `WITHDRAWN`.
  Soft-deleted rows (`deletedAt`) are always excluded regardless.

Each item includes `currentEnrollment` (same shape as `GET /students/:id`
below) — added in step 7 so the students list page can show class/level per
row without an extra request per student.

Each item also includes `primaryGuardian`: `{ guardianId, firstName,
lastName, phone } | null` — the student's primary guardian, cheap enough to
compute per row for the list's name/phone column without pulling the full
`guardians[]` roster (that's `GET /students/:id`'s job). `null` if the
student somehow has no guardians at all.

### `GET /students/:id`

Full profile plus `currentEnrollment` (`{ classArm: { classLevel }, session }`
for the current session, or `null`), plus `guardians` (v0.2 step 4 — see the
Guardians section below): every linked guardian, primary first, shaped as
`{ guardianId, relationship, isPrimary, firstName, lastName, phone, email,
address }`. `404` outside the caller's school. **Note**: unlike `results`
below, this route has no `TEACHER`-scoping at all — any `TEACHER` can view
any student's basic profile (unchanged since v0.1, out of scope for v0.4).

### `GET /students/:id/results?termId=&sessionId=` (v0.4 step 5, SPEC_V0.4.md §2)

The Results tab — a student's results across subjects for one term.
`PROPRIETOR`/`SCHOOL_ADMIN` always allowed. `TEACHER` access is a plain
allow/deny, resolved via the student's enrollment for the given
`sessionId`: allowed if the caller is the class-teacher of that
enrollment's arm, or holds *any* subject assignment there (any subject —
not just the one being viewed); denied (`403`) otherwise. Deliberately
**looser** than `GET /class-arms/:id/results`'s per-subject row
filtering: this endpoint answers "do I know this student," not "which
subjects in this shared classroom screen are mine" — once a teacher is
confirmed to teach the student *something*, they see the student's full
results, every subject, same as flipping through a paper report card.

```json
{
  "studentId": "...", "termId": "...", "sessionId": "...",
  "subjects": [{
    "subjectId": "...", "subjectName": "Mathematics", "needsTeacherAssignment": false,
    "totalScore": 56, "autoGrade": "C5", "overrideGrade": null, "finalGrade": "C5",
    "classAverageScore": 33, "classAverageGrade": "F9",
    "subjectPosition": null, "status": "DRAFT"
  }],
  "overall": { "averageScore": 56, "averageGrade": "C5", "overallPosition": null, "status": "DRAFT", "subjectsCount": 1 }
}
```
(v0.7 step 1: a subject row's `status` is now only ever `"DRAFT"` or
`"PUBLISHED"` — see the Evaluations section below. `overall.status` can
still read `"PENDING_APPROVAL"`, a cross-subject aggregate over a mix of
`DRAFT`/`PUBLISHED` subjects, unrelated to the retired per-subject tier.)

`overall` is `null` specifically when the student has zero
`term_subject_results` this term (nothing entered at all) — distinct from
a real overall genuinely stuck at `DRAFT`. Unpublished subjects appear
with `status` set rather than being hidden ("not yet published" is a
staff-facing label, not an omission). `classAverageScore`/
`classAverageGrade` come from a single SQL-side `groupBy` `_avg` over just
this student's own subject ids — not a fetch of the whole class arm (that
full fetch is `GET /class-arms/:id/results`'s job) and not one query per
subject.

**Response `403`**: a `TEACHER` with no relationship to the student's
enrolled class arm for the given session. **Response `404`**: the
student, `termId`, or the student's enrollment for `sessionId` don't
resolve within the caller's tenant.

### `POST /students`

**Breaking change, v0.2 step 4** (see docs/DECISIONS.md): body is bio fields,
`{ classArmId }`, optional `admissionNumber`, and **`guardians: [{...}]`**
(min 1) — `guardianName`/`guardianPhone`/`guardianEmail`/`address` are no
longer accepted here. Each entry in `guardians[]` is either:
- `{ guardianId, relationship }` — link an existing guardian (the sibling
  case: reuse a guardian already in this school), or
- `{ firstName, lastName, phone, relationship, email?, address? }` — create
  a new guardian.

`relationship` is required on every entry either way. Exactly one entry may
carry `isPrimary: true`; if none do, the first entry becomes primary. Two
explicit primaries is a `400`. Creates the student, its enrollment, and every
guardian link in one transaction — a failure partway rolls back everything,
so no orphan guardian rows.

Every seeded/pre-v0.2 student's frozen `guardianName`/`guardianPhone`/
`guardianEmail`/`address` columns still exist (`NOT NULL`, no migration this
step) and are still populated on create — from the **resolved primary
guardian's** own data, not the raw request — so the old columns keep showing
real info for any code still reading them.

If `admissionNumber` is omitted, one is generated:
`{first 3 letters of the school's slug, uppercased}/{session start
year}/{4-digit sequence}`, e.g. `SUN/2026/0026` — sequence resets per
(school, year) and is safe under concurrent creates (see docs/DECISIONS.md).
A supplied `admissionNumber` is used as-is.

**Response `201`**: the created student row (bio + legacy guardian columns;
call `GET /students/:id` for the full `guardians[]` array).

**Response `400`**: two guardians both marked `isPrimary`, or a guardian
entry with neither `guardianId` nor `firstName`/`lastName`/`phone`.

**Response `404`**: `classArmId`, or a supplied `guardianId`, doesn't belong
to the caller's school.

**Response `409`**: `admissionNumber` already exists in this school (a
generated number never collides; only a caller-supplied one can).

### `PATCH /students/:id`

**Breaking change, v0.2 step 4**: bio fields only
(`firstName`/`lastName`/`middleName`/`gender`/`dateOfBirth`) — not
`classArmId` (`/transfer-class`), not `status` (`/withdraw`), not
`admissionNumber` (immutable), and no longer any guardian field. Edit a
guardian's own data via `PATCH /guardians/:id`, or the set of guardians via
the `/students/:id/guardians` endpoints below.

### `POST /students/:id/withdraw`

Body: `{ reason }`. Sets `status: WITHDRAWN`. `reason` is not a student
column — it's recorded in the audit log's `metadata`.

### `POST /students/:id/transfer-class`

Body: `{ classArmId }`. Updates the student's enrollment for the current
session. `404` if `classArmId` isn't in the caller's school.

### `PATCH /students/:id/residency` (v0.10 step 1, SPEC_V0.10.md §4)

`PROPRIETOR`/`SCHOOL_ADMIN` only — a dedicated action, same shape as
`/withdraw`/`/transfer-class` above, not folded into the general `PATCH
/students/:id`. Body: `{ residency: "DAY" | "BOARDING" }`. `BOARDING` is
`400` while the school's `hasBoarding` flag is off.

---

## Guardians (v0.2 step 4, SPEC_V0.2.md §2)

`PROPRIETOR`/`SCHOOL_ADMIN` full access; `TEACHER` read-only (`GET` only —
every mutation `403`s); `SUPER_ADMIN` no access (`403`). Every mutation
writes an `audit_logs` row. A `Guardian` may be linked to more than one
`Student` (siblings) via `student_guardians`; editing the guardian record
updates every student it's linked to at once.

### `GET /students/:id/guardians`

Every link for the student, primary first: `{ id, guardianId, relationship,
isPrimary, firstName, lastName, phone, email, address }[]`. `404` outside the
caller's school.

### `POST /students/:id/guardians`

Add a guardian to an existing student — same two modes as `POST /students`'s
`guardians[]` entries (`guardianId` to link existing, or
`firstName`/`lastName`/`phone` to create new), `relationship` always
required. **No `isPrimary` field exists on this endpoint** — adding a
guardian to a student who already has one or more never steals primary; the
server sets `isPrimary: true` only if this is the student's first-ever
guardian link. Reassigning primary is only possible via the `/primary`
endpoint below.

**Response `201`**: the new link (`StudentGuardianSummary` shape, see `GET`
above).

**Response `400`**: neither `guardianId` nor `firstName`/`lastName`/`phone`
given.

**Response `404`**: the student, or a supplied `guardianId`, isn't in the
caller's school.

### `DELETE /students/:id/guardians/:guardianId?force=`

Unlink a guardian from a student.

- **`409`** if this is the student's primary guardian and other links exist
  — reassign primary first (message says so).
- **`400`** if this is the student's *only* guardian, unless `?force=true`.
- On success, if the guardian now has **zero** links across the whole
  school, the `Guardian` row itself is soft-deleted (`deletedAt`) — dead data
  otherwise, since nothing lists "unlinked guardians."

**Response `200`**: `{ id }` (the removed link's id).

### `PUT /students/:id/guardians/:guardianId/primary`

Makes `:guardianId` the student's primary guardian, atomically demoting the
current one. Concurrency-safe: the swap runs inside a transaction that locks
every guardian-link row for the student (`SELECT ... FOR UPDATE ... ORDER BY
id`) before deactivating the old primary and activating the new one — see
docs/DECISIONS.md for why the lock (and its row order) is load-bearing, not
decorative.

**Response `200`**: the now-primary link (`StudentGuardianSummary` shape).

**Response `404`**: the student, or `:guardianId` isn't currently linked to
it, or either is outside the caller's school.

### `PATCH /guardians/:id`

Edit a guardian's own fields (`firstName`/`lastName`/`phone`/`email`/
`address`) — tenant-scoped, independent of which student(s) it's linked to.
If the guardian is linked to more than one student (the sibling case), every
linked student's `GET /students/:id/guardians` reflects the change
immediately, since they all point at the same row.

**Response `404`**: outside the caller's school.

---

## Users — removed in v0.3

`GET`/`POST`/`PATCH /users` and `POST /users/:id/reset-password` existed
from step 8 of v0.1 through v0.2 (`SCHOOL_ADMIN` only), superseded by
`/personnel` in v0.2 and marked `@deprecated` with a planned v0.3 removal.
That removal happened in v0.3 step 1 (SPEC_V0.3.md §1) — the controller,
service, and DTOs are deleted entirely; all four routes now `404`. Use
`/personnel` (create/update/reset-password) and `/teachers` (read) for
everything this used to cover.

---

## Dashboard

Added in step 8. `SCHOOL_ADMIN` and `TEACHER` both have read access, scoped
to the caller's school.

### `GET /dashboard/stats`

**Response `200`**
```json
{
  "totalActiveStudents": 25,
  "studentsByLevel": [{ "levelName": "JSS 1", "rank": 1, "count": 8 }],
  "currentSession": "2026/2027",
  "currentTerm": "FIRST"
}
```
`studentsByLevel` counts only students currently enrolled (current session)
and `ACTIVE`, grouped by class level, ordered by `rank`. Computed with one
grouped raw SQL query, not one query per level. If the school has no
current session yet, `studentsByLevel` is `[]` and `currentSession`/
`currentTerm` are `null` rather than erroring.

`totalActiveStudents` is scoped to the **current session** too (`ACTIVE`
students with an enrollment in `currentSession`) — not a school-wide count.
`0` right after activating a freshly-created, empty session is expected and
correct; that's exactly what the frontend's empty-session banner (v0.2 §4)
keys off of. If the school has no current session, this is `0`.

---

## Personnel (v0.2, SPEC_V0.2.md §2)

`PROPRIETOR`/`SCHOOL_ADMIN` only — unlike Students, there is no `TEACHER`
row at all here, not even read. Supersedes `/users` (see above). Every
mutation writes an `audit_logs` row.

### `GET /personnel?role=&jobTitle=&search=&page=&pageSize=`

Staff list — `staff_profiles` joined with `users`. `role` filters to
`PROPRIETOR`/`SCHOOL_ADMIN`/`TEACHER`/`BURSAR` (`BURSAR` added v0.10 step
1, SPEC_V0.10.md §2); `jobTitle` to any `JobTitle` value — note `JobTitle`
has its own, unrelated `BURSAR` member (a job-title descriptor, independent
of the `role`; a user can have `role: BURSAR` and/or `jobTitle: BURSAR`,
neither implies the other). `search` is ILIKE against first name, last
name, or email. Paginated, ordered by `firstName`, tiebreak `id`. Response
items never include `passwordHash`; the resource's own id is the **user's**
id (field `id`), with the staff profile row's id separately as
`staffProfileId`.

### `POST /personnel`

Body: `{ email, firstName, lastName, role, jobTitle, phone?, qualification?, dateEmployed?, password }`.
`role` must be `PROPRIETOR`/`SCHOOL_ADMIN`/`TEACHER`/`BURSAR`. Unlike the old
`/users` (and unlike reset-password below), **the caller supplies the
password** — same shape as `POST /schools`'s admin sub-object — rather than
the server generating one. Creates the `user` + `staff_profile` in one
transaction; `staffNumber` is auto-generated as `{prefix}/STF/{4-digit
sequence}` (no year component, unlike admission numbers), serialized per
school by the same advisory-lock pattern.

**Response `409`**: a user with this email already exists in this school.

### `PATCH /personnel/:userId`

Body: any of `firstName`, `lastName`, `role`, `jobTitle`, `phone`,
`qualification`, `status`.

**Response `400`**: caller attempted to change their **own** `role`, or the
target is the school's last `PROPRIETOR`/`SCHOOL_ADMIN` and `role` would
change them to `TEACHER` or `BURSAR` (v0.10 step 1 — widened from
`TEACHER`-only, same admin-less-school risk either way).

**Response `404`**: `:userId` isn't a personnel record in the caller's school.

### `POST /personnel/:userId/reset-password`

Sets a new server-generated temporary password, revokes all of that
user's active refresh tokens **across every family/device** (an
admin-triggered "nuke this user's access everywhere" action, deliberately
not scoped to a single family like the automatic reuse-detection in
`POST /auth/refresh` — see docs/SPEC_V0.8.5.md §5), and (v0.3) sets
`mustChangePassword: true`
so they're forced through `POST /auth/change-password` on next login.
Works for any user in the tenant, not only ones with a `staff_profile`.
The v0.2 `POST /users/:id/reset-password` alias this used to also be
reachable through was removed in v0.3 (see "Users — removed in v0.3"
above).

**Response `200`**: `{ temporaryPassword }` — shown once, never retrievable again.

---

## Teachers (v0.2, SPEC_V0.2.md §2)

Read-shaped views over Personnel + assignments. `PROPRIETOR`/`SCHOOL_ADMIN`/`TEACHER`
all have read access (unlike Personnel above) — teachers can see their own
profile and assignments here.

### `GET /teachers?search=&page=&pageSize=`

Same shape as `GET /personnel`, filtered to `role: TEACHER`.

### `GET /teachers/:userId`

Profile plus current-session assignments: `classTeacherOf` (arms this
teacher is the class teacher of) and `subjectsTaught` (subject + arm
pairs, each carrying the assignment's own `id` — added in v0.2 step 5 so
the Teachers UI can target `DELETE /subject-assignments/:id` directly from
this list; see docs/DECISIONS.md). Three queries total regardless of data
size — no N+1 (SPEC_V0.2.md §5).

**Response `404`**: `:userId` isn't a `TEACHER` with a staff profile in the
caller's school.

### `GET /me/teaching` (v0.3, SPEC_V0.3.md §2)

The caller's **own** current-session teaching load — any authenticated
role (works for a PROPRIETOR/SCHOOL_ADMIN who also happens to hold a
class-teacher/subject-teacher assignment, not just `TEACHER`). A separate
endpoint from `GET /teachers/:userId` (not a param-less alias of it) —
reuses the same class-teacher/subject-teacher join shape, plus a
current-session enrollment count per class arm that `GET
/teachers/:userId` doesn't return (so that endpoint's response for admins
stays unchanged). Exempt from pagination (bounded by the caller's own
assignments — see CLAUDE.md §5 amendment, SPEC_V0.3.md §5).

**Response `200`**
```json
{
  "classTeacherOf": [
    { "classArmId": "...", "className": "JSS 1 A", "sessionId": "...", "sessionName": "2026/2027", "enrollmentCount": 42 }
  ],
  "subjects": [
    { "id": "...", "subjectId": "...", "subjectName": "Mathematics", "classArmId": "...", "className": "JSS 1 A" }
  ],
  "currentSessionId": "...",
  "currentTermId": "...",
  "currentTermName": "FIRST"
}
```
Both arrays are `[]`, not an error, for staff with no assignments.
`currentSessionId`/`currentTermId`/`currentTermName` (added v0.4 step 4)
are the school's current `isCurrent` session/term, `null` if none is set —
`TEACHER` has no other way to discover the current term (`GET /sessions`
and `GET /terms` are both admin-only), and the bulk score-entry grid's
picker needs it.

### `GET /me/profile` (v0.6 step 3, SPEC_V0.6.md §2.3)

`STUDENT` only. The caller's own basic profile — **not** the richer admin
`StudentDetail` shape (no guardians, no full history). `studentId` is
resolved server-side from `users.student_id` (the caller's own JWT
subject); there is no id param on this route at all.

```json
{
  "studentId": "...", "firstName": "Chidi", "lastName": "Okafor",
  "admissionNumber": "SUN/2026/0099", "gender": "MALE", "dateOfBirth": "2013-04-02",
  "status": "ACTIVE", "currentClassArmLabel": "JSS 1 A"
}
```
`currentClassArmLabel` is `null` if the student has no enrollment in the
current session.

### `GET /me/terms` (v0.6 step 3, SPEC_V0.6.md §2.3)

`STUDENT` only. The sessions/terms the caller was ever enrolled in (their
own `student_enrollments` rows only) — exists so a term picker has
something to read without broadening `GET /sessions`/`GET /terms`'s
admin-only `@Roles()` (the same reason `currentSessionId`/`currentTermId`
above exist for `TEACHER` instead of widening those endpoints).

```json
{
  "sessions": [
    {
      "id": "...", "name": "2026/2027", "isCurrent": true,
      "terms": [
        { "id": "...", "name": "FIRST", "isCurrent": true, "closedAt": null }
      ]
    }
  ]
}
```

### `GET /me/report-card?termId=&sessionId=` (v0.6 step 3, SPEC_V0.6.md §2.3)

`STUDENT` only. The caller's **own** report card — no `studentId` param
anywhere on this route; `MeService` resolves it from `users.student_id`
before calling the exact same `GradesService.getReportCard()` staff/
`TEACHER` callers use (`GET /students/:id/report-card` above), passing the
caller's own `AuthenticatedUser` through unchanged. That's what makes the
published-only filter below apply — not a fork, not a new "published"
concept.

Response shape is identical to `GET /students/:id/report-card`'s (same
type), with these differences baked into the query itself:
- `subjects` only ever includes `term_subject_results` with
  `status = PUBLISHED` — a `DRAFT`/`PENDING_APPROVAL` subject (including
  one with an absent-but-unpublished component) is **absent from the
  array entirely**, not a hidden field on a row that's there.
- `overall` is `null` unless `term_overall_results.status = PUBLISHED` —
  which `computeOverallStatus()` (`grade-computation.ts`) only reaches
  once **every** one of the student's subjects for the term is itself
  `PUBLISHED`. There is no partial/live ranking path; positions are
  always the ones `publish()`/`recompute()` already froze on the row.
- `remarks` (teacher/principal) are `null` unless `overall` is non-null —
  a remark shouldn't be visible ahead of the term's results actually
  being out.

Enrolled in the term with nothing published yet → **200**,
`{ "subjects": [], "overall": null, ... }` — a clean empty state, never an
error. Never enrolled in the term at all → the same `404` the staff
endpoint already returns (`"Student has no enrollment for this
session."`) — a different case ("not your term," not "nothing published
in your term").

**Response `400`**: any extra field in the query string (e.g. a smuggled
`studentId`) — the global `ValidationPipe`'s `forbidNonWhitelisted: true`
rejects it before the handler runs; `GetStudentResultsQueryDto` only ever
declared `termId`/`sessionId`, on this route or the staff one. **Response
`403`**: any role other than `STUDENT` — including `PARENT`: a parent has
no single "self" student, so this route isn't theirs; see `/me/children/*`
below.

### `GET /me/children` (v0.6 step 4, SPEC_V0.6.md §2.4)

`PARENT` only. The child-switcher's data — one entry (the same `MyProfile`
shape as `GET /me/profile`) per student **directly** linked to the
caller's own guardian record (`users.guardian_id`, resolved from the
token). This is the exact inverse of v0.6 step 1's `child_not_covered`
check: a family member grouped into the same household but never
directly linked to this guardian never appears here — not filtered out
after the fact, never fetched. A guardian linked to zero students returns
`{ "children": [] }`, not an error.

```json
{ "children": [ { "studentId": "...", "firstName": "Kemi", "lastName": "Okafor", "admissionNumber": "SUN/2026/0057", "gender": "FEMALE", "dateOfBirth": "2014-02-11", "status": "ACTIVE", "currentClassArmLabel": "JSS 1 A" } ] }
```

### `GET /me/children/:childId/profile` / `/terms` / `/report-card?termId=&sessionId=` (v0.6 step 4, SPEC_V0.6.md §2.4)

`PARENT` only. Same three shapes as the `STUDENT` routes above
(`MyProfile` / `MyAcademicContext` / `ReportCardResponse`), scoped to one
of the caller's **own** children instead of the caller themselves.

`childId` **is** a request field here — unlike the `STUDENT` routes, a
parent has more than one child, so there has to be one. Every handler
resolves the caller's allowed child-id set from `users.guardian_id` and
checks `childId` against it **before running any grade/profile query** —
not after, not as a defense-in-depth afterthought:

```ts
private async assertChildBelongsToCaller(userId: string, childId: string): Promise<void> {
  const childIds = await this.resolveOwnChildIds(userId);
  if (!childIds.includes(childId)) throw new NotFoundException("Student not found.");
}
```

**Response `404`**: `childId` doesn't resolve to one of the caller's own
directly-linked children — whether it's a garbage id, a real student in a
wholly different family, a `child_not_covered` family member, or a real
student in another school entirely, they all 404 **identically** through
this one allow-list check (no existence leak either way). The report-card
route then delegates to the exact same `GradesService.getReportCard()`
Step 3 uses (`publishedOnlyForSelfView` there already covers `PARENT`
alongside `STUDENT`) — same published-only filter, same remarks gate, not
a second copy of either.

A child directly linked to **two** guardians correctly appears under both
parents' `GET /me/children` — that's the intended blended-family case
(SPEC_V0.6.md §2.2b), not a leak.

**Response `403`**: any role other than `PARENT` — including `STUDENT`:
these routes take a `childId`, which means nothing for an account that
only ever reads its own single record via `/me/profile`/`/me/report-card`
above.

---

## Subject assignments (v0.2, SPEC_V0.2.md §2)

`PROPRIETOR`/`SCHOOL_ADMIN` only.

### `POST /subject-assignments`

Body: `{ subjectId, classArmId, teacherUserId }` → the **current session**.
Immutable insert, not an upsert — unlike `PUT /class-arms/:id/class-teacher`,
a taken slot doesn't silently replace; the caller must `DELETE` then `POST`
to reassign.

**Response `404`**: `subjectId`, `classArmId`, or `teacherUserId` doesn't
resolve within the caller's school (the latter must also be a `TEACHER`
with a `staff_profile`).

**Response `409`**: the `(subject, arm, session)` slot is already taken —
message names the current holder, e.g. *"This subject is already assigned
to Bola Ogundare for this class."*

### `DELETE /subject-assignments/:id`

Removes the assignment. `404` if `:id` isn't in the caller's school
(including a repeat `DELETE`).

---

## Subjects (v0.2 step 3, SPEC_V0.2.md §2)

Manage: `PROPRIETOR`/`SCHOOL_ADMIN` only. View (`GET`): also `TEACHER`.

### `GET /subjects`

Paginated, ordered by `name`. Soft-deleted subjects always excluded. Each
row includes `classLevels` (ordered by `rank`) — added in v0.2 step 6 so
the Subjects tab can show them as chips without a per-subject GET (there
isn't one) or an N+1.

### `POST /subjects`

Body: `{ name, code? }`. `409` on a duplicate `name` within the school.

### `PATCH /subjects/:id`

Body: any of `name`, `code`.

### `DELETE /subjects/:id`

Soft delete (`deleted_at`).

**Response `409`**: the subject has at least one `subject_teacher_assignment`
(any session — a past assignment still counts as a real dependency).

### `PUT /subjects/:id/levels`

Body: `{ classLevelIds: [] }` — replaces the subject's `subject_class_levels`
set wholesale (delete-all-then-recreate in one transaction).

**Response `404`**: one or more `classLevelIds` don't belong to the caller's school.

**Response `200`**: the subject with its current `classLevels` (ordered by `rank`).

---

## Classes (v0.2 step 3, SPEC_V0.2.md §2)

Read-shaped views for the Classes tab. `PROPRIETOR`/`SCHOOL_ADMIN`/`TEACHER` can all read.

### `GET /classes`

Every class level with its arms, each carrying the **current session's**
enrollment count and class teacher (`null` if unassigned or if the school
has no current session — never an error). Computed as a single SQL
statement (a CTE resolving the current session, LEFT JOINed against
enrollments and class-teacher assignments, grouped) — query count doesn't
scale with the number of levels/arms/students (SPEC_V0.2.md §5).

**Response `200`**
```json
[
  { "id": "...", "name": "JSS 1", "rank": 1, "arms": [
    { "id": "...", "name": "A", "enrollmentCount": 25, "classTeacher": { "userId": "...", "firstName": "Bola", "lastName": "Ogundare" } }
  ] }
]
```

**`TEACHER` scoping** (SPEC_V0.5.1.md §2.4, v0.5.1 step 2): the SQL above
is unchanged and still runs for every role — `SCHOOL_ADMIN`/`PROPRIETOR`
get its result as-is. For `TEACHER`, the arm list is then filtered in
application code to arms they're the class-teacher of or hold a subject
assignment in this session (same relationship `GET /class-arms/:id`'s
`403` and grade-read access use — one shared helper, can't drift). Levels
left with zero visible arms after filtering are dropped, not returned
empty. A teacher with no assignments at all this session gets `[]`.

`PROPRIETOR`/`SCHOOL_ADMIN` only. Pays the v0.1 debt (the student History
tab's placeholder note).

### `GET /audit-logs?entityType=&entityId=&page=&pageSize=`

Paginated, newest first (`createdAt` desc, tiebreak `id`). `entityType`/
`entityId` both optional and combinable — e.g. `entityType=student&entityId=...`
returns one student's full history (create, withdraw with its reason in
`metadata`, etc.).

**Response `200`**
```json
{
  "items": [{
    "id": "...", "action": "student.withdraw", "entityType": "student", "entityId": "...",
    "metadata": { "reason": "relocated" }, "createdAt": "...",
    "actor": { "id": "...", "firstName": "Adaobi", "lastName": "Nwachukwu" }
  }],
  "total": 1, "page": 1, "pageSize": 20
}
```

---

## Grade boundaries + grading presets (v0.3, SPEC_V0.3.md §2)

Score → grade mapping. `PUT` is `PROPRIETOR`/`SCHOOL_ADMIN` only; `GET
/grade-boundaries` additionally allows `TEACHER` (read-only — they'll
need this reference once score entry lands in v0.4, no reason to gate it
until then). All three endpoints exempt from pagination (CLAUDE.md §5
amendment) — bounded to 2-12 rows, or exactly 2 static tables for presets.

### `GET /grade-boundaries`

Ordered by `sortOrder`, tiebreak `id`.

### `PUT /grade-boundaries`

Body: `{ "boundaries": [{ "grade", "minScore", "maxScore", "remark",
"sortOrder" }, ...] }` — a named-property wrapper, not a bare array
(matches this API's existing array-body convention, e.g. `PUT
/subjects/:id/levels`'s `{ classLevelIds }` — see docs/DECISIONS.md).

Replaces the school's entire set atomically: validates 2-12 rows,
integer scores in 0-100, the full set **tiles 0-100 with no gaps or
overlaps** (starts at 0, ends at 100, each row's `minScore` is exactly
the previous row's `maxScore + 1` once sorted by score), and unique
grades, all in one transaction.

**Response `200`**: the new set, ordered by `sortOrder`.

**Response `400`**: a gap, an overlap, a duplicate grade, or a set that
doesn't start at 0 / end at 100 — message names the specific problem
(e.g. `"D7" (45-49) and "E8" (44-48) overlap.` or `There's a gap between
49 and 55.`).

Audited manually (`gradeBoundaries.replace`, `entityId` = the school's own
id — there's no single row's id to key off for a whole-set replace), not
via the standard `@Audit()`/`AuditInterceptor` (which reads `response.id`
off a single-entity response and would silently skip logging an array
response).

### `GET /grading-presets`

`PROPRIETOR`/`SCHOOL_ADMIN` only. Static, no DB — two apply-with-one-click
tables for the `PUT /grade-boundaries` UI to fill from:

```json
{
  "waec9Point": [
    { "grade": "A1", "minScore": 75, "maxScore": 100, "remark": "Excellent", "sortOrder": 1 },
    "... B2, B3, C4, C5, C6, D7, E8, F9 ...",
    { "grade": "F9", "minScore": 0, "maxScore": 39, "remark": "Fail", "sortOrder": 9 }
  ],
  "simpleAToF": [
    { "grade": "A", "minScore": 70, "maxScore": 100, "remark": "Excellent", "sortOrder": 1 },
    "... B, C, D ...",
    { "grade": "F", "minScore": 0, "maxScore": 44, "remark": "Fail", "sortOrder": 5 }
  ]
}
```
Both tile 0-100 with no gaps/overlaps, same as the rule the `PUT` enforces
on whatever a school actually saves. `simpleAToF`'s exact bands aren't
specified in SPEC_V0.3.md beyond "a simple A-F preset" — this 5-band
scheme was chosen for this step (docs/DECISIONS.md). Purely a local
lookup table — no external WAEC/NECO system, API, or result submission
involved (doesn't touch CLAUDE.md §9's "WAEC/NECO integration"
out-of-scope line).

---

## Evaluations — authoring & score entry (v0.7 steps 1-2, SPEC_V0.7.md §2/§3/§5; publish model replaced v0.7.4 step 1, SPEC_V0.7.4.md §2)

v0.7 replaces v0.4's fixed CA1/CA2/Exam weighted-component model with
teacher-created **evaluations** — arbitrarily many per (class arm,
subject, term), each scored natively **out of 100** (no weights, no
per-evaluation `maxScore`).

**v0.7.4 step 1 replaced subject-level publish with per-evaluation
publish** (docs/DECISIONS.md) — `Evaluation` now carries its own
`status`/`publishedAt`, and a subject's `term_subject_result.status`/
`total_score` are **derived**, not directly set: a subject counts as
`PUBLISHED` once a student has ≥1 decided (score-or-absent) row among the
subject's *currently-published* evaluations, and `total_score` is the
average of published evaluations only — a real score or an explicit
absence on an evaluation that isn't published yet contributes nothing to
the total (this is a live-figures-until-declared-final model, "Pronote-
style": saving a score on an unpublished evaluation no longer moves the
subject total the way it did pre-v0.7.4). There is no `PENDING_APPROVAL`
tier at the subject level any more: a subject is `DRAFT` until at least
one of its evaluations is published, full stop. `term_overall_results.status`
can still read `PENDING_APPROVAL` — that's a **cross-subject** aggregate
over a mix of `DRAFT`/`PUBLISHED` subject rows, unrelated to the retired
per-subject tier, and is unaffected by this change
(`recomputeOverallForClassArm`/`computeOverallStatus` are byte-for-byte
unchanged — they simply inherit the new subject-derivation semantics from
upstream).

Step 1 (v0.7) shipped the engine + score-entry endpoint; step 2 (v0.7)
added creating/editing/deleting an `Evaluation` itself, plus the authoring
UI. v0.7.4 step 1 then moved publish/unpublish from the subject to the
individual evaluation (see `POST /grades/evaluations/:id/publish`/
`.../unpublish` below) and re-scoped the authoring gates and edit-lock to
match.

`TEACHER`: only their own `subject_teacher_assignments` (checked at the
session level — assignments carry no `term_id`; `termId` in these requests
is just which term's scores within that session-level assignment).
`SCHOOL_ADMIN`/`PROPRIETOR`: any class/subject in their school. `SUPER_ADMIN`
has no access (403, via `@Roles()` — it's absent from the list). Cross-tenant
ids (a `classArmId`/`subjectId`/`evaluationId`/`termId` belonging to another
school) always 404, checked before role/assignment — a cross-tenant probe
gets a uniform 404 regardless of caller role (CLAUDE.md §4).

### `GET /grades/evaluation-scores`

Query: `classArmId`, `subjectId`, `evaluationId`, `termId` (all required
UUIDs). Returns the entry grid for one class + subject + evaluation +
term: the class arm's current-session roster (excludes soft-deleted/
withdrawn students) each with their existing `raw_score` for this
evaluation (`null` if unentered). Unpaginated (CLAUDE.md §5 exception — a
class arm is bounded ~150, SPEC_V0.4.md §2 says return all rather than
paginate).

Carries a top-level `evaluationStatus`: `"DRAFT" | "PENDING_APPROVAL" |
"PUBLISHED"` (the middle value is never actually set any more, kept only
for shape stability) — **v0.7.4 step 1** (SPEC_V0.7.4.md §2): publish is
now per-`Evaluation`, so this is the evaluation's own `status` column, one
value for the whole grid, not a per-row field sourced from
`term_subject_results`. Before v0.7.4 this repeated per-row and could be
genuinely mixed (one student published, another still draft); it can't any
more — the completeness gate means an evaluation is either published for
its entire roster or for no one. Also carries the slice's term-lock state
(SPEC_V0.5.md §2.3, carried forward unchanged): `termClosed`, `locked`,
`unlockReason` — orthogonal to `evaluationStatus`: that's the publish lock,
this is the term-close lock, either can be true independent of the other.

**Response `200`**
```json
{
  "classArmId": "...", "subjectId": "...", "evaluationId": "...", "termId": "...",
  "evaluationStatus": "DRAFT",
  "termClosed": false, "locked": false, "unlockReason": null,
  "rows": [
    { "studentId": "...", "firstName": "...", "lastName": "...", "admissionNumber": "SUN/2026/0001", "rawScore": 17, "isAbsent": false }
  ]
}
```

**Response `403`**: `TEACHER` requesting a class/subject they aren't
personally assigned to (same tenant).

**Response `404`**: any of the four ids don't resolve within the caller's
own tenant, **or** (SPEC_V0.5.1.md §2.1/§2.2) no `subject_teacher_assignment`
exists at all for this (subject, class arm, session) — `SCHOOL_ADMIN`/
`PROPRIETOR` included. A subject only exists for a class once *some*
teacher is assigned to teach it there; until then it's "not gradeable,"
not "you lack permission," so this is `404`, deliberately different from
the `TEACHER` `403` above. Assign a teacher via `POST /subject-assignments`
to unlock entry.

### `PUT /grades/evaluation-scores`

Body: `{ classArmId, subjectId, evaluationId, termId, scores: [{ studentId, rawScore?, isAbsent? }] }`.
`rawScore` is nullable (clears a previously entered score) and validated
`0..100` at the DTO level (native — every evaluation is out of 100, no
per-row `maxScore` lookup needed). `rawScore` and `isAbsent: true` can
never both be set on the same score (400 at the DTO level; a DB `CHECK`
is the last-resort backstop). Every `studentId` must be in the resolved
roster.

Bulk upsert, **atomic per request**: every score and every `studentId` is
validated before anything is written; a single bad entry rejects the whole
batch with nothing persisted. **Idempotent**: re-sending an identical
payload is safe — `evaluation_scores`' existing `(evaluationId, studentId)`
unique is the upsert key. A `pg_advisory_xact_lock` keyed on
`(termId)` is acquired first (SPEC_V0.5.md §2.3 — shared with the exam
track below, since a closed term blocks editing either), then one keyed
on `(schoolId, subjectId, classArmId, termId)` serializes concurrent
saves to the same grid.

Recomputes each affected student's `term_subject_results` row at the end
of the same transaction — re-derived (**v0.7.4 step 1**: from only the
subject's *currently-published* evaluations, not every active one; see
the section intro above) from all of that student's current scores across
those published evaluations for this subject/term, not just the one this
call wrote (`grades/grade-computation.ts`'s `computeEvaluationAverage`):
`total_score`, `auto_grade`, `final_grade` (`override_grade` is preserved
only for an admin/proprietor correction to an already-published row — see
the published-lock note below; cleared otherwise). `status` is usually
`DRAFT` for a freshly-saved (unpublished) evaluation, but **not always**:
if this student already has a *different*, already-`PUBLISHED` evaluation
for the same subject/term, the subject stays derived-`PUBLISHED` — this
call only ever writes the evaluation it targets, which stays `DRAFT`
regardless (only `POST /grades/evaluations/:id/publish` sets an
evaluation's own `status`); the subject-level `status` this recompute
writes is a separate, derived value. Positions and `term_overall_results`
are untouched here (computed at publish time).

**Response `200`**: the touched rows only (not the whole roster — the
frontend already has the rest from `GET`), each with its saved `rawScore`/
`isAbsent` plus the freshly recomputed subject-result summary.
```json
{
  "classArmId": "...", "subjectId": "...", "evaluationId": "...", "termId": "...",
  "savedCount": 3,
  "rows": [
    { "studentId": "...", "rawScore": 14, "isAbsent": false, "totalScore": 14, "autoGrade": "F9", "finalGrade": "F9", "status": "DRAFT" }
  ]
}
```

**Response `400`**: a `rawScore` outside `0..100`, both `rawScore` and
`isAbsent: true` set on the same score, or a `studentId` not enrolled in
this class arm's current-session roster.

**Response `409`**: the term is closed for this class+subject with no
active unlock (`{ termLocked: true }` — SPEC_V0.5.md §2.3), **or** this
evaluation is already `PUBLISHED` (`{ lockedStudentIds: [...] }` — v0.7.4
step 1: keyed to the evaluation, not the subject, so `lockedStudentIds` is
always the entire roster, never a partial subset — one evaluation is
published for everyone or no one). `SCHOOL_ADMIN`/`PROPRIETOR` may bypass
the published-lock specifically to correct an already-published score/
absence (SPEC_V0.5.1.md §2.5) — `TEACHER` 409s unconditionally either way.
The closed-term lock has no such bypass; it requires the principal's
unlock flow (`POST /terms/:id/unlock`) first, regardless of role.

**Response `403`/`404`**: same rules as `GET /grades/evaluation-scores` above.

Audited manually (`grades.saveEvaluationScores`, `entityId` = `classArmId`),
one row per bulk save, metadata includes `publishedBypassStudentIds` (empty
for an ordinary save, populated only for the admin/proprietor published-lock
bypass above, so that sensitive path stays traceable).

### `GET /grades/evaluations` / `POST /grades/evaluations` (v0.7 step 2, SPEC_V0.7.md §3; POST narrowed v0.7.4 step 3)

The authoring surface — teacher-created evaluations. **v0.7.4 step 1**
(SPEC_V0.7.4.md §2): an `Evaluation` now carries its OWN `status`/
`publishedAt` columns — publish is per-evaluation, so authoring gates
below check THIS evaluation's own status, not a subject-wide
`term_subject_results` lookup the way pre-v0.7.4 did.

**`GET`** — `TEACHER` (must hold the `subject_teacher_assignment`)/
`SCHOOL_ADMIN`/`PROPRIETOR` — same role list as scoring, unchanged. Query:
`classArmId`, `subjectId`, `termId`. Returns every active (non-deleted)
evaluation for that exact slice, oldest first, plus the SAME lock-state
fields `GET /grades/evaluation-scores` carries (`termClosed`, `locked`,
`unlockReason`) — so a "+ New evaluation" affordance can show a blocked
state up front, before the teacher opens the form, not as a bare `409`
after submitting.

```json
{
  "classArmId": "...", "subjectId": "...", "termId": "...",
  "termClosed": false, "locked": false, "unlockReason": null,
  "evaluations": [
    { "id": "...", "name": "CA 1", "description": "Fractions quiz", "status": "DRAFT", "publishedAt": null, "createdAt": "...", "createdBy": "..." }
  ]
}
```

**`POST`** — **`TEACHER`-only as of v0.7.4 step 3** (SPEC_V0.7.4.md §4,
Item 4): `SCHOOL_ADMIN`/`PROPRIETOR` get a categorical `403` — evaluation
authorship no longer has an admin-stepping-in escape hatch, even against a
subject with no `subject_teacher_assignment` at all (the `403` fires on
role before tenant/data resolution ever runs). Body: `{ classArmId,
subjectId, termId, name, description }`. `name` (1-200 chars) and
`description` (1-2000 chars) are both required (SPEC_V0.7.md §3 — no
optional description). classArmId/subjectId/termId are fixed at creation —
there is no "move this evaluation to another term" operation. Always
created `DRAFT`.

- **`409` `{ termLocked: true }`**: the term is closed for this class+
  subject with no active unlock — same shared term lock the scoring
  endpoints use (closing a term blocks editing either track).
- **`403`**: `TEACHER` not assigned to this subject/class (or any
  non-`TEACHER` role, categorically).
- **`404`**: any id doesn't resolve within the caller's tenant — an
  assigned `TEACHER`'s cross-tenant attempt, specifically (no
  `subject_teacher_assignment` for a *non-existent-to-this-caller*
  subject/class looks identical to a real cross-tenant miss).

**No published-subject gate any more** (v0.7.4 step 1 — removed): a
sibling evaluation of the same subject being `PUBLISHED` has no bearing on
creating a new one. Adding CA3 while CA1 is already published is the
normal case now — CA3 starts as its own fresh, unpublished evaluation and
doesn't disturb CA1's already-derived contribution to the subject total.

**Response `200`/`201`**: the created/listed evaluation(s) — `{ id, name, description, status, publishedAt, createdAt, createdBy }`.

Audited (`evaluation.create`, standard `@Audit()`/`AuditInterceptor`).

### `PATCH /grades/evaluations/:id` (v0.7 step 2, re-scoped v0.7.4 step 1, narrowed v0.7.4 step 3)

`TEACHER`-only (assigned), categorical — same narrowing as `POST` above.
Body: `{ name?, description? }` — at least one required (`400` if both
omitted). Name/description only; re-scoping isn't in scope.

- Freely editable by the assigned `TEACHER` while **this evaluation** is
  `DRAFT`.
- **`403` for EVERY role, including `PROPRIETOR`, once this evaluation is
  `PUBLISHED`** (v0.7.4 step 3 — the PROPRIETOR edit-through-published
  escape hatch is removed entirely). "Declared final = frozen" now applies
  to the owner too: `POST /grades/evaluations/:id/unpublish` first, then
  edit, then republish. (Previously: `PROPRIETOR` alone could still edit a
  published evaluation, mirroring `PUT /grades/override`'s data-dependent
  shape — that mirroring is gone; override itself is unchanged.)
- Same term-lock `409` as create.
- No recompute — name/description never feed the average.

Audited (`evaluation.update`).

### `DELETE /grades/evaluations/:id` (v0.7 step 2, re-scoped v0.7.4 step 1)

`PROPRIETOR` only, categorical — enforced at the route (mirrors
`POST /grades/evaluations/:id/unpublish` exactly, not data-dependent).

- **`409`**: **this evaluation** is already `PUBLISHED`. Blocks outright —
  confirmed no force-delete-through-published path. Unpublish first, then
  delete. (Re-scoped from "this subject's results" to "this evaluation" —
  a sibling evaluation's publish state has no bearing here.)
- Same term-lock `409` as create/edit.
- Otherwise: soft-deletes (`deleted_at`) and recomputes every affected
  student's `term_subject_result` for this class arm/subject/term — the
  deleted evaluation is automatically excluded from every future average/
  completeness check (every recompute already filters `deleted_at: null`,
  zero new branching). No cross-subject overall cascade runs here: because
  delete is blocked while THIS evaluation is published, it's guaranteed
  `DRAFT` at delete-time, so deleting it can only ever remove a
  (non-counting) contribution, never flip anyone's derived subject/overall
  status, and no first-ever-row case can arise (docs/DECISIONS.md — a
  future change allowing force-delete through a published evaluation must
  add that cascade back).

**Response `200`**: `{ id }`. **Response `404`**: doesn't resolve within the caller's tenant.

Audited (`evaluation.remove`).

### `POST /grades/recompute`

`SCHOOL_ADMIN`/`PROPRIETOR` only (`TEACHER` 403s even on their own
assignment) — `200`, not the `POST` default `201`.

Body: `{ classArmId, subjectId, termId }` (no `evaluationId` — re-derives
`term_subject_results` for every student in the roster from whatever
`evaluation_scores`/evaluation-publish-state currently exist across all
active evaluations, e.g. after a roster fix). Same recompute path
`PUT /grades/evaluation-scores` triggers internally, just manually re-run;
not audited (a derived-state refresh, not a source-of-truth write).

**v0.7.4 step 1**: the old "409 if any student's row is already
`PUBLISHED`" block is **removed** — that block protected a subject-level
publish declaration a recompute could otherwise silently overwrite; there's
no such externally-declared state left to protect, since recompute never
touches `evaluation_scores` or any evaluation's own `status`, only
re-derives the same way a publish/unpublish/save already would. A
necessary consequence, found and fixed during this step (not a pre-planned
change): `recomputeStudents()` always nulls `subjectPosition` (ranking is
the caller's job), so now that recompute can run against an
already-published subject, it re-ranks the currently-`PUBLISHED` set
afterward itself — the same re-rank `publishEvaluation()`/
`unpublishEvaluation()` below already do — instead of silently wiping
already-published students' positions.

**Response `200`**: `{ "recomputedCount": 6 }`.

### `POST /grades/evaluations/:id/publish` (v0.7.4 step 1, SPEC_V0.7.4.md §2 — replaces `POST /grades/publish`)

Publish moved from the subject to the individual `Evaluation` — the route
param carries the evaluation id (it already knows its own
`classArmId`/`subjectId`/`termId`), no request body. `200`, not `201`.
**`TEACHER`-only as of v0.7.4 step 3** (must hold the assignment) —
`SCHOOL_ADMIN`/`PROPRIETOR` publishing on a teacher's behalf is gone;
publish is authorship, same narrowing as `POST`/`PATCH` above.

Sets **this evaluation's own** `status: PUBLISHED`/`publishedAt = now`,
then re-derives `term_subject_results` for the whole class-arm roster from
whichever evaluations are now published for that subject/term
(`recomputeStudents()` — a subject counts `PUBLISHED` once a student has
≥1 decided row among the subject's currently-published evaluations; its
`totalScore` is the average of published evaluations only), then computes
`subject_position` (standard competition ranking) across the entire
currently-published set for that subject/class/term, then recomputes
`term_overall_results` for every student in the class arm/term.

**Completeness gate** (SPEC_V0.5.md §2.2, re-scoped v0.7.4 step 1 —
**simpler than the old subject-scoped gate it replaces**): rejects (`409`)
unless **every** roster student for this class arm has a decided
(score-or-absent) row for **this one evaluation** — not the whole
subject's evaluation set. This is roster-wide, not limited to students who
already have some row: publishing evaluation X requires the entire
currently-enrolled class arm to be decided on X, full stop.

**Response `200`**
```json
{
  "evaluationId": "...", "classArmId": "...", "subjectId": "...", "termId": "...",
  "publishedCount": 24,
  "subjectPositions": [
    { "studentId": "...", "totalScore": 80, "finalGrade": "A1", "subjectPosition": 1 }
  ],
  "overallPublishedCount": 1
}
```
`publishedCount` is always the whole roster's size (the completeness gate
means every student is decided by the time this succeeds) — not a count of
newly-transitioned rows the way the old subject-level `publishedCount`
was.

**Response `409`**: this evaluation is already `PUBLISHED` (re-publishing
is a hard `409` now, not an idempotent replay — unlike the old subject-
publish, which allowed a no-op re-publish), the term is closed with no
active unlock (`{ termLocked: true }`), **or** the completeness gate above:
```json
{ "statusCode": 409, "message": "Cannot publish: 1 student(s) don't have a score or absence recorded for this evaluation yet.", "error": "Conflict", "path": "...", "timestamp": "...", "incompleteStudentIds": ["..."] }
```

**Response `403`/`404`**: same rules as the rest of `/grades/*`.

Audited (`grades.publishEvaluation`, `entityId` = `classArmId`, metadata
carries `subjectId`/`evaluationId`/`termId`/`publishedCount`).

### `POST /grades/evaluations/:id/unpublish` (v0.7.4 step 1 — replaces `POST /grades/unpublish`)

`TEACHER` (assigned to the evaluation's subject) or `PROPRIETOR` —
`SCHOOL_ADMIN` still excluded, same asymmetry with publish carried over
from v0.7.3. `200`, not `201`. No request body — the route param carries
the evaluation id.

Reverts **this evaluation** (only) to `DRAFT`, clearing its own
`publishedAt`, then re-derives `term_subject_results` from whichever
**other** evaluations remain published for the subject/term. **Unlike the
old subject-wide unpublish** (which reverted the whole subject to `DRAFT`,
since subject was the only publish unit): a subject with other still-
published evaluations **stays derived-`PUBLISHED`** here, just with a
recalculated total that no longer includes this one — only a subject with
*no other* published evaluations reverts to `DRAFT` as a side effect. Then
re-ranks whatever's still published for the subject, and recomputes
`term_overall_results` for the class arm/term. This is the confirmed path
for adding a new evaluation to an already-published subject: unpublish the
evaluation blocking it (or just add the new one — creation is no longer
gated on a sibling's publish state, see above), score it, re-publish.

**Response `200`**: `{ evaluationId, classArmId, subjectId, termId, overallRevertedCount }`.
No `unpublishedCount` — unlike the old subject-wide response, this always
reverts exactly one evaluation for the whole roster, so the count is never
ambiguous or partial.

**Response `409`**: this evaluation isn't currently published.

**Response `403`/`404`**: same shape as publish.

Audited (`grades.unpublishEvaluation`).

### `PUT /grades/override`

`SCHOOL_ADMIN` or `PROPRIETOR` may reach the route; whether the request
actually succeeds is data-dependent (checked inside the service, not by
`@Roles()`).

Body: `{ termSubjectResultId, overrideGrade }` — `overrideGrade` is
required but nullable (`null` clears an existing override; the key must
still be present — omitting it is a `400`). Sets `override_grade`;
`final_grade` is recomputed (`override_grade ?? auto_grade`). `total_score`
and `subject_position` are never touched.

- **`409`** if the result is currently `DRAFT`: override is only
  available once a result is **`PUBLISHED`** (v0.7: no more
  `PENDING_APPROVAL` intermediate to override against early). If a later
  unpublish reverts a `PUBLISHED` row back to `DRAFT`, the recompute nulls
  any stored override in the same write, not just leaves it stale.
- **`403`** if the result is `PUBLISHED` and the caller isn't `PROPRIETOR`
  — in effect, override is **`PROPRIETOR`-only** now (`SCHOOL_ADMIN` can
  never reach a state where override succeeds, since `DRAFT` 409s and
  `PUBLISHED` 403s for that role).
- **`400`** if `overrideGrade` isn't `null` and doesn't match one of the
  school's configured `grade_boundaries` grades.

**Response `200`**: the updated result — `{ id, studentId, subjectId, termId, overrideGrade, autoGrade, finalGrade, status }`.

**Response `404`**: `termSubjectResultId` doesn't resolve within the
caller's own tenant.

Audited (`grades.override`, `entityId` = `termSubjectResultId`, metadata
records `studentId`/`subjectId`/`classArmId`/`termId` plus
`oldOverrideGrade`/`newOverrideGrade`).

### Locking (publish/unpublish/override, alongside `PUT /grades/evaluation-scores`)

All four (`publishEvaluation`/`unpublishEvaluation`/`override`/
`saveEvaluationScores`) acquire the same per-subject `pg_advisory_xact_lock`
keyed on `(school_id, subject_id, class_arm_id, term_id)` before touching
`term_subject_results`/`evaluation_scores` for that grid — unchanged by
v0.7.4 step 1's move to per-evaluation publish: the lock key is still
subject-shaped, since a publish/unpublish still recomputes the whole
subject's derived state, not just one evaluation's row. Publish and
unpublish additionally acquire a **second, broader** lock — keyed on
`(school_id, class_arm_id, term_id)`, no `subject_id` — before recomputing
`term_overall_results`. Both locks are always acquired in the same order
(subject-lock, then class-arm-lock) — a fixed global lock order, so no
caller can deadlock against another. The term-level lock (SPEC_V0.5.md
§2.3) is **shared with the exam track** below — closing a term blocks
editing either track; the two tracks' subject/class-arm locks use
distinct key namespaces (`grades:...` vs `exams:...`) so they never
contend with each other.

### The report-card evaluation breakdown (v0.7 step 4, SPEC_V0.7.md §4)

`GET /students/:id/report-card` / `GET /me/report-card` / `GET /me/children/:childId/report-card`
now populate `subjects[].evaluations` — previously frozen at `[]` since
step 1. Each entry: `{ evaluationId, name, description, rawScore, isAbsent }`,
one per active (non-deleted) `Evaluation` in that subject/class-arm/term,
ordered oldest-first — the Pronote-style "each evaluation shown, one
after another," never collapsed into a single figure. `rawScore: null,
isAbsent: false` is blank/not-entered, distinct from `isAbsent: true`
("Abs" on the printed card, excluded from `totalScore`'s average, never
averaged in as a 0) — same three-way distinction the score-entry grid uses.

**The published-only wall, two layers (v0.7.4 step 1 tightened this —
SPEC_V0.7.4.md §2, "the leak fix"):** the `subjectResults` query already
filters to `status: PUBLISHED` for `STUDENT`/`PARENT` inside its own
`where` (unchanged since v0.6) — a whole unpublished subject's evaluations
are still **never queried at all** for a self-view caller, not fetched
and then hidden. But since v0.7.4 a subject's `term_subject_results.status`
is *derived* from whichever of its evaluations are individually published
(a subject can be derived-`PUBLISHED` while one sibling evaluation stays
`DRAFT`, e.g. the teacher hasn't finished CA2 yet) — so the evaluations
query for a **visible** subject now ALSO carries
`status: PUBLISHED` (`Evaluation`'s own column) for `STUDENT`/`PARENT`,
mirroring the pattern the `subjectResults` filter above already used one
level up. Without this second filter, a student viewing a subject with one
published + one still-draft evaluation would have seen the draft
sibling's id/name/scores too — proven directly by a dedicated e2e test
(`me-student.e2e-spec.ts`) asserting both structural absence
(`evaluations` array length) and a `JSON.stringify` scan confirming the
draft evaluation's id/name appear nowhere in the response. Staff
(`TEACHER`/`SCHOOL_ADMIN`/`PROPRIETOR`) see every subject's evaluations
regardless of either subject's or evaluation's publish state, same as
every other field on this response.

```json
{
  "evaluations": [
    { "evaluationId": "...", "name": "CA 1", "description": "Fractions quiz", "rawScore": 18, "isAbsent": false },
    { "evaluationId": "...", "name": "CA 2", "description": "Times tables test", "rawScore": null, "isAbsent": true }
  ]
}
```

### Comparative analytics (v0.7 step 5, SPEC_V0.7.md §4) — numbers only, never a name

`ReportCardSubject.classAverageScore`, each `ReportCardEvaluation`'s
`classAverageScore`/`bestScore`/`worstScore`, and
`ReportCardOverall.generalClassAverage` — the same treatment applies to
the exam views below (`StudentExamRow`, `StudentSubjectExamsResponse`,
`YearExamsTerm`, `YearExamsResponse`). All computed **on read** (a Prisma
aggregate, never a cached table) and **numbers only** — no class-average
grade letter this step, and best/worst are never paired with whose score
they are (Q5's hard privacy rule: "Best in class: 92," never "Best: Chidi
Okafor: 92").

**The published-only interaction has two distinct parts, not one:**

1. **Subject/general-level averages** (`term_subject_results`/
   `term_subject_exam_results`/`term_overall_results`/`term_exam_results`
   all carry `status` directly) — the same `groupBy`/`aggregate` pattern
   `GET /students/:id/results` already used for staff, extended with the
   `status: PUBLISHED` filter that method never needed (it's staff-only).
2. **Per-evaluation/per-exam best/worst** — `evaluation_scores`/
   `exam_scores` carry no publish state of their own; `exam_scores` never
   have (publishing is subject-level for exams), and — for the grades
   track specifically — `Evaluation` gained its own `status` in v0.7.4
   step 1, but a self-view caller never even reaches an unpublished
   evaluation's score row: the same `Evaluation.status: PUBLISHED` filter
   the report-card breakdown above applies already excludes it before this
   stats computation runs. So there's still no column to `groupBy` on
   directly for the remaining (published) rows: the caller first resolves
   which classmates' subject-level row is `PUBLISHED` (STUDENT/PARENT
   only — staff skips this and sees everyone), then applies that allow-list
   in application code (`computeAssessmentClassStats`, `grade-computation.ts`)
   over every surviving score row for that evaluation/exam. Absences are
   excluded from the average AND best/worst, same rule as the average
   itself. All three are `null` (never `0`) when nothing decided survives
   the filter.

**Anonymity is structural**: a student id is used only to build the
eligibility set server-side; it is never selected into the response
alongside a name — there is no redaction step to get wrong, because the
response-shaping code path never has a name in scope for these fields.

**One column-shape wrinkle**: `year_exam_results` has no `class_arm_id`
(it's a whole-session aggregate, not per-class-arm) — its general class
average resolves "who's in the class" via `student_enrollments` for that
class arm + session first, unlike every other level above.

```json
{
  "subjects": [
    {
      "classAverageScore": 58.4,
      "evaluations": [
        { "evaluationId": "...", "name": "CA 1", "rawScore": 18, "isAbsent": false, "classAverageScore": 45, "bestScore": 90, "worstScore": 0 }
      ]
    }
  ],
  "overall": { "generalClassAverage": 62.1 }
}
```

### `GET /grades/review?classArmId=&termId=&status=` (v0.4 step 5, SPEC_V0.4.md §2)

Director/owner **read-only oversight** view — `SCHOOL_ADMIN`/`PROPRIETOR`
only, no `TEACHER` path exists on this route at all. One row per subject
that has at least one `term_subject_result` in this class arm/term.
**v0.7.4 step 1** (SPEC_V0.7.4.md §2): this route no longer drives any
action — publish/unpublish moved to the evaluation surface
(`POST /grades/evaluations/:id/publish`/`.../unpublish` above, exposed in
the score-entry UI, not here), so the response carries no `canPublish`
field any more; this endpoint exists purely to show where a class arm's
subjects currently stand.

A subject's state is returned as **counts**, not one status: a subject's
derived status can genuinely be a mix across its roster (a straggler
scored on a never-published evaluation stays `DRAFT` while classmates
decided on an already-published one derive `PUBLISHED`), so draft/
published can coexist for one subject. `pendingApprovalCount` is always
`0` now (kept for shape stability only — no subject row can reach that
status any more).

```json
{
  "classArmId": "...", "termId": "...",
  "subjects": [
    {
      "subjectId": "...", "subjectName": "Mathematics", "needsTeacherAssignment": false,
      "rosterSize": 20, "draftCount": 7, "pendingApprovalCount": 0, "publishedCount": 13,
      "averageScore": 68.8, "averageGrade": "B3"
    }
  ]
}
```

`averageScore`/`averageGrade` cover every student with a row (draft too,
not published-only).

The optional `status=` query filters to subjects with **at least one**
student in that status.

**Response `403`**: any `TEACHER`. **Response `404`**: `classArmId`/`termId`
don't resolve within the caller's tenant.

---

## Exams — authoring, score entry, approval workflow & the two exam views (v0.7 steps 1-3, SPEC_V0.7.md §2/§3/§4/§5; publish model replaced v0.7.4 step 2, SPEC_V0.7.4.md §3)

Track B: exams are a **separate track** from evaluations above, scored
against `Exam`/`exam_scores` (native /100, same absence semantics) and
published into their own `term_subject_exam_results` — they **never**
contribute to `term_subject_results`/`term_overall_results`. Role rules,
lock ordering, completeness-gate shape, and audit-log discipline all
mirror the evaluation track above closely — only the target tables
differ, and (since v0.7.4 step 2) the exam track keeps **subject-level**
publish granularity, unlike evaluations' per-evaluation model.
`term_subject_exam_results` has neither `subjectPosition` nor
`overrideGrade` (Q6: exams rank only at the per-term/whole-year levels
below, never per-subject).

Step 1 shipped the engine + score-entry/publish endpoints; step 3 added
creating/editing/deleting an `Exam` itself, plus the two read views
(`GET .../exams` and `GET .../year-exams`). **v0.7.4 step 2 replaced
direct admin publish with a two-step approval workflow** (below): a
TEACHER submits a subject's exam results for approval; SCHOOL_ADMIN/
PROPRIETOR approves (→ visible) or rejects (→ back to draft). No schema
migration was needed — `term_subject_exam_results.status` already had
`PENDING_APPROVAL` in its `ResultStatus` enum since v0.7, simply unused
until now. `GET /exams/review` (new this step) is the admin's
pending-approvals surface — the "out of scope this step" note from step
3 is superseded.

### `GET` / `PUT /exams/scores`

Same shape as `GET`/`PUT /grades/evaluation-scores`, with `examId` in
place of `evaluationId`. Term-lock is the **same shared lock** the
evaluation track uses (closing a term blocks both); the subject/class-arm
locks use the `exams:...` namespace, distinct from `grades:...`, so the
two tracks never contend with each other.

`PUT /exams/scores`' write-lock (**v0.7.4 step 2**, widened from
`PUBLISHED`-only): blocks a `TEACHER` write when the subject's row is
either `PUBLISHED` **or** `PENDING_APPROVAL` — a subject sitting in the
admin's approval queue must not be editable out from under them (an
unblocked edit would silently un-submit it, since the recompute that
follows every save defaults to `DRAFT` unless told to preserve a locked
status). `SCHOOL_ADMIN`/`PROPRIETOR` may still bypass either lock tier to
correct a score (same convention as the evaluation track); a bypassed edit
preserves whichever status already applied — it doesn't jump
`PENDING_APPROVAL` straight to `PUBLISHED`.

### `POST /exams/recompute`

Same shape as `POST /grades/recompute`, retargeted to the exam track.
`SCHOOL_ADMIN`/`PROPRIETOR` only. **v0.7.4 step 2**: blocked (`409`, same
`lockedStudentIds` shape) while any target row is `PUBLISHED` **or**
`PENDING_APPROVAL` — widened from the old `PUBLISHED`-only check so a
manual recompute can't silently un-submit a subject sitting in the
approval queue (`recomputeExamStudents` always derives `DRAFT` unless told
to preserve a status, and this route never passes a preserve set — a
full categorical block, no bypass).

### `POST /exams/submit-for-approval` (v0.7.4 step 2, SPEC_V0.7.4.md §3 — replaces `POST /exams/publish`)

`TEACHER` only, categorical — no `SCHOOL_ADMIN`/`PROPRIETOR` path at all,
confirmed: admin's route to `PUBLISHED` is exclusively `POST /exams/approve`
below, never submit, so there is no self-submit-self-approve shape even
temporarily. Must hold the `subject_teacher_assignment` for this exact
(subject, class arm, session).

Body: `{ classArmId, subjectId, termId }`. Transitions every currently
`DRAFT` `term_subject_exam_results` row for that subject/class/term to
`PENDING_APPROVAL`. **No cascade** — `term_exam_results`/`year_exam_results`
only ever count `PUBLISHED` rows, and `PENDING_APPROVAL` isn't `PUBLISHED`,
so there's nothing for either aggregate to do until approval.

**Completeness gate — ROSTER-WIDE** (SPEC_V0.7.4.md §3 Q5, reusing the
evaluation track's Step 1 shape): every **currently enrolled** student in
the class arm must have a decided (score-or-absent) row on **every active
`Exam`** for this subject/term, not just students who already happen to
have a `term_subject_exam_results` row (the old carve-out this replaces).

**Response `200`**: `{ classArmId, subjectId, termId, submittedCount }`.
`submittedCount` is always the whole roster's size (the completeness gate
means every student is decided by the time this succeeds).

**Response `409`**: nothing to submit (no exam scores entered at all),
this subject is already submitted/published, the term is closed
(`{ termLocked: true }`), or the completeness gate:
```json
{ "statusCode": 409, "message": "Cannot submit: 1 student(s) don't have a score or absence recorded for every exam yet.", "error": "Conflict", "path": "...", "timestamp": "...", "incompleteStudentIds": ["..."] }
```

**Response `403`**: `SCHOOL_ADMIN`/`PROPRIETOR` (categorical — role, not
assignment), or a `TEACHER` not assigned to this subject/class.

**Response `404`**: same tenant/no-assignment-at-all rules as the rest of
`/exams/*` — checked before the role/assignment check above, so a
cross-tenant probe (even with a real `TEACHER` token from another school)
404s uniformly.

Audited (`exams.submitForApproval`, `entityId` = `classArmId`, metadata
carries `subjectId`/`termId`/`submittedCount`).

### `POST /exams/approve` (v0.7.4 step 2)

`SCHOOL_ADMIN`/`PROPRIETOR` (Item 4's "Admin/proprietor KEEP: approve
exams" — both roles). The **only** path to `PUBLISHED` now. Body:
`{ classArmId, subjectId, termId }`.

Transitions every currently `PENDING_APPROVAL` row to `PUBLISHED`. **Does
not re-check completeness** — the roster-wide gate already ran at submit
time, and the score-entry lock (`PUT /exams/scores`, below) has been
blocking further writes to this subject the entire time it sat
`PENDING_APPROVAL` (same bypass roles as the `PUBLISHED` lock), so nothing
could have changed underneath since submit. Cascades upward through the
same **two** aggregates the old direct-publish action did (unchanged
functions, just called from here now):

- **`term_exam_results`** (Q6 ranking (b)) — per student+term, the
  average across every subject they've been exam-scored in this term.
  `examPosition` ranks only students whose exam track is **fully
  published** across every subject they have a row for this term (same
  all-or-nothing rule as the evaluation track's overall).
- **`year_exam_results`** (Q6 ranking (c)) — per student+session, the
  average across every term's `term_exam_results` that's currently
  `PUBLISHED` this session. Recomputed progressively as each term
  publishes — a student's row doesn't exist at all until they have at
  least one published term this session; `yearExamPosition` ranks only
  among students who do.

**Response `200`**: `{ classArmId, subjectId, termId, approvedCount, termExamPublishedCount, yearExamRecomputedCount }`.

**Response `409`**: nothing pending to approve.

Audited (`exams.approve`).

### `POST /exams/reject` (v0.7.4 step 2)

`SCHOOL_ADMIN`/`PROPRIETOR`, same role list as approve. Body:
`{ classArmId, subjectId, termId }`.

Transitions every currently `PENDING_APPROVAL` row back to `DRAFT` — a
bare state revert, deliberately **no reason field** (scope creep beyond
the frozen five items). **No cascade**: nothing pending was ever counted
in `term_exam_results`/`year_exam_results` (both gate on `PUBLISHED`
only), so there's nothing upstream to unwind. A rejected subject can be
resubmitted once revised (confirmed round-trip).

**Response `200`**: `{ classArmId, subjectId, termId, rejectedCount }`.

**Response `409`**: nothing pending to reject.

Audited (`exams.reject`).

### `POST /exams/unpublish`

`SCHOOL_ADMIN` or `PROPRIETOR` — **widened from `PROPRIETOR`-only in
v0.7.4 step 3** (SPEC_V0.7.4.md §4, resolving the spec's own Q6): unpublish
is an oversight action, not authorship, so it now matches
approve/reject's role set. `TEACHER` remains categorically excluded.
Reverts every currently-`PUBLISHED` row for the subject/class/term back to
`DRAFT` and cascades the same two aggregates above (a student dropping out
of a fully-published term also drops out of that term's ranking, and the
year-level average recomputes without their now-unpublished term).

**Response `200`**: `{ classArmId, subjectId, termId, unpublishedCount, termExamRevertedCount, yearExamRecomputedCount }`.

### `GET /exams/review?classArmId=&termId=&status=` (v0.7.4 step 2, SPEC_V0.7.4.md §3)

The admin pending-approvals surface — `SCHOOL_ADMIN`/`PROPRIETOR` only, no
`TEACHER` path, mirroring `GET /grades/review` exactly (source table
swapped to `term_subject_exam_result`). One row per subject with at least
one exam result in this class arm/term.

```json
{
  "classArmId": "...", "termId": "...",
  "subjects": [
    {
      "subjectId": "...", "subjectName": "Mathematics", "needsTeacherAssignment": false,
      "rosterSize": 20, "draftCount": 0, "pendingApprovalCount": 20, "publishedCount": 0,
      "averageScore": 68.8, "averageGrade": "B3"
    }
  ]
}
```

Unlike `GradesReviewSubject` post-v0.7.4-step-1 (where `pendingApprovalCount`
is permanently `0` — that tier was retired on the grades side),
`pendingApprovalCount` here is real: exams stayed subject-level, so a
subject's whole roster moves through `PENDING_APPROVAL` together. The
optional `status=` query filters to subjects with **at least one** student
in that status, same semantics as the grades side.

**Response `403`**: any `TEACHER`. **Response `404`**: `classArmId`/`termId`
don't resolve within the caller's tenant.

### `GET /exams` / `POST /exams` (v0.7 step 3, SPEC_V0.7.md §3)

The authoring surface — mirrors `GET`/`POST /grades/evaluations` exactly,
with one shape difference: an `Exam` has only a `name`, and it's
**optional** (`1-200` chars if given). A caller who omits it gets `"Exam"`
back as the display name — resolved once, server-side
(`ExamsService.toExamResponse`), so no consumer ever handles `null`.

**`GET`** — query: `classArmId`, `subjectId`, `termId`. Same lock-state
fields as the evaluation list (`termClosed`, `locked`, `unlockReason`).

```json
{
  "classArmId": "...", "subjectId": "...", "termId": "...",
  "termClosed": false, "locked": false, "unlockReason": null,
  "exams": [
    { "id": "...", "name": "Exam", "createdAt": "...", "createdBy": "..." }
  ]
}
```

**`POST`** — body: `{ classArmId, subjectId, termId, name? }`.
classArmId/subjectId/termId fixed at creation, same as evaluations.

- **`409` `{ termLocked: true }`**: shared term lock, same as evaluations.
- **`409`**: this subject's exam results are already `PUBLISHED` **or**
  `PENDING_APPROVAL` for this term (widened v0.7.4 step 2, same reasoning
  as the score-entry lock above: a new exam sneaking in while a subject is
  mid-approval would change what the admin is about to approve without
  them seeing it) — the exam set is frozen from that point; unpublish (if
  published) or wait for the pending decision, then create. **This is now
  where exams and evaluations genuinely diverge**: evaluations dropped
  their equivalent "sibling already published blocks create" gate
  entirely in v0.7.4 step 1 (adding a new evaluation alongside an
  already-published one is the normal case there); exams kept theirs,
  unaffected by that change, and are now further widened by this step.
- **`403`**/**`404`**: same `TEACHER` assignment / tenant / "no assignment
  at all" rules as the evaluation authoring routes.

**Response `200`/`201`**: `{ id, name, createdAt, createdBy }`.

Audited (`exam.create`, standard `@Audit()`).

### `PATCH /exams/:id` (v0.7 step 3)

Body: `{ name? }` — required (`400` if omitted; the only field there is).

- Freely editable while this subject's exam results are `DRAFT`.
- **`403`** once ANY row is `PUBLISHED` **or** `PENDING_APPROVAL` for this
  subject/term (widened v0.7.4 step 2): `PROPRIETOR` only from that point
  — same data-dependent narrowing pattern the evaluation track uses (there
  scoped to `PUBLISHED` only, since evaluations have no `PENDING_APPROVAL`
  tier any more post-v0.7.4-step-1).
- Same term-lock `409` as create.

Audited (`exam.update`).

### `DELETE /exams/:id` (v0.7 step 3)

`PROPRIETOR` only (categorical — no `TEACHER`/`SCHOOL_ADMIN` path exists
at all, regardless of state). Soft-deletes (`deletedAt`) and recomputes
the roster's `term_subject_exam_results` for this subject/term.

- **`409`**: this subject's exam results are already `PUBLISHED` **or**
  `PENDING_APPROVAL` (widened v0.7.4 step 2) — no force-delete-through-
  those-states path. This is why the recompute needs no cascade to
  `term_exam_results`/`year_exam_results`: every affected row is
  guaranteed `DRAFT` at delete-time (docs/DECISIONS.md).
- **`409` `{ termLocked: true }`**: same shared term lock.

**Response `200`**: `{ id }`.

Audited (`exam.remove`).

### `GET /students/:id/exams` / `GET /me/exams` / `GET /me/children/:childId/exams` (v0.7 step 3, SPEC_V0.7.md §4)

The per-term "Show exams" button — one subject's exam breakdown for one
student in one term. Query: `subjectId`, `termId`, `sessionId`. Same
security resolution as `GET /students/:id/report-card` (student ->
enrollment -> `resolveTeacherAccess` for `TEACHER` -> published-only for
`STUDENT`/`PARENT`), just scoped to a single subject instead of the whole
card. The self/child routes resolve `studentId` from the token/linked-
children set exactly like the report-card routes do — never a request
field.

**The published-only wall (the safety-critical part):** for `STUDENT`/
`PARENT`, a subject is visible only if its `term_subject_exam_result` row
is `PUBLISHED`. If it's `DRAFT`, `PENDING_APPROVAL` (v0.7.4 step 2's new
intermediate — SPEC_V0.7.4.md §3), or doesn't exist yet, the response is
**indistinguishable from "nothing entered yet"** — `exams: []`, both
averages `null`, `status: null` — never a hint that draft or pending data
exists. This filter needed zero code changes for `PENDING_APPROVAL` to
be covered — it already excluded anything short of `PUBLISHED` — proven
directly by a dedicated e2e leak test (`exams-views.e2e-spec.ts`).
Staff (`TEACHER`/`SCHOOL_ADMIN`/`PROPRIETOR`) always sees the real state,
including a subject's real `PENDING_APPROVAL` status.

```json
{
  "studentId": "...", "subjectId": "...", "subjectName": "Mathematics",
  "termId": "...", "sessionId": "...",
  "exams": [
    { "examId": "...", "name": "Exam", "rawScore": 78, "isAbsent": false, "classAverageScore": 65, "bestScore": 90, "worstScore": 40 }
  ],
  "subjectExamAverage": 78, "subjectExamGrade": "B2", "status": "PUBLISHED",
  "classAverageScore": 70
}
```

Comparative analytics (`classAverageScore` on both the subject and each
exam row, `bestScore`/`worstScore` per exam) — see "Comparative analytics"
above for the full published-only/anonymity rule, identical here. Only
computed when the subject itself is `visible` — an invisible subject's
early-return response carries `classAverageScore: null` too, never a real
number leaking ahead of the exams array it belongs next to.

**Response `404`**: student/subject/term don't resolve in-tenant, or the
student has no enrollment for `sessionId`. **`403`**: `TEACHER` with no
relationship to this student's class arm.

### `GET /students/:id/year-exams` / `GET /me/year-exams` / `GET /me/children/:childId/year-exams` (v0.7 step 3, SPEC_V0.7.md §4)

The dedicated year-long Exams view. Query: `sessionId`. Returns every term
in that session (chronological), each with every subject's individual
exams + that subject's average, the term's cross-subject average/grade/
position (`term_exam_results`), and the whole-session overall at the end
(`year_exam_results`).

**Visibility is independently gated at every level**, mirroring
`GET /students/:id/report-card`'s per-subject filtering exactly — a
subject's own row, its term's cross-subject aggregate, and the
whole-session aggregate each check **their own** `status`. Concretely:
publishing is a per-subject action, so a student's Mathematics exam can be
published before the rest of that term's subjects are — the subject
shows immediately, without waiting for the term-level average to catch
up. This is also what makes a **partially-published year** fall out for
free: a term with no published aggregate yet still shows whichever of its
subjects individually published; a term with zero published anything
shows `subjects: []` and every aggregate `null` — never an error, never a
gap in the array (every term the student was enrolled in this session
gets an entry, empty or not).

```json
{
  "studentId": "...", "sessionId": "...",
  "terms": [
    {
      "termId": "...", "termName": "FIRST",
      "subjects": [
        { "subjectId": "...", "subjectName": "Mathematics", "exams": [...], "subjectExamAverage": 78, "subjectExamGrade": "B2" }
      ],
      "termExamAverage": 74, "termExamGrade": "B3", "termExamPosition": 2, "status": "PUBLISHED", "classAverageScore": 68
    },
    { "termId": "...", "termName": "SECOND", "subjects": [], "termExamAverage": null, "termExamGrade": null, "termExamPosition": null, "status": null, "classAverageScore": null }
  ],
  "overallExamAverage": null, "overallExamGrade": null, "yearExamPosition": null, "termsCount": 0, "overallStatus": null,
  "generalClassAverage": null
}
```

Comparative analytics (see "Comparative analytics" above): each subject
and each exam row gets the same `classAverageScore`/`bestScore`/
`worstScore` treatment as the per-term view; each term additionally gets
its own cross-subject `classAverageScore` (`term_exam_results`), gated to
the SAME `termAggregateVisible` condition as `termExamAverage` itself —
never populated ahead of the term's own aggregate. `generalClassAverage`
is the year-level figure (`year_exam_results`) — the one place "class"
membership is resolved via `student_enrollments` rather than a direct
`class_arm_id` column, since that table has none.

**Response `404`**: student doesn't resolve in-tenant, or no enrollment
for `sessionId`. **`403`**: `TEACHER` with no relationship to this
student's class arm.

---

## Portal accounts (v0.6 step 1, SPEC_V0.6.md §5)

`PROPRIETOR`/`SCHOOL_ADMIN` only — provisions `STUDENT`/`PARENT` portal
login accounts from existing `Student`/`Guardian` records; creates nothing
new about a student or guardian, only links a `User` row to one. No login
path exists for these accounts yet (v0.6 step 2).

### `POST /portal-accounts/provision`

No body — school-scoped from the JWT. Idempotent and re-runnable: creates
accounts only for students/families that don't already have one, and
never renumbers an already-issued username. `200`, not `201` (an idempotent
bulk action, same convention as `POST /grades/recompute`).

Groups students into **families** by existing guardian links (any
`student_guardians` row, not surname text) — connected components, so
linked siblings with different surnames are one family, and unrelated
students who happen to share a surname are never merged. Each family gets
one school-unique **family code** (the anchor guardian's surname stem,
escalating a trailing letter — `OKAFOR`, `OKAFORB`, ... — on collision);
the guardian's account is the bare code, each child's is the code plus a
per-family digit (`OKAFOR1`, `OKAFOR2`, ...), always in that digit
allocation's own family (never swept in from a letter-escalated
neighbor). Numeric temp passwords are returned **once**, in this
response, hashed at rest immediately — there is no way to retrieve a
temp password after this call returns; a lost/unprinted slip is a
**reset-and-reissue** (v0.6 step 5), not a re-fetch.

```json
{
  "studentsCreated": [{ "id": "...", "username": "OKAFOR1", "tempPassword": "483920", "studentId": "..." }],
  "parentsCreated": [{ "id": "...", "username": "OKAFOR", "tempPassword": "719204", "guardianId": "..." }],
  "alreadyProvisioned": { "students": 12, "parents": 5 },
  "warnings": [
    { "type": "no_guardian", "studentId": "...", "message": "..." },
    { "type": "no_primary_guardian_marked", "studentId": "...", "guardianId": "...", "message": "..." },
    { "type": "child_not_covered", "studentId": "...", "familyCode": "OKAFOR", "message": "..." }
  ]
}
```

`warnings` never blocks provisioning — a family missing a guardian, or a
student not directly linked to its family's anchor guardian, still gets
the account(s) it can; the gap is surfaced, not silently dropped or
leaked. `child_not_covered` is the one a parent's future read-scope
(v0.6 step 4) depends on: that scope is the anchor guardian's **own**
direct links, never "family membership", so a flagged child is guaranteed
invisible to that parent login — this warning is purely for admin
visibility/cleanup.

**Response `403`**: any role other than `PROPRIETOR`/`SCHOOL_ADMIN`.

### `GET /portal-accounts?page=&pageSize=`

Paginated list of provisioned accounts (`role`, `username`, `displayName`
— read live through the linked `Student`/`Guardian`, same convention as
`class-arms`' `teacherFirstName`, not a copy). `403` for `TEACHER`.

### `GET /portal-accounts/:id`

Single account. **Response `404`**: unknown id, or an id from another
school (cross-tenant, never a `403` — CLAUDE.md §4).

### `POST /portal-accounts/:id/reissue` (v0.6 step 5, SPEC_V0.6.md §5)

No body. Generates a **fresh** numeric temp password for one already-
provisioned account (same generator/bcrypt cost as `provision()` above —
no parallel implementation), re-arms `mustChangePassword`, and revokes
every active refresh token for the account (same shape as `POST
/personnel/:userId/reset-password`) — the old password and any live
session die immediately, not just on next login. The plaintext is
returned **once**, in this response only.

```json
{
  "id": "...",
  "role": "STUDENT",
  "username": "OKAFOR1",
  "displayName": "...",
  "studentId": "...",
  "guardianId": null,
  "mustChangePassword": true,
  "createdAt": "...",
  "tempPassword": "205917"
}
```

Audited (`@Audit("portalAccount", "reissue")`) — the request carries no
body, so `audit_logs.metadata` is empty; the response's `tempPassword`
never reaches the audit trail (`AuditInterceptor` only ever reads
`response.id` and logs `request.body`).

**Response `403`**: any role other than `PROPRIETOR`/`SCHOOL_ADMIN`.
**Response `404`**: unknown id, or cross-tenant.

### `POST /portal-accounts/class-arms/:classArmId/reissue` (v0.6 step 5)

Body: `{ "force"?: boolean }` (default `false`). Batch reissue for a class
arm's **current-session roster**: every roster student's own `STUDENT`
account, plus the deduplicated set of `PARENT` accounts directly linked
(`student_guardians`) to any of those students — a guardian shared across
two roster siblings is reissued once, not twice. Unaudited (bulk action,
same convention as `provision()`).

By default, an account that already changed its password
(`mustChangePassword: false` — a family actively using their login) is
**skipped, not reset**, and reported with a reason; `force: true` resets
those too. A roster student with no portal account at all is always
skipped as `not_provisioned`, regardless of `force`. Neither skip
category is ever silently dropped.

```json
{
  "classArmId": "...",
  "reissued": [{ "id": "...", "role": "STUDENT", "username": "...", "tempPassword": "...", "...": "..." }],
  "skipped": [
    { "id": "...", "username": "OKAFOR", "displayName": "...", "reason": "already_changed_password" },
    { "id": "...", "username": null, "displayName": "...", "reason": "not_provisioned" }
  ]
}
```

**Important**: reprinting a class's slips with `force: true` invalidates
the current password for every already-logged-in family included — a
real, deliberate reset, not a side effect to run casually (see
docs/DECISIONS.md).

**Response `403`**: any role other than `PROPRIETOR`/`SCHOOL_ADMIN`.
**Response `404`**: unknown `classArmId`, or cross-tenant.

---

## Calendar (v0.8 step 1, SPEC_V0.8.md §7 item 1)

The calendar domain's foundation — periods (bell schedule), breaks,
holidays, per-class school-days. Genuinely new: no shared tables/FKs with
the grade engine, publish model, or their walls. Every route:
`SCHOOL_ADMIN`/`PROPRIETOR` only (`@Roles()` at the controller level), no
`TEACHER` path yet — read views for other roles arrive in a later v0.8
step. Term start/end dates are NOT duplicated here — `GET /terms`/
`GET /sessions` already carry `startsOn`/`endsOn`.

### `GET` / `POST /calendar/periods`, `PATCH` / `DELETE /calendar/periods/:id`

The school-wide bell schedule — variable-length periods, defined once per
school (not per session/term). `startsAt`/`endsAt` are `"HH:mm"` 24-hour
strings, not timestamps.

**`GET`** — no query params. Returns every period for the school, ordered
by `sortOrder`.

**`POST`** — body: `{ name, startsAt, endsAt, sortOrder }`. **`PATCH`** —
same fields, all optional (at least one implied by having a body at all;
an empty body is a no-op, not a `400`).

- **`400`**: `startsAt >= endsAt`; a malformed (non-`HH:mm`) time; the
  edited/new interval overlaps ANY other period **or break** for the
  school (periods and breaks share one daily timeline — a school can't
  have a class "in Period 3" and "at Lunch" at the same clock time).
- **`409`**: a period with this `name` already exists in the school.
- **`404`** (`DELETE`/`PATCH`): id doesn't resolve within the caller's
  tenant.

**`DELETE`** — hard delete (no `deletedAt`) — pure config data, nothing
references a period yet in this step.

**Response `200`/`201`**: `{ id, schoolId, name, startsAt, endsAt, sortOrder, createdAt, updatedAt }`.

Audited (`period.create`/`period.update`/`period.delete`).

### `GET` / `POST /calendar/breaks`, `PATCH` / `DELETE /calendar/breaks/:id`

Global across the day (SPEC_V0.8.md §2 item 5) — editing a break applies
school-wide, not per-class. Same shape as periods, minus `sortOrder` (a
break's position in the day is already fully determined by `startsAt`).

**`GET`** — ordered by `startsAt`. **`POST`**/**`PATCH`** — body:
`{ name, startsAt, endsAt }` (`PATCH`'s fields all optional). Same
`400`/`409`/`404` rules as periods, including the combined periods+breaks
overlap check (a new/edited break overlapping an existing **period** also
`400`s, not just another break).

**Response `200`/`201`**: `{ id, schoolId, name, startsAt, endsAt, createdAt, updatedAt }`.

Audited (`break.create`/`break.update`/`break.delete`).

### `GET /calendar/holidays?sessionId=`, `POST /calendar/holidays`, `PATCH` / `DELETE /calendar/holidays/:id`

A no-school day or date range, school-wide. `sessionId` is required;
`termId` is optional/nullable — an inter-term break (Christmas/Sallah)
doesn't belong to one specific `Term` row the way a public holiday mid-
term does. A single-day holiday has `startDate === endDate`, not a
separate shape.

**`GET`** — `sessionId` query param is required (`400` without it).
Returns every holiday for that session, ordered by `startDate`.

**`POST`** — body: `{ sessionId, termId?, name, startDate, endDate }`.
**`PATCH`** — `{ termId?, name?, startDate?, endDate? }`; `sessionId` is
fixed at creation, not re-scopable (same convention as evaluations'
classArmId/subjectId/termId).

- **`400`**: `startDate > endDate`; a missing `sessionId` on create.
- **`404`**: `sessionId`/`termId` doesn't resolve within the caller's
  tenant; the holiday id itself doesn't resolve (`PATCH`/`DELETE`).
- **No bounds check against the session's/term's own date range** — a
  holiday spanning a session rollover (December into a new January) is
  legitimate and must not be rejected. **No overlap check** either —
  two holidays covering the same dates are harmless (only period/break
  overlap corrupts an actual daily schedule).

**`DELETE`** — hard delete.

**Response `200`/`201`**: `{ id, schoolId, sessionId, termId, name, startDate, endDate, createdAt, updatedAt }`.

Audited (`holiday.create`/`holiday.update`/`holiday.delete`).

### `GET /calendar/class-school-days`, `PUT /calendar/class-school-days/:classArmId`

Per-class-arm school-days config. Mon-Fri is implicit and fixed for every
class; the only knob is whether Saturday is ALSO a school day. **Sunday
is not validated away — it is structurally unrepresentable.** There is no
column, DTO field, or code path anywhere in this route capable of
expressing it, only ever `includesSaturday: boolean`.

**`GET`** — no query params. Returns every class arm in the school with
its config: `{ classArmId, classArmName, classLevelName, includesSaturday }[]`.
A class arm with no row yet defaults to `includesSaturday: false` — a row
is only created on first `PUT`.

**`PUT`** — body: `{ includesSaturday: boolean }`. Upserts (create-or-
update) the config for that class arm.

- **`400`**: `includesSaturday` isn't a boolean; any extra/unexpected
  field in the body (the global `ValidationPipe`'s `forbidNonWhitelisted`
  rejects it outright — this is what makes a smuggled Sunday-shaped field
  impossible to sneak through, on top of no such field ever existing).
- **`404`**: `classArmId` doesn't resolve within the caller's tenant.

**Response `200`**: `{ classArmId, classArmName, classLevelName, includesSaturday }`.

Audited (`classSchoolDays.set`).

### `GET /calendar/timetable-slots?classArmId=&sessionId=`, `POST /calendar/timetable-slots`, `PATCH` / `DELETE /calendar/timetable-slots/:id` (v0.8 step 2, SPEC_V0.8.md §7 item 2)

The repeating weekly timetable template — one row per (class, weekday,
period) assignment. `sessionId`-scoped only, no `termId` — mirrors
`SubjectTeacherAssignment` exactly (one template per class per session,
reused by every term in it).

**`GET`** — both query params required. Returns every slot for that
class's week, denormalized (`periodName`/`subjectName`/`teacherName`
pre-joined) for direct grid rendering — no frontend N+1. Ordered by
period `sortOrder` then weekday.

**`POST`** — body: `{ classArmId, sessionId, dayOfWeek, periodId, subjectId, teacherUserId }`.
`dayOfWeek` is one of `MONDAY`-`SATURDAY` — **`SUNDAY` is not a value this
enum has**, not a value the API rejects after the fact. There is no
column, DTO type, or code path anywhere that can express it, so not even
a raw write bypassing the API could produce it.

Validated in this order:
1. **Tenant scope** (`404` each): `classArmId`, `sessionId`, `periodId`,
   `subjectId` all resolve within the caller's school; `teacherUserId`
   resolves to an active `TEACHER` in the caller's school with a real
   staff profile.
2. **Sunday** — blocked at the DTO layer (`@IsEnum`), never reaches
   service code.
3. **School-day check** (`400`): a `SATURDAY` slot requires this class
   arm's `ClassSchoolDays.includesSaturday` — see `PUT
   /calendar/class-school-days/:classArmId` above. Mon-Fri always allowed.
4. **Teacher-teaches-subject**: no `subject_teacher_assignment` at all for
   `(subjectId, classArmId, sessionId)` → **`404`** ("No teacher is
   assigned to teach this subject for this class") — the subject isn't
   staffed for this class, a missing-resource condition, same framing as
   score-entry's own assignment check. An assignment exists but names a
   *different* teacher than `teacherUserId` → **`400`** — the caller's
   input is simply wrong, not missing.
5. **Class-slot collision** (`400`): another slot already occupies this
   exact `(classArmId, dayOfWeek, periodId, sessionId)` —
   `@@unique([classArmId, dayOfWeek, periodId, sessionId])` is the real,
   DB-enforced guarantee; this is the friendly pre-check.
6. **Teacher double-booking** (`400`): this `teacherUserId` already has a
   slot at `(dayOfWeek, periodId, sessionId)` in ANY class in the school —
   `@@unique([teacherUserId, dayOfWeek, periodId, sessionId])` is the
   real, DB-enforced guarantee.

**`PATCH`** — body: `{ subjectId?, teacherUserId? }` only. `classArmId`/
`sessionId`/`dayOfWeek`/`periodId` are fixed at creation (same convention
as evaluations' immutable scoping fields) — "moving" a slot in the
builder is a delete-then-create of a different grid cell, not a `PATCH`.
Re-validates checks 4 and 6 above against the new values (excluding this
slot itself); skips 2/3/5 since neither `classArmId` nor `dayOfWeek`/
`periodId` can change here.

**`DELETE`** — hard delete; freeing a slot immediately un-blocks whatever
double-booking or collision it was causing for a subsequent create.

**Response `200`/`201`**: `{ id, classArmId, sessionId, dayOfWeek, periodId, periodName, subjectId, subjectName, teacherUserId, teacherName }`.

Audited (`timetableSlot.create`/`.update`/`.delete`).

### `GET /me/timetable?from=&to=`, `GET /me/children/:childId/timetable?from=&to=`, `GET /me/teaching-timetable?from=&to=` (v0.8 step 3, SPEC_V0.8.md §7 item 3)

On-read composition: a resolved, day-by-day schedule for `[from, to]`,
computed **on read, never materialized per-date**. Both `STUDENT`/`PARENT`
routes resolve to one class; `TEACHER`'s resolves across every class they
teach. `sessionId` is never a request param — always "the current
session," resolved server-side (same one-liner `GET /me/teaching` already
uses). `from`/`to` are both required (no implicit "this week" default) and
capped at 31 days apart (`400` otherwise).

**Resolution, per date:**
1. A `Holiday` covering this date wins outright — `isSchoolDay: false`,
   `nonSchoolReason: "HOLIDAY"`, `holidayName` populated, zero periods.
2. Sunday is always non-school (`"WEEKEND"`) — the same guarantee
   `Weekday`'s missing `SUNDAY` member already gives structurally, just
   surfaced explicitly here so the UI shows a reason, not an ambiguous
   blank day.
3. **Saturday resolves differently depending on which route**:
   - `/me/timetable` / `/me/children/:childId/timetable` (one class): the
     class's own `ClassSchoolDays.includesSaturday` decides the WHOLE
     day — identical to the Step 2 builder's own gate.
   - `/me/teaching-timetable` (cross-class): Saturday is NOT a whole-day
     exclusion. Each slot is filtered **individually** by its own class's
     flag — a teacher spanning a Saturday-enabled class and a Mon-Fri-only
     one sees the first class's slot and NOT the second's, on the same
     Saturday. Marking the whole day off would be wrong the moment two of
     a teacher's classes disagree on the policy.
4. A school day pairs every `Period` (ordered by `sortOrder`) with its
   matching `TimetableSlot` for that weekday (`null` = free period) and
   returns every school-wide `Break`, unfiltered.

**The visibility wall — no id is ever a request parameter:**
- `GET /me/timetable`: `classArmId` is resolved server-side from the
  STUDENT's own current-session enrollment. There is no `classArmId`
  field on this route at all — nothing exists to request another class
  with. No current enrollment → **`404`** ("Not currently enrolled in a
  class"), not an empty `200`.
- `GET /me/children/:childId/timetable`: `childId` runs through the exact
  same own-child allow-list (`assertChildBelongsToCaller`) grades/exams
  self-views already use, checked BEFORE any class resolution. A real
  student belonging to a different family and a nonexistent id both
  `404` identically.
- `GET /me/teaching-timetable`: `teacherUserId` is always
  `@CurrentUser().userId` — never a request field.

**Response `200`** — `ClassTimetableResponse` (`STUDENT`/`PARENT`
routes): `{ classArmId, className, from, to, days: ResolvedTimetableDay[] }`.
`TeacherTimetableResponse` (`TEACHER` route): `{ teacherUserId, from, to, days }`.
Each `ResolvedTimetableDay`: `{ date, dayOfWeek, isSchoolDay, nonSchoolReason, holidayName, periods, breaks }`.
Each resolved period: `{ periodId, periodName, startsAt, endsAt, subjectId, subjectName, teacherUserId, teacherName, classArmId, className, status, exceptionId, note, replacementTeacherUserId, replacementTeacherName, replacementSubjectId, replacementSubjectName, activityLabel }` —
`classArmId`/`className` are populated only in the teacher's cross-class
view (redundant on a single-class view, since every period is implicitly
the caller's own class there). `status`/`exceptionId`/`replacement*`/
`activityLabel` are the v0.8 step 4 exception overlay (see below) — `null`
means "no exception, taught as scheduled"; `subjectId`/`subjectName`/
`teacherUserId`/`teacherName` always stay the ORIGINAL slot's values, even
when cancelled/replaced. `note` is populated ONLY on `/me/teaching-timetable`
(the absent teacher's own view) — never on the class/student/parent routes.

**Response `400`**: `from > to`; the range exceeds 31 days.
**Response `403`**: wrong role for the route (categorical — `STUDENT`
can't reach `/me/teaching-timetable`, etc.).

### `POST /calendar/teacher-absences`, `GET /calendar/teacher-absences?from=&to=`, `PATCH /calendar/timetable-exceptions/:id` (v0.8 step 4, SPEC_V0.8.md §4)

Teacher absence (auto-approved) + proprietor replacement — the exception
layer laid on top of Step 2's repeating template, overlaid onto Step 3's
on-read composition (see the resolved-period fields above).

**`POST /calendar/teacher-absences`** (`TEACHER` only — overrides this
controller's usual `SCHOOL_ADMIN`/`PROPRIETOR` default). Body:
`{ date, periodIds: string[], note }`, `note` required (1-500 chars). No
`classArmId` field — each period's affected class is resolved server-side
from the CALLER's own `TimetableSlot` for `(teacherUserId, date's
weekday, periodId, current session)`, so there is no field through which
a teacher could name a colleague's class. Every period is validated
BEFORE any write (all-or-nothing):
1. **`404`** — no `TimetableSlot` for this teacher at this weekday+period
   (includes a Sunday date, which can never match one — `Weekday` has no
   `SUNDAY` member, so this is structural, not a special-cased rejection).
2. **`400`** — this specific date isn't currently a school day for that
   slot's class (a holiday, or a since-disabled Saturday) even though the
   recurring slot still exists for that weekday.
3. **`409`** — a `TimetableException` already exists for this
   `(classArmId, date, periodId)`.

On success, creates one `TeacherAbsence` row (the submission record) and
one `CANCELLED_TEACHER_ABSENT` `TimetableException` per period, in a
single transaction. **Response `201`**: `{ id, teacherUserId, teacherName,
date, periods: [{ periodId, periodName, endsAt, classArmId, className,
exceptionId, status }], note, createdAt }`. `endsAt` (v0.8.1 step 3,
SPEC_V0.8.1.md §2.8) lets the caller decide whether a period has already
passed — see the `PATCH` entry below, which enforces the same rule
server-side.

**`GET /calendar/teacher-absences?from=&to=`** (`SCHOOL_ADMIN`/
`PROPRIETOR`). Same range validation as `/me/timetable` above. The one
place the absence `note` is ever exposed outside the absent teacher's own
view. **Response `200`**: an array of the same shape `POST` returns,
joined against the `TimetableException`s each period produced (so the
frontend can link straight to `PATCH .../timetable-exceptions/:id`
without a separate "list exceptions" endpoint) — `status` reflects
`CANCELLED` or `REPLACED` as of now, not just at creation time.

**`PATCH /calendar/timetable-exceptions/:id`** (`SCHOOL_ADMIN`/
`PROPRIETOR`). Body: `{ replacementTeacherUserId?, replacementSubjectId?,
activityLabel? }`, all independently optional AND nullable — omitting a
field leaves it unchanged; sending `null` clears it. Sending all three as
null (or omitting all three when none were ever set) reverts the
exception to `CANCELLED_TEACHER_ABSENT` — **there is no `DELETE`
endpoint**, this is the only revert path.
- **`400`** (v0.8.1 step 3, SPEC_V0.8.1.md §2.8) — the target period's
  date + `endsAt` is already in the past (`isPeriodTimePast`, shared with
  the web's own hidden-Replace-button rule — defense in depth for a stale
  page). Checked first, before any of the validation below; applies
  uniformly to setting, editing, or reverting a replacement alike.

Setting a `replacementTeacherUserId` validates:
- **`404`** — doesn't resolve to an active `TEACHER` in the caller's
  school.
- **`400`** — already has a normal `TimetableSlot` at this exact
  weekday+period (their everyday teaching duty), OR is already covering
  as a replacement on another `TimetableException` at this exact
  date+period. A cover teacher can be double-booked either way.

`replacementSubjectId`, if set, must resolve within the caller's school
(**`404`** otherwise) — no teacher-teaches-subject check for a
replacement (unlike the original template), since a proprietor covering a
class with any available teacher or a free-form activity is a deliberate
exception, not a new permanent assignment. **Response `200`**:
`TimetableExceptionRow` — `{ id, classArmId, className, date, periodId,
periodName, type, teacherUserId, teacherName, note, replacementTeacherUserId,
replacementTeacherName, replacementSubjectId, replacementSubjectName,
activityLabel }`.

Audited (`teacherAbsence.create`/`timetableException.replace`).

### `GET /me/teaching-timetable?from=&to=` — covering-teacher visibility (v0.8 step 5, SPEC_V0.8.md §7 item 5)

No new endpoint or request contract — this widens what the existing
route (documented above) can return for a `TEACHER` caller. Previously,
a period the caller doesn't have their own `TimetableSlot` for always
resolved to a free period (`subjectId: null`, etc.), even if the caller
had been assigned as `replacementTeacherUserId` on another class's
exception for that date/period. Now:

`schedule(caller) = {caller's own TimetableSlots} ∪ {TimetableExceptions WHERE replacementTeacherUserId = caller}`

Both operands are scoped by `@CurrentUser().userId` — never a request
param — so this is an additional caller-scoped source, not a broadened
one; a teacher with no coverage assignments gets an identical result to
before this step. For a covered period: `subjectId`/`subjectName` come
from the ORIGINAL `TimetableSlot` (the class's regular subject);
`teacherUserId`/`teacherName` are the ORIGINAL absent teacher's (same
"original stays original" rule the exception overlay already uses);
`status: "REPLACED"`; `replacementTeacherUserId`/`replacementTeacherName`
are the CALLER's own; `replacementSubjectId`/`replacementSubjectName`/
`activityLabel` come from the exception; **`note` is always `null`** —
the absence note is the original absent teacher's private note (Step
4), never the covering teacher's business, and that rule is unchanged
here. Own-slot lookup always takes precedence over a coverage match
(Step 4's own `assertReplacementTeacherAvailable` already makes a
same-period collision between the two unreachable).

**The live daily agenda + dashboard "Today" strip (v0.8 step 5) add no
endpoints at all** — the agenda view and the home-dashboard "Today's
schedule" card both call the exact same three routes documented above
(`GET /me/timetable`, `GET /me/children/:childId/timetable`, `GET
/me/teaching-timetable`), just with `{from: today, to: today+6}` (agenda)
or `{from: today, to: today}` (dashboard strip) instead of the calendar
week — pure client-side presentation of the same resolved schedule.

---

## Homework (v0.8.2 steps 1-4, SPEC_V0.8.2.md §6)

A genuinely new domain: no
grade-engine table, enum, or term-lock/advisory-lock machinery reused. Per-homework
publish (each homework published on its own, no admin approval), mirroring v0.7.4's
per-evaluation model. `teacherUserId` records **authorship**, not authority — who may
edit/publish/unpublish/delete is re-derived from the CURRENT
`subject_teacher_assignment` every call (the same `assertTeacherAssignment` grades/exams
already use), so a subject's newly-reassigned teacher inherits full authority over the
class's pre-existing homework, exactly like evaluations.

All six routes sit under `@Roles(TEACHER, SCHOOL_ADMIN, PROPRIETOR)` at the controller
level, narrowed per-route below.

**`GET /homework?classArmId=&subjectId=&termId=`** (all three roles).
`assertTeacherAssignment` scopes TEACHER to their own currently-assigned subject
(`403` otherwise); SCHOOL_ADMIN/PROPRIETOR are existence-checked only (`404` if no
teacher is assigned at all). **Response `200`**: `{ classArmId, subjectId, termId,
homework: HomeworkResponse[] }` — every non-deleted homework in that exact scope,
regardless of which teacher authored it (mirrors `GET /grades/evaluations`).

**`POST /homework`** (`TEACHER` only — no admin authoring path, same "teachers own it
entirely" narrowing v0.7.4 gave evaluations). Body: `{ classArmId, subjectId, termId,
title, description, dueDate, requiresUpload }`. `sessionId` is never a client input —
derived server-side from `termId`. Validated before write:
- **`404`** — class arm / subject / term doesn't belong to this school.
- **`403`** — the caller doesn't currently teach this subject for this class
  (`assertTeacherAssignment`).
- **`400`** — due date must be a school day the teacher teaches this class
  (v0.8.3 Item 4 rework, SPEC_V0.8.3_item4_rework.md §2.3; retires step 1's
  "today" create-day rule — see docs/DECISIONS.md): `dueDate` must be (1) not
  in the past, (2) a school day for this class — a holiday, a Sunday
  (structural), or a Saturday for a class without `includesSaturday` all
  reject, reusing `CalendarService.isSchoolDayForClassOnDate` directly — and
  (3) a weekday this teacher actually teaches this class, any period
  (`CalendarService.teacherTeachesClassOnDate`, a day-level sibling of
  `assertReplacementTeacherAvailable`'s existing `TimetableSlot` lookup).
  Combined message: "The due date must be a school day you teach this
  class." The frontend's due-date picker disables non-teaching weekdays up
  front (see `GET /homework/teaching-weekdays` below) — this check is the
  server-side backstop, not the primary UX.

**Response `201`**: `HomeworkResponse` — `{ id, classArmId, subjectId, teacherUserId,
teacherName, sessionId, termId, title, description, dueDate, requiresUpload, status,
publishedAt, createdAt, updatedAt, attachments }`. `status` is `"DRAFT"` on creation.
`attachments` (added step 4): `{ id, fileName, contentType, sizeBytes, createdAt }[]` —
empty on creation, populated as the teacher attaches files (below).

**`GET /homework/teaching-weekdays?classArmId=&subjectId=`** (`TEACHER` only, added
v0.8.3 Item 4 rework). `assertTeacherAssignment`-gated — `403` if the caller doesn't
currently teach this subject for this class. **Response `200`**: `{ weekdays:
Weekday[] }` — every distinct weekday (current session, any period) this teacher has
a `TimetableSlot` for this class; `CalendarService.teacherTeachingWeekdaysForClass`,
a set-returning sibling of `teacherTeachesClassOnDate` above. An empty array means
the class has no timetable built yet — the frontend surfaces that explicitly rather
than silently disabling every date. Drives the due-date picker's disabled-weekday set.

**`PATCH /homework/:id`** (`TEACHER` only). Body: any of `title`, `description`,
`dueDate`, `requiresUpload` (at least one required — `400` otherwise);
`classArmId`/`subjectId`/`termId` are immutable (re-scoping isn't a "fix a typo" edit,
same reasoning as evaluations). A new `dueDate` is re-validated against the same
due-date rule above — a behavior change from step 1: edits are no longer exempt.
**`403`** once the homework is `PUBLISHED` — unpublish first, frozen for everyone, no
exception. **Response `200`**: `HomeworkResponse`.

**`POST /homework/:id/publish`** (`TEACHER` only, categorical). No completeness gate
(no roster/scores here, unlike grades) — publish just flips visibility on for Step 2's
student/parent views. **`409`** if already published. **Response `200`**:
`HomeworkResponse`.

**`POST /homework/:id/unpublish`** (`TEACHER`, `SCHOOL_ADMIN`, `PROPRIETOR`). Admin/
proprietor bypass `assertTeacherAssignment` entirely (a safety valve regardless of
current staffing, same shape as `unpublishEvaluation`). **`409`** if not currently
published. **Response `200`**: `HomeworkResponse`.

**`DELETE /homework/:id`** (`TEACHER`, `SCHOOL_ADMIN`, `PROPRIETOR`) — soft delete
(`deletedAt`). TEACHER: only their own currently-assigned homework, and only while
`DRAFT` (**`409`** if `PUBLISHED` — unpublish first). SCHOOL_ADMIN/PROPRIETOR: any
homework in their school, any status — a safety net (teacher left the school, cleanup).
Deliberately **not** the evaluations precedent (`deleteEvaluation` is PROPRIETOR-only,
categorically) — that was a v0.7.x-specific split; nothing in this spec asks for it, and
Homework's whole model is "teacher owns it," so TEACHER keeps delete on their own DRAFT
work. **Response `200`**: `{ id }`.

### Teacher attachments (v0.8.2 step 4, SPEC_V0.8.2.md §6 item 4)

Attachments are **not frozen** once a homework is `PUBLISHED` (ruled at plan time — adding
a supplementary file isn't "changing the assignment" the way editing its text is). A
two-checkpoint flow built on Step 3's `StorageService`: the client never talks to Firebase
directly through a request body — it PUTs bytes straight to a signed URL, then tells the
API the upload is done.

**`POST /homework/:id/attachments/upload-url`** (`TEACHER`, `assertTeacherAssignment`).
Body: `{ fileName, contentType }`. **Checkpoint 1**: sums this homework's existing
attachment sizes; **`409`** if the remaining budget is already `<= 0` (the 20MB-per-
homework cap, §2) — no URL is issued. Otherwise returns a signed upload URL capped at
exactly the remaining bytes (Firebase's `X-Goog-Content-Length-Range`, enforced by the
storage layer itself, not the client's word for it). **Response `200`**: `{ uploadUrl,
storageKey, expiresAt, maxSizeBytes }`. No DB row yet.

**`POST /homework/:id/attachments`** (`TEACHER`). Body: `{ storageKey, fileName,
contentType }`. **`400`** if `storageKey` doesn't start with the exact
`schools/{schoolId}/homework/{homeworkId}/attachments/` prefix the server itself would
have generated (the tenant-isolation guard — see `docs/DECISIONS.md`) — checked before
anything else. **`400`** if `StorageService.getObjectMetadata` finds nothing there (no
upload ever completed). **Checkpoint 2**: re-sums the budget using the metadata's
VERIFIED actual size (never the client's declared value); **`409`** if it would now
exceed 20MB — the now-useless upload is deleted from storage rather than left as an
orphan, and no row is created. **Response `201`**: `{ id, fileName, contentType,
sizeBytes, createdAt }`.

### Teacher sees submissions (v0.8.2 step 4, SPEC_V0.8.2.md §6 item 4)

**`GET /homework/:id/submissions`** (`TEACHER` via `assertTeacherAssignment`, or
`SCHOOL_ADMIN`/`PROPRIETOR` without one — the same safety-valve shape as elsewhere).
Folds Step 2's deferred "who marked done" together with "who uploaded" into one
roster-based view (reuses `getRoster`, same cross-module import as
`assertTeacherAssignment`). **Response `200`**: `{ homeworkId, students: [{ studentId,
studentName, markedDone, markedAt, submissions: [{ id, fileName, contentType, sizeBytes,
uploadedAt }] }] }` — every roster student appears exactly once, whether or not they've
touched this homework at all.

**`GET /homework/:id/submissions/:submissionId/download-url`** (`TEACHER`/admin). Resolves
the submission row scoped by `schoolId + homeworkId + id` (**`404`** collapses
"nonexistent," "wrong homework," and "cross-tenant" identically), then issues a signed
read URL. **Response `200`**: `{ downloadUrl, expiresAt }`.

**`GET /homework/:id/attachments/:attachmentId/download-url`** (`TEACHER`/admin, added
v0.8.2 step 6) — the gap Steps 4-5 left: a teacher could attach a file and see it listed,
but never resolve a download URL to verify it. Mirrors the submission download-url route
exactly, scoped to `HomeworkAttachment` instead. **Response `200`**: `{ downloadUrl,
expiresAt }`.

**`DELETE /homework/:id/attachments/:attachmentId`** (`TEACHER`, `SCHOOL_ADMIN`,
`PROPRIETOR` — added v0.8.3 UX Round 2 Step A, SPEC_V0.8.3_ux_round2.md §Step A). Same
authorization shape as `DELETE /homework/:id`: `TEACHER` gated by `assertTeacherAssignment`
(**`403`** if not currently assigned); `SCHOOL_ADMIN`/`PROPRIETOR` allowed outright (the
same safety-valve family — teacher left the school, admin pulling an inappropriate file).
Allowed on any status — attachments were never frozen post-publish. Deletes the storage
object (`StorageService.deleteObject`) THEN the row; a storage-delete failure is logged but
does NOT block the row delete (same posture as the retention sweep, docs/DECISIONS.md) — an
orphaned blob beats a row the user can't clear. The 20MB attachment cap frees naturally
(re-summed from remaining rows on the next issue-upload-url call). **Response `200`**:
`{ id }`.

### Student uploads (v0.8.2 step 4, SPEC_V0.8.2.md §6 item 4)

Same two-checkpoint shape as teacher attachments, mirrored onto `HomeworkSubmission`.
Always allowed on any `PUBLISHED` own-class homework — **not** gated by `requiresUpload`
(ruled at plan time: it stays purely informational, symmetric with mark-done being a
free-standing signal). Cap: 20MB total per student per homework (not stated in the spec's
own §2, which only names the teacher-attachment cap — ruled at plan time as the sane
symmetric default).

**`POST /me/homework/:id/submissions/upload-url`** (`STUDENT`). Body: `{ fileName,
contentType }`. `classArmId`/`studentId` are both resolved server-side, never request
fields — same own-class + `PUBLISHED` `404` shape as `POST /me/homework/:id/complete`.
**Response `200`**: `{ uploadUrl, storageKey, expiresAt, maxSizeBytes }`.

**`POST /me/homework/:id/submissions`** (`STUDENT`). Body: `{ storageKey, fileName,
contentType }`. Same prefix-validation / verified-size / cap-recheck shape as the
teacher's attachment commit, scoped to
`schools/{schoolId}/homework/{homeworkId}/submissions/{studentId}/`. **Response `201`**:
`{ id, fileName, contentType, sizeBytes, uploadedAt }`.

**`DELETE /me/homework/:id/submissions/:submissionId`** (`STUDENT` — added v0.8.3 UX Round 2
Step A). Own-submission only, no admin valve (unlike the teacher-side attachment delete
above — this is the student's own file, never staff cleanup). `classArmId`/`studentId` are
both resolved server-side; mirrors `POST /me/homework/:id/complete`'s own wall
(`classArmId` + `PUBLISHED` + `deletedAt: null` on the homework) — **not** gated by
due-date, same reasoning as that sibling's own comment (a late action on a homework that's
dropped off the student's default list is still honest and valid; neither the upload-url
nor commit routes above check due-date either). The submission row must ALSO belong to the
caller (`id` + `homeworkId` + `studentId`) — any mismatch (wrong student, wrong homework,
wrong class, wrong tenant) collapses into the same **`404`**, never `403` (this codebase's
"hidden, not forbidden" convention for every own-X wall). Same storage-then-row delete
order and failure posture as the teacher route above. The 20MB submission cap frees
naturally. **Response `200`**: `{ id }`.

**`GET /me/homework/:id/attachments/:attachmentId/download-url`** (`STUDENT`) — students
see/download the teacher's own attachments (implied by the acceptance walk, ruled at plan
time). Same own-class + `PUBLISHED` wall. **Response `200`**: `{ downloadUrl, expiresAt }`.
No parent-side equivalent for the upload/submission routes above (no
upload-on-behalf-of-child, matching Step 2's "the STUDENT sets" ruling) — but a parent
CAN download a linked child's homework attachments, via its own dedicated route (see
`GET /me/children/:childId/homework/:id/attachments/:attachmentId/download-url`, added
v0.8.2 step 7, below).

### Retention sweep (v0.8.2 step 4, SPEC_V0.8.2.md §5 Item 10)

No new endpoint — wired into `POST /sessions/:id/activate` (see Sessions, above). Once
that call's session-flip transaction commits, every `HomeworkAttachment`/
`HomeworkSubmission` belonging to whichever session was current *before* the call (if
different from the newly-activated one) has its storage object deleted and its row
removed — including homework that's since been soft-deleted. `Homework` and
`HomeworkCompletion` rows are never touched. A storage or DB failure during the sweep is
logged and swallowed; it never fails or rolls back the activation itself.

### Student + parent homework views (v0.8.2 step 2, SPEC_V0.8.2.md §6 item 2)

The first STUDENT/PARENT read access to homework, plus the mark-done write. `classArmId`
is always resolved server-side from the caller's own current enrollment (student) or the
requested child's (parent) — no `classArmId` field exists on any of these routes. All
three additionally require the CURRENT term (`Term.isCurrent`) — `ClassArm` is a
permanent entity with no `sessionId`/`termId` of its own, so scoping by class alone would
surface every homework ever assigned to that class across every past term, forever.

**`GET /me/homework`** (`STUDENT`). No params. **Response `200`**: `{ classArmId,
homework: StudentHomeworkEntry[] }` — a flat list sorted by `dueDate` ascending (grouping
into due-date buckets for display is a frontend concern, not built here — see
`HomeworkDueDateList`, v0.8.2 step 6). Only `PUBLISHED` homework for the caller's own
current-term class; a homework whose `dueDate` has passed (strictly before today, UTC) is
excluded — the caller's OWN `HomeworkCompletion` (if any) is merged in as `markedDone`/
`markedAt` on each entry, defaulting to `false`/`null` when no completion row exists yet
(never inferred as "not done" beyond an actual tick). Each entry: `{ id, subjectId,
subjectName, teacherName, title, description, dueDate, requiresUpload, markedDone,
markedAt, attachments, submissions }`. `submissions` (added step 6): the caller's OWN
`HomeworkSubmission[]` only (studentId-scoped server-side, same join shape as
`attachments`/completions) — without it, "what did I already upload" would only ever be
knowable for the current browser session, lost on reload.

**`GET /me/children/:childId/homework`** (`PARENT`). `assertChildBelongsToCaller` runs
FIRST, before any class/term resolution — same ordering and **`404`** (not `403`) as
every other `children/:childId/*` route. Same response shape as the STUDENT route above,
for the requested child.

**`GET /me/children/:childId/homework/:id/attachments/:attachmentId/download-url`**
(`PARENT`, added v0.8.2 step 7) — closes the gap step 6 flagged: the STUDENT-only
download-url route above would `403` a parent caller, so this is a dedicated
parent-scoped equivalent. `assertChildBelongsToCaller` runs FIRST (a non-linked child
`404`s before any class/homework resolution), then reuses
`HomeworkService.getAttachmentDownloadUrlForStudent` UNCHANGED with the child's own
resolved `classArmId` — the same own-class + `PUBLISHED` wall the STUDENT path already
gets is re-derived inside that one shared method, so a linked child in a different class
than the homework also `404`s. **Response `200`**: `{ downloadUrl, expiresAt }`. With this,
the download matrix is complete: student-attachment, teacher-attachment,
teacher-submission, parent-attachment.

**`POST /me/homework/:id/complete`** (`STUDENT` only — deliberately no parent-side
equivalent; the spec's own framing is "the STUDENT sets" the tick, not a parent acting on
the child's behalf). Body: `{ markedDone: boolean }` — toggles either direction through
this one call. `classArmId` is the caller's own resolved current class; a `homeworkId`
from a different class, a `DRAFT` homework, or a nonexistent id all **`404`** identically
(hidden, not forbidden — a caller can never distinguish which case it was). **Not**
gated by past-due — a late "done" tick after a homework has dropped off the default list
is still an honest signal. **Response `200`**: `{ homeworkId, markedDone, markedAt }`.

---

## Lessons (v0.8.4 steps 1-2, SPEC_V0.8.4.md §2/§3/§4.2)

A genuinely new domain, parallel to Homework — a Lesson is **read-only teaching content**
(a *cahier de textes*), not an assignment: no due-date-deadline, no mark-done, no
submissions, no per-student state. `teacherUserId` records **authorship**, not authority —
same re-derived-from-the-CURRENT-`subject_teacher_assignment` model as Homework/
evaluations, so a reassigned teacher inherits full authority over the class's pre-existing
lessons. **No `termId`** on this model at all — a lesson is session+date scoped, not
term-scoped (unlike Homework). Text-only through step 2; attachments are step 3.

### Teacher authoring (`LessonController`, `/lessons`)

All routes sit under `@Roles(TEACHER, SCHOOL_ADMIN, PROPRIETOR)` at the controller
level, narrowed per-route below.

**`GET /lessons?classArmId=&subjectId=`** (all three roles). `assertTeacherAssignment`
scopes TEACHER to their own currently-assigned subject for the school's current session
(`403` otherwise); SCHOOL_ADMIN/PROPRIETOR are existence-checked only (`404` if no teacher
is assigned at all). **Response `200`**: `{ classArmId, subjectId, lessons:
LessonResponse[] }` — every non-deleted lesson in that exact scope, ordered newest
`lessonDate` first. Each `LessonResponse` carries its own `attachments` (see the create
response below).

**`POST /lessons`** (`TEACHER` only). Body: `{ classArmId, subjectId, title, body,
lessonDate }`. `sessionId` is never a client input — derived server-side from the school's
current `AcademicSession`. Validated before write:
- **`404`** — class arm / subject doesn't belong to this school.
- **`403`** — the caller doesn't currently teach this subject for this class
  (`assertTeacherAssignment`).
- **`400`** — the lesson-date rule (SPEC_V0.8.4.md §3; the deliberate inversion of
  Homework's future-or-today due-date rule): `lessonDate` must be (1) **not** in the
  future — on or before today, since a lesson is logged for a day already taught — (2) a
  school day for this class (a holiday, a Sunday, or a Saturday for a class without
  `includesSaturday` all reject — reuses `CalendarService.isSchoolDayForClassOnDate`
  directly, unmodified), and (3) a weekday this teacher actually teaches this class, any
  period (reuses `CalendarService.teacherTeachesClassOnDate`, the exact same method
  Homework's due-date rule uses). Combined message: "The lesson date must be a school day
  you teach this class, on or before today."

**Response `201`**: `LessonResponse` — `{ id, classArmId, subjectId, teacherUserId,
teacherName, sessionId, title, body, lessonDate, status, publishedAt, createdAt,
updatedAt, attachments }`. `status` is `"DRAFT"` on creation. `attachments` (added v0.8.4
step 4 — this and the other 4 teacher-facing responses below never carried it before this
step, a real parity gap against Homework's own identical responses, caught and fixed
during the Step 4 frontend build) is each lesson's own `LessonAttachment[]`, oldest-first,
`{ id, fileName, contentType, sizeBytes, createdAt }` — populated the exact same way on
`GET /lessons`, `PATCH /lessons/:id`, `POST /lessons/:id/publish`, and
`POST /lessons/:id/unpublish` too.

**`GET /lessons/teaching-weekdays?classArmId=&subjectId=`** (`TEACHER` only, added
v0.8.4 step 2). The `lessonDate` picker's data source. `assertTeacherAssignment`-gated —
`403` if the caller doesn't currently teach this subject for this class. **Response
`200`**: `{ weekdays: Weekday[] }` — every distinct weekday (current session, any period)
this teacher has a `TimetableSlot` for this class; reuses
`CalendarService.teacherTeachingWeekdaysForClass`, the exact same method
`GET /homework/teaching-weekdays` wraps — not a reimplementation. Reuses the same
`classArmId`+`subjectId` query shape as `GET /lessons` above (this model has no `termId`
to need a narrower DTO for).

**`PATCH /lessons/:id`** (`TEACHER` only). Body: any of `title`, `body`, `lessonDate` (at
least one required — `400` otherwise); `classArmId`/`subjectId` are immutable. A new
`lessonDate` is re-validated against the same rule above — a title/body-only edit never
re-triggers it (create-day-independent: the rule is about `lessonDate`, not "today," so
there is nothing else to re-check). **`403`** once the lesson is `PUBLISHED` — unpublish
first, frozen for everyone, no exception. **Response `200`**: `LessonResponse`.

**`POST /lessons/:id/publish`** (`TEACHER` only, categorical — no admin override, same
narrowing Homework's own `publishHomework` has). **`409`** if already published.
**Response `200`**: `LessonResponse`.

**`POST /lessons/:id/unpublish`** (`TEACHER`, `SCHOOL_ADMIN`, `PROPRIETOR`). Admin/
proprietor override regardless of assignment (safety valve). **`409`** if not published.
**Response `200`**: `LessonResponse`.

**`DELETE /lessons/:id`** (`TEACHER`, `SCHOOL_ADMIN`, `PROPRIETOR`) — soft delete
(`deletedAt`), mirrors `deleteHomework`'s exact authorization shape. TEACHER: only their
own currently-assigned lesson, and only while `DRAFT` (**`409`** if `PUBLISHED` —
unpublish first). SCHOOL_ADMIN/PROPRIETOR: any lesson in their school, any status — a
safety net (teacher left the school, cleanup). **Response `200`**: `{ id }`.

### Teacher attachments (v0.8.4 step 3, SPEC_V0.8.4.md §5)

Reuses Homework's own `StorageService`/two-checkpoint flow wholesale — a Lesson is
READ-ONLY teaching content, so this is a one-way "teacher attaches, students/parents
download" flow only; there is no student-upload side at all, unlike Homework's
submissions. Attachments are **not frozen** once a lesson is `PUBLISHED`, same ruling as
Homework. Cap: `LESSON_ATTACHMENT_CAP_BYTES` = 20MB total per lesson.

**`POST /lessons/:id/attachments/upload-url`** (`TEACHER`, `assertTeacherAssignment`,
no admin override). Body: `{ fileName, contentType }`. **Checkpoint 1**: sums this
lesson's existing attachment sizes; **`409`** if the remaining budget is already `<= 0`
— no URL is issued. **Response `200`**: `{ uploadUrl, storageKey, expiresAt,
maxSizeBytes }`. No DB row yet.

**`POST /lessons/:id/attachments`** (`TEACHER`). Body: `{ storageKey, fileName,
contentType }`. **`400`** if `storageKey` doesn't start with the exact
`schools/{schoolId}/lessons/{lessonId}/attachments/` prefix the server itself would have
generated (the same tenant-isolation guard as Homework's attachment commit). **`400`**
if `StorageService.getObjectMetadata` finds nothing there. **Checkpoint 2**: re-sums the
budget using the metadata's VERIFIED actual size; **`409`** if it would now exceed 20MB
(the now-useless upload is deleted from storage, no row created). **Response `201`**:
`{ id, fileName, contentType, sizeBytes, createdAt }`.

**`DELETE /lessons/:id/attachments/:attachmentId`** (`TEACHER`, `SCHOOL_ADMIN`,
`PROPRIETOR`). Same authorization shape as `DELETE /lessons/:id`: `TEACHER` gated by
`assertTeacherAssignment`; `SCHOOL_ADMIN`/`PROPRIETOR` allowed outright (safety valve).
Allowed on any status. Deletes the storage object THEN the row; a storage-delete failure
is logged but does NOT block the row delete. The 20MB cap frees naturally on the next
issue-upload-url call. **Response `200`**: `{ id }`.

**`GET /lessons/:id/attachments/:attachmentId/download-url`** (`TEACHER`, `SCHOOL_ADMIN`,
`PROPRIETOR`). Same `assertTeacherAssignment`/admin-override shape as the write routes
above. Works on **any** status, including `DRAFT` — the teacher is authoring, not
reading as a student. **Response `200`**: `{ downloadUrl, expiresAt }`.

### Retention sweep (v0.8.4 step 3, SPEC_V0.8.4.md §5)

No new endpoint — the SAME `POST /sessions/:id/activate` hook Homework's own sweep uses
(see Sessions, above), extended with an independent `try`/`catch` so a Homework-sweep
failure never skips the Lesson sweep in the same activation (each is independently safe
to retry). **Stronger than Homework's sweep**: a lesson is purged **WHOLE**, not just its
files — once a previously-current session's lessons are swept, every matching `Lesson`
row is deleted outright (no `deletedAt`-only soft delete, no row survives), including
lessons already soft-deleted, alongside their `LessonAttachment` rows and storage
objects. A storage or DB failure during the sweep is logged and swallowed; it never fails
or rolls back the activation itself.

### Student + parent reads (`MeController`, added v0.8.4 step 2, attachments wired step 3)

Read-only, `PUBLISHED`-only, newest-`lessonDate`-first — no per-student state exists to
show, so unlike Homework's student view there is no `markedDone`/submissions field on
these entries at all.

**`GET /me/lessons`** (`STUDENT`). No `classArmId` field on this route at all — resolved
server-side from the caller's own current enrollment (`resolveStudentCurrentClassArmId`,
the same helper `GET /me/homework` uses), no current-session filter escape hatch. A
lesson belonging to a different class is simply never in the response — there's no
`classArmId` a caller could substitute another class's with, so there's no 404 case here
(contrast the parent route below). **Response `200`**: `{ classArmId, lessons:
StudentLessonEntry[] }`, each entry `{ id, subjectId, subjectName, teacherName, title,
body, lessonDate, attachments }` — `attachments` (populated as of step 3) is each
`PUBLISHED` lesson's own `LessonAttachment[]`, oldest-first, `{ id, fileName,
contentType, sizeBytes, createdAt }`.

**`GET /me/children/:childId/lessons`** (`PARENT`). `assertChildBelongsToCaller` runs
FIRST, same ordering as every other `children/:childId/*` route — a non-linked or
nonexistent `childId` **`404`**s before any class resolution happens. From there, resolves
the child's current class the same way the student route does and returns the identical
shape. Read-only by design, same as `GET /me/children/:childId/homework` — there is no
parent-side write path for lessons either.

**`GET /me/lessons/:id/attachments/:attachmentId/download-url`** (`STUDENT`, added step
3) — the own-class + `PUBLISHED` wall is baked into the lesson lookup itself
(`getAttachmentDownloadUrlForStudent`), so a `DRAFT` lesson's attachment, or one
belonging to a different class, both **`404`**. **Response `200`**: `{ downloadUrl,
expiresAt }`.

**`GET /me/children/:childId/lessons/:id/attachments/:attachmentId/download-url`**
(`PARENT`, added step 3) — `assertChildBelongsToCaller` runs FIRST (a non-linked child
`404`s before any lesson resolution), then reuses the identical
`getAttachmentDownloadUrlForStudent` method with the child's own resolved `classArmId` —
no separate parent-only method, matching Homework's own precedent. **Response `200`**:
`{ downloadUrl, expiresAt }`.

---

## Fees (v0.10 steps 1-5, SPEC_V0.10.md §3/§4/§5/§6)

Module `fees` (plus six parent-facing routes under `me`). Step 1: schedules + the
Bursar's own student lookup. Step 2: charge generation and the ledger (adjustments,
balance/FIFO read). Step 3a: payments, receipt numbering, and the reversal endpoint
(PAYMENT and ADJUSTMENT only). Step 3b: refunds, and the REFUND branch of the reversal
endpoint. Step 3c: payment notices. Step 3d: school payment details (this school's own
bank account(s) for parent transfers). Step 4: payment plans (installment schedules a
school defines, a parent requests onto a child, staff approve/reject). Step 5: read-only
reports (debtors, overview, collections), in a separate `FeesReportsService`. See
`PATCH /students/:id/residency` and `PATCH /schools/:id/has-boarding` above, both part of
Step 1.

### `GET /fees/students?search=&page=&pageSize=`

`PROPRIETOR`, `SCHOOL_ADMIN`, or `BURSAR`. The Bursar's own, deliberately narrower
student lookup — never a call into `StudentsService`, and the Bursar has no access to
`GET /students` at all. **Response `200`**: `{ items: FeesStudentListItem[], total,
page, pageSize }`, each item `{ id, firstName, lastName, admissionNumber, classArmLabel,
residency }`.

### `GET /fees/schedules?termId=&classLevelId=&residency=`

`PROPRIETOR`, `SCHOOL_ADMIN`, or `BURSAR` (the Bursar needs read access for charge
generation, landing in Step 2). **Response `200`**: `{ items: FeeSchedule[], total,
page, pageSize }`, each `{ id, termId, classLevelId, residency, items: [{ id, name,
amountKobo, position }] }`.

### `GET /fees/schedules/:id`

Same roles as the list above. `404` cross-tenant.

### `POST /fees/schedules`

`PROPRIETOR`/`SCHOOL_ADMIN` only. Body: `{ termId, classLevelId, residency, items: [{
name, amountKobo }] }`. `amountKobo` must be a positive integer no larger than
`MAX_FEE_ITEM_KOBO` (1,000,000,00 kobo = ₦10,000,000 — a wide margin under the
`amount_kobo` column's own ~₦21.47M 32-bit ceiling). `name` is trimmed and capped at
`MAX_FEE_ITEM_NAME_LENGTH` (100 characters). At most `MAX_FEE_SCHEDULE_ITEMS` (50)
items per schedule. `400` on a duplicate item name within the same schedule (compared
trimmed, case-insensitive). `residency: "BOARDING"` is `400` while the school's
`hasBoarding` flag is off. `409` on a duplicate `(school, term, class level,
residency)`. Writes an `audit_logs` row (`"feeSchedule"`/`"create"`).

### `PATCH /fees/schedules/:id`

`PROPRIETOR`/`SCHOOL_ADMIN` only. Body: `{ items: [{ id?, name, amountKobo }] }` —
`termId`/`classLevelId`/`residency` are immutable after creation (a different
combination is a different schedule). Items are matched by `id`: an item with an `id`
updates that row in place, one with no `id` is inserted, and any existing item whose
`id` is absent from the new list is deleted — **never** delete-and-recreate the whole
set, so an item's `id` stays stable across edits. An `id` that doesn't belong to this
schedule is `404`. `400` on a duplicate `id` within the same request, or a duplicate
item name (trimmed, case-insensitive) within the resulting set. Same name/count bounds
as `POST` above. Writes an `audit_logs` row (`"feeSchedule"`/`"update"`).

Step 2's ledger `CHARGE` entries will reference a `fee_schedule_item` row by id; once
any charge references an item, that item cannot be deleted (enforced starting Step 2 —
no charges exist yet in Step 1).

`fee_schedule_items` carries its own `school_id` (not just reachable through its parent
`fee_schedule`) — every direct item write (`PATCH`'s update/insert/delete) filters on it
explicitly, matching CLAUDE.md §4's rule that every tenant table carries its own
`school_id`. Once a charge references an item (Step 2), that item cannot be deleted —
`PATCH` returns `409` instead of removing it.

### `POST /fees/charges/generate`

`PROPRIETOR`, `SCHOOL_ADMIN`, or `BURSAR`. Body: `{ termId, classArmId? | studentId? }`
— exactly one of `classArmId`/`studentId` (`400` on both or neither). Creates one
`CHARGE` ledger entry per item of the fee schedule matching each targeted student's
class level (from their enrollment in the **term's own session**, not their current
one) and residency, for that term. Idempotent per `(student, term, schedule item)` —
enforced by a partial unique index at the DB level, not just application logic.

A student whose residency or class level changed since an earlier generation for this
term (so their existing charges belong to a *different* schedule than the one their
current state resolves to) gets **no new charges either way** — a mid-term switch takes
effect starting the next term generated (`docs/DECISIONS.md`).

For a **single student** (`studentId`), the response status is the targeted student's
own outcome: `201` with `{ id, created: [{ studentId, count }], ... }` on success; `409`
if every item is already charged (a resubmit guard) or if their schedule changed as
above; `400` if no schedule matches their class level/residency/term, or if they're not
`ACTIVE`/are soft-deleted; `503` on a retryable lock-contention error.

For a **class arm** (`classArmId`), the call always returns `200`/`201` with a full
report and never errors for the batch as a whole: `{ id: classArmId, created: [{
studentId, count }], alreadyComplete: string[], scheduleChanged: string[], unmatched:
string[], skippedInactive: string[], failed: string[] }`. `id` is the real targeted
student/class-arm id — also what the `audit_logs` row (`"ledgerEntry"`/`"generate"`) is
keyed on, there being no single created/updated resource of its own for a batch report.

### `POST /fees/students/:id/adjustments`

`PROPRIETOR`/`SCHOOL_ADMIN` only — **never** `BURSAR` (§5's table). Body: `{ termId,
amountKobo, reason, entryDate?, idempotencyKey }`. `amountKobo` must be a positive
integer no larger than `MAX_ADJUSTMENT_KOBO`, **and** no larger than the net charge
still standing for that term (`sum(CHARGE) - sum(ADJUSTMENT) + sum(REVERSAL of an
ADJUSTMENT)` for that term) — `400` over either ceiling. `reason` is required and
rejected if blank after trimming (mirrors a DB `CHECK`). `entryDate` defaults to
`schoolToday()` (Africa/Lagos) and is `400` if it's in the future. `idempotencyKey` is
**required** UUID (v0.10 step 6a) — same double-click-guard contract as
`POST .../payments` below: always `201`, a replay signaled by the `Idempotent-Replayed:
true` response header (never a second row), the same key with a different body is
`409`, protected the same two ways (in-transaction pre-check + a partial unique index on
`(school_id, idempotency_key)`, now widened to admit `ADJUSTMENT` alongside
`PAYMENT`/`REFUND` — `docs/DECISIONS.md`). `404` if the student or term doesn't exist in
this school. Writes an `audit_logs` row (`"ledgerEntry"`/`"adjustment"`) — except on a
replay, which writes none. Same `entryDate` replay rule as `POST .../payments`: compared
to the stored row only if the replay request explicitly provides one; omitted always
replays, an explicit differing date still `409`s (`docs/DECISIONS.md`).

The reversal endpoint itself is Step 3, but an adjustment is reversible by design — a
`REVERSAL` row referencing it frees up this cap again (`docs/DECISIONS.md`).

### `GET /fees/students/:id/ledger?page=&pageSize=`

`PROPRIETOR`, `SCHOOL_ADMIN`, or `BURSAR`. **Response `200`**: `{ entries: { items:
LedgerEntryRecord[], total, page, pageSize }, balance: { balanceKobo, creditKobo,
perTerm: [{ termId, chargedKobo, adjustedKobo, outstandingKobo }] } }`. `entries` is
paginated; `balance` is always computed over the student's **entire** ledger (a DB
`GROUP BY` aggregate, never a JS-side sum over a page of fetched rows — the
`amount_kobo` column is 32-bit, but a school-wide total can and does exceed it).
`perTerm` lists only the terms that actually appear in the ledger, oldest first;
payments are applied to them FIFO (oldest term's outstanding charge first).
`creditKobo` is money paid in beyond every term's outstanding charge, minus net
refunds. `404` cross-tenant.

`LedgerEntryRecord` (v0.10 step 3a adds `method`, `reference`, `receiptNumber`,
`refundNumber`, and `reversedByEntryId` to the shape Step 2 shipped): `{ id, type,
termId, amountKobo, description, scheduleItemId, reversesEntryId, reason, method,
reference, receiptNumber, refundNumber, entryDate, recordedByUserId, createdAt,
reversedByEntryId }`. `method`/`reference`/`receiptNumber`/`refundNumber` are `null` on
every type except `PAYMENT` (`method`, `receiptNumber`, optionally `reference`) and
`REFUND` (all four, once Step 3b ships). `reversedByEntryId` is resolved per row by this
endpoint alone (a batch lookup, not a per-row query) — `null` unless some OTHER entry
reverses this one; always `null` on the single-record response any write endpoint
returns (nothing can reverse an entry before it exists).

`ledger_entries` is append-only: no route or service method updates or deletes a row,
backed by a `BEFORE UPDATE OR DELETE` trigger at the database level (`docs/
DECISIONS.md`) — not just the absence of a service method.

### `POST /fees/students/:id/payments`

`PROPRIETOR`, `SCHOOL_ADMIN`, or `BURSAR` (§5's table — payments are the one money-
movement write Bursar can make). Body: `{ amountKobo, method, reference?, entryDate?,
idempotencyKey }`.

- `amountKobo`: positive integer, capped at `MAX_PAYMENT_KOBO` (1,000,000,000 kobo =
  ₦10,000,000 — a wide margin under the `amount_kobo` column's ~₦21.47M 32-bit ceiling;
  amounts needing to get closer to that ceiling need an `amount_kobo` BIGINT migration,
  tracked in `docs/BACKLOG.md`).
- `method`: `"CASH" | "BANK_TRANSFER" | "POS" | "OTHER"`.
- `reference`: required (non-blank after trimming) only when `method` is
  `BANK_TRANSFER` or `POS`; optional for `CASH`/`OTHER`. Blank/whitespace-only
  normalizes to absent either way; a non-string value or one over 200 characters
  (after trimming) is `400` regardless of `method`. Mirrored exactly by a DB `CHECK`,
  not just the DTO.
- `entryDate`: optional, defaults to `schoolToday()`; `400` if it's in the future or not
  a date-only (`YYYY-MM-DD`) string.
- `idempotencyKey`: **required** UUID, not optional — the double-click guard. See below.

**Response**: always `201` with the created/existing `LedgerEntryRecord`, now carrying a
`receiptNumber` (sequential per school, gap-free for every payment that actually
commits). An idempotent replay (see below) is signaled by the response header
`Idempotent-Replayed: true` instead of a different status code — a real creation never
carries this header. (Review round 3 contract change: replay used to answer `200`; see
`docs/DECISIONS.md` for why that broke the audit-write-before-response ordering
guarantee and was reverted.) CORS (`bootstrap.ts`) explicitly exposes this header
(`exposedHeaders: ["Idempotent-Replayed"]`, v0.10 step 6a) — without it, a browser's
cross-origin `fetch()` can receive the header but never read it from JS. `400` on
validation failure or a future `entryDate`. `404`
if the student doesn't exist in this school (cross-tenant included) — **recordable
regardless of the student's status or `deletedAt`**, mirroring `GET .../ledger`'s own
lookup, not `POST .../adjustments`'s ACTIVE-only one: a payment settles money already
owed, which outlives the student's active enrollment (SPEC_V0.10.md §5's "student
leaving" rule). Writes an `audit_logs` row (`"ledgerEntry"`/`"payment"`) — **except** on
a replay, which writes none (nothing new happened) — and that write is guaranteed to
have already happened by the time the response reaches the client (see `docs/
DECISIONS.md`).

**Idempotency**: sending the identical `idempotencyKey` twice (same student, amount,
method, reference, and entry type — the key's uniqueness is per-school, not
per-endpoint, so it is shared with Step 3b's refund endpoint) returns the **same**
record both times, `201` both times, the second carrying `Idempotent-Replayed: true`,
never a second row. `entryDate` is compared too, but **only if the replay request
explicitly provides one** — an omitted `entryDate` always replays regardless of which day
the original entry was stored under (v0.10 step 6a review round: `entryDate` defaults to
`schoolToday()` fresh on every call, so comparing a replay's *recomputed* default against
the stored row would wrongly 409 a genuine replay that happens to land after Africa/Lagos
midnight). An explicit `entryDate` that genuinely differs still `409`s. Sending the same
key with a **different** body is `409`. Protected
two ways: a cheap in-transaction pre-check (right
after the per-student advisory lock, before the receipt-counter lock), which alone
serializes two requests for the *same* student; and a partial unique index on
`(school_id, idempotency_key)`, which is the actual backstop for the same key reused
across two *different* students (who hold two different locks and are never serialized
against each other). A `P2002` hit from the index is re-resolved by a **fresh** query —
never inside the now-aborted transaction, which Postgres refuses any further command on.

**Locking**: per-student advisory lock, then (only if no existing idempotent match is
found) `fees:receipt-counter:${schoolId}` — fixed order, never reversed, run through
`runLockedTransaction`. The receipt number itself comes from an atomic
`INSERT ... ON CONFLICT DO UPDATE ... RETURNING` against `receipt_counters`, which is
what actually guarantees gap-free uniqueness under concurrency; the advisory lock is
defense-in-depth and lock-ordering consistency with the rest of this codebase, not the
sole mechanism (confirmed by mutation-testing — see `docs/DECISIONS.md`).

### `POST /fees/entries/:id/reversal`

`PROPRIETOR`/`SCHOOL_ADMIN` only — **never** `BURSAR` (§5's table). Body:
`{ reason }` — no `entryDate`: a reversal is always recorded "today"
(`schoolToday()`), never backdated.

One reversal method for every reversible type: **`PAYMENT`, `ADJUSTMENT`, and (Step
3b) `REFUND`** — `400` for any other type (including `CHARGE` and `REVERSAL` itself),
checked in the service before the request ever reaches the DB trigger that also
enforces it.

Resolves the entry's student WITHOUT a lock first (`404` if it doesn't exist in this
school), then takes that student's advisory lock and re-reads the entry fresh under it
(the same "fresh read under the lock" pattern `POST /fees/charges/generate` already
uses) before checking it hasn't already been reversed — `409` if it has (backed by a
pre-existing, Step 2, unique index on `reverses_entry_id` as a second, independent
layer). This "already reversed" `409` carries `code: "ENTRY_ALREADY_REVERSED"` in the
error body (v0.10 step 6a, via `AllExceptionsFilter`'s existing extra-fields passthrough)
— the dependent-refund guard `409` just below does not carry this code; it's a different
condition.

**The dependent-refund guard** (Step 3b, SPEC_V0.10.md §5, `docs/DECISIONS.md`
2026-12-15): reversing a `PAYMENT` or an `ADJUSTMENT` is `409` ("A refund depends on
this entry; reverse the refund first.") if doing so would leave an active refund with
nothing behind it — restoring an adjustment's discount increases debt exactly the same
way undoing a payment does. Never applies to reversing a `REFUND` itself (that only
ever adds credit back). Uses the exact invariant `wouldReversalOverdrawRefunds`
(`ledger-math.ts`) computes from `aggregateLedgerForStudent` — the same aggregate
`GET .../ledger` already builds — under the same per-student lock, re-read fresh, never
a stale check. Writes an `audit_logs` row (`"ledgerEntry"`/`"reversal"`).

### `POST /fees/students/:id/refunds`

`PROPRIETOR`/`SCHOOL_ADMIN` only — **never** `BURSAR` (§5's table; unlike payments,
Bursar cannot record a refund). Body: `{ amountKobo, method, reference, reason,
entryDate?, idempotencyKey }`.

- `amountKobo`: positive integer, capped at `MAX_REFUND_KOBO` (1,000,000,000 kobo,
  same ceiling and reasoning as `MAX_PAYMENT_KOBO`).
- `method`: `"CASH" | "BANK_TRANSFER" | "POS" | "OTHER"` — same enum as payments.
- `reference` and `reason`: **unconditionally required** (non-blank after trimming) —
  unlike a payment's `reference`, there is no method-conditional carve-out for a
  refund. Mirrored exactly by the DB `CHECK` (already extended for `REFUND`'s shape in
  Step 3a's own migration).
- `entryDate`, `idempotencyKey`: same rules as `POST .../payments`.

**Response**: always `201`, replay signaled by `Idempotent-Replayed: true` — identical
contract to payments, same reasoning (audit-write-before-response ordering). `400` if
`amountKobo` exceeds the account's current credit — one message covers both "exceeds
credit" and "no credit at all" (the latter is just `creditKobo <= 0`); the credit figure
quoted in the message is clamped to `max(0, creditKobo)` for display, since the
underlying `creditKobo` is deliberately not floored at 0 (see `computeFifoTermBreakdown`'s
own comment — a negative value is a real state, e.g. a payment reversed after its refund,
but reads as a confusing negative "available credit" to a user) — the comparison itself
still uses the raw, unfloored value. The credit
check reuses `aggregateLedgerForStudent` + `computeFifoTermBreakdown` — the exact
functions `GET .../ledger` calls, not a second implementation — under the per-student
lock, before the receipt-counter lock. (SPEC_V0.10.md §5 doesn't name a status code for
this case. This deviates from this project's own default of "`409` if the spec is
silent": `400` was chosen instead for consistency with `createAdjustment`'s own existing
"amount exceeds the cap" check, which is also `400` — see `docs/DECISIONS.md`,
2026-12-15, for why the original "nothing about the request conflicts" framing was
dropped.) `refundNumber` is sequential per
school, gap-free for every refund that actually commits, from the same
`receipt_counters` row Step 3a added (`last_refund_number`, a separate counter from
payments' `last_number`). Writes an `audit_logs` row (`"ledgerEntry"`/`"refund"`) —
same no-second-write-on-replay behavior as payments.

**Idempotency**: identical two-layer design to payments, sharing the SAME
`(school_id, idempotency_key)` partial unique index — a key already used for a payment
is a genuine conflict here (`409`), not a coincidence; the replay comparison checks
`type` for exactly this reason, plus `reason` (which payments have no equivalent of).

### `POST /me/children/:id/fees/payment-notices` (v0.10 step 3c, SPEC_V0.10.md §4/§5/§6)

`PARENT` only. `assertChildBelongsToCaller` runs first — a real child outside this
parent's own family, or a real id in a different school, is `404`, identically to a
nonexistent one. Body: `{ amountKobo, transferDate, bankReference }` — a claim, nothing
more: no `idempotencyKey` field (this writes no ledger entry and changes no balance by
itself — SPEC_V0.10.md §5's own rule).

- `amountKobo`: positive integer, capped at `MAX_PAYMENT_KOBO` (the notice becomes a
  payment once confirmed, so it shares that ceiling, not a separate looser one).
- `transferDate`: `YYYY-MM-DD`; `400` if it's in the future.
- `bankReference`: trimmed, 1-200 characters; `400` if blank.

**Response**: `201` with the new `PaymentNoticeRecord` (`status: "PENDING"`). **Idempotent
by content, not by key** (fix round, 2026-12-19): if this child already has a `PENDING`
notice with the same `amountKobo`, `transferDate`, and bank reference (compared trimmed/
whitespace-collapsed/uppercased, same normalization the confirm-side duplicate-transfer
guard uses), this call replays that existing notice instead of creating a second one —
`201` + `Idempotent-Replayed: true`, same header contract as `createPayment`/
`confirmPaymentNotice`. This check runs BEFORE the cap below, so retrying an already-
at-cap notice never 409s against its own cap. `409` if this child already has 10 PENDING
notices awaiting a decision and this is not a replay of one of them (a cap, not a general
rate limit — confirming or rejecting one frees a slot). No `audit_logs` write (a parent
self-action, same precedent as `/me/homework/:id/complete`'s own un-audited mutation).

### `GET /me/children/:id/fees/payment-notices?page=&pageSize=` (v0.10 step 3c)

`PARENT` only, same `assertChildBelongsToCaller` gate. **Response `200`**: `{ items:
PaymentNoticeRecord[], total, page, pageSize }`, newest-first. `PaymentNoticeRecord`:
`{ id, studentId, amountKobo, transferDate, bankReference, status, reason,
receiptNumber, createdAt }` — deliberately **hides the decider** (no `decidedByUserId`,
`decidedAt`, `sentByUserId`, or `ledgerEntryId` field at all, per SPEC_V0.10.md §5's
parent-view rule): a parent sees only status, the rejection reason (if any), and the
resulting receipt number (once confirmed) — `null` while still `PENDING`.

### `GET /fees/payment-notices?status=&page=&pageSize=` (v0.10 step 3c)

`PROPRIETOR`, `SCHOOL_ADMIN`, or `BURSAR` — the decision queue (§5's table: confirming
or rejecting a notice is Bursar-reachable, unlike refunds/reversals/adjustments).
`status` (optional): `"PENDING" | "CONFIRMED" | "REJECTED"`. **Response `200`**: `{
items: PaymentNoticeStaffRecord[], total, page, pageSize }`, **oldest-first** (a work
queue — the longest-waiting claim should be the first one a reviewer sees).
`PaymentNoticeStaffRecord` extends `PaymentNoticeRecord` with `{ sentByUserId,
decidedByUserId, decidedAt, ledgerEntryId, student: { firstName, lastName,
admissionNumber, classArmLabel } }` — the student identification a reviewer's queue
needs without a separate lookup.

### `POST /fees/payment-notices/:id/confirm` (v0.10 step 3c, SPEC_V0.10.md §4/§5)

`PROPRIETOR`, `SCHOOL_ADMIN`, or `BURSAR`. Body: `{ amountKobo, idempotencyKey }` —
`amountKobo` is the amount the reviewer reads off the bank statement, which may differ
from the notice's own claim (**both numbers stay on record** — SPEC_V0.10.md §4: the
notice's `amountKobo` is untouched, the created `LedgerEntryRecord`'s `amountKobo` is
the confirmed one). No `method`/`reference`/`entryDate` fields: the created payment is
always `BANK_TRANSFER`, its `reference` is always the notice's own `bankReference`, and
its `entryDate` is always the notice's own `transferDate` — **never** "today". `404` if
the notice doesn't exist in this school (cross-tenant included).

**One transaction**: `SELECT ... FOR UPDATE` the notice row, then (only once its status
is confirmed `PENDING` under that lock) a `paymentReferenceLockKey` advisory lock (fix
round, 2026-12-19 — closes a race the duplicate-transfer guard alone didn't cover: two
confirms for two DIFFERENT notices/students under the same reference could otherwise
both pass the check before either created a payment), then the duplicate-transfer guard
under that lock, then the payment itself through the exact same locked, idempotent core
`POST .../payments` uses (student lock, then receipt-counter lock —
`createLockedPaymentEntry`, shared, not duplicated), then one `UPDATE` setting
`CONFIRMED` + `decidedByUserId` + `decidedAt` + `ledgerEntryId`. Fixed lock order: notice
row → reference lock → student lock → receipt-counter lock. See `docs/DECISIONS.md` for
the full lock-ordering writeup and which parts of "decided exactly once"/"no duplicate
transfer" each lock guarantees.

**Duplicate-transfer guard**: `409` ("A payment with this bank reference already
exists (receipt #N).") if an **active** (unreversed) `BANK_TRANSFER` `PAYMENT` already
exists in this school under the same bank reference, compared trimmed/whitespace-
collapsed/uppercased on both sides — catches the same real-world transfer being
confirmed twice under two different notices, regardless of case or stray spacing. A
reversed payment under the same reference does **not** trip this guard. `createPayment`
itself has **no** equivalent check (`docs/BACKLOG.md`).

**Response**: `201` with the updated `PaymentNoticeStaffRecord`. **Idempotency**:
`idempotencyKey` is **required**. A retry with the **same** key against an
already-`CONFIRMED` notice replays (`201` + `Idempotent-Replayed: true`, no second
payment) **only if `amountKobo` also matches** what was originally confirmed (fix round,
2026-12-19) — the same key with a **different** `amountKobo` is `409` ("This idempotency
key was already used for a different payment."), same contract as `createPayment`'s own
body comparison on replay. Anything else about an already-decided notice — `REJECTED`,
or `CONFIRMED` with a different or absent key — is `409` ("This payment notice has
already been confirmed/rejected."). A key already used by an **unrelated** payment (a
different notice, or a plain `POST .../payments` call) is `409` ("This idempotency key
was already used for a different payment.") and leaves the notice `PENDING` — the whole
transaction rolls back, so a failed confirm attempt never partially confirms anything.
A key already used to confirm a **different** notice specifically is `409`
("...used to confirm a different payment notice.") via `payment_notices`' own partial
unique index on `(school_id, confirm_idempotency_key)` — a second, independent layer
behind the `ledgerEntry` check, same two-layer shape as `POST .../payments`'s own. A
genuine replay writes no second `audit_logs` row (fix round, 2026-12-19 — this was
previously missed).

### `POST /fees/payment-notices/:id/reject` (v0.10 step 3c, SPEC_V0.10.md §4/§5)

`PROPRIETOR`, `SCHOOL_ADMIN`, or `BURSAR` — same roles as confirm. Body: `{ reason }`
— required, non-blank after trimming. `404` if the notice doesn't exist in this school.

**Response**: `200` (not `201` — rejecting creates no new row, same convention as
`POST /me/homework/:id/complete`), the updated `PaymentNoticeStaffRecord`
(`status: "REJECTED"`, `reason` set, `decidedByUserId`/`decidedAt` set,
`ledgerEntryId` stays `null`). `409` if the notice isn't `PENDING` (already confirmed
or already rejected).

**No transaction, no advisory lock** — a single conditional
`UPDATE ... WHERE status = 'PENDING'` (`409` on zero rows affected). Postgres's own
row-level lock on that `UPDATE` is the **entire** guarantee that a notice is decided at
most once here: a concurrent confirm or a second reject on the same row blocks on it
until the first commits, then re-evaluates the `WHERE` clause against the now-current
row and matches nothing. A `BEFORE UPDATE` guard trigger (`payment_notices_no_redecision_trg`,
migration `20261217090759`) backstops any future write that forgets this `WHERE`
clause — not load-bearing for this method's own correctness.

### `GET /fees/payment-details?page=&pageSize=` (v0.10 step 3d, SPEC_V0.10.md §4/§5/§6)

`PROPRIETOR`, `SCHOOL_ADMIN`, or `BURSAR` — same tier as the ledger/schedule reads
elsewhere in this module. Every row for this school, **active and inactive** (staff
need to see a retired account to reactivate or review it) — ordered active-first, then
alphabetically by `label`; this is a small, hand-managed list, not a work queue, so
there's no "oldest first" reasoning to apply here. **Response `200`**:
`{ items: SchoolPaymentDetailRecord[], total, page, pageSize }`, each item
`{ id, label, bankName, accountName, accountNumber, instructions, isActive,
createdByUserId, updatedByUserId, createdAt, updatedAt }`.

### `POST /fees/payment-details` (v0.10 step 3d)

`PROPRIETOR`/`SCHOOL_ADMIN` only. Body: `{ label, bankName, accountName, accountNumber,
instructions?, isActive? }`. `label` ≤ 60 chars, `bankName` ≤ 100, `accountName` ≤ 150,
`instructions` ≤ 1000 — all non-blank after trimming where required (`instructions` is
optional; blank/whitespace-only is stored as `null`). `accountNumber` is **free text**,
not a strict 10-digit NUBAN (decided 2026-12-20, so a longer IBAN fits too for a future
international school): trimmed, 6-34 characters, letters/digits/spaces/hyphens only, AND
at least 6 of those characters must be letters/digits (fix round, 2026-12-20 — the charset
rule alone let a value like `"------"` or `"- - - - -"` through) — both rules mirrored
exactly by a DB `CHECK` (migration `20261220075756`, tightened by `20261220082124`).
`isActive` defaults
`true` — "publishing" is just an ordinary create with `isActive: true`, not a separate
draft/publish workflow; pass `isActive: false` to prepare an account hidden before its
first real use. `409` ("An active payment detail with this label already exists.") if
another **active** row in this school already holds the same `label` — a partial unique
index on `(school_id, label) WHERE is_active`, not just application logic; the same
label is fine across two different schools, or against an inactive row. Writes an
`audit_logs` row (`"schoolPaymentDetail"`/`"create"`).

### `PATCH /fees/payment-details/:id` (v0.10 step 3d)

`PROPRIETOR`/`SCHOOL_ADMIN` only. Body: every field optional (`label`, `bankName`,
`accountName`, `accountNumber`, `instructions`, `isActive`) — a genuine partial update,
**last-writer-wins, no optimistic locking** (decided 2026-12-20: concurrent edits are
serialized by the row lock below, not rejected for being "stale"). `400` on an entirely
empty body — at least one field must be provided. `instructions` is **nullable** here,
unlike `POST`: sending `null` (or a blank string, which transforms to `null`) explicitly
**clears** it; omitting the key leaves it unchanged. `404` if the detail doesn't exist in
this school (cross-tenant included). `409` on a label collision, same partial unique
index as `POST` — covers both renaming an active row into a taken label and reactivating
(`isActive: true`) an inactive row into one.

**A PATCH that changes nothing is a no-op**: if every field, merged with the row's
current values, matches exactly what's already stored, nothing is written at all — no
history row (see below), no `audit_logs` row (tagged `SKIP_AUDIT`, same convention as
every other idempotent-replay path in this module), just a `200` + `Idempotent-Replayed:
true` echoing the unchanged record.

**One transaction**: `SELECT ... FOR UPDATE` the target row (a plain row lock, same
mechanism `POST .../confirm`'s own notice-row lock uses — no new advisory lock needed),
read it fresh, compute the merged values and compare to current, and — only if something
actually changed — insert the `school_payment_detail_history` snapshot of the **old**
values, then apply the update, same transaction. A `409` on the update (the label unique
index) rolls back the **whole** transaction, so a **failed** PATCH never leaves a history
row behind either. **Response**: `200` (PATCH already defaults to `200`, no `@HttpCode`
needed) with the updated `SchoolPaymentDetailRecord`. Writes an `audit_logs` row
(`"schoolPaymentDetail"`/`"update"`) on a real change only.

### `GET /fees/payment-details/:id/history?page=&pageSize=` (v0.10 step 3d)

`PROPRIETOR`/`SCHOOL_ADMIN` only — one tier narrower than the list above (Bursar reads
the live list, not the audit trail). `404` if the detail doesn't exist in this school.
**Response `200`**: `{ items: SchoolPaymentDetailHistoryRecord[], total, page, pageSize
}`, newest change first (`supersededAt desc`, tiebreak `id desc` — fix round, 2026-12-20).
Each item
`{ id, paymentDetailId, label, bankName, accountName, accountNumber, instructions,
isActive, supersededByUserId, supersededAt }` — these are the values the detail **used
to say immediately BEFORE** the edit named by `supersededByUserId`/`supersededAt`; that
column pair names the **editor and moment of the change that made these values stale**,
not this row's own "author" in the usual sense (worth calling out since the naming
reads unusually at first: a row here is never self-describing who "wrote" it, only who
**replaced** it).

**Append-only, enforced by the DB, not just by never calling `.update()`/`.delete()`**:
two triggers (`school_payment_detail_history_no_mutation_trg`,
`school_payment_detail_history_no_truncate_trg`, migration `20261220075756`) reject
every `UPDATE`, `DELETE`, and `TRUNCATE` against this table outright, with no exception
for an already-decided-non-pending state check the way `payment_notices`' own guard
trigger has one — there is no code path, present or future, meant to ever mutate a row
here once written (decided 2026-12-20).

### `GET /me/payment-details?page=&pageSize=` (v0.10 step 3d)

`PARENT` only. **Active rows only** ("parents see all active ones" — SPEC_V0.10.md §4)
— no `childId` in the path, unlike every other `/me/children/...` fees route: this is
**school-wide**, not per-child, resolved from the caller's own JWT-scoped school.
**Response `200`**: `{ items: SchoolPaymentDetailParentRecord[], total, page, pageSize
}`, each item `{ id, label, bankName, accountName, accountNumber, instructions }` —
deliberately omits `isActive` (every row returned here already is active, so the flag
is redundant) and `createdByUserId`/`updatedByUserId` (staff-only, same "parent view
hides staff-only fields" precedent as `PaymentNoticeRecord`).

### `GET /fees/plans?page=&pageSize=` (v0.10 step 4, SPEC_V0.10.md §4/§5/§6)

`PROPRIETOR`, `SCHOOL_ADMIN`, or `BURSAR` — same tier as the schedule/payment-detail
reads elsewhere in this module. Every plan for this school, **active and inactive**,
ordered inactive-last then alphabetically (`isActive desc, name asc`, tiebreak `id asc`).
**Response `200`**: `{ items: PaymentPlanRecord[], total, page, pageSize }`, each item
`{ id, name, isDefault, isActive, parts: PaymentPlanPartRecord[], createdAt, updatedAt }`,
`parts` ordered by `position` ascending, each `{ position, shareBasisPoints,
dueOffsetDays }` — no `id` (fix round, 2026-12-21: parts have no stable, cross-referenced
identity of their own, since a plan's parts are wholesale-replaced on edit, never patched
individually; `position` is the only thing that orders them).

### `POST /fees/plans` (v0.10 step 4)

`PROPRIETOR`/`SCHOOL_ADMIN` only. Body: `{ name, isDefault?, isActive?, parts: [{
shareBasisPoints, dueOffsetDays }, ...] }`. `name` trimmed, 1-60 chars. `parts`: 1-12
entries, each `shareBasisPoints` an integer 1-10000, `dueOffsetDays` an integer ≥ 0; the
shares across all parts **must sum to exactly 10000** (100%) — checked by the DTO, by a
Zod schema in `packages/shared`, and re-checked by the service inside its own
transaction (three independent checks, deliberately not a DB trigger — see
`docs/DECISIONS.md`). `isActive` defaults `true`. `isDefault` defaults `false`; setting it
`true` atomically unsets any other active plan's default flag in this school under an
advisory lock (`planDefaultLockKey`, `lock-keys.ts`) — see the concurrency note under
`PATCH /fees/plans/:id` below, which applies identically here. `400` ("A plan cannot be
both the default and inactive.") if `isDefault: true` is paired with an explicit
`isActive: false` in the same request (fix round, 2026-12-21). `409` ("An active plan
with this name already exists.") on an active-name collision in this school — a partial
unique index on `(school_id, name) WHERE is_active`, same shape as payment details' label
uniqueness; the same name is fine across two schools or against an inactive plan. Writes
an `audit_logs` row (`"paymentPlan"`/`"create"`).

### `PATCH /fees/plans/:id` (v0.10 step 4)

`PROPRIETOR`/`SCHOOL_ADMIN` only. Body: every field optional (`name`, `isDefault`,
`isActive`, `parts`) — `400` on an entirely empty body. `parts`, if present, replaces the
plan's parts wholesale (same 1-12/sum-to-10000 validation as `POST`) and **requires the
plan to have zero selections referencing it** — `409` ("This plan's parts cannot be
edited once any selection references it.") once even a single `REQUESTED`
`StudentPlanSelection` points at this plan; a plan's parts are meant to be immutable the
moment anyone has committed to them. `404` if the plan doesn't exist in this school
(cross-tenant included). `409` ("An active plan with this name already exists.") on
renaming into, or reactivating (`isActive: true`) into, a name collision with another
active plan — the same partial unique index `POST` uses, translated the same way (fix
round, 2026-12-21: this used to surface as a raw `500`).

**The plan's FINAL `isDefault`/`isActive` (each merged with the row's current value when
omitted from this PATCH) can never land on `isDefault: true` with `isActive: false`** —
`409` ("A plan cannot be both the default and inactive.") covers BOTH directions with one
check: deactivating the current default (`isActive: false`, `isDefault` left unchanged
`true`) AND making an already-inactive plan the default (`isDefault: true`, `isActive`
left unchanged `false`) (decided 2026-12-21, see `docs/DECISIONS.md`). Sending
`{ isActive: false, isDefault: false }` together is explicitly fine — both land `false`,
no conflict; this is how a school retires its default plan without a dangling one. This
check runs **before** any `parts` replacement (fix round 2, 2026-12-21, item 1) — a PATCH
that bundles an invalid final state with a `parts` change is rejected `409` without ever
touching `parts`.

**Lock order**: the plan row's own real row lock (`SELECT ... FOR UPDATE`) is taken
**unconditionally** on every PATCH, regardless of which fields are present (fix round 1,
2026-12-21 — previously only taken when `parts` was present, which left the
isDefault/isActive merge check above reading an unlocked row). Order with the
`planDefaultLockKey` advisory lock (taken only when `isDefault: true`), fix round 2
(2026-12-21, item 2) — **reversed** from fix round 1: the advisory lock is now acquired
**first**, the row lock **second**, whenever a PATCH sets `isDefault: true`. The old order
(row first) could deadlock two concurrent default-flip PATCHes on two different plans P
and Q where P is the current default: PATCH Q locks row Q, acquires the advisory lock,
then needs to lock row P to unset its `isDefault` — while PATCH P has already locked row P
(taken first, under the old order) and is itself blocked waiting on that same advisory
lock. Taking the advisory lock first closes this: neither PATCH can touch any row lock
until it holds the single, per-school advisory lock, so the two sequences fully serialize
and can never form a cycle — fixed order now, never reversed again, and never combined
with this module's other three advisory lock keys. The row lock is what makes `parts`
immutability race-proof against a concurrent `POST /me/children/:id/fees/plan-requests`
(which takes a `FOR SHARE` lock on the same row while inserting its selection) and what
makes two concurrent PATCHes of the SAME plan serialize correctly; the advisory lock is
what makes two concurrent "make me default" PATCHes on different plans resolve to a clean
`200`/`200` with exactly one plan ending up `is_default: true`, instead of racing into a
raw `500` from the partial unique index or a deadlock. All of these are deterministic,
mutation-checked e2e tests (see `payment-plans.e2e-spec.ts`) — the default-flip and
lock-order tests specifically depend on genuine interleaving (a real barrier or timed hold
before the relevant lock is even attempted); with the locks in place and correctly ordered
they always pass, since the locks make the PATCHes' paths through this code fully
deterministic. **Response**: `200` with the updated `PaymentPlanRecord`. Writes an
`audit_logs` row (`"paymentPlan"`/`"update"`).

### `GET /fees/plan-requests?status=&termId=&studentId=&page=&pageSize=` (v0.10 step 4)

`PROPRIETOR`/`SCHOOL_ADMIN` only — one tier narrower than the plan list above (Bursar
does not see plan requests yet; deferred, see `docs/BACKLOG.md`). Optional filters:
`status` (`REQUESTED`/`APPROVED`/`REJECTED`), `termId`, `studentId`. **Response `200`**:
`{ items: StudentPlanSelectionRecord[], total, page, pageSize }`, newest first
(`createdAt desc`, tiebreak `id desc`). Each item `{ id, studentId, termId, planId,
status, requestedByUserId, decidedByUserId, decidedAt, note, createdAt, updatedAt,
student: { firstName, lastName, admissionNumber, classArmLabel }, term: { name },
plan: { name } }` — `student`/`term`/`plan` added v0.10 step 6a, closing the
`docs/BACKLOG.md` gap (this queue was previously pure FK soup). One joined query via
Prisma's own nested `include` (`planRequestInclude`, `fees.service.ts`), not a raw SQL
join and not N+1 — same pattern `GET /fees/payment-notices` already uses for its own
student identification. `classArmLabel` is `null` when the student has no current-session
enrollment. The parent-facing `StudentPlanSelectionParentRecord`
(`POST`/`GET /me/children/:id/fees/plan-requests`) stays trimmed — it never carries these
three fields.

### `PATCH /fees/plan-requests/:id` (v0.10 step 4)

`PROPRIETOR`/`SCHOOL_ADMIN` only. Body: `{ status: "APPROVED" | "REJECTED", note? }`
(`note` trimmed, ≤500 chars, blank stored as `null`). `REQUESTED` → `APPROVED`/`REJECTED`
exactly once — `409` ("This plan request has already been decided.") on a second decide.
**No lock**: resolved entirely by a single atomic `UPDATE ... WHERE status = 'REQUESTED'`
(`updateMany`, checked via its row count), the same shape `PaymentNotice`'s original
reject path uses — two concurrent decides on the same request race for real at the
database's own row-update atomicity, with exactly one winning `200` and the other a clean
`409` (deterministic, mutation-checked e2e test: a true two-sided barrier releases both
calls into their UPDATE statements simultaneously). **Approving a request is allowed even
if its plan was deactivated in the meantime** — deactivation only blocks *new* requests
from choosing a plan (`POST /me/children/:id/fees/plan-requests` below), never a decision
on one already pending (decided 2026-12-21). `404` if the request doesn't exist in this
school. **Response**: `200` with the updated `StudentPlanSelectionRecord`. Writes an
`audit_logs` row (`"studentPlanSelection"`/`"decide"`).

### `POST /me/children/:childId/fees/plan-requests` (v0.10 step 4)

`PARENT` only, for one of the caller's own children (`404` otherwise, same as every
other `/me/children/:childId/...` route). Body: `{ termId, planId, note? }`. `404` if
`termId`/`planId` don't exist in this school (including a foreign school's plan — never
leaked as a `409`/`403`). `400` if the plan is inactive, or if the term has no charges
yet for this student (no `CHARGE` ledger entry — a plan only makes sense once there's
something to split). **Content-idempotent create**: the same student+term+plan, while a
`REQUESTED` row for that student+term is still open, replays the existing row —
`201` + `Idempotent-Replayed: true` header, same `id` — rather than erroring (insert-first,
catch the partial unique index's `P2002`, re-read, compare `planId`; fix round, 2026-12-21:
if the conflicting `REQUESTED` row was itself decided in the window between the failed
insert and the re-read — so the re-read finds nothing — the insert is retried exactly
once rather than surfacing a raw `500`; a second conflict on the retry is a clean `409`).
A **different** plan while one is open is a genuine `409`. A `REJECTED` request never
blocks a new `REQUESTED` one for the same student+term — only one `REQUESTED` row may
exist at a time per `(school, student, term)` (partial unique index), but any number of
historical `REJECTED`/`APPROVED` rows may coexist. **Response `201`**: the created (or
replayed) `StudentPlanSelectionParentRecord` — fix round, 2026-12-21: trimmed, omitting
`requestedByUserId`/`decidedByUserId` (staff-only identity fields the parent has no
business seeing; was the full `StudentPlanSelectionRecord` before this round). This
route, like `createChildPaymentNotice`, carries no `@Audit()` decorator — no `audit_logs`
row is written for it at all, on either the first create or a replay.

### `GET /me/children/:childId/fees/plan-requests?page=&pageSize=` (v0.10 step 4)

`PARENT` only, for one of the caller's own children (`404` otherwise). **Response `200`**:
`{ items: StudentPlanSelectionParentRecord[], total, page, pageSize }` (same trimmed
shape as the `POST` above), this child's full request history across every status,
newest first (`createdAt desc`, tiebreak `id desc`).

### `GET /me/payment-plans?page=&pageSize=` (v0.10 step 4)

`PARENT` only. **Active plans only**, school-wide (no `childId` — every plan in this
school is visible to every parent in it, same shape as `GET /me/payment-details`).
**Response `200`**: `{ items: PaymentPlanParentRecord[], total, page, pageSize }`, each
item `{ id, name, parts: PaymentPlanPartRecord[] }` — deliberately omits `isDefault` and
the timestamps (staff-only fields, same "parent view is trimmed" precedent as
`SchoolPaymentDetailParentRecord`).

### `GET /fees/reports/debtors?termId=&classArmId=&page=&pageSize=` (v0.10 step 5, SPEC_V0.10.md §5/§6/§7)

`PROPRIETOR`, `SCHOOL_ADMIN`, or `BURSAR` (same tier as `GET /fees/students`). Both query
params optional. `termId` defaults to the school's current term (`Term.isCurrent`); `404`
("No current term is set for this school. Provide termId explicitly.") if there isn't one
and none was given. `termId`/`classArmId` from another school both `404`
("Term not found." / "Class arm not found.").

Every student's balance is computed by running the SAME FIFO math `GET
/fees/students/:id/ledger` uses (`ledger-math.ts`'s `computeFifoTermBreakdown`) across the
student's **entire** ledger history — never a query filtered to just the requested term —
then reading off the one requested term's figures. A dedicated e2e cross-check test
(`fees-reports.e2e-spec.ts`) exercises every ledger entry type at once (charge, adjustment,
payment, reversal, refund) and proves a debtors-report row, that student's own ledger page,
and the overview delta all agree — this is verified by that test, not guaranteed by
construction alone.

`classArmId`, when given, filters to students with a **current-session** enrollment in that
class arm (same precedent as `GET /students?...&classArmId=`) — a student enrolled there in
a past session but not the current one is excluded.

**Response `200`**: `{ items: DebtorRecord[], total, page, pageSize }`. Only students with
`outstandingKobo > 0` for the requested term appear — `total` is the debtor count, not the
school's total student count. Sorted `outstandingKobo desc`, then `lastName`, `firstName`,
`id` (deterministic tiebreak). Pagination happens **after** sorting/filtering, not in SQL —
the FIFO computation itself can't be expressed as a `LIMIT`/`OFFSET` query.

`DebtorRecord`: `{ id, firstName, lastName, admissionNumber, classArmLabel, status,
outstandingKobo }`. `status` is a student's full lifecycle status (`ACTIVE`, `SUSPENDED`,
`GRADUATED`, `TRANSFERRED`, `WITHDRAWN`) — unlike `GET /fees/students`, this report does
**not** filter by status or `deletedAt`: a withdrawn or soft-deleted student can still owe
money (same precedent as `GET /fees/students/:id/ledger`'s own student lookup).

### `GET /fees/overview?termId=` (v0.10 step 5)

`PROPRIETOR`, `SCHOOL_ADMIN`, or `BURSAR`. `termId` optional, same current-term default and
`404` rules as the debtors report above. **Response `200`**: `{ termId, chargedKobo,
collectedKobo, outstandingKobo, percentageCollected }`.

`chargedKobo` is the **net-of-adjustments effective charge** for the term, summed across
every student (not the raw gross charge) — specifically so `chargedKobo ===
collectedKobo + outstandingKobo` holds exactly, always. `outstandingKobo` is the sum of
every student's FIFO outstanding for the term (each already `>= 0` by construction, credits
excluded); this always equals the sum of every row the debtors report would return for the
same `termId` with no `classArmId` filter and no pagination. `percentageCollected` is `null`
(never `0` or `NaN`) when `chargedKobo` is `0` — "nothing was ever charged this term" is a
different fact from "charged but fully paid," and the two must never collide on the same
value.

### `GET /fees/reports/collections?termId=` or `?from=&to=` (v0.10 step 5)

`PROPRIETOR`, `SCHOOL_ADMIN`, or `BURSAR`. Exactly one of `termId` OR a `from`+`to` pair —
`400` ("Provide both from and to, or neither.") if exactly one of `from`/`to` is given;
`400` ("Provide exactly one of termId or a from/to date range.") if both modes or neither
is given. No current-term default here (unlike debtors/overview above) — a missing filter
is always a `400`, never silently defaulted. `termId` from another school is `404`.

`from`/`to` are date-only (`YYYY-MM-DD`, same format as `entryDate` elsewhere in this
module), inclusive bounds, `from` must not be after `to`, and the range cannot exceed 366
days (`400` otherwise). In term mode, the effective range is the term's own
`startsOn`/`endsOn`.

The business date filtered on is `ledger_entries.entry_date` — already school-local
(Africa/Lagos, `@db.Date`, no time component) by construction, never `created_at` (UTC).
Full rule set documented in `docs/DECISIONS.md` (2026-12-21).

**Response `200`**: `{ from, to, termId, collectedKobo, refundKobo, netKobo }`. `termId` is
`null` when the date-range mode was used. `collectedKobo` is payments minus reversals-of-
payments, each counted on the **reversal's own** `entry_date` (a reversal posted today
reduces today's figure, not the original payment's day). `refundKobo` is a separate,
subtracted-out line (net of reversals-of-refunds the same way) — never merged into
`collectedKobo`. `netKobo = collectedKobo - refundKobo`.

---

## Misc

### `GET /health`

Public. No authentication required.

**Response `200`**
```json
{
  "status": "ok",
  "db": true,
  "redis": true
}
```

`status` is `"ok"` only when both `db` and `redis` are `true`; otherwise
`"error"`. `db`/`redis` reflect a live connectivity check performed on every
request (no caching).
