-- Milestone 6B: record which approved metric a duplicate lab proposal was merged into.
-- Additive and re-runnable.
ALTER TABLE "quality_metrics" ADD COLUMN IF NOT EXISTS "mergedIntoId" TEXT;
