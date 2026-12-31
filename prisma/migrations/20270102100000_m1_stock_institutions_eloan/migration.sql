-- M1: stock ledger, institutions and eLoan. Additive: new tables, new optional columns, no existing row changed.

-- CreateEnum
CREATE TYPE "StockHoldKind" AS ENUM ('LOAN_PLEDGE', 'GATE_OUT');

-- CreateEnum
CREATE TYPE "StockHoldStatus" AS ENUM ('ACTIVE', 'RELEASED', 'CONSUMED');

-- CreateEnum
CREATE TYPE "StockMovementKind" AS ENUM ('RECEIVED', 'RELEASED', 'ADJUSTMENT');

-- CreateEnum
CREATE TYPE "InstitutionType" AS ENUM ('BANK', 'INSURER');

-- CreateEnum
CREATE TYPE "InstitutionStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'INFO_REQUESTED', 'APPROVED', 'REJECTED', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "InstitutionMemberRole" AS ENUM ('MANAGER', 'APPROVER', 'PREPARER');

-- CreateEnum
CREATE TYPE "InstitutionDocumentStatus" AS ENUM ('PENDING', 'ACCEPTED', 'REJECTED');

-- CreateEnum
CREATE TYPE "FinancingStructure" AS ENUM ('CONVENTIONAL', 'ISLAMIC');

