-- NOTE: `prisma migrate dev` also proposed DROP INDEX for
-- students_first_name_trgm_idx / students_last_name_trgm_idx here — same
-- known false positive every prior migration in this repo has hit (hand-
-- added gin_trgm_ops indexes, untracked by schema.prisma's DSL). Removed
-- from this file; do not reintroduce.

-- CreateEnum
CREATE TYPE "StudentResidency" AS ENUM ('DAY', 'BOARDING');

-- AlterTable
ALTER TABLE "schools" ADD COLUMN     "has_boarding" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "logo_storage_key" TEXT,
ADD COLUMN     "stamp_storage_key" TEXT;

-- AlterTable
ALTER TABLE "students" ADD COLUMN     "residency" "StudentResidency" NOT NULL DEFAULT 'DAY';

-- CreateTable
CREATE TABLE "fee_schedules" (
    "id" UUID NOT NULL,
    "school_id" UUID NOT NULL,
    "term_id" UUID NOT NULL,
    "class_level_id" UUID NOT NULL,
    "residency" "StudentResidency" NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "fee_schedules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fee_schedule_items" (
    "id" UUID NOT NULL,
    "schedule_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "amount_kobo" INTEGER NOT NULL,
    "position" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "fee_schedule_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "fee_schedules_school_id_idx" ON "fee_schedules"("school_id");

-- CreateIndex
CREATE UNIQUE INDEX "fee_schedules_school_id_term_id_class_level_id_residency_key" ON "fee_schedules"("school_id", "term_id", "class_level_id", "residency");

-- CreateIndex
CREATE INDEX "fee_schedule_items_schedule_id_idx" ON "fee_schedule_items"("schedule_id");

-- AddForeignKey
ALTER TABLE "fee_schedules" ADD CONSTRAINT "fee_schedules_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_schedules" ADD CONSTRAINT "fee_schedules_term_id_fkey" FOREIGN KEY ("term_id") REFERENCES "terms"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_schedules" ADD CONSTRAINT "fee_schedules_class_level_id_fkey" FOREIGN KEY ("class_level_id") REFERENCES "class_levels"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_schedule_items" ADD CONSTRAINT "fee_schedule_items_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "fee_schedules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
