-- v0.10 step 3a (SPEC_V0.10.md §2/§4) — adds method/reference/receipt_number/
-- refund_number/idempotency_key to ledger_entries (all four columns Step 2
-- deliberately left out, plus idempotency_key for the double-click guard —
-- see fees.service.ts), the receipt_counters table, and (hand-appended
-- below, reviewed before ever applying) an extended type-shape CHECK plus
-- three new partial unique indexes. CLAUDE.md §5's documented recurring
-- false positive hit again here: `prisma migrate dev --create-only`
-- proposed `DROP INDEX "students_first_name_trgm_idx"` and
-- `DROP INDEX "students_last_name_trgm_idx"` — the hand-added trigram
-- indexes from an earlier migration, which Prisma's schema diff never
-- tracks because they're not expressible in schema.prisma's DSL. Both
-- DROP INDEX statements were removed from this file before it was ever
-- applied; see docs/DECISIONS.md for the running list this joins.

-- CreateEnum
CREATE TYPE "PaymentMethod" AS ENUM ('CASH', 'BANK_TRANSFER', 'POS', 'OTHER');

-- AlterTable
ALTER TABLE "ledger_entries" ADD COLUMN     "idempotency_key" TEXT,
ADD COLUMN     "method" "PaymentMethod",
ADD COLUMN     "receipt_number" INTEGER,
ADD COLUMN     "reference" TEXT,
ADD COLUMN     "refund_number" INTEGER;

-- CreateTable
CREATE TABLE "receipt_counters" (
    "school_id" UUID NOT NULL,
    "last_number" INTEGER NOT NULL DEFAULT 0,
    "last_refund_number" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "receipt_counters_pkey" PRIMARY KEY ("school_id")
);

-- AddForeignKey
ALTER TABLE "receipt_counters" ADD CONSTRAINT "receipt_counters_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-added (1 of 2) — extends ledger_entries_type_shape_chk (Step 2) with
-- PAYMENT/REFUND's own shape. Review item 1: reference is required on a
-- PAYMENT only when method is BANK_TRANSFER or POS (a cash/"other" desk
-- payment often has no bank reference); always required on a REFUND, per
-- SPEC_V0.10.md §5's refund rule. Review item 3: receipt_number and
-- refund_number must additionally be > 0 (not just NOT NULL — a 0 or
-- negative "number" is nonsensical and amount_kobo's own existing clause
-- in this same CHECK is already > 0, not >= 0, for the identical reason);
-- reference, when present, must be non-blank after trimming, same
-- length(btrim(...)) > 0 style as reason's existing clause.
ALTER TABLE "ledger_entries" DROP CONSTRAINT "ledger_entries_type_shape_chk";

ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_type_shape_chk" CHECK (
  "amount_kobo" > 0
  AND ("type" != 'CHARGE' OR ("term_id" IS NOT NULL AND "schedule_item_id" IS NOT NULL))
  AND ("type" != 'ADJUSTMENT' OR ("term_id" IS NOT NULL AND "reason" IS NOT NULL AND length(btrim("reason")) > 0))
  AND ("type" != 'REVERSAL' OR ("reverses_entry_id" IS NOT NULL AND "reason" IS NOT NULL AND length(btrim("reason")) > 0))
  AND ("type" = 'REVERSAL' OR "reverses_entry_id" IS NULL)
  AND ("type" = 'CHARGE' OR "schedule_item_id" IS NULL)
  -- v0.10 step 3a additions:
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
  AND ("type" IN ('PAYMENT', 'REFUND') OR "idempotency_key" IS NULL)
);

-- Hand-added (2 of 2) — per-school uniqueness for receipt numbers, refund
-- numbers, and idempotency keys. All three are partial (WHERE ... IS NOT
-- NULL) for the same reason as Step 2's charge-idempotency index: the
-- uniqueness rule only makes sense for the rows that actually carry a
-- value, and nothing else must ever be constrained by it.
CREATE UNIQUE INDEX "ledger_entries_receipt_number_key"
  ON "ledger_entries" ("school_id", "receipt_number")
  WHERE "receipt_number" IS NOT NULL;

CREATE UNIQUE INDEX "ledger_entries_refund_number_key"
  ON "ledger_entries" ("school_id", "refund_number")
  WHERE "refund_number" IS NOT NULL;

CREATE UNIQUE INDEX "ledger_entries_idempotency_key_key"
  ON "ledger_entries" ("school_id", "idempotency_key")
  WHERE "idempotency_key" IS NOT NULL;
