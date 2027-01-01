-- M2 eAuction: laboratory certificates for warehouse lots, auctions, bids, awards, deposit records and quality cases.
-- Additive only: new types, tables, nullable or defaulted columns, indexes and triggers. No existing row is changed
-- except the new "auctionRequired" flag, which is set for the suggested measurements of the seeded crops.

-- CreateEnum
CREATE TYPE "LotCertificateStatus" AS ENUM ('VALID', 'SUSPENDED', 'REVOKED');

-- CreateEnum
CREATE TYPE "AuctionType" AS ENUM ('SELLER', 'PROCUREMENT');

-- CreateEnum
CREATE TYPE "AuctionStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'REJECTED', 'SCHEDULED', 'LIVE', 'CLOSED', 'AWARDED', 'PARTIALLY_AWARDED', 'UNSUCCESSFUL', 'CANCELLED');

-- CreateEnum
CREATE TYPE "AuctionAwardStatus" AS ENUM ('CONFIRMED', 'VOIDED');

-- CreateEnum
CREATE TYPE "AuctionDepositStatus" AS ENUM ('REPORTED', 'VERIFIED', 'REJECTED', 'REFUND_DUE', 'REFUNDED', 'FORFEIT_DUE', 'FORFEITED', 'ADJUSTED');

