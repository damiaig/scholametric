-- CreateEnum
CREATE TYPE "StudentPlanSelectionStatus" AS ENUM ('REQUESTED', 'APPROVED', 'REJECTED');

-- CreateTable
CREATE TABLE "payment_plans" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "payment_plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_plan_parts" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "plan_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "share_basis_points" INTEGER NOT NULL,
    "due_offset_days" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "payment_plan_parts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "student_plan_selections" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "term_id" UUID NOT NULL,
    "plan_id" UUID NOT NULL,
    "status" "StudentPlanSelectionStatus" NOT NULL DEFAULT 'REQUESTED',
    "requested_by_user_id" UUID NOT NULL,
    "decided_by_user_id" UUID,
    "decided_at" TIMESTAMP(3),
    "note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "student_plan_selections_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "payment_plans_school_id_idx" ON "payment_plans"("school_id");

-- CreateIndex
CREATE INDEX "payment_plan_parts_school_id_idx" ON "payment_plan_parts"("school_id");

-- CreateIndex
CREATE UNIQUE INDEX "payment_plan_parts_plan_id_position_key" ON "payment_plan_parts"("plan_id", "position");

-- CreateIndex
CREATE INDEX "student_plan_selections_school_id_student_id_term_id_idx" ON "student_plan_selections"("school_id", "student_id", "term_id");

-- AddForeignKey
ALTER TABLE "payment_plans" ADD CONSTRAINT "payment_plans_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_plan_parts" ADD CONSTRAINT "payment_plan_parts_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_plan_parts" ADD CONSTRAINT "payment_plan_parts_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "payment_plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_plan_selections" ADD CONSTRAINT "student_plan_selections_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_plan_selections" ADD CONSTRAINT "student_plan_selections_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_plan_selections" ADD CONSTRAINT "student_plan_selections_term_id_fkey" FOREIGN KEY ("term_id") REFERENCES "terms"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_plan_selections" ADD CONSTRAINT "student_plan_selections_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "payment_plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_plan_selections" ADD CONSTRAINT "student_plan_selections_requested_by_user_id_fkey" FOREIGN KEY ("requested_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_plan_selections" ADD CONSTRAINT "student_plan_selections_decided_by_user_id_fkey" FOREIGN KEY ("decided_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- v0.10 step 4 (SPEC_V0.10.md §4/§5, 2026-12-21) — row-level shape bounds.
-- The cross-row "a plan's parts sum to exactly 10000" invariant is
-- deliberately NOT a DB constraint (see docs/DECISIONS.md) — enforced in
-- FeesService instead, inside the same transaction that writes the parts.
ALTER TABLE "payment_plans" ADD CONSTRAINT "payment_plans_shape_chk" CHECK (
  length(btrim("name")) > 0 AND length("name") <= 60
  AND (NOT "is_default" OR "is_active")
);

ALTER TABLE "payment_plan_parts" ADD CONSTRAINT "payment_plan_parts_shape_chk" CHECK (
  "share_basis_points" > 0 AND "share_basis_points" <= 10000
  AND "due_offset_days" >= 0
);

-- Exactly one ACTIVE plan per school may be the default — same raw
-- partial-unique precedent as Term.isCurrent/AcademicSession.isCurrent.
CREATE UNIQUE INDEX "payment_plans_one_default_idx" ON "payment_plans" ("school_id") WHERE "is_default" = true;

-- Same precedent as school_payment_details' active-label uniqueness.
CREATE UNIQUE INDEX "payment_plans_active_name_idx" ON "payment_plans" ("school_id", "name") WHERE "is_active" = true;

-- At most one PENDING (REQUESTED) selection per student per term, so the
-- Admin's approval queue is never ambiguous about which pending request
-- is being decided. A REJECTED row never blocks a new REQUESTED one.
CREATE UNIQUE INDEX "student_plan_selections_one_pending_idx" ON "student_plan_selections" ("school_id", "student_id", "term_id") WHERE "status" = 'REQUESTED';

-- v0.10 step 4 (SPEC_V0.10.md §5, 2026-12-21) — same shape as
-- school_payment_detail_history's append-only guard / PaymentNotice's own
-- state-guard trigger (conceptually; this one is hand-written fresh for
-- this table, not a shared function): a row that is no longer REQUESTED
-- can never be updated again, by ANY path, and even a still-REQUESTED
-- row's four identity columns (student/term/plan/requestedBy) can never
-- change — only status/decidedByUserId/decidedAt/note may ever move, and
-- only while the row is still REQUESTED. This backs the application's
-- own atomic conditional UPDATE (`WHERE status = 'REQUESTED'`), not a
-- replacement for it.
CREATE OR REPLACE FUNCTION student_plan_selection_guard() RETURNS trigger AS $$
BEGIN
  IF OLD.status <> 'REQUESTED' THEN
    RAISE EXCEPTION 'student_plan_selections rows are immutable once decided (id=%)', OLD.id;
  END IF;
  IF NEW.student_id <> OLD.student_id OR NEW.term_id <> OLD.term_id OR NEW.plan_id <> OLD.plan_id OR NEW.requested_by_user_id <> OLD.requested_by_user_id THEN
    RAISE EXCEPTION 'student_plan_selections identity columns (student/term/plan/requestedBy) are immutable (id=%)', OLD.id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER student_plan_selection_guard_trg
  BEFORE UPDATE ON "student_plan_selections"
  FOR EACH ROW EXECUTE FUNCTION student_plan_selection_guard();
