-- Milestone 6A: crop-wise quality testing catalogue + laboratory test services.
-- Additive and re-runnable; also fine after `db push` (db push cannot create the partial
-- unique indexes below, so run this file once by hand in that case). No existing data is touched.

DO $$ BEGIN CREATE TYPE "MetricValueType" AS ENUM ('QUANTITATIVE','QUALITATIVE'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "MetricStatus" AS ENUM ('PENDING_REVIEW','APPROVED','REJECTED','CHANGES_REQUESTED'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "crops" (
  "id" TEXT PRIMARY KEY, "name" TEXT NOT NULL, "slug" TEXT NOT NULL, "cropGroup" TEXT NOT NULL,
  "categorySlug" TEXT, "isActive" BOOLEAN NOT NULL DEFAULT true, "sortOrder" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "crops_name_key" ON "crops"("name");
CREATE UNIQUE INDEX IF NOT EXISTS "crops_slug_key" ON "crops"("slug");

CREATE TABLE IF NOT EXISTS "crop_stages" (
  "id" TEXT PRIMARY KEY, "cropId" TEXT NOT NULL REFERENCES "crops"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "name" TEXT NOT NULL, "isActive" BOOLEAN NOT NULL DEFAULT true, "sortOrder" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "crop_stages_cropId_name_key" ON "crop_stages"("cropId","name");

CREATE TABLE IF NOT EXISTS "quality_metrics" (
  "id" TEXT PRIMARY KEY, "name" TEXT NOT NULL, "slug" TEXT NOT NULL,
  "valueType" "MetricValueType" NOT NULL DEFAULT 'QUANTITATIVE', "unit" TEXT,
  "allowedValues" TEXT[] DEFAULT ARRAY[]::TEXT[], "description" TEXT,
  "status" "MetricStatus" NOT NULL DEFAULT 'APPROVED', "isActive" BOOLEAN NOT NULL DEFAULT true,
  "sortOrder" INTEGER NOT NULL DEFAULT 0, "submittedById" TEXT, "reviewNote" TEXT,
  "reviewedById" TEXT, "reviewedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "quality_metrics_slug_key" ON "quality_metrics"("slug");
CREATE INDEX IF NOT EXISTS "quality_metrics_status_idx" ON "quality_metrics"("status");

CREATE TABLE IF NOT EXISTS "crop_metrics" (
  "id" TEXT PRIMARY KEY, "cropId" TEXT NOT NULL REFERENCES "crops"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "metricId" TEXT NOT NULL REFERENCES "quality_metrics"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "sortOrder" INTEGER NOT NULL DEFAULT 0, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "crop_metrics_cropId_metricId_key" ON "crop_metrics"("cropId","metricId");

CREATE TABLE IF NOT EXISTS "lab_test_services" (
  "id" TEXT PRIMARY KEY,
  "agencyId" TEXT NOT NULL REFERENCES "testing_agency_profiles"("userId") ON DELETE CASCADE ON UPDATE CASCADE,
  "cropId" TEXT NOT NULL REFERENCES "crops"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "stageId" TEXT REFERENCES "crop_stages"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  "metricId" TEXT NOT NULL REFERENCES "quality_metrics"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "method" TEXT, "indicativePrice" DECIMAL(10,2), "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX IF NOT EXISTS "lab_test_services_agencyId_idx" ON "lab_test_services"("agencyId");
CREATE INDEX IF NOT EXISTS "lab_test_services_cropId_metricId_idx" ON "lab_test_services"("cropId","metricId");
-- One service per lab x crop x metric x stage; NULL stage ("all stages") is its own slot.
CREATE UNIQUE INDEX IF NOT EXISTS "lab_services_unique_with_stage" ON "lab_test_services"("agencyId","cropId","metricId","stageId") WHERE "stageId" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "lab_services_unique_all_stages" ON "lab_test_services"("agencyId","cropId","metricId") WHERE "stageId" IS NULL;
DO $$ BEGIN
  ALTER TABLE "lab_test_services" ADD CONSTRAINT "lab_services_price_nonneg" CHECK ("indicativePrice" IS NULL OR "indicativePrice" >= 0);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
