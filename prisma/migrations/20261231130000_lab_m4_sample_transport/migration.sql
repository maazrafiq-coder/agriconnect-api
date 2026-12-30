-- Lab improvements M4: a transport request can carry the sample of one laboratory test.
-- Additive and re-runnable. The column is optional and existing rows are not changed.
ALTER TABLE "transport_requests" ADD COLUMN IF NOT EXISTS "testingRequestId" TEXT;

DO $$ BEGIN
  ALTER TABLE "transport_requests" ADD CONSTRAINT "transport_requests_testingRequestId_fkey"
    FOREIGN KEY ("testingRequestId") REFERENCES "testing_requests"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS "transport_requests_testingRequestId_idx" ON "transport_requests"("testingRequestId");
-- One live shipment per test; a cancelled one frees the place. (Partial index: not expressible in schema.prisma.)
CREATE UNIQUE INDEX IF NOT EXISTS "transport_requests_one_active_per_test" ON "transport_requests"("testingRequestId")
  WHERE "testingRequestId" IS NOT NULL AND "status" <> 'CANCELLED';
