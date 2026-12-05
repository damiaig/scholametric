-- v0.10 step 1 (SPEC_V0.10.md §2) — BURSAR added to UserRole, its own
-- migration (not combined with the fee_schedules migration): Postgres
-- forbids using a newly-added enum value inside the same transaction that
-- added it, so this stays a pure, single-statement enum change.
--
-- NOTE: `prisma migrate dev` also proposed DROP INDEX for
-- students_first_name_trgm_idx / students_last_name_trgm_idx here — same
-- known false positive every prior migration in this repo has hit (hand-
-- added gin_trgm_ops indexes, untracked by schema.prisma's DSL). Removed
-- from this file; do not reintroduce.

-- AlterEnum
ALTER TYPE "UserRole" ADD VALUE 'BURSAR';
