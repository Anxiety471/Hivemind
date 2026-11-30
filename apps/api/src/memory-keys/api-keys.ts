import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { Actor, ApiKey, ApiKeyScope, CreatedApiKey } from "@rakazo/contracts";
import { ApiKeyScopeSchema } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { IsolationError, runAsSystem } from "@rakazo/db";

/** Every memory bearer token starts with this, so a secret scanner and a person can both tell it apart. */
export const BEARER_TOKEN_PREFIX = "rkm_";
/** The visible start kept in clear for lists: the prefix plus eight characters of the secret. */
const VISIBLE_PREFIX_LENGTH = BEARER_TOKEN_PREFIX.length + 8;
/** 256 bits of randomness, base64url encoded. */
const SECRET_BYTES = 32;
export const MEMORY_API_KEY_LIMIT = 20;
/** A key's last use is recorded at most this often, so each request does not write a row. */
const LAST_USED_WRITE_INTERVAL_MS = 5 * 60_000;

/**
 * A digest of a bearer token made of 256 random bits. Nothing can guess such a token from its
 * digest, so a slow password-hashing function would add cost without adding protection.
 */
export function hashApiKey(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function apiKeyDto(row: {
  id: string;
  name: string;
  prefix: string;
  scope: string;
  createdAt: Date;
  lastUsedAt: Date | null;
}): ApiKey {
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    scope: ApiKeyScopeSchema.parse(row.scope),
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
  };
}

/** The member's own active keys in this Space, newest first. Revoked keys are gone from the list. */
export async function listApiKeys(prisma: PrismaClient, actor: Actor): Promise<ApiKey[]> {
  const rows = await prisma.apiKey.findMany({
    where: { spaceId: actor.spaceId, userId: actor.userId, revokedAt: null },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  return rows.map(apiKeyDto);
}

/** The secret is returned here and never again: only its digest is stored. */
export async function createApiKey(
  prisma: PrismaClient,
  actor: Actor,
  input: { name: string; scope: ApiKeyScope },
): Promise<CreatedApiKey> {
  const active = await prisma.apiKey.count({
    where: { spaceId: actor.spaceId, userId: actor.userId, revokedAt: null },
  });
  if (active >= MEMORY_API_KEY_LIMIT) {
    throw new ClientError(
      "BAD_REQUEST",
      `Revoke a key before creating another. ${MEMORY_API_KEY_LIMIT} keys at most.`,
    );
  }
  const token = `${BEARER_TOKEN_PREFIX}${randomBytes(SECRET_BYTES).toString("base64url")}`;
  const row = await prisma.apiKey.create({
    data: {
      id: randomUUID(),
      spaceId: actor.spaceId,
      userId: actor.userId,
      name: input.name,
      prefix: token.slice(0, VISIBLE_PREFIX_LENGTH),
      secretHash: hashApiKey(token),
      scope: input.scope,
    },
  });
  return { ...apiKeyDto(row), secret: token };
}

/** Takes effect on the next request: the key stops authenticating at once. */
export async function revokeApiKey(
  prisma: PrismaClient,
  actor: Actor,
  keyId: string,
): Promise<void> {
  const { count } = await prisma.apiKey.updateMany({
    where: { id: keyId, spaceId: actor.spaceId, userId: actor.userId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  if (count === 0) throw new IsolationError("API key not found");
}

export interface AuthenticatedApiKey {
  actor: Actor;
  scope: ApiKeyScope;
}

/**
 * Resolves a bearer secret to the Space it was issued for. Every call re-checks that the key is
 * active, that its owner still has an account that may sign in, and that the owner is still a
 * member of the Space, so a removal ends access on the next request.
 */
export async function authenticateApiKey(
  prisma: PrismaClient,
  bearer: string,
  now: Date = new Date(),
): Promise<AuthenticatedApiKey | null> {
  if (!bearer.startsWith(BEARER_TOKEN_PREFIX)) return null;
  const digest = Buffer.from(hashApiKey(bearer), "hex");
  return runAsSystem("authenticate a memory API key", async () => {
    // The visible prefix narrows the lookup; the digest comparison itself is constant-time.
    const candidates = await prisma.apiKey.findMany({
      where: { prefix: bearer.slice(0, VISIBLE_PREFIX_LENGTH), revokedAt: null },
      include: { user: { select: { email: true, deactivatedAt: true } } },
    });
    const key = candidates.find((candidate) =>
      timingSafeEqual(Buffer.from(candidate.secretHash, "hex"), digest),
    );
    if (!key || key.user.deactivatedAt) return null;
    const member = await prisma.spaceMember.findFirst({
      where: { spaceId: key.spaceId, userId: key.userId, space: { deletingAt: null } },
      select: { id: true },
    });
    if (!member) return null;
    if (
      !key.lastUsedAt ||
      now.getTime() - key.lastUsedAt.getTime() >= LAST_USED_WRITE_INTERVAL_MS
    ) {
      await prisma.apiKey.update({ where: { id: key.id }, data: { lastUsedAt: now } });
    }
    return {
      actor: {
        userId: key.userId,
        spaceId: key.spaceId,
        email: key.user.email,
        isDeploymentOwner: false,
      },
      scope: ApiKeyScopeSchema.parse(key.scope),
    };
  });
}