-- CreateEnum
CREATE TYPE "QualityCaseStatus" AS ENUM ('INSPECTION', 'DISCREPANCY', 'VERIFICATION', 'UNDER_REVIEW', 'WITHIN_TOLERANCE', 'RESOLVED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "QualityCaseDecision" AS ENUM ('ACCEPT', 'ADJUST', 'VOID');

-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'AUCTION_UPDATE';

-- AlterEnum
ALTER TYPE "StockHoldKind" ADD VALUE 'AUCTION';

-- AlterTable
ALTER TABLE "crop_metrics" ADD COLUMN     "auctionRequired" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "products" ADD COLUMN     "auctionId" TEXT;

-- AlterTable
ALTER TABLE "gate_out_passes" ADD COLUMN     "auctionAwardId" TEXT;

-- AlterTable
ALTER TABLE "testing_requests" ADD COLUMN     "receiptId" TEXT;

-- CreateTable
CREATE TABLE "lot_certificates" (
    "id" TEXT NOT NULL,
    "certificateSeq" SERIAL NOT NULL,
    "certificateNumber" TEXT,
    "receiptId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "reportVersion" INTEGER NOT NULL,
    "labId" TEXT NOT NULL,
    "labName" TEXT NOT NULL,
    "labAccreditations" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "cropId" TEXT NOT NULL,
    "variety" TEXT NOT NULL,
    "stageName" TEXT,
    "certifiedTons" DECIMAL(14,3) NOT NULL,
    "results" JSONB NOT NULL,
    "sampledAt" TIMESTAMP(3) NOT NULL,
    "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "validUntil" TIMESTAMP(3) NOT NULL,
    "status" "LotCertificateStatus" NOT NULL DEFAULT 'VALID',
    "statusReason" TEXT,
    "statusChangedAt" TIMESTAMP(3),
    "statusChangedById" TEXT,

    CONSTRAINT "lot_certificates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "auctions" (
    "id" TEXT NOT NULL,
    "auctionSeq" SERIAL NOT NULL,
    "auctionNumber" TEXT,
    "clientRequestId" TEXT,
    "type" "AuctionType" NOT NULL,
    "status" "AuctionStatus" NOT NULL DEFAULT 'DRAFT',
    "creatorId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "cropId" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "variety" TEXT,
    "stageName" TEXT,
    "unit" TEXT NOT NULL,
    "quantity" DECIMAL(14,3) NOT NULL,
    "quantityTons" DECIMAL(14,3) NOT NULL,
    "locationCity" TEXT NOT NULL,
    "locationProvince" TEXT NOT NULL,
    "receiptId" TEXT,
    "certificateId" TEXT,
    "deliveryTerms" TEXT,
    "deliveryBy" TIMESTAMP(3) NOT NULL,
    "transportBy" TEXT NOT NULL,
    "paymentTerms" JSONB NOT NULL,
    "conditions" TEXT,
    "openingPrice" DECIMAL(14,2) NOT NULL,
    "reservePrice" DECIMAL(14,2),
    "limitPrice" DECIMAL(14,2),
    "increment" DECIMAL(14,2) NOT NULL,
    "allowPartial" BOOLEAN NOT NULL DEFAULT false,
    "minBidQuantity" DECIMAL(14,3),
    "startsAt" TIMESTAMP(3) NOT NULL,
    "closesAt" TIMESTAMP(3) NOT NULL,
    "scheduledCloseAt" TIMESTAMP(3) NOT NULL,
    "extensionWindowSec" INTEGER NOT NULL DEFAULT 0,
    "extensionSec" INTEGER NOT NULL DEFAULT 0,
    "maxExtensions" INTEGER,
    "extensionCount" INTEGER NOT NULL DEFAULT 0,
    "tolerances" JSONB NOT NULL,
    "requirements" JSONB,
    "inspectionDays" INTEGER NOT NULL,
    "participantDeposit" DECIMAL(14,2),
    "creatorDeposit" DECIMAL(14,2),
    "rules" JSONB,
    "bidSeq" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 0,
    "submittedAt" TIMESTAMP(3),
    "reviewedAt" TIMESTAMP(3),
    "reviewedById" TEXT,
    "reviewNote" TEXT,
    "startedAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "decideBy" TIMESTAMP(3),
    "outcomeNote" TEXT,
    "cancelReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "auctions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "auction_participants" (
    "id" TEXT NOT NULL,
    "auctionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "rulesAcceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "blockedAt" TIMESTAMP(3),
    "blockedReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "auction_participants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "auction_bids" (
    "id" TEXT NOT NULL,
    "auctionId" TEXT NOT NULL,
    "participantId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "price" DECIMAL(14,2) NOT NULL,
    "quantity" DECIMAL(14,3) NOT NULL,
    "quantityTons" DECIMAL(14,3) NOT NULL,
    "acceptsPartial" BOOLEAN NOT NULL DEFAULT false,
    "receiptId" TEXT,
    "certificateId" TEXT,
    "note" TEXT,
    "clientRequestId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voidedAt" TIMESTAMP(3),
    "voidedById" TEXT,
    "voidReason" TEXT,

    CONSTRAINT "auction_bids_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "auction_events" (
    "id" TEXT NOT NULL,
    "auctionId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "actorId" TEXT,
    "isPublic" BOOLEAN NOT NULL DEFAULT false,
    "note" TEXT,
    "data" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "auction_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "auction_awards" (
    "id" TEXT NOT NULL,
    "awardSeq" SERIAL NOT NULL,
    "awardNumber" TEXT,
    "auctionId" TEXT NOT NULL,
    "participantId" TEXT NOT NULL,
    "bidId" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "buyerId" TEXT NOT NULL,
    "receiptId" TEXT NOT NULL,
    "certificateId" TEXT NOT NULL,
    "orderId" TEXT,
    "quantity" DECIMAL(14,3) NOT NULL,
    "quantityTons" DECIMAL(14,3) NOT NULL,
    "price" DECIMAL(14,2) NOT NULL,
    "amount" DECIMAL(16,2) NOT NULL,
    "reason" TEXT,
    "status" "AuctionAwardStatus" NOT NULL DEFAULT 'CONFIRMED',
    "problemById" TEXT,
    "problemNote" TEXT,
    "problemAt" TIMESTAMP(3),
    "voidedAt" TIMESTAMP(3),
    "voidedById" TEXT,
    "voidReason" TEXT,
    "faultParty" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "auction_awards_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "auction_deposits" (
    "id" TEXT NOT NULL,
    "depositSeq" SERIAL NOT NULL,
    "depositNumber" TEXT,
    "auctionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "institutionId" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "paidOn" TIMESTAMP(3) NOT NULL,
    "reference" TEXT NOT NULL,
    "proofKey" TEXT NOT NULL,
    "proofName" TEXT NOT NULL,
    "status" "AuctionDepositStatus" NOT NULL DEFAULT 'REPORTED',
    "statusNote" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "verifiedById" TEXT,
    "outcomeAt" TIMESTAMP(3),
    "outcomeById" TEXT,
    "outcomeReference" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "auction_deposits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quality_cases" (
    "id" TEXT NOT NULL,
    "caseSeq" SERIAL NOT NULL,
    "caseNumber" TEXT,
    "awardId" TEXT NOT NULL,
    "openedById" TEXT NOT NULL,
    "status" "QualityCaseStatus" NOT NULL DEFAULT 'INSPECTION',
    "note" TEXT,
    "inspectionRequestId" TEXT NOT NULL,
    "comparison" JSONB,
    "beyondTolerance" BOOLEAN,
    "verificationRequestId" TEXT,
    "verificationComparison" JSONB,
    "verificationBeyond" BOOLEAN,
    "respondBy" TIMESTAMP(3),
    "sellerResponse" TEXT,
    "sellerRespondedAt" TIMESTAMP(3),
    "decision" "QualityCaseDecision",
    "decisionNote" TEXT,
    "adjustmentAmount" DECIMAL(14,2),
    "buyerAgreedAt" TIMESTAMP(3),
    "sellerAgreedAt" TIMESTAMP(3),
    "decidedAt" TIMESTAMP(3),
    "decidedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "quality_cases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quality_case_evidence" (
    "id" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "uploadedById" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "s3Key" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "quality_case_evidence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quality_case_events" (
    "id" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "actorId" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "quality_case_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "auction_suspensions" (
    "userId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "auction_suspensions_pkey" PRIMARY KEY ("userId")
);

-- CreateIndex
CREATE UNIQUE INDEX "lot_certificates_certificateSeq_key" ON "lot_certificates"("certificateSeq");

-- CreateIndex
CREATE UNIQUE INDEX "lot_certificates_certificateNumber_key" ON "lot_certificates"("certificateNumber");

-- CreateIndex
CREATE INDEX "lot_certificates_receiptId_status_idx" ON "lot_certificates"("receiptId", "status");

-- CreateIndex
CREATE INDEX "lot_certificates_labId_idx" ON "lot_certificates"("labId");

-- CreateIndex
CREATE UNIQUE INDEX "lot_certificates_requestId_reportVersion_key" ON "lot_certificates"("requestId", "reportVersion");

-- CreateIndex
CREATE UNIQUE INDEX "auctions_auctionSeq_key" ON "auctions"("auctionSeq");

-- CreateIndex
CREATE UNIQUE INDEX "auctions_auctionNumber_key" ON "auctions"("auctionNumber");

-- CreateIndex
CREATE INDEX "auctions_status_startsAt_idx" ON "auctions"("status", "startsAt");

-- CreateIndex
CREATE INDEX "auctions_status_closesAt_idx" ON "auctions"("status", "closesAt");

-- CreateIndex
CREATE INDEX "auctions_creatorId_status_idx" ON "auctions"("creatorId", "status");

-- CreateIndex
CREATE INDEX "auctions_receiptId_idx" ON "auctions"("receiptId");

-- CreateIndex
CREATE INDEX "auctions_certificateId_idx" ON "auctions"("certificateId");

-- CreateIndex
CREATE UNIQUE INDEX "auctions_creatorId_clientRequestId_key" ON "auctions"("creatorId", "clientRequestId");

-- CreateIndex
CREATE INDEX "auction_participants_userId_idx" ON "auction_participants"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "auction_participants_auctionId_userId_key" ON "auction_participants"("auctionId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "auction_participants_auctionId_number_key" ON "auction_participants"("auctionId", "number");

-- CreateIndex
CREATE INDEX "auction_bids_participantId_seq_idx" ON "auction_bids"("participantId", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "auction_bids_auctionId_seq_key" ON "auction_bids"("auctionId", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "auction_bids_participantId_clientRequestId_key" ON "auction_bids"("participantId", "clientRequestId");

-- CreateIndex
CREATE INDEX "auction_events_auctionId_createdAt_idx" ON "auction_events"("auctionId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "auction_awards_awardSeq_key" ON "auction_awards"("awardSeq");

-- CreateIndex
CREATE UNIQUE INDEX "auction_awards_awardNumber_key" ON "auction_awards"("awardNumber");

-- CreateIndex
CREATE UNIQUE INDEX "auction_awards_orderId_key" ON "auction_awards"("orderId");

-- CreateIndex
CREATE INDEX "auction_awards_sellerId_idx" ON "auction_awards"("sellerId");

-- CreateIndex
CREATE INDEX "auction_awards_buyerId_idx" ON "auction_awards"("buyerId");

-- CreateIndex
CREATE UNIQUE INDEX "auction_awards_auctionId_participantId_key" ON "auction_awards"("auctionId", "participantId");

-- CreateIndex
CREATE UNIQUE INDEX "auction_deposits_depositSeq_key" ON "auction_deposits"("depositSeq");

-- CreateIndex
CREATE UNIQUE INDEX "auction_deposits_depositNumber_key" ON "auction_deposits"("depositNumber");

-- CreateIndex
CREATE INDEX "auction_deposits_auctionId_userId_idx" ON "auction_deposits"("auctionId", "userId");

-- CreateIndex
CREATE INDEX "auction_deposits_institutionId_status_idx" ON "auction_deposits"("institutionId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "quality_cases_caseSeq_key" ON "quality_cases"("caseSeq");

-- CreateIndex
CREATE UNIQUE INDEX "quality_cases_caseNumber_key" ON "quality_cases"("caseNumber");

-- CreateIndex
CREATE UNIQUE INDEX "quality_cases_inspectionRequestId_key" ON "quality_cases"("inspectionRequestId");

-- CreateIndex
CREATE UNIQUE INDEX "quality_cases_verificationRequestId_key" ON "quality_cases"("verificationRequestId");

-- CreateIndex
CREATE INDEX "quality_cases_awardId_status_idx" ON "quality_cases"("awardId", "status");

-- CreateIndex
CREATE INDEX "quality_cases_status_idx" ON "quality_cases"("status");

-- CreateIndex
CREATE INDEX "quality_case_evidence_caseId_idx" ON "quality_case_evidence"("caseId");

-- CreateIndex
CREATE INDEX "quality_case_events_caseId_createdAt_idx" ON "quality_case_events"("caseId", "createdAt");

-- AddForeignKey
ALTER TABLE "testing_requests" ADD CONSTRAINT "testing_requests_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "warehouse_receipts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lot_certificates" ADD CONSTRAINT "lot_certificates_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "warehouse_receipts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lot_certificates" ADD CONSTRAINT "lot_certificates_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "testing_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lot_certificates" ADD CONSTRAINT "lot_certificates_labId_fkey" FOREIGN KEY ("labId") REFERENCES "testing_agency_profiles"("userId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auctions" ADD CONSTRAINT "auctions_creatorId_fkey" FOREIGN KEY ("creatorId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auctions" ADD CONSTRAINT "auctions_receiptId_fkey" FOREIGN KEY ("receiptId") REFERENCES "warehouse_receipts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auctions" ADD CONSTRAINT "auctions_certificateId_fkey" FOREIGN KEY ("certificateId") REFERENCES "lot_certificates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auction_participants" ADD CONSTRAINT "auction_participants_auctionId_fkey" FOREIGN KEY ("auctionId") REFERENCES "auctions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auction_participants" ADD CONSTRAINT "auction_participants_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auction_bids" ADD CONSTRAINT "auction_bids_auctionId_fkey" FOREIGN KEY ("auctionId") REFERENCES "auctions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auction_bids" ADD CONSTRAINT "auction_bids_participantId_fkey" FOREIGN KEY ("participantId") REFERENCES "auction_participants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auction_bids" ADD CONSTRAINT "auction_bids_certificateId_fkey" FOREIGN KEY ("certificateId") REFERENCES "lot_certificates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auction_events" ADD CONSTRAINT "auction_events_auctionId_fkey" FOREIGN KEY ("auctionId") REFERENCES "auctions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auction_awards" ADD CONSTRAINT "auction_awards_auctionId_fkey" FOREIGN KEY ("auctionId") REFERENCES "auctions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auction_awards" ADD CONSTRAINT "auction_awards_participantId_fkey" FOREIGN KEY ("participantId") REFERENCES "auction_participants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auction_awards" ADD CONSTRAINT "auction_awards_bidId_fkey" FOREIGN KEY ("bidId") REFERENCES "auction_bids"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auction_awards" ADD CONSTRAINT "auction_awards_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auction_deposits" ADD CONSTRAINT "auction_deposits_auctionId_fkey" FOREIGN KEY ("auctionId") REFERENCES "auctions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quality_cases" ADD CONSTRAINT "quality_cases_awardId_fkey" FOREIGN KEY ("awardId") REFERENCES "auction_awards"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quality_case_evidence" ADD CONSTRAINT "quality_case_evidence_caseId_fkey" FOREIGN KEY ("caseId") REFERENCES "quality_cases"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quality_case_events" ADD CONSTRAINT "quality_case_events_caseId_fkey" FOREIGN KEY ("caseId") REFERENCES "quality_cases"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ─── Permanent records ───────────────────────────────────────────────────────
CREATE TRIGGER auction_events_append_only BEFORE UPDATE OR DELETE ON "auction_events" FOR EACH ROW EXECUTE FUNCTION m1_append_only();
CREATE TRIGGER quality_case_events_append_only BEFORE UPDATE OR DELETE ON "quality_case_events" FOR EACH ROW EXECUTE FUNCTION m1_append_only();
CREATE TRIGGER quality_case_evidence_append_only BEFORE UPDATE OR DELETE ON "quality_case_evidence" FOR EACH ROW EXECUTE FUNCTION m1_append_only();

-- Compares two rows after leaving out the columns that may change.
CREATE OR REPLACE FUNCTION m2_only_these_change() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '% rows are permanent and cannot be deleted', TG_TABLE_NAME;
  END IF;
  IF (to_jsonb(NEW) - TG_ARGV::text[]) IS DISTINCT FROM (to_jsonb(OLD) - TG_ARGV::text[]) THEN
    RAISE EXCEPTION 'the recorded details of % cannot be changed', TG_TABLE_NAME;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

-- A bid can only be voided, once, by AgriConnect.
CREATE TRIGGER auction_bids_permanent BEFORE UPDATE OR DELETE ON "auction_bids" FOR EACH ROW
  EXECUTE FUNCTION m2_only_these_change('voidedAt', 'voidedById', 'voidReason');
CREATE TRIGGER lot_certificates_permanent BEFORE UPDATE OR DELETE ON "lot_certificates" FOR EACH ROW
  WHEN (OLD."certificateNumber" IS NOT NULL)
  EXECUTE FUNCTION m2_only_these_change('status', 'statusReason', 'statusChangedAt', 'statusChangedById');
CREATE TRIGGER auction_awards_permanent BEFORE UPDATE OR DELETE ON "auction_awards" FOR EACH ROW
  WHEN (OLD."orderId" IS NOT NULL)
  EXECUTE FUNCTION m2_only_these_change('status', 'problemById', 'problemNote', 'problemAt', 'voidedAt', 'voidedById', 'voidReason', 'faultParty');

-- The published terms of an auction are frozen once it is approved.
CREATE TRIGGER auctions_terms_frozen BEFORE UPDATE ON "auctions" FOR EACH ROW
  WHEN (OLD."status" NOT IN ('DRAFT', 'SUBMITTED', 'REJECTED'))
  EXECUTE FUNCTION m2_only_these_change('status', 'closesAt', 'extensionCount', 'bidSeq', 'version', 'startedAt', 'closedAt', 'decideBy', 'outcomeNote', 'cancelReason', 'updatedAt');

-- Awards can never add up to more than was auctioned, whatever the application does.
CREATE OR REPLACE FUNCTION auction_awards_within_quantity() RETURNS trigger AS $$
DECLARE total numeric; lot numeric;
BEGIN
  SELECT "quantity" INTO lot FROM "auctions" WHERE "id" = NEW."auctionId" FOR UPDATE;
  SELECT COALESCE(SUM("quantity"), 0) INTO total FROM "auction_awards" WHERE "auctionId" = NEW."auctionId" AND "status" = 'CONFIRMED';
  IF total + NEW."quantity" > lot THEN
    RAISE EXCEPTION 'awards would exceed the auctioned quantity (auction %)', NEW."auctionId";
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER auction_awards_within_quantity_trg BEFORE INSERT ON "auction_awards" FOR EACH ROW EXECUTE FUNCTION auction_awards_within_quantity();

ALTER TABLE "auction_bids" ADD CONSTRAINT auction_bids_positive CHECK ("price" > 0 AND "quantity" > 0);
ALTER TABLE "auctions" ADD CONSTRAINT auctions_sane CHECK ("quantity" > 0 AND "openingPrice" > 0 AND "increment" > 0 AND "closesAt" > "startsAt");

-- One open quality case per award, and one deposit in progress per person and auction.
CREATE UNIQUE INDEX quality_cases_one_open ON "quality_cases"("awardId") WHERE "status" IN ('INSPECTION', 'DISCREPANCY', 'VERIFICATION', 'UNDER_REVIEW');
CREATE UNIQUE INDEX auction_deposits_one_live ON "auction_deposits"("auctionId", "userId") WHERE "status" <> 'REJECTED';

-- ─── Suggested required measurements (administrators can change them) ────────
UPDATE "crop_metrics" cm SET "auctionRequired" = true
FROM "crops" c, "quality_metrics" m
WHERE c."id" = cm."cropId" AND m."id" = cm."metricId" AND (
  m."slug" IN ('moisture', 'foreign-matter', 'damaged-grains', 'broken-grains', 'broken-kernels', 'damaged-kernels', 'damaged-seeds', 'broken-split-seeds', 'trash-content', 'fibre-length')
  OR (m."slug" = 'grain-length' AND c."slug" = 'rice'));
