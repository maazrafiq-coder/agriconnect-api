-- Stage of a non-rice crop on a listing (from the crop catalogue). Additive and re-runnable.
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "stageName" TEXT;
CREATE INDEX IF NOT EXISTS "products_stageName_idx" ON "products"("stageName");
