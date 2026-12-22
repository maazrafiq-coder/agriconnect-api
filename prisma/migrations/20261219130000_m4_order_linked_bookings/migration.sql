-- Milestone 4: warehouse bookings can be requested from an order.
-- Additive and re-runnable. No backfill: existing bookings keep orderId NULL.
ALTER TABLE "storage_bookings" ADD COLUMN IF NOT EXISTS "orderId" TEXT;

CREATE INDEX IF NOT EXISTS "storage_bookings_orderId_idx" ON "storage_bookings"("orderId");

DO $$ BEGIN
  ALTER TABLE "storage_bookings"
    ADD CONSTRAINT "storage_bookings_orderId_fkey" FOREIGN KEY ("orderId")
    REFERENCES "orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- One live booking per order: a rejected, cancelled or completed booking frees the order for a new one.
CREATE UNIQUE INDEX IF NOT EXISTS "storage_bookings_order_live_key"
  ON "storage_bookings"("orderId")
  WHERE "orderId" IS NOT NULL AND "status" IN ('REQUESTED', 'ACCEPTED', 'ACTIVE');
