-- Milestone 2A: configurable unit conversion.
-- Additive and re-runnable; also fine after `db push` (db push cannot create the partial
-- unique index or CHECK constraints below, so run this file once by hand in that case).
-- Requires PostgreSQL 13+ (gen_random_uuid).

ALTER TABLE "units" ADD COLUMN IF NOT EXISTS "symbol" TEXT;
ALTER TABLE "units" ADD COLUMN IF NOT EXISTS "dimension" TEXT;
ALTER TABLE "units" ADD COLUMN IF NOT EXISTS "isBase" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "units" ADD COLUMN IF NOT EXISTS "factorToBase" DECIMAL(24,10);
ALTER TABLE "units" ADD COLUMN IF NOT EXISTS "sellerSelectable" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "units" ADD COLUMN IF NOT EXISTS "buyerSelectable" BOOLEAN NOT NULL DEFAULT true;
CREATE INDEX IF NOT EXISTS "units_dimension_idx" ON "units"("dimension");

-- Integrity: exactly one base unit per dimension, and a factor must be positive.
CREATE UNIQUE INDEX IF NOT EXISTS "units_one_base_per_dimension" ON "units"("dimension") WHERE "isBase" = true;
DO $$ BEGIN
  ALTER TABLE "units" ADD CONSTRAINT "units_factor_positive" CHECK ("factorToBase" IS NULL OR "factorToBase" > 0);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "units" ADD CONSTRAINT "units_base_is_one" CHECK ("isBase" = false OR ("dimension" IS NOT NULL AND "factorToBase" = 1));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "units" ADD CONSTRAINT "units_factor_needs_dimension" CHECK ("factorToBase" IS NULL OR "dimension" IS NOT NULL);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Make sure a global Kg exists, then back-fill the units that are already in use.
-- Only rows not yet configured (dimension IS NULL) are touched, so this is safe to re-run
-- and never overwrites what an administrator has set.
INSERT INTO "units" ("id","name","categoryId","isActive","sortOrder","createdAt","updatedAt")
SELECT gen_random_uuid()::text, 'kg', NULL, true, 1, NOW(), NOW()
WHERE NOT EXISTS (SELECT 1 FROM "units" WHERE lower("name") IN ('kg','kgs') AND "categoryId" IS NULL);

-- Base: the global Kg (1 Kg = 1 base unit). Scoped duplicates of "kg" are convertible but not base.
UPDATE "units" SET "dimension"='WEIGHT', "symbol"='kg', "factorToBase"=1
WHERE "dimension" IS NULL AND lower("name") IN ('kg','kgs','kilogram','kilograms');
UPDATE "units" u SET "isBase" = true
WHERE u."dimension"='WEIGHT' AND u."categoryId" IS NULL AND lower(u."name") IN ('kg','kgs','kilogram','kilograms')
  AND NOT EXISTS (SELECT 1 FROM "units" b WHERE b."dimension"='WEIGHT' AND b."isBase" = true)
  AND u."id" = (SELECT x."id" FROM "units" x WHERE x."dimension"='WEIGHT' AND x."categoryId" IS NULL AND lower(x."name") IN ('kg','kgs','kilogram','kilograms') ORDER BY x."createdAt" LIMIT 1);

-- Metric tons (existing "Tons" is taken to mean metric tons = 1,000 kg).
UPDATE "units" SET "dimension"='WEIGHT', "symbol"='t', "factorToBase"=1000
WHERE "dimension" IS NULL AND lower("name") IN ('tons','ton','tonnes','tonne','metric ton','metric tons');
-- Maund: default 40 kg. ADMIN-EDITABLE (Admin > Settings > Units); regions differ.
UPDATE "units" SET "dimension"='WEIGHT', "symbol"='md', "factorToBase"=40
WHERE "dimension" IS NULL AND lower("name") IN ('maund','maunds');
-- Packs whose name states the weight.
UPDATE "units" SET "dimension"='WEIGHT', "factorToBase"=40
WHERE "dimension" IS NULL AND lower(replace("name",' ','')) IN ('40kgbags','40kgbag');
UPDATE "units" SET "dimension"='WEIGHT', "factorToBase"=50
WHERE "dimension" IS NULL AND lower(replace("name",' ','')) IN ('50kgbags','50kgbag');

-- Quintal (100 kg) - common in agricultural trade; added only if missing.
INSERT INTO "units" ("id","name","categoryId","isActive","sortOrder","createdAt","updatedAt","symbol","dimension","factorToBase")
SELECT gen_random_uuid()::text, 'Quintal', NULL, true, 7, NOW(), NOW(), 'q', 'WEIGHT', 100
WHERE NOT EXISTS (SELECT 1 FROM "units" WHERE lower("name") IN ('quintal','quintals') AND "categoryId" IS NULL);

-- Roll-back (manual, only if needed):
--   DROP INDEX IF EXISTS "units_one_base_per_dimension";
--   ALTER TABLE "units" DROP CONSTRAINT IF EXISTS "units_factor_positive", DROP CONSTRAINT IF EXISTS "units_base_is_one", DROP CONSTRAINT IF EXISTS "units_factor_needs_dimension";
--   (the added columns are harmless and may be left in place)
