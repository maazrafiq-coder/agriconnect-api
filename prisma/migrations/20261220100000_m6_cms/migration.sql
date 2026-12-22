-- Milestone 6: website CMS (pages and append-only revisions). Additive and re-runnable; touches no existing table.
DO $$ BEGIN
  CREATE TYPE "CmsRevisionStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'SUPERSEDED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "cms_pages" (
  "id"                  TEXT         NOT NULL,
  "key"                 TEXT         NOT NULL,
  "title"               TEXT         NOT NULL,
  "route"               TEXT         NOT NULL,
  "draftRevisionId"     TEXT,
  "publishedRevisionId" TEXT,
  "createdAt"           TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"           TIMESTAMP(3) NOT NULL,
  CONSTRAINT "cms_pages_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "cms_revisions" (
  "id"             TEXT                NOT NULL,
  "pageId"         TEXT                NOT NULL,
  "version"        INTEGER             NOT NULL,
  "content"        JSONB               NOT NULL,
  "status"         "CmsRevisionStatus" NOT NULL,
  "note"           TEXT,
  "createdById"    TEXT                NOT NULL,
  "createdAt"      TIMESTAMP(3)        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "publishedById"  TEXT,
  "publishedAt"    TIMESTAMP(3),
  "restoredFromId" TEXT,
  CONSTRAINT "cms_revisions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "cms_pages_key_key" ON "cms_pages"("key");
CREATE UNIQUE INDEX IF NOT EXISTS "cms_pages_draftRevisionId_key" ON "cms_pages"("draftRevisionId");
CREATE UNIQUE INDEX IF NOT EXISTS "cms_pages_publishedRevisionId_key" ON "cms_pages"("publishedRevisionId");
CREATE UNIQUE INDEX IF NOT EXISTS "cms_revisions_pageId_version_key" ON "cms_revisions"("pageId", "version");
CREATE INDEX IF NOT EXISTS "cms_revisions_pageId_status_idx" ON "cms_revisions"("pageId", "status");

-- At most one live (PUBLISHED) and one working (DRAFT) revision per page, enforced by the database itself.
CREATE UNIQUE INDEX IF NOT EXISTS "cms_revisions_one_published_key" ON "cms_revisions"("pageId") WHERE "status" = 'PUBLISHED';
CREATE UNIQUE INDEX IF NOT EXISTS "cms_revisions_one_draft_key" ON "cms_revisions"("pageId") WHERE "status" = 'DRAFT';

DO $$ BEGIN
  ALTER TABLE "cms_revisions" ADD CONSTRAINT "cms_revisions_pageId_fkey" FOREIGN KEY ("pageId") REFERENCES "cms_pages"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "cms_pages" ADD CONSTRAINT "cms_pages_draftRevisionId_fkey" FOREIGN KEY ("draftRevisionId") REFERENCES "cms_revisions"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "cms_pages" ADD CONSTRAINT "cms_pages_publishedRevisionId_fkey" FOREIGN KEY ("publishedRevisionId") REFERENCES "cms_revisions"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
