-- v0.10 step 3d (SPEC_V0.10.md §4) — school_payment_details +
-- school_payment_detail_history, plus FOUR raw-SQL additions not
-- expressible in schema.prisma's DSL (same precedent as ledger_entries'
-- and payment_notices' own additions):
--   1. a CHECK on school_payment_details enforcing non-blank + length
--      caps on label/bank_name/account_name, the account_number
--      charset/length regex, and an instructions length cap.
--   2. a PARTIAL unique index (school_id, label) WHERE is_active = true
--      — a create or a reactivating/renaming PATCH colliding with
--      another ACTIVE row's label is a 409 (FeesService), backed by
--      this index, not just app logic.
--   3/4. two triggers on school_payment_detail_history (same shape as
--      ledger_entries' own append-only guard, 20261207090000) blocking
--      UPDATE, DELETE, and TRUNCATE outright — decided 2026-12-20, see
--      docs/DECISIONS.md.
--
-- The generated diff also proposed dropping students_first_name_trgm_idx
-- and students_last_name_trgm_idx — the same recurring false positive
-- documented for every prior migration touching an unrelated table.
-- Removed from this file; neither index is touched by this migration.

-- CreateTable
CREATE TABLE "school_payment_details" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "label" TEXT NOT NULL,
    "bank_name" TEXT NOT NULL,
    "account_name" TEXT NOT NULL,
    "account_number" TEXT NOT NULL,
    "instructions" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by_user_id" UUID NOT NULL,
    "updated_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "school_payment_details_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "school_payment_detail_history" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "payment_detail_id" UUID NOT NULL,
    "label" TEXT NOT NULL,
    "bank_name" TEXT NOT NULL,
    "account_name" TEXT NOT NULL,
    "account_number" TEXT NOT NULL,
    "instructions" TEXT,
    "is_active" BOOLEAN NOT NULL,
    "superseded_by_user_id" UUID NOT NULL,
    "superseded_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "school_payment_detail_history_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "school_payment_details_school_id_idx" ON "school_payment_details"("school_id");

-- CreateIndex
CREATE INDEX "school_payment_detail_history_school_id_payment_detail_id_idx" ON "school_payment_detail_history"("school_id", "payment_detail_id");

-- AddForeignKey
ALTER TABLE "school_payment_details" ADD CONSTRAINT "school_payment_details_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "school_payment_details" ADD CONSTRAINT "school_payment_details_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "school_payment_details" ADD CONSTRAINT "school_payment_details_updated_by_user_id_fkey" FOREIGN KEY ("updated_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "school_payment_detail_history" ADD CONSTRAINT "school_payment_detail_history_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "school_payment_detail_history" ADD CONSTRAINT "school_payment_detail_history_payment_detail_id_fkey" FOREIGN KEY ("payment_detail_id") REFERENCES "school_payment_details"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "school_payment_detail_history" ADD CONSTRAINT "school_payment_detail_history_superseded_by_user_id_fkey" FOREIGN KEY ("superseded_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-added (1 of 4) — non-blank + length caps on label/bank_name/
-- account_name; account_number trimmed at the app layer before this
-- ever runs, so the regex itself doesn't need to tolerate leading/
-- trailing whitespace — 6-34 characters of letters, digits, spaces, or
-- hyphens (decided 2026-12-20: free text, not a strict 10-digit NUBAN,
-- so a longer IBAN fits too); instructions, if present, capped at 1000
-- characters (no non-blank requirement — it's optional).
ALTER TABLE "school_payment_details" ADD CONSTRAINT "school_payment_details_shape_chk" CHECK (
  length(btrim("label")) > 0 AND length("label") <= 60
  AND length(btrim("bank_name")) > 0 AND length("bank_name") <= 100
  AND length(btrim("account_name")) > 0 AND length("account_name") <= 150
  AND "account_number" ~ '^[A-Za-z0-9 -]{6,34}$'
  AND ("instructions" IS NULL OR length("instructions") <= 1000)
);

-- Hand-added (2 of 4) — at most one ACTIVE row per (school, label).
-- FeesService.createPaymentDetail/updatePaymentDetail catch the
-- resulting P2002 as a readable 409, not just rely on app logic alone.
CREATE UNIQUE INDEX "school_payment_details_active_label_idx"
  ON "school_payment_details" ("school_id", "label")
  WHERE "is_active" = true;

-- Hand-added (3/4 of 4) — school_payment_detail_history is append-only,
-- enforced below the service layer too (which never issues an UPDATE/
-- DELETE against it at all). Same two-trigger shape as ledger_entries'
-- own guard (20261207090000) and the same reason for two: a row-level
-- trigger alone does not cover TRUNCATE (Postgres never fires a
-- FOR EACH ROW trigger for it), so a second, statement-level trigger is
-- needed too. The same function backs both; it never references NEW/OLD,
-- so it works unmodified for a statement-level call.
CREATE FUNCTION school_payment_detail_history_no_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'school_payment_detail_history is append-only: % is not permitted', TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER school_payment_detail_history_no_mutation_trg
  BEFORE UPDATE OR DELETE ON "school_payment_detail_history"
  FOR EACH ROW EXECUTE FUNCTION school_payment_detail_history_no_mutation();

CREATE TRIGGER school_payment_detail_history_no_truncate_trg
  BEFORE TRUNCATE ON "school_payment_detail_history"
  FOR EACH STATEMENT EXECUTE FUNCTION school_payment_detail_history_no_mutation();
