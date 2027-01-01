-- M1: build the stock ledger from existing receipts and gate-out passes.
-- Only inserts rows into the new ledger tables. Receipts, bookings and passes are not changed, and re-running adds nothing.
-- Receipts whose approved releases exceed what was received end up with a negative balance ON PURPOSE:
-- they are listed for review at GET /stock/admin/inconsistencies and cannot be pledged or released until resolved.
INSERT INTO "stock_movements" ("id", "receiptId", "kind", "quantityTons", "referenceType", "referenceId", "note", "createdAt")
SELECT gen_random_uuid()::text, r."id", 'RECEIVED', r."quantityTons"::numeric, 'receipt', r."id", 'Opening entry from the warehouse receipt', r."createdAt"
FROM "warehouse_receipts" r
ON CONFLICT ("kind", "referenceType", "referenceId") DO NOTHING;

INSERT INTO "stock_movements" ("id", "receiptId", "kind", "quantityTons", "referenceType", "referenceId", "note", "createdById", "createdAt")
SELECT gen_random_uuid()::text, r."id", 'RELEASED', -(p."quantityTons"::numeric), 'gate_out', p."id", 'Opening entry from an approved gate-out pass', p."approvedById", COALESCE(p."approvedAt", p."createdAt")
FROM "gate_out_passes" p JOIN "warehouse_receipts" r ON r."bookingId" = p."bookingId"
WHERE p."status" = 'APPROVED'
ON CONFLICT ("kind", "referenceType", "referenceId") DO NOTHING;

INSERT INTO "stock_holds" ("id", "receiptId", "kind", "quantityTons", "status", "referenceType", "referenceId", "createdById", "createdAt")
SELECT gen_random_uuid()::text, r."id", 'GATE_OUT', p."quantityTons"::numeric, 'ACTIVE', 'gate_out', p."id", p."requestedById", p."createdAt"
FROM "gate_out_passes" p JOIN "warehouse_receipts" r ON r."bookingId" = p."bookingId"
WHERE p."status" = 'PENDING' AND round(p."quantityTons"::numeric, 3) > 0
  AND NOT EXISTS (SELECT 1 FROM "stock_holds" h WHERE h."referenceType" = 'gate_out' AND h."referenceId" = p."id");
