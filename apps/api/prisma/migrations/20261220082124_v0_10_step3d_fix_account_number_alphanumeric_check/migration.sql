-- v0.10 step 3d fix round (2026-12-20) — school_payment_details_shape_chk's
-- account_number clause (migration 20261220075756) only checked charset
-- and length: "------" and "- - - - -" are both 6-34 characters of
-- letters/digits/spaces/hyphens, so they passed the CHECK despite having
-- NO actual content. This migration drops and re-adds that SAME
-- constraint (never editing the original 3d migration, per CLAUDE.md §5)
-- with one clause added: stripping every non-alphanumeric character must
-- leave at least 6 characters. Deliberately a strip-and-count
-- (regexp_replace + length), not a regex lookahead — the SAME operation
-- the DTOs/Zod schema (packages/shared/src/fees.ts) use in JS, so this
-- rule can't silently diverge between the two engines the way the
-- payment-notices duplicate-transfer guard's `\s` normalization could
-- (docs/BACKLOG.md's existing note on that).
--
-- No schema.prisma change produced a diff here (this constraint is raw
-- SQL, not in the DSL) — the generated scaffold proposed only the usual
-- recurring students_first_name_trgm_idx/students_last_name_trgm_idx
-- false-positive DROP INDEX, removed from this file.

ALTER TABLE "school_payment_details" DROP CONSTRAINT "school_payment_details_shape_chk";

ALTER TABLE "school_payment_details" ADD CONSTRAINT "school_payment_details_shape_chk" CHECK (
  length(btrim("label")) > 0 AND length("label") <= 60
  AND length(btrim("bank_name")) > 0 AND length("bank_name") <= 100
  AND length(btrim("account_name")) > 0 AND length("account_name") <= 150
  AND "account_number" ~ '^[A-Za-z0-9 -]{6,34}$'
  AND length(regexp_replace("account_number", '[^A-Za-z0-9]', '', 'g')) >= 6
  AND ("instructions" IS NULL OR length("instructions") <= 1000)
);
