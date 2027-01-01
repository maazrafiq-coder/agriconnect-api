-- M3 eInsurance: farm plots, insurer products, quotations, policies, premium payments, claims, documents, history and complaints.
-- Additive only: new types, tables, two nullable loan columns, indexes, checks and triggers. No existing row is changed.

-- CreateEnum
CREATE TYPE "InsuranceCategory" AS ENUM ('CROP', 'TRANSPORT', 'WAREHOUSE');

-- CreateEnum
CREATE TYPE "InsuranceProductStatus" AS ENUM ('DRAFT', 'ACTIVE', 'SUSPENDED', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "InsuranceQuoteStatus" AS ENUM ('REQUESTED', 'INFO_REQUESTED', 'QUOTED', 'SELECTED', 'DECLINED', 'CLOSED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "InsurancePolicyStatus" AS ENUM ('APPLIED', 'UNDERWRITING', 'PAYMENT_DUE', 'PAYMENT_REPORTED', 'AWAITING_POLICY', 'ACTIVE', 'EXPIRED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "InsurancePaymentStatus" AS ENUM ('REPORTED', 'VERIFIED', 'REJECTED');

-- CreateEnum
CREATE TYPE "InsuranceClaimStatus" AS ENUM ('SUBMITTED', 'UNDER_REVIEW', 'INFO_REQUESTED', 'ASSESSMENT', 'APPROVED', 'PARTIALLY_APPROVED', 'REJECTED', 'SETTLED', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "PlatformFeeStatus" AS ENUM ('NONE', 'PENDING', 'DUE', 'REPORTED', 'PAID', 'WAIVED');

-- CreateEnum
CREATE TYPE "InsuranceComplaintStatus" AS ENUM ('OPEN', 'RESOLVED');

-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'INSURANCE_UPDATE';

-- AlterTable
ALTER TABLE "loans" ADD COLUMN     "insurancePolicyId" TEXT,
ADD COLUMN     "insuranceValidUntil" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "farm_plots" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "areaAcres" DECIMAL(10,2) NOT NULL,
    "village" TEXT,
    "city" TEXT NOT NULL,
    "province" TEXT NOT NULL,
    "gps" TEXT,
    "tenure" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "farm_plots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "insurance_products" (
    "id" TEXT NOT NULL,
    "institutionId" TEXT NOT NULL,
    "category" "InsuranceCategory" NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "structure" "FinancingStructure" NOT NULL,
    "status" "InsuranceProductStatus" NOT NULL DEFAULT 'DRAFT',
    "version" INTEGER NOT NULL DEFAULT 1,
    "risks" TEXT[],
    "otherRisks" TEXT,
    "coverage" TEXT NOT NULL,
    "exclusions" TEXT NOT NULL,
    "commodities" TEXT[],
    "regions" TEXT[],
    "seasons" TEXT[],
    "minSumInsured" DECIMAL(16,2) NOT NULL,
    "maxSumInsured" DECIMAL(16,2) NOT NULL,
    "minDays" INTEGER NOT NULL,
    "maxDays" INTEGER NOT NULL,
    "indicativeRatePct" DECIMAL(7,4),
    "minPremium" DECIMAL(14,2),
    "deductible" TEXT NOT NULL,
    "requiredDocuments" TEXT[],
    "claimsProcess" TEXT NOT NULL,
    "claimNoticeDays" INTEGER,
    "areaTrigger" TEXT,
    "allowsOtherCover" BOOLEAN NOT NULL DEFAULT false,
    "paymentInstructions" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "publishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "insurance_products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "insurance_quote_requests" (
    "id" TEXT NOT NULL,
    "requestSeq" SERIAL NOT NULL,
    "requestNumber" TEXT,
    "userId" TEXT NOT NULL,
    "category" "InsuranceCategory" NOT NULL,
    "receiptId" TEXT,
    "transportRequestId" TEXT,
    "plotId" TEXT,
    "commodity" TEXT NOT NULL,
    "quantityTons" DECIMAL(14,3) NOT NULL,
    "declaredValue" DECIMAL(16,2) NOT NULL,
    "referenceValue" DECIMAL(16,2),
    "coverFrom" TIMESTAMP(3) NOT NULL,
    "coverTo" TIMESTAMP(3) NOT NULL,
    "risks" TEXT[],
    "subject" JSONB NOT NULL,
    "details" JSONB,
    "notes" TEXT,
    "consentAt" TIMESTAMP(3) NOT NULL,
    "clientRequestId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "insurance_quote_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "insurance_quotes" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "institutionId" TEXT NOT NULL,
    "productVersion" INTEGER NOT NULL,
    "productSnapshot" JSONB NOT NULL,
    "status" "InsuranceQuoteStatus" NOT NULL DEFAULT 'REQUESTED',
    "statusNote" TEXT,
    "sumInsured" DECIMAL(16,2),
    "premium" DECIMAL(14,2),
    "tax" DECIMAL(14,2),
    "insurerFee" DECIMAL(14,2),
    "total" DECIMAL(14,2),
    "deductible" TEXT,
    "coverFrom" TIMESTAMP(3),
    "coverTo" TIMESTAMP(3),
    "coverage" TEXT,
    "exclusions" TEXT,
    "conditions" TEXT,
    "validUntil" TIMESTAMP(3),
    "quotedAt" TIMESTAMP(3),
    "quotedById" TEXT,
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "insurance_quotes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "insurance_policies" (
    "id" TEXT NOT NULL,
    "applicationSeq" SERIAL NOT NULL,
    "applicationNumber" TEXT,
    "quoteId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "institutionId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "category" "InsuranceCategory" NOT NULL,
    "receiptId" TEXT,
    "transportRequestId" TEXT,
    "plotId" TEXT,
    "loanApplicationId" TEXT,
    "status" "InsurancePolicyStatus" NOT NULL DEFAULT 'APPLIED',
    "statusNote" TEXT,
    "infoRequest" TEXT,
    "terms" JSONB NOT NULL,
    "commodity" TEXT NOT NULL,
    "quantityTons" DECIMAL(14,3) NOT NULL,
    "sumInsured" DECIMAL(16,2) NOT NULL,
    "premium" DECIMAL(14,2) NOT NULL,
    "tax" DECIMAL(14,2) NOT NULL,
    "insurerFee" DECIMAL(14,2) NOT NULL,
    "total" DECIMAL(14,2) NOT NULL,
    "acceptedTermsAt" TIMESTAMP(3) NOT NULL,
    "coverFrom" TIMESTAMP(3) NOT NULL,
    "coverTo" TIMESTAMP(3) NOT NULL,
    "paymentDueBy" TIMESTAMP(3),
    "acceptedById" TEXT,
    "paymentVerifiedAt" TIMESTAMP(3),
    "policyNumber" TEXT,
    "policyDocumentId" TEXT,
    "issuedAt" TIMESTAMP(3),
    "issuedById" TEXT,
    "cancelRequestedAt" TIMESTAMP(3),
    "cancelRequestNote" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "cancelEffectiveOn" TIMESTAMP(3),
    "platformFee" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "platformFeeStatus" "PlatformFeeStatus" NOT NULL DEFAULT 'NONE',
    "platformFeeReference" TEXT,
    "platformFeeNote" TEXT,
    "platformFeeDecidedAt" TIMESTAMP(3),
    "platformFeeDecidedById" TEXT,
    "clientRequestId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "insurance_policies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "insurance_payments" (
    "id" TEXT NOT NULL,
    "paymentSeq" SERIAL NOT NULL,
    "paymentNumber" TEXT,
    "policyId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "paidOn" TIMESTAMP(3) NOT NULL,
    "reference" TEXT NOT NULL,
    "status" "InsurancePaymentStatus" NOT NULL DEFAULT 'REPORTED',
    "statusNote" TEXT,
    "reportedById" TEXT NOT NULL,
    "decidedAt" TIMESTAMP(3),
    "decidedById" TEXT,
    "clientRequestId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "insurance_payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "insurance_claims" (
    "id" TEXT NOT NULL,
    "claimSeq" SERIAL NOT NULL,
    "claimNumber" TEXT,
    "policyId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "institutionId" TEXT NOT NULL,
    "status" "InsuranceClaimStatus" NOT NULL DEFAULT 'SUBMITTED',
    "statusNote" TEXT,
    "basis" TEXT NOT NULL,
    "incidentDate" TIMESTAMP(3) NOT NULL,
    "incidentType" TEXT NOT NULL,
    "location" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "estimatedLoss" DECIMAL(16,2) NOT NULL,
    "lateNotice" BOOLEAN NOT NULL DEFAULT false,
    "assessedLoss" DECIMAL(16,2),
    "assessmentNote" TEXT,
    "assessedById" TEXT,
    "approvedAmount" DECIMAL(16,2),
    "decisionReason" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decidedById" TEXT,
    "settlementAmount" DECIMAL(16,2),
    "settlementReference" TEXT,
    "settledOn" TIMESTAMP(3),
    "settledById" TEXT,
    "receivedAt" TIMESTAMP(3),
    "clientRequestId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "insurance_claims_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "insurance_documents" (
    "id" TEXT NOT NULL,
    "requestId" TEXT,
    "policyId" TEXT,
    "paymentId" TEXT,
    "claimId" TEXT,
    "kind" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "s3Key" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "uploadedById" TEXT NOT NULL,
    "uploadedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "insurance_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "insurance_events" (
    "id" TEXT NOT NULL,
    "quoteId" TEXT,
    "policyId" TEXT,
    "claimId" TEXT,
    "type" TEXT NOT NULL,
    "actorParty" TEXT NOT NULL,
    "actorId" TEXT,
    "note" TEXT,
    "data" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "insurance_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "insurance_complaints" (
    "id" TEXT NOT NULL,
    "complaintSeq" SERIAL NOT NULL,
    "complaintNumber" TEXT,
    "policyId" TEXT NOT NULL,
    "claimId" TEXT,
    "userId" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "status" "InsuranceComplaintStatus" NOT NULL DEFAULT 'OPEN',
    "insurerReply" TEXT,
    "insurerReplyAt" TIMESTAMP(3),
    "resolution" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "resolvedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "insurance_complaints_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "farm_plots_userId_isActive_idx" ON "farm_plots"("userId", "isActive");

-- CreateIndex
CREATE INDEX "insurance_products_institutionId_status_idx" ON "insurance_products"("institutionId", "status");

-- CreateIndex
CREATE INDEX "insurance_products_category_status_idx" ON "insurance_products"("category", "status");

-- CreateIndex
CREATE UNIQUE INDEX "insurance_quote_requests_requestSeq_key" ON "insurance_quote_requests"("requestSeq");

-- CreateIndex
CREATE UNIQUE INDEX "insurance_quote_requests_requestNumber_key" ON "insurance_quote_requests"("requestNumber");

-- CreateIndex
CREATE INDEX "insurance_quote_requests_receiptId_idx" ON "insurance_quote_requests"("receiptId");

-- CreateIndex
CREATE INDEX "insurance_quote_requests_transportRequestId_idx" ON "insurance_quote_requests"("transportRequestId");

-- CreateIndex
CREATE INDEX "insurance_quote_requests_plotId_idx" ON "insurance_quote_requests"("plotId");

-- CreateIndex
CREATE UNIQUE INDEX "insurance_quote_requests_userId_clientRequestId_key" ON "insurance_quote_requests"("userId", "clientRequestId");

-- CreateIndex
CREATE INDEX "insurance_quotes_institutionId_status_idx" ON "insurance_quotes"("institutionId", "status");

-- CreateIndex
CREATE INDEX "insurance_quotes_status_validUntil_idx" ON "insurance_quotes"("status", "validUntil");

-- CreateIndex
CREATE UNIQUE INDEX "insurance_quotes_requestId_productId_key" ON "insurance_quotes"("requestId", "productId");

-- CreateIndex
CREATE UNIQUE INDEX "insurance_policies_applicationSeq_key" ON "insurance_policies"("applicationSeq");

-- CreateIndex
CREATE UNIQUE INDEX "insurance_policies_applicationNumber_key" ON "insurance_policies"("applicationNumber");

-- CreateIndex
CREATE UNIQUE INDEX "insurance_policies_quoteId_key" ON "insurance_policies"("quoteId");

-- CreateIndex
CREATE UNIQUE INDEX "insurance_policies_policyDocumentId_key" ON "insurance_policies"("policyDocumentId");

-- CreateIndex
CREATE INDEX "insurance_policies_userId_status_idx" ON "insurance_policies"("userId", "status");

-- CreateIndex
CREATE INDEX "insurance_policies_institutionId_status_idx" ON "insurance_policies"("institutionId", "status");

-- CreateIndex
CREATE INDEX "insurance_policies_status_coverTo_idx" ON "insurance_policies"("status", "coverTo");

-- CreateIndex
CREATE INDEX "insurance_policies_receiptId_idx" ON "insurance_policies"("receiptId");

-- CreateIndex
CREATE INDEX "insurance_policies_transportRequestId_idx" ON "insurance_policies"("transportRequestId");

-- CreateIndex
CREATE INDEX "insurance_policies_plotId_idx" ON "insurance_policies"("plotId");

-- CreateIndex
CREATE INDEX "insurance_policies_loanApplicationId_idx" ON "insurance_policies"("loanApplicationId");

-- CreateIndex
CREATE INDEX "insurance_policies_platformFeeStatus_idx" ON "insurance_policies"("platformFeeStatus");

-- CreateIndex
CREATE UNIQUE INDEX "insurance_policies_institutionId_policyNumber_key" ON "insurance_policies"("institutionId", "policyNumber");

-- CreateIndex
CREATE UNIQUE INDEX "insurance_payments_paymentSeq_key" ON "insurance_payments"("paymentSeq");

-- CreateIndex
CREATE UNIQUE INDEX "insurance_payments_paymentNumber_key" ON "insurance_payments"("paymentNumber");

-- CreateIndex
CREATE INDEX "insurance_payments_policyId_idx" ON "insurance_payments"("policyId");

-- CreateIndex
CREATE UNIQUE INDEX "insurance_payments_policyId_clientRequestId_key" ON "insurance_payments"("policyId", "clientRequestId");

-- CreateIndex
CREATE UNIQUE INDEX "insurance_claims_claimSeq_key" ON "insurance_claims"("claimSeq");

-- CreateIndex
CREATE UNIQUE INDEX "insurance_claims_claimNumber_key" ON "insurance_claims"("claimNumber");

-- CreateIndex
CREATE INDEX "insurance_claims_userId_status_idx" ON "insurance_claims"("userId", "status");

-- CreateIndex
CREATE INDEX "insurance_claims_institutionId_status_idx" ON "insurance_claims"("institutionId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "insurance_claims_policyId_clientRequestId_key" ON "insurance_claims"("policyId", "clientRequestId");

-- CreateIndex
CREATE INDEX "insurance_documents_requestId_idx" ON "insurance_documents"("requestId");

-- CreateIndex
CREATE INDEX "insurance_documents_policyId_idx" ON "insurance_documents"("policyId");

-- CreateIndex
CREATE INDEX "insurance_documents_paymentId_idx" ON "insurance_documents"("paymentId");

-- CreateIndex
CREATE INDEX "insurance_documents_claimId_idx" ON "insurance_documents"("claimId");

-- CreateIndex
CREATE INDEX "insurance_events_quoteId_idx" ON "insurance_events"("quoteId");

-- CreateIndex
CREATE INDEX "insurance_events_policyId_idx" ON "insurance_events"("policyId");

-- CreateIndex
CREATE INDEX "insurance_events_claimId_idx" ON "insurance_events"("claimId");

-- CreateIndex
CREATE UNIQUE INDEX "insurance_complaints_complaintSeq_key" ON "insurance_complaints"("complaintSeq");

-- CreateIndex
CREATE UNIQUE INDEX "insurance_complaints_complaintNumber_key" ON "insurance_complaints"("complaintNumber");

-- CreateIndex
CREATE INDEX "insurance_complaints_status_idx" ON "insurance_complaints"("status");

-- CreateIndex
CREATE INDEX "insurance_complaints_policyId_idx" ON "insurance_complaints"("policyId");

-- AddForeignKey
ALTER TABLE "loans" ADD CONSTRAINT "loans_insurancePolicyId_fkey" FOREIGN KEY ("insurancePolicyId") REFERENCES "insurance_policies"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "farm_plots" ADD CONSTRAINT "farm_plots_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_products" ADD CONSTRAINT "insurance_products_institutionId_fkey" FOREIGN KEY ("institutionId") REFERENCES "institutions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_quote_requests" ADD CONSTRAINT "insurance_quote_requests_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_quote_requests" ADD CONSTRAINT "insurance_quote_requests_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "warehouse_receipts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_quote_requests" ADD CONSTRAINT "insurance_quote_requests_transportRequestId_fkey" FOREIGN KEY ("transportRequestId") REFERENCES "transport_requests"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_quote_requests" ADD CONSTRAINT "insurance_quote_requests_plotId_fkey" FOREIGN KEY ("plotId") REFERENCES "farm_plots"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_quotes" ADD CONSTRAINT "insurance_quotes_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "insurance_quote_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_quotes" ADD CONSTRAINT "insurance_quotes_productId_fkey" FOREIGN KEY ("productId") REFERENCES "insurance_products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_quotes" ADD CONSTRAINT "insurance_quotes_institutionId_fkey" FOREIGN KEY ("institutionId") REFERENCES "institutions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_policies" ADD CONSTRAINT "insurance_policies_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "insurance_quotes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_policies" ADD CONSTRAINT "insurance_policies_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_policies" ADD CONSTRAINT "insurance_policies_institutionId_fkey" FOREIGN KEY ("institutionId") REFERENCES "institutions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_policies" ADD CONSTRAINT "insurance_policies_productId_fkey" FOREIGN KEY ("productId") REFERENCES "insurance_products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_policies" ADD CONSTRAINT "insurance_policies_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "warehouse_receipts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_policies" ADD CONSTRAINT "insurance_policies_transportRequestId_fkey" FOREIGN KEY ("transportRequestId") REFERENCES "transport_requests"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_policies" ADD CONSTRAINT "insurance_policies_plotId_fkey" FOREIGN KEY ("plotId") REFERENCES "farm_plots"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_policies" ADD CONSTRAINT "insurance_policies_loanApplicationId_fkey" FOREIGN KEY ("loanApplicationId") REFERENCES "loan_applications"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_policies" ADD CONSTRAINT "insurance_policies_policyDocumentId_fkey" FOREIGN KEY ("policyDocumentId") REFERENCES "insurance_documents"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_payments" ADD CONSTRAINT "insurance_payments_policyId_fkey" FOREIGN KEY ("policyId") REFERENCES "insurance_policies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_claims" ADD CONSTRAINT "insurance_claims_policyId_fkey" FOREIGN KEY ("policyId") REFERENCES "insurance_policies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_claims" ADD CONSTRAINT "insurance_claims_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_claims" ADD CONSTRAINT "insurance_claims_institutionId_fkey" FOREIGN KEY ("institutionId") REFERENCES "institutions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_documents" ADD CONSTRAINT "insurance_documents_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "insurance_quote_requests"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_documents" ADD CONSTRAINT "insurance_documents_policyId_fkey" FOREIGN KEY ("policyId") REFERENCES "insurance_policies"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_documents" ADD CONSTRAINT "insurance_documents_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "insurance_payments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_documents" ADD CONSTRAINT "insurance_documents_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "insurance_claims"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_events" ADD CONSTRAINT "insurance_events_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "insurance_quotes"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_events" ADD CONSTRAINT "insurance_events_policyId_fkey" FOREIGN KEY ("policyId") REFERENCES "insurance_policies"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_events" ADD CONSTRAINT "insurance_events_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "insurance_claims"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_complaints" ADD CONSTRAINT "insurance_complaints_policyId_fkey" FOREIGN KEY ("policyId") REFERENCES "insurance_policies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "insurance_complaints" ADD CONSTRAINT "insurance_complaints_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "insurance_claims"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ─── Rules the database enforces itself ──────────────────────────────────────
-- Every request and policy insures exactly one thing.
ALTER TABLE "insurance_quote_requests" ADD CONSTRAINT "insurance_requests_one_subject" CHECK (num_nonnulls("receiptId", "transportRequestId", "plotId") = 1 AND "coverTo" >= "coverFrom" AND "quantityTons" > 0 AND "declaredValue" > 0);
ALTER TABLE "insurance_policies" ADD CONSTRAINT "insurance_policies_one_subject" CHECK (num_nonnulls("receiptId", "transportRequestId", "plotId") = 1 AND "coverTo" >= "coverFrom");
ALTER TABLE "insurance_policies" ADD CONSTRAINT "insurance_policies_amounts" CHECK ("sumInsured" > 0 AND "premium" > 0 AND "tax" >= 0 AND "insurerFee" >= 0 AND "platformFee" >= 0 AND "total" = "premium" + "tax" + "insurerFee");
-- No cover without a verified premium and the insurer's own policy number and document.
ALTER TABLE "insurance_policies" ADD CONSTRAINT "insurance_policies_active_needs_policy" CHECK ("status" NOT IN ('ACTIVE', 'EXPIRED') OR ("paymentVerifiedAt" IS NOT NULL AND "policyNumber" IS NOT NULL AND "policyDocumentId" IS NOT NULL AND "issuedAt" IS NOT NULL AND "issuedById" IS NOT NULL));
ALTER TABLE "insurance_claims" ADD CONSTRAINT "insurance_claims_decision_complete" CHECK (("status" NOT IN ('APPROVED', 'PARTIALLY_APPROVED', 'SETTLED') OR ("approvedAmount" > 0 AND "decidedById" IS NOT NULL)) AND ("status" <> 'SETTLED' OR ("settlementAmount" = "approvedAmount" AND "settlementReference" IS NOT NULL AND "settledOn" IS NOT NULL)));

CREATE UNIQUE INDEX "insurance_quotes_one_selected" ON "insurance_quotes"("requestId") WHERE "status" = 'SELECTED';
-- One premium payment being checked or verified per policy, and one refund.
CREATE UNIQUE INDEX "insurance_payments_one_live" ON "insurance_payments"("policyId", "kind") WHERE "status" <> 'REJECTED';
-- One open or paid claim per incident.
CREATE UNIQUE INDEX "insurance_claims_one_per_incident" ON "insurance_claims"("policyId", "incidentDate", "incidentType") WHERE "status" NOT IN ('REJECTED', 'WITHDRAWN');

-- Permanent records.
CREATE TRIGGER insurance_events_append_only BEFORE UPDATE OR DELETE ON "insurance_events" FOR EACH ROW EXECUTE FUNCTION m1_append_only();
CREATE TRIGGER insurance_documents_append_only BEFORE UPDATE OR DELETE ON "insurance_documents" FOR EACH ROW EXECUTE FUNCTION m1_append_only();
CREATE TRIGGER insurance_requests_permanent BEFORE UPDATE OR DELETE ON "insurance_quote_requests" FOR EACH ROW EXECUTE FUNCTION m2_only_these_change('requestNumber');
CREATE TRIGGER insurance_payments_permanent BEFORE UPDATE OR DELETE ON "insurance_payments" FOR EACH ROW EXECUTE FUNCTION m2_only_these_change('paymentNumber', 'status', 'statusNote', 'decidedAt', 'decidedById');
CREATE TRIGGER insurance_claims_facts_permanent BEFORE UPDATE OR DELETE ON "insurance_claims" FOR EACH ROW
  EXECUTE FUNCTION m2_only_these_change('claimNumber', 'status', 'statusNote', 'assessedLoss', 'assessmentNote', 'assessedById', 'approvedAmount', 'decisionReason', 'decidedAt', 'decidedById',
    'settlementAmount', 'settlementReference', 'settledOn', 'settledById', 'receivedAt', 'updatedAt');
CREATE TRIGGER insurance_policies_terms_permanent BEFORE UPDATE OR DELETE ON "insurance_policies" FOR EACH ROW
  EXECUTE FUNCTION m2_only_these_change('applicationNumber', 'loanApplicationId', 'status', 'statusNote', 'infoRequest', 'coverFrom', 'coverTo', 'paymentDueBy', 'acceptedById', 'paymentVerifiedAt',
    'policyNumber', 'policyDocumentId', 'issuedAt', 'issuedById', 'cancelRequestedAt', 'cancelRequestNote', 'cancelledAt', 'cancelEffectiveOn',
    'platformFeeStatus', 'platformFeeReference', 'platformFeeNote', 'platformFeeDecidedAt', 'platformFeeDecidedById', 'updatedAt');

-- An issued policy and a paid claim are never rewritten.
CREATE OR REPLACE FUNCTION insurance_issued_policy_frozen() RETURNS trigger AS $$
BEGIN
  IF OLD."issuedAt" IS NOT NULL AND (NEW."issuedAt" IS DISTINCT FROM OLD."issuedAt" OR NEW."issuedById" IS DISTINCT FROM OLD."issuedById" OR NEW."policyNumber" IS DISTINCT FROM OLD."policyNumber"
     OR NEW."policyDocumentId" IS DISTINCT FROM OLD."policyDocumentId" OR NEW."coverFrom" IS DISTINCT FROM OLD."coverFrom" OR NEW."coverTo" IS DISTINCT FROM OLD."coverTo"
     OR NEW."paymentVerifiedAt" IS DISTINCT FROM OLD."paymentVerifiedAt") THEN
    RAISE EXCEPTION 'an issued policy cannot be changed (policy %)', OLD."id";
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER insurance_issued_policy_frozen_trg BEFORE UPDATE ON "insurance_policies" FOR EACH ROW EXECUTE FUNCTION insurance_issued_policy_frozen();

CREATE OR REPLACE FUNCTION insurance_settled_claim_frozen() RETURNS trigger AS $$
BEGIN
  IF OLD."status" = 'SETTLED' AND (to_jsonb(NEW) - ARRAY['receivedAt', 'updatedAt']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['receivedAt', 'updatedAt']) THEN
    RAISE EXCEPTION 'a settled claim cannot be changed (claim %)', OLD."id";
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER insurance_settled_claim_frozen_trg BEFORE UPDATE ON "insurance_claims" FOR EACH ROW EXECUTE FUNCTION insurance_settled_claim_frozen();
