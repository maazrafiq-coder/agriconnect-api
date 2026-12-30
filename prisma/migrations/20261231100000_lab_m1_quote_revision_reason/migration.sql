-- Lab improvements M1: optional reason recorded with a revised laboratory quotation.
-- Additive and re-runnable: one nullable column without a default, so existing rows are not rewritten.
ALTER TABLE "testing_quotes" ADD COLUMN IF NOT EXISTS "revisionReason" TEXT;
