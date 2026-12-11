-- Milestone 3: buyer test request -> seller confirmation -> laboratory.
-- Additive and re-runnable; existing testing_requests rows are untouched.
-- (ALTER TYPE ... ADD VALUE cannot run inside a transaction block on PostgreSQL < 12; run this file with plain psql -f.)
ALTER TYPE "TestingStatus" ADD VALUE IF NOT EXISTS 'AWAITING_SELLER' BEFORE 'REQUESTED';
ALTER TYPE "TestingStatus" ADD VALUE IF NOT EXISTS 'SELLER_REJECTED' BEFORE 'REQUESTED';

ALTER TABLE "testing_requests"
  ADD COLUMN IF NOT EXISTS "sellerId" TEXT,
  ADD COLUMN IF NOT EXISTS "cropId" TEXT,
  ADD COLUMN IF NOT EXISTS "stageName" TEXT,
  ADD COLUMN IF NOT EXISTS "requestedMetrics" JSONB,
  ADD COLUMN IF NOT EXISTS "productSnapshot" JSONB,
  ADD COLUMN IF NOT EXISTS "proposedLocation" TEXT,
  ADD COLUMN IF NOT EXISTS "proposedDate" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "sellerRespondedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "sellerAvailableQty" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "sellerNote" TEXT,
  ADD COLUMN IF NOT EXISTS "sellerRejectReason" TEXT,
  ADD COLUMN IF NOT EXISTS "forwardedAt" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "testing_requests_sellerId_status_idx" ON "testing_requests"("sellerId","status");

CREATE TABLE IF NOT EXISTS "testing_status_events" (
  "id" TEXT PRIMARY KEY,
  "requestId" TEXT NOT NULL REFERENCES "testing_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "fromStatus" TEXT, "toStatus" TEXT NOT NULL,
  "actorId" TEXT, "actorRole" TEXT, "actorName" TEXT, "comment" TEXT, "attachments" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "testing_status_events_requestId_createdAt_idx" ON "testing_status_events"("requestId","createdAt");

-- Legacy requests already past the seller step: record their first event so history is never empty.
INSERT INTO "testing_status_events" ("id","requestId","fromStatus","toStatus","actorRole","comment","createdAt")
SELECT gen_random_uuid()::text, r."id", NULL, r."status"::text, 'SYSTEM', 'Existing request (before status history)', r."createdAt"
FROM "testing_requests" r
WHERE NOT EXISTS (SELECT 1 FROM "testing_status_events" e WHERE e."requestId" = r."id");
