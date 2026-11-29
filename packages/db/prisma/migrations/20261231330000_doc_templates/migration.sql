-- Additive: older releases never read or write this table.
CREATE TABLE "doc_templates" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "content" TEXT,
    "sourceArtifactId" TEXT,
    "variables" JSONB,
    "rules" JSONB,
    "updatedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "doc_templates_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "doc_templates_spaceId_idx" ON "doc_templates"("spaceId");
CREATE UNIQUE INDEX "doc_templates_spaceId_name_key" ON "doc_templates"("spaceId", "name");

ALTER TABLE "doc_templates" ADD CONSTRAINT "doc_templates_spaceId_fkey"
    FOREIGN KEY ("spaceId") REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "doc_templates" ENABLE ROW LEVEL SECURITY;
CREATE POLICY doc_templates_tenant ON "doc_templates"
    USING ("spaceId" = NULLIF(current_setting('app.space_id', true), '') OR "spaceId" IS NULL);
CREATE POLICY doc_templates_system ON "doc_templates"
    USING ((SELECT app_rls_bypass()));
