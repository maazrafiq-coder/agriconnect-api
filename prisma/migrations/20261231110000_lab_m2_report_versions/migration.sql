-- Lab improvements M2: permanent, versioned laboratory reports.
-- Additive and re-runnable. testing_requests is only read; no existing row is changed.
CREATE TABLE IF NOT EXISTS "testing_reports" (
  "id" TEXT NOT NULL,
  "requestId" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "amendmentReason" TEXT,
  "labId" TEXT NOT NULL,
  "labName" TEXT,
  "labCity" TEXT,
  "labProvince" TEXT,
  "labAccreditations" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "results" JSONB,
  "reportData" JSONB,
  "reportUrl" TEXT,
  "fileKey" TEXT,
  "fileName" TEXT,
  "submittedAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "testing_reports_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "testing_reports_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "testing_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "testing_reports_requestId_version_key" ON "testing_reports"("requestId", "version");

-- Reports submitted before this release become version 1. Laboratory details are today's: they were not recorded then.
INSERT INTO "testing_reports" ("id", "requestId", "version", "labId", "labName", "labCity", "labProvince", "labAccreditations", "results", "reportData", "reportUrl", "fileKey", "fileName", "submittedAt")
SELECT gen_random_uuid()::text, r."id", 1, r."agencyId", a."name", a."city", a."province", COALESCE(a."accreditations", ARRAY[]::TEXT[]), r."results", r."reportData", r."reportUrl", r."reportFileKey", r."reportFileName", COALESCE(r."completedAt", r."updatedAt")
FROM "testing_requests" r LEFT JOIN "testing_agency_profiles" a ON a."userId" = r."agencyId"
WHERE r."status" = 'COMPLETED'
ON CONFLICT ("requestId", "version") DO NOTHING;

-- A submitted report is never edited or removed; a correction is a new version.
CREATE OR REPLACE FUNCTION testing_reports_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'testing_reports rows are permanent (request %, version %)', OLD."requestId", OLD."version";
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS testing_reports_immutable_trg ON "testing_reports";
CREATE TRIGGER testing_reports_immutable_trg BEFORE UPDATE OR DELETE ON "testing_reports"
  FOR EACH ROW EXECUTE FUNCTION testing_reports_immutable();
