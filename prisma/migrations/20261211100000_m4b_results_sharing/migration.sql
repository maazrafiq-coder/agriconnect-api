-- Milestone 4B: structured lab results + buyer opt-in sharing with the seller.
-- Additive and re-runnable; existing rows are untouched (sharing defaults to off).
ALTER TABLE "testing_requests"
  ADD COLUMN IF NOT EXISTS "results" JSONB,
  ADD COLUMN IF NOT EXISTS "resultsSavedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "shareResultsWithSeller" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "resultsSharedAt" TIMESTAMP(3);
