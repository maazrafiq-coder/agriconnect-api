-- Lab improvements M3: who arranges the sample and how it travels.
-- Additive and re-runnable. Every column is optional and existing rows are not changed.
DO $$ BEGIN CREATE TYPE "SampleArranger" AS ENUM ('LAB', 'REQUESTER'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "SampleMethod" AS ENUM ('SELF', 'TRANSPORT'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE "testing_agency_profiles" ADD COLUMN IF NOT EXISTS "sampleAddress" TEXT;
ALTER TABLE "testing_requests"
  ADD COLUMN IF NOT EXISTS "sampleArrangedBy" "SampleArranger",
  ADD COLUMN IF NOT EXISTS "sampleMethod" "SampleMethod",
  ADD COLUMN IF NOT EXISTS "sampleTransporterId" TEXT;

DO $$ BEGIN
  ALTER TABLE "testing_requests" ADD CONSTRAINT "testing_requests_sampleTransporterId_fkey"
    FOREIGN KEY ("sampleTransporterId") REFERENCES "transport_profiles"("userId") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
