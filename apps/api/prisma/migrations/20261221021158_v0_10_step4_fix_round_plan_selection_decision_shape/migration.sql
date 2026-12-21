-- v0.10 step 4 fix round (2026-12-21) — decidedByUserId's FK was
-- Prisma's default ON DELETE SET NULL; changed to ON DELETE RESTRICT so
-- a decider's User row can never be deleted out from under a decided
-- selection (see docs/DECISIONS.md).
-- DropForeignKey
ALTER TABLE "student_plan_selections" DROP CONSTRAINT "student_plan_selections_decided_by_user_id_fkey";

-- AddForeignKey
ALTER TABLE "student_plan_selections" ADD CONSTRAINT "student_plan_selections_decided_by_user_id_fkey" FOREIGN KEY ("decided_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- v0.10 step 4 fix round (2026-12-21) — decided_by_user_id/decided_at
-- are both NULL iff status = 'REQUESTED', both NOT NULL otherwise. The
-- service already only ever sets them together (decidePlanRequest), so
-- this makes that invariant a DB guarantee rather than just an app-level
-- habit, matching the shape-CHECK precedent elsewhere in this module
-- (payment_plans_shape_chk, ledger_entries_type_shape_chk).
ALTER TABLE "student_plan_selections" ADD CONSTRAINT "student_plan_selections_decision_shape_chk" CHECK (
  (status = 'REQUESTED' AND decided_by_user_id IS NULL AND decided_at IS NULL)
  OR
  (status <> 'REQUESTED' AND decided_by_user_id IS NOT NULL AND decided_at IS NOT NULL)
);
