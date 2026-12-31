-- Map locations, laboratory invoices, warehouse "I have paid" step and payment receipts.
-- Additive and re-runnable. New columns are optional and existing rows are not changed.
ALTER TABLE "user_profiles" ADD COLUMN IF NOT EXISTS "addressGps" TEXT;
ALTER TABLE "testing_agency_profiles" ADD COLUMN IF NOT EXISTS "gpsCoordinates" TEXT;

ALTER TABLE "warehouse_invoices" ADD COLUMN IF NOT EXISTS "paymentNote" TEXT;
ALTER TABLE "warehouse_invoices" ADD COLUMN IF NOT EXISTS "paymentSubmittedAt" TIMESTAMP(3);
ALTER TABLE "warehouse_invoices" ADD COLUMN IF NOT EXISTS "paymentRejectedNote" TEXT;

CREATE TABLE IF NOT EXISTS "lab_invoices" (
  "id" TEXT NOT NULL,
  "invoiceSeq" SERIAL NOT NULL,
  "invoiceNumber" TEXT NOT NULL,
  "requestId" TEXT NOT NULL,
  "labId" TEXT NOT NULL,
  "requesterId" TEXT NOT NULL,
  "status" "SellerInvoiceStatus" NOT NULL DEFAULT 'ISSUED',
  "version" INTEGER NOT NULL DEFAULT 1,
  "lines" JSONB NOT NULL,
  "amount" DECIMAL(12,2) NOT NULL,
  "dueDate" TIMESTAMP(3),
  "s3Key" TEXT,
  "paymentReference" TEXT,
  "paymentNote" TEXT,
  "paymentSubmittedAt" TIMESTAMP(3),
  "paymentConfirmedAt" TIMESTAMP(3),
  "paymentConfirmedById" TEXT,
  "paymentRejectedNote" TEXT,
  "voidedAt" TIMESTAMP(3),
  "voidedById" TEXT,
  "voidReason" TEXT,
  "replacesId" TEXT,
  "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "lab_invoices_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "lab_invoices_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "testing_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "lab_invoices_invoiceSeq_key" ON "lab_invoices"("invoiceSeq");
CREATE UNIQUE INDEX IF NOT EXISTS "lab_invoices_invoiceNumber_key" ON "lab_invoices"("invoiceNumber");
CREATE INDEX IF NOT EXISTS "lab_invoices_requestId_idx" ON "lab_invoices"("requestId");
CREATE INDEX IF NOT EXISTS "lab_invoices_labId_status_idx" ON "lab_invoices"("labId", "status");
CREATE INDEX IF NOT EXISTS "lab_invoices_requesterId_status_idx" ON "lab_invoices"("requesterId", "status");
-- One live invoice per test. (Partial index: not expressible in schema.prisma.)
CREATE UNIQUE INDEX IF NOT EXISTS "lab_invoices_one_live_per_test" ON "lab_invoices"("requestId") WHERE "status" <> 'VOID';

CREATE TABLE IF NOT EXISTS "payment_proofs" (
  "id" TEXT NOT NULL,
  "transportInvoiceId" TEXT,
  "labInvoiceId" TEXT,
  "warehouseInvoiceId" TEXT,
  "uploadedById" TEXT NOT NULL,
  "s3Key" TEXT NOT NULL,
  "fileName" TEXT NOT NULL,
  "mimeType" TEXT NOT NULL,
  "sizeBytes" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "removedAt" TIMESTAMP(3),
  CONSTRAINT "payment_proofs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payment_proofs_transportInvoiceId_fkey" FOREIGN KEY ("transportInvoiceId") REFERENCES "transport_invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "payment_proofs_labInvoiceId_fkey" FOREIGN KEY ("labInvoiceId") REFERENCES "lab_invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "payment_proofs_warehouseInvoiceId_fkey" FOREIGN KEY ("warehouseInvoiceId") REFERENCES "warehouse_invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "payment_proofs_one_invoice" CHECK (num_nonnulls("transportInvoiceId", "labInvoiceId", "warehouseInvoiceId") = 1)
);
CREATE INDEX IF NOT EXISTS "payment_proofs_transportInvoiceId_idx" ON "payment_proofs"("transportInvoiceId");
CREATE INDEX IF NOT EXISTS "payment_proofs_labInvoiceId_idx" ON "payment_proofs"("labInvoiceId");
CREATE INDEX IF NOT EXISTS "payment_proofs_warehouseInvoiceId_idx" ON "payment_proofs"("warehouseInvoiceId");
