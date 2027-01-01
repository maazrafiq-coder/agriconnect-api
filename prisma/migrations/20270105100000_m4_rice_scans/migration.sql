-- M4 e-Rice Analyzer: photo scans and where their owner shows them.
-- Additive only: two new types, one new notification type, two tables, indexes, checks and one trigger. No existing row is changed.

-- CreateEnum
CREATE TYPE "RiceSampleType" AS ENUM ('MILLED_RICE', 'BROWN_RICE', 'PADDY');

-- CreateEnum
CREATE TYPE "RiceScanStatus" AS ENUM ('PROCESSING', 'COMPLETED', 'FAILED');

-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'ANALYSIS_UPDATE';

-- CreateTable
CREATE TABLE "rice_scans" (
    "id" TEXT NOT NULL,
    "scanSeq" SERIAL NOT NULL,
    "scanNumber" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "clientRequestId" TEXT,
    "sampleType" "RiceSampleType" NOT NULL,
    "sampleReference" TEXT,
    "variety" TEXT,
    "moisturePct" DECIMAL(4,1),
    "status" "RiceScanStatus" NOT NULL DEFAULT 'PROCESSING',
    "failureReason" TEXT,
    "countsToLimit" BOOLEAN NOT NULL DEFAULT true,
    "analyzerVersion" TEXT NOT NULL,
    "model" TEXT,
    "consentAt" TIMESTAMP(3) NOT NULL,
    "measurement" JSONB NOT NULL,
    "results" JSONB,
    "assessment" JSONB,
    "score" INTEGER,
    "grade" TEXT,
    "imageKey" TEXT,
    "imageExpiresAt" TIMESTAMP(3) NOT NULL,
    "imageDeletedAt" TIMESTAMP(3),
    "inputTokens" INTEGER,
    "outputTokens" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "rice_scans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rice_scan_links" (
    "id" TEXT NOT NULL,
    "scanId" TEXT NOT NULL,
    "productId" TEXT,
    "auctionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removedAt" TIMESTAMP(3),

    CONSTRAINT "rice_scan_links_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "rice_scans_scanSeq_key" ON "rice_scans"("scanSeq");

-- CreateIndex
CREATE UNIQUE INDEX "rice_scans_scanNumber_key" ON "rice_scans"("scanNumber");

-- CreateIndex
CREATE INDEX "rice_scans_userId_createdAt_idx" ON "rice_scans"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "rice_scans_status_createdAt_idx" ON "rice_scans"("status", "createdAt");

-- CreateIndex
CREATE INDEX "rice_scans_imageExpiresAt_idx" ON "rice_scans"("imageExpiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "rice_scans_userId_clientRequestId_key" ON "rice_scans"("userId", "clientRequestId");

-- CreateIndex
CREATE INDEX "rice_scan_links_scanId_idx" ON "rice_scan_links"("scanId");

-- CreateIndex
CREATE INDEX "rice_scan_links_productId_idx" ON "rice_scan_links"("productId");

-- CreateIndex
CREATE INDEX "rice_scan_links_auctionId_idx" ON "rice_scan_links"("auctionId");

-- AddForeignKey
ALTER TABLE "rice_scans" ADD CONSTRAINT "rice_scans_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rice_scan_links" ADD CONSTRAINT "rice_scan_links_scanId_fkey" FOREIGN KEY ("scanId") REFERENCES "rice_scans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rice_scan_links" ADD CONSTRAINT "rice_scan_links_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rice_scan_links" ADD CONSTRAINT "rice_scan_links_auctionId_fkey" FOREIGN KEY ("auctionId") REFERENCES "auctions"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ─── Rules the database enforces itself ──────────────────────────────────────
-- A scan is shown on exactly one listing or auction per link, and only once at a time.
ALTER TABLE "rice_scan_links" ADD CONSTRAINT "rice_scan_links_one_target" CHECK (num_nonnulls("productId", "auctionId") = 1);
CREATE UNIQUE INDEX "rice_scan_links_one_live_product" ON "rice_scan_links"("scanId", "productId") WHERE "removedAt" IS NULL;
CREATE UNIQUE INDEX "rice_scan_links_one_live_auction" ON "rice_scan_links"("scanId", "auctionId") WHERE "removedAt" IS NULL;
-- No score or grade without measured grains.
ALTER TABLE "rice_scans" ADD CONSTRAINT "rice_scans_score_needs_results" CHECK (("score" IS NULL AND "grade" IS NULL) OR ("results" IS NOT NULL AND jsonb_typeof("results") = 'object' AND "score" BETWEEN 0 AND 100 AND "grade" IS NOT NULL));
ALTER TABLE "rice_scans" ADD CONSTRAINT "rice_scans_completed_has_assessment" CHECK ("status" <> 'COMPLETED' OR ("assessment" IS NOT NULL AND "completedAt" IS NOT NULL));
-- A finished scan is never rewritten; only its photo can be deleted.
CREATE TRIGGER rice_scans_finished_frozen BEFORE UPDATE ON "rice_scans" FOR EACH ROW WHEN (OLD."status" <> 'PROCESSING')
  EXECUTE FUNCTION m2_only_these_change('imageKey', 'imageDeletedAt');
