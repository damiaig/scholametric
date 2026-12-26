-- v0.10 step 6a (part a) — widens ledger_entries_type_shape_chk's
-- idempotency_key clause to admit ADJUSTMENT alongside PAYMENT/REFUND, so
-- createAdjustment can carry the same double-click guard. No schema.prisma
-- DSL diff drives this (idempotencyKey already exists generically on the
-- model) — `prisma migrate dev --create-only` proposed only the SAME known
-- false positive CLAUDE.md §5 documents (DROP INDEX on the hand-added
-- students_first_name_trgm_idx/students_last_name_trgm_idx trigram
-- indexes, untracked by Prisma's diff). Both DROP INDEX statements were
-- removed before this file was ever applied; see docs/DECISIONS.md.

ALTER TABLE "ledger_entries" DROP CONSTRAINT "ledger_entries_type_shape_chk";

ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_type_shape_chk" CHECK (
  "amount_kobo" > 0
  AND ("type" != 'CHARGE' OR ("term_id" IS NOT NULL AND "schedule_item_id" IS NOT NULL))
  AND ("type" != 'ADJUSTMENT' OR ("term_id" IS NOT NULL AND "reason" IS NOT NULL AND length(btrim("reason")) > 0))
  AND ("type" != 'REVERSAL' OR ("reverses_entry_id" IS NOT NULL AND "reason" IS NOT NULL AND length(btrim("reason")) > 0))
  AND ("type" = 'REVERSAL' OR "reverses_entry_id" IS NULL)
  AND ("type" = 'CHARGE' OR "schedule_item_id" IS NULL)
  AND ("type" != 'PAYMENT' OR ("method" IS NOT NULL AND "receipt_number" IS NOT NULL))
  AND ("type" != 'PAYMENT' OR "method" NOT IN ('BANK_TRANSFER', 'POS') OR "reference" IS NOT NULL)
  AND ("type" != 'REFUND' OR ("method" IS NOT NULL AND "reference" IS NOT NULL AND "refund_number" IS NOT NULL
       AND "reason" IS NOT NULL AND length(btrim("reason")) > 0))
  AND ("type" IN ('PAYMENT', 'REFUND') OR "method" IS NULL)
  AND ("type" = 'PAYMENT' OR "receipt_number" IS NULL)
  AND ("receipt_number" IS NULL OR "receipt_number" > 0)
  AND ("type" = 'REFUND' OR "refund_number" IS NULL)
  AND ("refund_number" IS NULL OR "refund_number" > 0)
  AND ("type" IN ('PAYMENT', 'REFUND') OR "reference" IS NULL)
  AND ("reference" IS NULL OR length(btrim("reference")) > 0)
  -- v0.10 step 6a: widened from ('PAYMENT', 'REFUND') to admit ADJUSTMENT.
  AND ("type" IN ('PAYMENT', 'REFUND', 'ADJUSTMENT') OR "idempotency_key" IS NULL)
);