-- CreateEnum
CREATE TYPE "LoanProductStatus" AS ENUM ('DRAFT', 'ACTIVE', 'SUSPENDED', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "RepaymentType" AS ENUM ('BULLET', 'INSTALMENTS', 'CUSTOM');

-- CreateEnum
CREATE TYPE "LoanApplicationStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'UNDER_REVIEW', 'INFO_REQUESTED', 'APPROVED', 'ACCEPTED', 'REJECTED', 'WITHDRAWN', 'EXPIRED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "LoanStatus" AS ENUM ('AWAITING_DISBURSEMENT', 'DISBURSEMENT_PREPARED', 'ACTIVE', 'DEFAULTED', 'SETTLED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "LoanDocumentKind" AS ENUM ('BORROWER_DOCUMENT', 'SANCTION_LETTER', 'AGREEMENT', 'PAYMENT_PROOF', 'OTHER');

-- CreateEnum
CREATE TYPE "LoanPaymentStatus" AS ENUM ('REPORTED', 'VERIFIED', 'REJECTED', 'REVERSED');

-- CreateEnum
CREATE TYPE "LoanComponent" AS ENUM ('PRINCIPAL', 'MARKUP', 'CHARGES');

-- CreateEnum
CREATE TYPE "LoanEntryType" AS ENUM ('DISBURSEMENT', 'SCHEDULED_MARKUP', 'CHARGE', 'PAYMENT', 'WAIVER', 'REVERSAL');

-- CreateEnum
CREATE TYPE "LoanPledgeStatus" AS ENUM ('HELD', 'PLEDGED', 'RELEASED');

-- CreateEnum
CREATE TYPE "LoanStockReleaseStatus" AS ENUM ('INSTRUCTED', 'ACKNOWLEDGED');

-- CreateEnum
CREATE TYPE "LoanDisputeStatus" AS ENUM ('OPEN', 'RESOLVED');

-- AlterTable
ALTER TABLE "products" ADD COLUMN     "receiptId" TEXT;

-- AlterTable
ALTER TABLE "warehouse_profiles" ADD COLUMN     "accreditationExpiresAt" TIMESTAMP(3),
ADD COLUMN     "accreditationNumber" TEXT;

-- AlterTable
ALTER TABLE "warehouse_receipts" ADD COLUMN     "externalEwrNumber" TEXT;

-- CreateTable
CREATE TABLE "stock_holds" (
    "id" TEXT NOT NULL,
    "receiptId" TEXT NOT NULL,
    "kind" "StockHoldKind" NOT NULL,
    "quantityTons" DECIMAL(14,3) NOT NULL,
    "status" "StockHoldStatus" NOT NULL DEFAULT 'ACTIVE',
    "referenceType" TEXT NOT NULL,
    "referenceId" TEXT NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMP(3),
    "closedById" TEXT,

    CONSTRAINT "stock_holds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_movements" (
    "id" TEXT NOT NULL,
    "receiptId" TEXT NOT NULL,
    "kind" "StockMovementKind" NOT NULL,
    "quantityTons" DECIMAL(14,3) NOT NULL,
    "referenceType" TEXT NOT NULL,
    "referenceId" TEXT NOT NULL,
    "note" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_movements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "institutions" (
    "id" TEXT NOT NULL,
    "type" "InstitutionType" NOT NULL,
    "name" TEXT NOT NULL,
    "licenceNumber" TEXT NOT NULL,
    "licenceAuthority" TEXT NOT NULL,
    "licenceExpiresAt" TIMESTAMP(3) NOT NULL,
    "registrationNumber" TEXT,
    "address" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "contactName" TEXT NOT NULL,
    "contactEmail" TEXT NOT NULL,
    "contactPhone" TEXT NOT NULL,
    "offersConventional" BOOLEAN NOT NULL DEFAULT false,
    "offersIslamic" BOOLEAN NOT NULL DEFAULT false,
    "status" "InstitutionStatus" NOT NULL DEFAULT 'DRAFT',
    "statusNote" TEXT,
    "submittedAt" TIMESTAMP(3),
    "decidedAt" TIMESTAMP(3),
    "decidedById" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "institutions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "institution_members" (
    "id" TEXT NOT NULL,
    "institutionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "memberRole" "InstitutionMemberRole" NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "addedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "institution_members_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "institution_documents" (
    "id" TEXT NOT NULL,
    "institutionId" TEXT NOT NULL,
    "docType" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "s3Key" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "status" "InstitutionDocumentStatus" NOT NULL DEFAULT 'PENDING',
    "reviewNote" TEXT,
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "uploadedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removedAt" TIMESTAMP(3),

    CONSTRAINT "institution_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "loan_products" (
    "id" TEXT NOT NULL,
    "institutionId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "structure" "FinancingStructure" NOT NULL,
    "islamicMode" TEXT,
    "status" "LoanProductStatus" NOT NULL DEFAULT 'DRAFT',
    "version" INTEGER NOT NULL DEFAULT 1,
    "eligibleRoles" TEXT[],
    "eligibleCommodities" TEXT[],
    "minAmount" DECIMAL(16,2) NOT NULL,
    "maxAmount" DECIMAL(16,2) NOT NULL,
    "financingPct" DECIMAL(5,2) NOT NULL,
    "minTenureMonths" INTEGER NOT NULL,
    "maxTenureMonths" INTEGER NOT NULL,
    "annualRatePct" DECIMAL(7,4) NOT NULL,
    "repaymentType" "RepaymentType" NOT NULL,
    "instalmentEveryMonths" INTEGER,
    "processingFeePct" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "processingFeeFixed" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "otherCharges" JSONB,
    "eligibilityCriteria" TEXT,
    "requiredDocuments" TEXT[],
    "earlySettlementTerms" TEXT,
    "lateChargeTerms" TEXT,
    "insuranceRequired" BOOLEAN NOT NULL DEFAULT false,
    "insuranceTerms" TEXT,
    "requiresVerifiedWarehouse" BOOLEAN NOT NULL DEFAULT true,
    "requiresAccreditedWarehouse" BOOLEAN NOT NULL DEFAULT false,
    "requiresEwr" BOOLEAN NOT NULL DEFAULT false,
    "maxPriceAgeDays" INTEGER,
    "createdById" TEXT NOT NULL,
    "publishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "loan_products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "loan_applications" (
    "id" TEXT NOT NULL,
    "applicationSeq" SERIAL NOT NULL,
    "applicationNumber" TEXT NOT NULL,
    "borrowerId" TEXT NOT NULL,
    "institutionId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "productVersion" INTEGER NOT NULL,
    "productSnapshot" JSONB NOT NULL,
    "receiptId" TEXT NOT NULL,
    "status" "LoanApplicationStatus" NOT NULL DEFAULT 'DRAFT',
    "clientRequestId" TEXT,
    "collateralTons" DECIMAL(14,3) NOT NULL,
    "assessedPricePerTon" DECIMAL(14,2) NOT NULL,
    "assessedPriceDate" TIMESTAMP(3) NOT NULL,
    "assessedValue" DECIMAL(16,2) NOT NULL,
    "eligibleAmount" DECIMAL(16,2) NOT NULL,
    "requestedAmount" DECIMAL(16,2) NOT NULL,
    "requestedTenureMonths" INTEGER NOT NULL,
    "purpose" TEXT NOT NULL,
    "declarationAt" TIMESTAMP(3),
    "kycConsentAt" TIMESTAMP(3),
    "submittedAt" TIMESTAMP(3),
    "bankPricePerTon" DECIMAL(14,2),
    "approvedAmount" DECIMAL(16,2),
    "approvedTenureMonths" INTEGER,
    "approvedTerms" JSONB,
    "approvalValidUntil" TIMESTAMP(3),
    "decidedAt" TIMESTAMP(3),
    "decidedById" TEXT,
    "decisionNote" TEXT,
    "agreementDocumentId" TEXT,
    "acceptedAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "loan_applications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "loan_documents" (
    "id" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "paymentId" TEXT,
    "kind" "LoanDocumentKind" NOT NULL,
    "label" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "s3Key" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "uploadedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removedAt" TIMESTAMP(3),

    CONSTRAINT "loan_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "loan_events" (
    "id" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "actorId" TEXT,
    "actorParty" TEXT NOT NULL,
    "note" TEXT,
    "data" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "loan_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "loans" (
    "id" TEXT NOT NULL,
    "loanSeq" SERIAL NOT NULL,
    "loanNumber" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "borrowerId" TEXT NOT NULL,
    "institutionId" TEXT NOT NULL,
    "principal" DECIMAL(16,2) NOT NULL,
    "status" "LoanStatus" NOT NULL DEFAULT 'AWAITING_DISBURSEMENT',
    "disbursementDate" TIMESTAMP(3),
    "disbursementReference" TEXT,
    "disbursementMethod" TEXT,
    "insuranceReference" TEXT,
    "disbursementPreparedById" TEXT,
    "disbursementPreparedAt" TIMESTAMP(3),
    "disbursementConfirmedById" TEXT,
    "disbursementConfirmedAt" TIMESTAMP(3),
    "borrowerConfirmedAt" TIMESTAMP(3),
    "startDate" TIMESTAMP(3),
    "maturityDate" TIMESTAMP(3),
    "defaultedAt" TIMESTAMP(3),
    "defaultReason" TEXT,
    "settlementPreparedById" TEXT,
    "settlementPreparedAt" TIMESTAMP(3),
    "settlementReference" TEXT,
    "settlementConfirmedById" TEXT,
    "settledAt" TIMESTAMP(3),
    "settlementS3Key" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "loans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "loan_schedule_items" (
    "id" TEXT NOT NULL,
    "loanId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "dueDate" TIMESTAMP(3) NOT NULL,
    "principal" DECIMAL(16,2) NOT NULL,
    "markup" DECIMAL(16,2) NOT NULL,
    "charges" DECIMAL(16,2) NOT NULL DEFAULT 0,

    CONSTRAINT "loan_schedule_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "loan_payments" (
    "id" TEXT NOT NULL,
    "paymentSeq" SERIAL NOT NULL,
    "paymentNumber" TEXT NOT NULL,
    "loanId" TEXT NOT NULL,
    "amount" DECIMAL(16,2) NOT NULL,
    "paidOn" TIMESTAMP(3) NOT NULL,
    "reference" TEXT NOT NULL,
    "note" TEXT,
    "status" "LoanPaymentStatus" NOT NULL DEFAULT 'REPORTED',
    "reportedById" TEXT NOT NULL,
    "reportedByBank" BOOLEAN NOT NULL DEFAULT false,
    "clientRequestId" TEXT,
    "principalPart" DECIMAL(16,2),
    "markupPart" DECIMAL(16,2),
    "chargesPart" DECIMAL(16,2),
    "verifiedById" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "closedReason" TEXT,
    "closedById" TEXT,
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "loan_payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "loan_ledger_entries" (
    "id" TEXT NOT NULL,
    "entrySeq" SERIAL NOT NULL,
    "loanId" TEXT NOT NULL,
    "type" "LoanEntryType" NOT NULL,
    "component" "LoanComponent" NOT NULL,
    "amount" DECIMAL(16,2) NOT NULL,
    "description" TEXT NOT NULL,
    "reference" TEXT,
    "paymentId" TEXT,
    "reversesId" TEXT,
    "effectiveOn" TIMESTAMP(3) NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "loan_ledger_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "loan_pledges" (
    "id" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "receiptId" TEXT NOT NULL,
    "warehouseId" TEXT NOT NULL,
    "holdId" TEXT NOT NULL,
    "quantityTons" DECIMAL(14,3) NOT NULL,
    "status" "LoanPledgeStatus" NOT NULL DEFAULT 'HELD',
    "acknowledgedById" TEXT,
    "acknowledgedAt" TIMESTAMP(3),
    "releasedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "loan_pledges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "loan_pledge_events" (
    "id" TEXT NOT NULL,
    "pledgeId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "tonsBefore" DECIMAL(14,3) NOT NULL,
    "tonsAfter" DECIMAL(14,3) NOT NULL,
    "actorId" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "loan_pledge_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "loan_stock_releases" (
    "id" TEXT NOT NULL,
    "releaseSeq" SERIAL NOT NULL,
    "releaseNumber" TEXT NOT NULL,
    "pledgeId" TEXT NOT NULL,
    "quantityTons" DECIMAL(14,3) NOT NULL,
    "isFinal" BOOLEAN NOT NULL DEFAULT false,
    "status" "LoanStockReleaseStatus" NOT NULL DEFAULT 'INSTRUCTED',
    "instructedById" TEXT NOT NULL,
    "instructedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "note" TEXT,
    "acknowledgedById" TEXT,
    "acknowledgedAt" TIMESTAMP(3),

    CONSTRAINT "loan_stock_releases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "loan_disputes" (
    "id" TEXT NOT NULL,
    "loanId" TEXT NOT NULL,
    "raisedById" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "status" "LoanDisputeStatus" NOT NULL DEFAULT 'OPEN',
    "resolution" TEXT,
    "resolvedById" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "loan_disputes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reminder_logs" (
    "key" TEXT NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reminder_logs_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX "stock_holds_receiptId_status_idx" ON "stock_holds"("receiptId", "status");

-- CreateIndex
CREATE INDEX "stock_holds_referenceType_referenceId_idx" ON "stock_holds"("referenceType", "referenceId");

-- CreateIndex
CREATE INDEX "stock_movements_receiptId_createdAt_idx" ON "stock_movements"("receiptId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "stock_movements_kind_referenceType_referenceId_key" ON "stock_movements"("kind", "referenceType", "referenceId");

-- CreateIndex
CREATE INDEX "institutions_type_status_idx" ON "institutions"("type", "status");

-- CreateIndex
CREATE UNIQUE INDEX "institutions_type_licenceNumber_key" ON "institutions"("type", "licenceNumber");

-- CreateIndex
CREATE UNIQUE INDEX "institution_members_userId_key" ON "institution_members"("userId");

-- CreateIndex
CREATE INDEX "institution_members_institutionId_idx" ON "institution_members"("institutionId");

-- CreateIndex
CREATE INDEX "institution_documents_institutionId_idx" ON "institution_documents"("institutionId");

-- CreateIndex
CREATE INDEX "loan_products_institutionId_status_idx" ON "loan_products"("institutionId", "status");

-- CreateIndex
CREATE INDEX "loan_products_status_idx" ON "loan_products"("status");

-- CreateIndex
CREATE UNIQUE INDEX "loan_applications_applicationSeq_key" ON "loan_applications"("applicationSeq");

-- CreateIndex
CREATE UNIQUE INDEX "loan_applications_applicationNumber_key" ON "loan_applications"("applicationNumber");

-- CreateIndex
CREATE INDEX "loan_applications_borrowerId_status_idx" ON "loan_applications"("borrowerId", "status");

-- CreateIndex
CREATE INDEX "loan_applications_institutionId_status_idx" ON "loan_applications"("institutionId", "status");

-- CreateIndex
CREATE INDEX "loan_applications_receiptId_idx" ON "loan_applications"("receiptId");

-- CreateIndex
CREATE UNIQUE INDEX "loan_applications_borrowerId_clientRequestId_key" ON "loan_applications"("borrowerId", "clientRequestId");

-- CreateIndex
CREATE INDEX "loan_documents_applicationId_idx" ON "loan_documents"("applicationId");

-- CreateIndex
CREATE INDEX "loan_documents_paymentId_idx" ON "loan_documents"("paymentId");

-- CreateIndex
CREATE INDEX "loan_events_applicationId_createdAt_idx" ON "loan_events"("applicationId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "loans_loanSeq_key" ON "loans"("loanSeq");

-- CreateIndex
CREATE UNIQUE INDEX "loans_loanNumber_key" ON "loans"("loanNumber");

-- CreateIndex
CREATE UNIQUE INDEX "loans_applicationId_key" ON "loans"("applicationId");

-- CreateIndex
CREATE INDEX "loans_borrowerId_status_idx" ON "loans"("borrowerId", "status");

-- CreateIndex
CREATE INDEX "loans_institutionId_status_idx" ON "loans"("institutionId", "status");

-- CreateIndex
CREATE INDEX "loan_schedule_items_dueDate_idx" ON "loan_schedule_items"("dueDate");

-- CreateIndex
CREATE UNIQUE INDEX "loan_schedule_items_loanId_number_key" ON "loan_schedule_items"("loanId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "loan_payments_paymentSeq_key" ON "loan_payments"("paymentSeq");

-- CreateIndex
CREATE UNIQUE INDEX "loan_payments_paymentNumber_key" ON "loan_payments"("paymentNumber");

-- CreateIndex
CREATE INDEX "loan_payments_loanId_status_idx" ON "loan_payments"("loanId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "loan_payments_loanId_clientRequestId_key" ON "loan_payments"("loanId", "clientRequestId");

-- CreateIndex
CREATE UNIQUE INDEX "loan_ledger_entries_entrySeq_key" ON "loan_ledger_entries"("entrySeq");

-- CreateIndex
CREATE UNIQUE INDEX "loan_ledger_entries_reversesId_key" ON "loan_ledger_entries"("reversesId");

-- CreateIndex
CREATE INDEX "loan_ledger_entries_loanId_createdAt_idx" ON "loan_ledger_entries"("loanId", "createdAt");

-- CreateIndex
CREATE INDEX "loan_ledger_entries_paymentId_idx" ON "loan_ledger_entries"("paymentId");

-- CreateIndex
CREATE UNIQUE INDEX "loan_pledges_applicationId_key" ON "loan_pledges"("applicationId");

-- CreateIndex
CREATE INDEX "loan_pledges_receiptId_status_idx" ON "loan_pledges"("receiptId", "status");

-- CreateIndex
CREATE INDEX "loan_pledges_warehouseId_status_idx" ON "loan_pledges"("warehouseId", "status");

-- CreateIndex
CREATE INDEX "loan_pledge_events_pledgeId_createdAt_idx" ON "loan_pledge_events"("pledgeId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "loan_stock_releases_releaseSeq_key" ON "loan_stock_releases"("releaseSeq");

-- CreateIndex
CREATE UNIQUE INDEX "loan_stock_releases_releaseNumber_key" ON "loan_stock_releases"("releaseNumber");

-- CreateIndex
CREATE INDEX "loan_stock_releases_pledgeId_status_idx" ON "loan_stock_releases"("pledgeId", "status");

-- CreateIndex
CREATE INDEX "loan_disputes_loanId_idx" ON "loan_disputes"("loanId");

-- CreateIndex
CREATE INDEX "loan_disputes_status_idx" ON "loan_disputes"("status");

-- CreateIndex
CREATE INDEX "products_receiptId_idx" ON "products"("receiptId");

-- AddForeignKey
ALTER TABLE "products" ADD CONSTRAINT "products_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "warehouse_receipts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_holds" ADD CONSTRAINT "stock_holds_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "warehouse_receipts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "warehouse_receipts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "institution_members" ADD CONSTRAINT "institution_members_institutionId_fkey" FOREIGN KEY ("institutionId") REFERENCES "institutions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "institution_members" ADD CONSTRAINT "institution_members_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "institution_documents" ADD CONSTRAINT "institution_documents_institutionId_fkey" FOREIGN KEY ("institutionId") REFERENCES "institutions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loan_products" ADD CONSTRAINT "loan_products_institutionId_fkey" FOREIGN KEY ("institutionId") REFERENCES "institutions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loan_applications" ADD CONSTRAINT "loan_applications_borrowerId_fkey" FOREIGN KEY ("borrowerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loan_applications" ADD CONSTRAINT "loan_applications_institutionId_fkey" FOREIGN KEY ("institutionId") REFERENCES "institutions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loan_applications" ADD CONSTRAINT "loan_applications_productId_fkey" FOREIGN KEY ("productId") REFERENCES "loan_products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loan_applications" ADD CONSTRAINT "loan_applications_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "warehouse_receipts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loan_documents" ADD CONSTRAINT "loan_documents_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "loan_applications"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loan_documents" ADD CONSTRAINT "loan_documents_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "loan_payments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loan_events" ADD CONSTRAINT "loan_events_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "loan_applications"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loans" ADD CONSTRAINT "loans_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "loan_applications"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loans" ADD CONSTRAINT "loans_borrowerId_fkey" FOREIGN KEY ("borrowerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loans" ADD CONSTRAINT "loans_institutionId_fkey" FOREIGN KEY ("institutionId") REFERENCES "institutions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loan_schedule_items" ADD CONSTRAINT "loan_schedule_items_loanId_fkey" FOREIGN KEY ("loanId") REFERENCES "loans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loan_payments" ADD CONSTRAINT "loan_payments_loanId_fkey" FOREIGN KEY ("loanId") REFERENCES "loans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loan_ledger_entries" ADD CONSTRAINT "loan_ledger_entries_loanId_fkey" FOREIGN KEY ("loanId") REFERENCES "loans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loan_pledges" ADD CONSTRAINT "loan_pledges_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "loan_applications"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loan_pledges" ADD CONSTRAINT "loan_pledges_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "warehouse_receipts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loan_pledges" ADD CONSTRAINT "loan_pledges_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "warehouse_profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loan_pledge_events" ADD CONSTRAINT "loan_pledge_events_pledgeId_fkey" FOREIGN KEY ("pledgeId") REFERENCES "loan_pledges"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loan_stock_releases" ADD CONSTRAINT "loan_stock_releases_pledgeId_fkey" FOREIGN KEY ("pledgeId") REFERENCES "loan_pledges"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loan_disputes" ADD CONSTRAINT "loan_disputes_loanId_fkey" FOREIGN KEY ("loanId") REFERENCES "loans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ─── Rules that schema.prisma cannot express ─────────────────────────────────
-- One live loan pledge per receipt, and one live hold per source record.
CREATE UNIQUE INDEX "stock_holds_one_live_pledge" ON "stock_holds"("receiptId") WHERE "kind" = 'LOAN_PLEDGE' AND "status" = 'ACTIVE';
CREATE UNIQUE INDEX "stock_holds_one_live_per_reference" ON "stock_holds"("referenceType", "referenceId") WHERE "status" = 'ACTIVE';
ALTER TABLE "stock_holds" ADD CONSTRAINT "stock_holds_quantity_positive" CHECK ("quantityTons" > 0);
-- The same bank reference cannot be counted twice on one loan.
CREATE UNIQUE INDEX "loan_payments_one_live_reference" ON "loan_payments"("loanId", lower("reference")) WHERE "status" IN ('REPORTED', 'VERIFIED');
ALTER TABLE "loan_payments" ADD CONSTRAINT "loan_payments_amount_positive" CHECK ("amount" > 0);
-- One final release instruction per pledge.
CREATE UNIQUE INDEX "loan_stock_releases_one_final" ON "loan_stock_releases"("pledgeId") WHERE "isFinal";
ALTER TABLE "loan_stock_releases" ADD CONSTRAINT "loan_stock_releases_quantity_positive" CHECK ("quantityTons" > 0);

-- Append-only history.
CREATE OR REPLACE FUNCTION m1_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% rows are permanent and cannot be changed or deleted', TG_TABLE_NAME;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER stock_movements_append_only BEFORE UPDATE OR DELETE ON "stock_movements" FOR EACH ROW EXECUTE FUNCTION m1_append_only();
CREATE TRIGGER loan_events_append_only BEFORE UPDATE OR DELETE ON "loan_events" FOR EACH ROW EXECUTE FUNCTION m1_append_only();
CREATE TRIGGER loan_ledger_entries_append_only BEFORE UPDATE OR DELETE ON "loan_ledger_entries" FOR EACH ROW EXECUTE FUNCTION m1_append_only();
CREATE TRIGGER loan_pledge_events_append_only BEFORE UPDATE OR DELETE ON "loan_pledge_events" FOR EACH ROW EXECUTE FUNCTION m1_append_only();

-- The bank's approved terms are frozen once given; the product terms are frozen once submitted.
CREATE OR REPLACE FUNCTION loan_applications_terms_immutable() RETURNS trigger AS $$
BEGIN
  IF OLD."approvedTerms" IS NOT NULL AND (NEW."approvedTerms" IS DISTINCT FROM OLD."approvedTerms"
     OR NEW."approvedAmount" IS DISTINCT FROM OLD."approvedAmount" OR NEW."approvedTenureMonths" IS DISTINCT FROM OLD."approvedTenureMonths") THEN
    RAISE EXCEPTION 'approved loan terms cannot be changed (application %)', OLD."id";
  END IF;
  IF OLD."submittedAt" IS NOT NULL AND NEW."productSnapshot" IS DISTINCT FROM OLD."productSnapshot" THEN
    RAISE EXCEPTION 'product terms of a submitted application cannot be changed (application %)', OLD."id";
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER loan_applications_terms_immutable_trg BEFORE UPDATE ON "loan_applications" FOR EACH ROW EXECUTE FUNCTION loan_applications_terms_immutable();

-- A confirmed disbursement, and the schedule that goes with it, cannot be rewritten.
CREATE OR REPLACE FUNCTION loans_disbursement_immutable() RETURNS trigger AS $$
BEGIN
  IF NEW."principal" IS DISTINCT FROM OLD."principal" THEN
    RAISE EXCEPTION 'loan principal cannot be changed (loan %)', OLD."id";
  END IF;
  IF OLD."disbursementConfirmedAt" IS NOT NULL AND (NEW."disbursementConfirmedAt" IS DISTINCT FROM OLD."disbursementConfirmedAt"
     OR NEW."disbursementDate" IS DISTINCT FROM OLD."disbursementDate" OR NEW."disbursementReference" IS DISTINCT FROM OLD."disbursementReference"
     OR NEW."disbursementPreparedById" IS DISTINCT FROM OLD."disbursementPreparedById" OR NEW."disbursementConfirmedById" IS DISTINCT FROM OLD."disbursementConfirmedById") THEN
    RAISE EXCEPTION 'a confirmed disbursement cannot be changed (loan %)', OLD."id";
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER loans_disbursement_immutable_trg BEFORE UPDATE ON "loans" FOR EACH ROW EXECUTE FUNCTION loans_disbursement_immutable();

CREATE OR REPLACE FUNCTION loan_schedule_frozen() RETURNS trigger AS $$
DECLARE target TEXT := CASE WHEN TG_OP = 'DELETE' THEN OLD."loanId" ELSE NEW."loanId" END;
BEGIN
  IF EXISTS (SELECT 1 FROM "loans" WHERE "id" = target AND "disbursementConfirmedAt" IS NOT NULL) THEN
    RAISE EXCEPTION 'the repayment schedule is frozen once the disbursement is confirmed (loan %)', target;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER loan_schedule_frozen_trg BEFORE INSERT OR UPDATE OR DELETE ON "loan_schedule_items" FOR EACH ROW EXECUTE FUNCTION loan_schedule_frozen();

-- What was paid never changes; only its review status does.
CREATE OR REPLACE FUNCTION loan_payments_facts_immutable() RETURNS trigger AS $$
BEGIN
  IF NEW."loanId" IS DISTINCT FROM OLD."loanId" OR NEW."amount" IS DISTINCT FROM OLD."amount" OR NEW."paidOn" IS DISTINCT FROM OLD."paidOn" OR NEW."reference" IS DISTINCT FROM OLD."reference"
     OR (OLD."verifiedAt" IS NOT NULL AND (NEW."principalPart" IS DISTINCT FROM OLD."principalPart" OR NEW."markupPart" IS DISTINCT FROM OLD."markupPart" OR NEW."chargesPart" IS DISTINCT FROM OLD."chargesPart")) THEN
    RAISE EXCEPTION 'the details of a recorded payment cannot be changed (payment %)', OLD."id";
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER loan_payments_facts_immutable_trg BEFORE UPDATE ON "loan_payments" FOR EACH ROW EXECUTE FUNCTION loan_payments_facts_immutable();
