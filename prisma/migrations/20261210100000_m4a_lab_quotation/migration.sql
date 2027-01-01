-- Milestone 4A: laboratory quotation + buyer approval.
-- Additive and re-runnable; existing rows are untouched.
-- (ALTER TYPE ... ADD VALUE cannot run inside a transaction block on PostgreSQL < 12; run this file with plain psql -f.)
ALTER TYPE "TestingStatus" ADD VALUE IF NOT EXISTS 'QUOTED' AFTER 'REQUESTED';
ALTER TYPE "TestingStatus" ADD VALUE IF NOT EXISTS 'LAB_REJECTED' AFTER 'QUOTED';
ALTER TYPE "TestingStatus" ADD VALUE IF NOT EXISTS 'QUOTE_REJECTED' AFTER 'LAB_REJECTED';
ALTER TYPE "TestingStatus" ADD VALUE IF NOT EXISTS 'QUOTE_EXPIRED' AFTER 'QUOTE_REJECTED';

ALTER TABLE "testing_requests"
  ADD COLUMN IF NOT EXISTS "currentQuoteId" TEXT,
  ADD COLUMN IF NOT EXISTS "quotedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "approvedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "labRejectReason" TEXT;

CREATE TABLE IF NOT EXISTS "testing_quotes" (
  "id" TEXT PRIMARY KEY,
  "requestId" TEXT NOT NULL REFERENCES "testing_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "version" INTEGER NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'SENT',
  "lines" JSONB NOT NULL,
  "otherChargesLabel" TEXT,
  "otherCharges" DECIMAL(12,2) NOT NULL DEFAULT 0,
  "subtotal" DECIMAL(12,2) NOT NULL,
  "total" DECIMAL(12,2) NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'PKR',
  "validUntil" TIMESTAMP(3) NOT NULL,
  "turnaroundDays" INTEGER,
  "note" TEXT,
  "createdById" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "respondedAt" TIMESTAMP(3),
  "respondedById" TEXT,
  "responseNote" TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS "testing_quotes_requestId_version_key" ON "testing_quotes"("requestId","version");
CREATE INDEX IF NOT EXISTS "testing_quotes_status_validUntil_idx" ON "testing_quotes"("status","validUntil");
