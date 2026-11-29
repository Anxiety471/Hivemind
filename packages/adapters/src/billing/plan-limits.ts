import { createHash } from "node:crypto";
import type { SecretStore } from "@rakazo/adapter-kit";
import type { PlanLimits } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { parseModelSecret } from "../models/model-secret.js";
import { ANTHROPIC_PLAN_LIMITS } from "../providers/plan-limits/anthropic/anthropic-plan-limits.js";
import { DEEPSEEK_PLAN_LIMITS } from "../providers/plan-limits/deepseek/deepseek-balance.js";
import { CHATGPT_PLAN_LIMITS } from "../providers/plan-limits/openai-codex/chatgpt-plan-limits.js";
import { OPENCODE_GO_PLAN_LIMITS } from "../providers/plan-limits/opencode-go/opencode-go-usage.js";
import type { PlanLimitReading, PlanLimitSecret, PlanLimitSource } from "./plan-limit-source.js";

/** A fresh reading is reused this long, and a failure is not retried sooner. */
const FRESH_MS = 60_000;
const FAILURE_RETRY_MS = 15_000;
/** Older readings are dropped rather than shown as current. */
const STALE_MS = 30 * 60_000;
const MAX_ENTRIES = 512;

const SOURCES: readonly PlanLimitSource[] = [
  ANTHROPIC_PLAN_LIMITS,
  CHATGPT_PLAN_LIMITS,
  DEEPSEEK_PLAN_LIMITS,
  OPENCODE_GO_PLAN_LIMITS,
];
const READERS: Record<string, PlanLimitSource> = Object.fromEntries(
  SOURCES.map((source) => [source.provider, source]),
);

export const PLAN_LIMIT_PROVIDERS = Object.keys(READERS);

type Entry = { reading: PlanLimitReading; readAt: number; retryAt: number };

function hasContent(reading: PlanLimitReading): boolean {
  return reading.windows.length > 0 || reading.balances.length > 0;
}

/**
 * Reads allowances and balances with the member's own connection. Readings are cached per
 * connection so opening a menu never fans out to providers, and a failed read keeps
 * showing the last good one for a while instead of nothing.
 */
export class PlanLimitsReader {
  private readonly cache = new Map<string, Entry>();
  private readonly pending = new Map<string, Promise<PlanLimitReading | null>>();

  constructor(
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  /** Null when the provider reports nothing for this connection or it could not be read lately. */
  async read(
    key: string,
    source: PlanLimitSource,
    secret: PlanLimitSecret,
  ): Promise<PlanLimitReading | null> {
    const now = this.now();
    // An expired token reads nothing; the caller has a refresh started.
    const expired = secret.kind === "oauth" && secret.credential.expires <= now;
    const cached = this.cache.get(key);
    if (cached && (cached.retryAt > now || expired)) return this.current(cached, now);
    if (expired) return null;
    const inFlight = this.pending.get(key);
    if (inFlight) return inFlight;
    const task = source
      .read(secret, this.fetchImpl)
      .then(
        (reading) => {
          this.store(key, { reading, readAt: this.now(), retryAt: this.now() + FRESH_MS });
          return hasContent(reading) ? reading : null;
        },
        () => {
          // Provider errors can carry account details; keep only the last good reading.
          const previous = this.cache.get(key);
          if (previous) this.store(key, { ...previous, retryAt: this.now() + FAILURE_RETRY_MS });
          return previous ? this.current(previous, this.now()) : null;
        },
      )
      .finally(() => this.pending.delete(key));
    this.pending.set(key, task);
    return task;
  }

  private current(entry: Entry, now: number): PlanLimitReading | null {
    return hasContent(entry.reading) && now - entry.readAt < STALE_MS ? entry.reading : null;
  }

  private store(key: string, entry: Entry) {
    this.cache.delete(key);
    if (this.cache.size >= MAX_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    this.cache.set(key, entry);
  }
}

export const planLimitsReader = new PlanLimitsReader();

/**
 * Allowances and balances for each of the member's own model connections that a provider can
 * report. Only the member's personal connections are read, so another member's never shows.
 */
export async function readMemberPlanLimits(
  prisma: Pick<PrismaClient, "userModelCredential" | "secret">,
  secretStore: Pick<SecretStore, "load">,
  userId: string,
  reader: PlanLimitsReader,
  onExpiredToken: (secretId: string, provider: string) => void,
): Promise<PlanLimits[]> {
  const rows = await prisma.userModelCredential.findMany({
    where: { userId, provider: { in: PLAN_LIMIT_PROVIDERS } },
    select: { id: true, provider: true, label: true, secretId: true },
    orderBy: { createdAt: "asc" },
  });
  if (!rows.length) return [];
  const secrets = await prisma.secret.findMany({
    where: { id: { in: rows.map((row) => row.secretId) }, userId, spaceId: null },
    select: { id: true, ciphertext: true },
  });
  const ciphertexts = new Map(secrets.map((secret) => [secret.id, secret.ciphertext]));
  const plans = await Promise.all(
    rows.map(async (row): Promise<PlanLimits | null> => {
      const source = READERS[row.provider];
      const ciphertext = ciphertexts.get(row.secretId);
      if (!source || !ciphertext) return null;
      let secret: PlanLimitSecret;
      try {
        const stored = parseModelSecret(await secretStore.load(ciphertext, row.secretId));
        if (stored.kind === "api_key") secret = { kind: "api_key", key: stored.key };
        else if (stored.kind === "oauth" && !stored.reconnectRequired)
          secret = { kind: "oauth", credential: stored.credential };
        else return null;
      } catch {
        return null;
      }
      // A connection of another kind (a key where the provider reads sign-ins) has nothing to read.
      if (secret.kind !== source.kind) return null;
      if (secret.kind === "oauth" && secret.credential.expires <= Date.now())
        onExpiredToken(row.secretId, row.provider);
      // A new sign-in gets a new secret, and a new key a new digest, so readings never mix.
      const cacheKey =
        secret.kind === "api_key"
          ? `${userId}:${row.secretId}:${createHash("sha256").update(secret.key).digest("hex")}`
          : `${userId}:${row.secretId}`;
      const reading = await reader.read(cacheKey, source, secret);
      if (!reading) return null;
      return {
        credentialId: row.id,
        name: source.name,
        label: row.label,
        windows: reading.windows,
        ...(reading.balances.length ? { balances: reading.balances } : {}),
      };
    }),
  );
  return plans.filter((plan) => plan !== null);
}
