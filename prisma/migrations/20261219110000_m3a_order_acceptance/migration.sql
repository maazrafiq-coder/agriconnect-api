-- Milestone 3A: order numbers (ORD-YYYY-nnnnnn) and the seller-acceptance step.
-- Additive and re-runnable. Only NEW nullable columns are added; no existing column is changed or dropped.
-- Existing orders keep their status; they only receive an order number (backfill below).
-- Requires PostgreSQL 13+ (same as earlier migrations).

ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "orderSeq" SERIAL;
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "orderNumber" TEXT;
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "buyerConfirmedAt" TIMESTAMP(3);
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "sellerAcceptedAt" TIMESTAMP(3);
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "sellerDeclinedAt" TIMESTAMP(3);
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "sellerDeclineReason" TEXT;

-- Number the orders that exist today, using the same year-of-creation format as new orders.
UPDATE "orders"
   SET "orderNumber" = 'ORD-' || to_char("createdAt", 'YYYY') || '-' || lpad("orderSeq"::text, 6, '0')
 WHERE "orderNumber" IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "orders_orderSeq_key" ON "orders"("orderSeq");
CREATE UNIQUE INDEX IF NOT EXISTS "orders_orderNumber_key" ON "orders"("orderNumber");
