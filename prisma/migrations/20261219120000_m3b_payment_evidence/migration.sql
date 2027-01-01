-- Milestone 3B: proof of payment attached to seller invoices.
-- Additive and re-runnable: one new table, nothing existing is changed.
CREATE TABLE IF NOT EXISTS "invoice_payment_evidence" (
  "id"           TEXT         NOT NULL,
  "invoiceId"    TEXT         NOT NULL,
  "orderId"      TEXT         NOT NULL,
  "uploadedById" TEXT         NOT NULL,
  "s3Key"        TEXT         NOT NULL,
  "fileName"     TEXT         NOT NULL,
  "mimeType"     TEXT         NOT NULL,
  "sizeBytes"    INTEGER      NOT NULL,
  "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "removedAt"    TIMESTAMP(3),
  "removedById"  TEXT,
  CONSTRAINT "invoice_payment_evidence_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "invoice_payment_evidence_invoiceId_idx" ON "invoice_payment_evidence"("invoiceId");
CREATE INDEX IF NOT EXISTS "invoice_payment_evidence_orderId_idx" ON "invoice_payment_evidence"("orderId");

DO $$ BEGIN
  ALTER TABLE "invoice_payment_evidence"
    ADD CONSTRAINT "invoice_payment_evidence_invoiceId_fkey" FOREIGN KEY ("invoiceId")
    REFERENCES "seller_invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
