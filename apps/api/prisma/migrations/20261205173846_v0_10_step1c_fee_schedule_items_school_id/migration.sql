-- v0.10 step 1 review — fee_schedule_items was the one new table missing
-- its own school_id (every other tenant table in this codebase carries
-- it per CLAUDE.md §4). Added additively, not by amending the applied
-- step1b migration: add the column NULLABLE, backfill it from the parent
-- fee_schedules row (every existing item has one), THEN enforce NOT NULL
-- — the three-step shape required whenever a NOT NULL column is added to
-- a non-empty table (CLAUDE.md §5: "every migration must be runnable on a
-- non-empty database").
--
-- NOTE: `prisma migrate dev` also proposed DROP INDEX for
-- students_first_name_trgm_idx / students_last_name_trgm_idx here — same
-- known false positive every prior migration in this repo has hit (hand-
-- added gin_trgm_ops indexes, untracked by schema.prisma's DSL). Removed
-- from this file; do not reintroduce.

-- AlterTable
ALTER TABLE "fee_schedule_items" ADD COLUMN "school_id" UUID;

-- Backfill: every existing item's school_id is its parent schedule's.
UPDATE "fee_schedule_items" AS item
SET "school_id" = schedule."school_id"
FROM "fee_schedules" AS schedule
WHERE schedule."id" = item."schedule_id";

-- AlterTable
ALTER TABLE "fee_schedule_items" ALTER COLUMN "school_id" SET NOT NULL;

-- CreateIndex
CREATE INDEX "fee_schedule_items_school_id_idx" ON "fee_schedule_items"("school_id");

-- AddForeignKey
ALTER TABLE "fee_schedule_items" ADD CONSTRAINT "fee_schedule_items_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
