import type { SecretStore } from "@rakazo/adapter-kit";
import { SecretStoreUnavailableError } from "@rakazo/adapter-kit";
import { isPermanentDecryptFailure } from "@rakazo/adapters";
import { timingSafeStringEqual } from "@rakazo/core/node/secrets-guard";
import type { PrismaClient } from "@rakazo/db";
import type { WebhookTarget } from "./webhook-inbound.js";

/**
 * A wake's sender is proven by a token that belongs to the sending bot alone, not by the bearer
 * key it sends with: every run in a shared home holds the recipient's webhook key, so that key
 * proves permission to ring the bot and nothing about who is ringing it (TASK-455/456).
 *
 * The header is `<botId>:<token>` so the edge reads exactly one row instead of scanning every
 * sender secret, and the token never enters the payload an agent reads. `Secret.kind` is a plain
 * string, so `sender:<botId>` needs no migration; the row carries the bot's own userId, which is
 * what binds it to that bot.
 */
export const WAKE_SENDER_HEADER = "x-wake-sender";
export const WAKE_SENDER_SECRET_PREFIX = "sender:";

export type WakeSenderClaim = { botId: string; token: string };

/** `X-Wake-Sender: <botId>:<token>`. Null when the header is not that shape. */
export function parseWakeSenderHeader(value: string | undefined): WakeSenderClaim | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  const at = trimmed.indexOf(":");
  if (at <= 0) return null;
  const botId = trimmed.slice(0, at).trim();
  const token = trimmed.slice(at + 1).trim();
  if (!botId || !token || botId.length > 64) return null;
  return { botId, token };
}

const SENDER_SECRET_CACHE_MAX = 1_000;
const SENDER_SECRET_TTL_MS = 30_000;

type SenderSecretCacheEntry = {
  secretId: string;
  ciphertext: string;
  plaintext: Promise<string | null>;
  expires: number;
};

/**
 * Decrypted sender tokens by bot id, so a shell-heavy run does not pay scrypt per command. The
 * ciphertext is part of the key's value: a rotation changes it and the stale entry is dropped.
 */
export type WakeSenderSecretCache = Map<string, SenderSecretCacheEntry>;

function decryptSenderToken(
  secrets: Pick<SecretStore, "load">,
  cache: WakeSenderSecretCache,
  botId: string,
  secret: { id: string; ciphertext: string },
): SenderSecretCacheEntry {
  const entry: SenderSecretCacheEntry = {
    secretId: secret.id,
    ciphertext: secret.ciphertext,
    plaintext: Promise.resolve(null),
    expires: Date.now() + SENDER_SECRET_TTL_MS,
  };
  entry.plaintext = secrets.load(secret.ciphertext, secret.id).catch((error: unknown) => {
    if (
      !(error instanceof SecretStoreUnavailableError) &&
      !isPermanentDecryptFailure(error) &&
      cache.get(botId) === entry
    )
      cache.delete(botId);
    if (error instanceof SecretStoreUnavailableError) throw error;
    return null;
  });
  return entry;
}

/** The sender token of one bot, decrypted once per 30 s; null when it has none or cannot be read. */
export async function loadSenderToken(
  deps: { prisma: PrismaClient; secrets: Pick<SecretStore, "load"> },
  cache: WakeSenderSecretCache,
  botId: string,
  secret: { id: string; ciphertext: string },
): Promise<string | null> {
  const cached = cache.get(botId);
  const entry =
    cached?.secretId === secret.id &&
    cached.ciphertext === secret.ciphertext &&
    cached.expires > Date.now()
      ? cached
      : decryptSenderToken(deps.secrets, cache, botId, secret);
  cache.delete(botId);
  cache.set(botId, entry);
  if (cache.size > SENDER_SECRET_CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined && oldest !== botId) cache.delete(oldest);
  }
  return entry.plaintext;
}

/**
 * The bot a valid sender token names, or null. Any failure — a malformed header, a bot outside
 * this Space, a missing or mismatched token — is the same null, so the caller answers 401 and a
 * sender learns nothing about which part was wrong.
 */
export async function resolveWakeSender(
  deps: { prisma: PrismaClient; secrets: Pick<SecretStore, "load"> },
  cache: WakeSenderSecretCache,
  target: { bot: Pick<WebhookTarget["bot"], "spaceId"> },
  header: string | undefined,
): Promise<string | null> {
  const claim = parseWakeSenderHeader(header);
  if (!claim) return null;
  const bot = await deps.prisma.bot.findFirst({
    where: { id: claim.botId, spaceId: target.bot.spaceId, archivedAt: null },
    select: { id: true, userId: true },
  });
  if (!bot) return null;
  // Keyed on the owner as well, so the read rides the (userId, spaceId) index and a token minted
  // for another owner can never stand in for this bot's.
  const secret = await deps.prisma.secret.findFirst({
    where: {
      spaceId: target.bot.spaceId,
      userId: bot.userId,
      kind: WAKE_SENDER_SECRET_PREFIX + claim.botId,
    },
    // No unique index stops a second sender row for one bot, so a re-mint must not leave the read
    // arbitrary: the newest row is the live token (TASK-456).
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true, ciphertext: true },
  });
  if (!secret) return null;
  const expected = await loadSenderToken(deps, cache, claim.botId, secret);
  if (expected === null) return null;
  return timingSafeStringEqual(claim.token, expected) ? bot.id : null;
}
