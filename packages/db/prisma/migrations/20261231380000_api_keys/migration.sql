-- Additive: older releases never read or write api_keys.
CREATE TABLE "api_keys" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "secretHash" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "api_keys_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "api_keys_secretHash_key" ON "api_keys"("secretHash");
CREATE INDEX "api_keys_spaceId_userId_idx" ON "api_keys"("spaceId", "userId");
CREATE INDEX "api_keys_prefix_idx" ON "api_keys"("prefix");

ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_spaceId_fkey"
    FOREIGN KEY ("spaceId") REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "api_keys" ENABLE ROW LEVEL SECURITY;
CREATE POLICY api_keys_tenant ON "api_keys"
    USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY api_keys_system ON "api_keys"
    USING ((SELECT app_rls_bypass()));
