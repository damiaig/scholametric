-- v0.10 step 3c (SPEC_V0.10.md §4) — the payment_notices table, plus THREE
-- raw-SQL additions not expressible in schema.prisma's DSL (same
-- precedent as ledger_entries' own additions, 20261207090000):
--   1. a CHECK constraint enforcing amount_kobo > 0, non-blank
--      bank_reference always, and a full status-shape rule: PENDING
--      requires decided_by_user_id/decided_at/ledger_entry_id/reason all
--      NULL; CONFIRMED requires the first three NOT NULL and reason NULL;
--      REJECTED requires decided_by_user_id/decided_at NOT NULL,
--      ledger_entry_id NULL, and a non-blank reason.
--   2. a PARTIAL unique index (school_id, idempotency_key) WHERE
--      idempotency_key IS NOT NULL — dedupes a double-submitted notice
--      creation, same shape as ledger_entries' own idempotency index, but
--      a completely separate column/index (this one dedupes the NOTICE,
--      not the PAYMENT it may become).
--   3. a guard trigger (BEFORE UPDATE) rejecting any update to a row
--      whose OLD.status is already non-PENDING — a backstop behind the
--      application-level atomic conditional UPDATE every write path
--      (confirmPaymentNotice, rejectPaymentNotice) already uses, same
--      "belt and suspenders" reasoning as ledger_entries' append-only
--      triggers. Unlike ledger_entries, this table DOES get updated
--      (exactly once) — the trigger allows that one transition and blocks
--      every attempt after it, rather than blocking all updates outright.
--
-- The generated diff also proposed dropping students_first_name_trgm_idx
-- and students_last_name_trgm_idx — the same recurring false positive
-- CLAUDE.md §5 and docs/DECISIONS.md already document for every prior
-- migration touching an unrelated table (Prisma's diff doesn't track
-- hand-added indexes it didn't create). Removed from this file; neither
-- index is touched by this migration.

-- CreateEnum
CREATE TYPE "PaymentNoticeStatus" AS ENUM ('PENDING', 'CONFIRMED', 'REJECTED');

-- CreateTable
CREATE TABLE "payment_notices" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "sent_by_user_id" UUID NOT NULL,
    "amount_kobo" INTEGER NOT NULL,
    "transfer_date" DATE NOT NULL,
    "bank_reference" TEXT NOT NULL,
    "status" "PaymentNoticeStatus" NOT NULL DEFAULT 'PENDING',
    "decided_by_user_id" UUID,
    "decided_at" TIMESTAMP(3),
    "reason" TEXT,
    "ledger_entry_id" UUID,
    "idempotency_key" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "payment_notices_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "payment_notices_ledger_entry_id_key" ON "payment_notices"("ledger_entry_id");

-- CreateIndex
CREATE INDEX "payment_notices_school_id_student_id_idx" ON "payment_notices"("school_id", "student_id");

-- CreateIndex
CREATE INDEX "payment_notices_school_id_status_idx" ON "payment_notices"("school_id", "status");

-- AddForeignKey
ALTER TABLE "payment_notices" ADD CONSTRAINT "payment_notices_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_notices" ADD CONSTRAINT "payment_notices_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_notices" ADD CONSTRAINT "payment_notices_sent_by_user_id_fkey" FOREIGN KEY ("sent_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_notices" ADD CONSTRAINT "payment_notices_decided_by_user_id_fkey" FOREIGN KEY ("decided_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_notices" ADD CONSTRAINT "payment_notices_ledger_entry_id_fkey" FOREIGN KEY ("ledger_entry_id") REFERENCES "ledger_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-added (1 of 3) — amount/reference always; full status-shape rule.
-- "length(btrim(...)) > 0" mirrors ledger_entries' own non-blank checks.
ALTER TABLE "payment_notices" ADD CONSTRAINT "payment_notices_shape_chk" CHECK (
  "amount_kobo" > 0
  AND length(btrim("bank_reference")) > 0
  AND (
    ("status" = 'PENDING' AND "decided_by_user_id" IS NULL AND "decided_at" IS NULL AND "ledger_entry_id" IS NULL AND "reason" IS NULL)
    OR ("status" = 'CONFIRMED' AND "decided_by_user_id" IS NOT NULL AND "decided_at" IS NOT NULL AND "ledger_entry_id" IS NOT NULL AND "reason" IS NULL)
    OR ("status" = 'REJECTED' AND "decided_by_user_id" IS NOT NULL AND "decided_at" IS NOT NULL AND "ledger_entry_id" IS NULL AND "reason" IS NOT NULL AND length(btrim("reason")) > 0)
  )
);

-- Hand-added (2 of 3) — dedupes a double-submitted notice CREATION only
-- (the parent's own idempotency key). Completely separate from
-- ledger_entries' own (school_id, idempotency_key) partial index, which
-- dedupes the PAYMENT a confirm turns a notice into.
CREATE UNIQUE INDEX "payment_notices_idempotency_idx"
  ON "payment_notices" ("school_id", "idempotency_key")
  WHERE "idempotency_key" IS NOT NULL;

-- Hand-added (3 of 3) — backstop behind the application-level atomic
-- conditional UPDATE (... WHERE status = 'PENDING') every write path
-- already uses: once a row has left PENDING, no further UPDATE is
-- permitted at all, even one that would otherwise satisfy the CHECK
-- above (e.g. re-confirming an already-rejected notice). Closes the gap
-- if a future code path ever updates this table without that WHERE
-- clause.
CREATE FUNCTION payment_notices_no_redecision() RETURNS trigger AS $$
BEGIN
  IF OLD.status != 'PENDING' THEN
    RAISE EXCEPTION 'payment_notices.%: already decided (status=%), cannot be updated again', OLD.id, OLD.status;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER payment_notices_no_redecision_trg
  BEFORE UPDATE ON "payment_notices"
  FOR EACH ROW EXECUTE FUNCTION payment_notices_no_redecision();
