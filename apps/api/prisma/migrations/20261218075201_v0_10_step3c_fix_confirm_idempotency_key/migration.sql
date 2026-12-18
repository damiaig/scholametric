-- v0.10 step 3c fix round (review item 3) — payment_notices.idempotency_key
-- was never the parent's own key (notice creation has no idempotency key
-- at all — it's now deduped by CONTENT instead, see FeesService.
-- createPaymentNotice/docs/DECISIONS.md); it has only ever been CONFIRM's
-- own key (ConfirmPaymentNoticeDto.idempotencyKey). Renamed for honesty,
-- plus the status-shape CHECK now ties this column to status too, same
-- shape as every other decided-only column on this table.
--
-- Hand-edited after `prisma migrate dev --create-only` generated this
-- file (CLAUDE.md §5): the raw diff proposed DROP COLUMN + ADD COLUMN
-- (data loss — Prisma's diff has no way to know this is a rename, not a
-- drop-and-add) where a RENAME COLUMN is both safe on a non-empty table
-- and all that's actually needed. It also proposed dropping
-- students_first_name_trgm_idx/students_last_name_trgm_idx — the same
-- recurring false positive every prior migration touching an unrelated
-- table has hit (CLAUDE.md §5, docs/DECISIONS.md); removed, neither index
-- is touched by this migration.

-- RenameColumn (hand-edited from the generated DROP+ADD — see above)
ALTER TABLE "payment_notices" RENAME COLUMN "idempotency_key" TO "confirm_idempotency_key";

-- RenameIndex (same reasoning — the partial unique index follows the
-- column it indexes)
ALTER INDEX "payment_notices_idempotency_idx" RENAME TO "payment_notices_confirm_idempotency_idx";

-- Replace the status-shape CHECK (added in migration 20261217090759) with
-- one that also ties confirm_idempotency_key to status: NULL for PENDING
-- and REJECTED (neither ever sets it — reject's own DTO has no key field
-- at all), NOT NULL for CONFIRMED (every confirm's DTO requires one).
ALTER TABLE "payment_notices" DROP CONSTRAINT "payment_notices_shape_chk";

ALTER TABLE "payment_notices" ADD CONSTRAINT "payment_notices_shape_chk" CHECK (
  "amount_kobo" > 0
  AND length(btrim("bank_reference")) > 0
  AND (
    ("status" = 'PENDING' AND "decided_by_user_id" IS NULL AND "decided_at" IS NULL AND "ledger_entry_id" IS NULL AND "reason" IS NULL AND "confirm_idempotency_key" IS NULL)
    OR ("status" = 'CONFIRMED' AND "decided_by_user_id" IS NOT NULL AND "decided_at" IS NOT NULL AND "ledger_entry_id" IS NOT NULL AND "reason" IS NULL AND "confirm_idempotency_key" IS NOT NULL)
    OR ("status" = 'REJECTED' AND "decided_by_user_id" IS NOT NULL AND "decided_at" IS NOT NULL AND "ledger_entry_id" IS NULL AND "reason" IS NOT NULL AND length(btrim("reason")) > 0 AND "confirm_idempotency_key" IS NULL)
  )
);
