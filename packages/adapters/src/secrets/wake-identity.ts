import type { SecretStore } from "@rakazo/adapter-kit";
import { SecretStoreUnavailableError } from "@rakazo/adapter-kit";
import type { PrismaClient } from "@rakazo/db";
import { isPermanentDecryptFailure } from "./secrets.js";

/**
 * A run's own wake identity, exported into every shell command it makes.
 *
 * Without it a run can only guess who it is: every run in one container shares a single
 * ~/.config/wake/self file, so a wake sent from any of them claims whichever bot that file names
 * (TASK-455). The token is minted per bot by the host as Secret kind "sender:<botId>"; it proves
 * the sender to the wake edge, and it is this bot's own, so holding it grants nothing another
 * bot's run does not already have.
 */
export const WAKE_SENDER_KIND_PREFIX = "sender:";
export const WAKE_SENDER_BOT_ID_VARIABLE = "WAKE_SENDER_BOT_ID";
export const WAKE_SENDER_TOKEN_VARIABLE = "WAKE_SENDER_TOKEN";
export const WAKE_SENDER_REQUIRED_VARIABLE = "WAKE_SENDER_REQUIRED";

const TOKEN_TTL_MS = 30_000;

type CachedToken = {
  secretId: string;
  ciphertext: string;
  token: Promise<string | null>;
  expires: number;
};
const tokens = new Map<string, CachedToken>();

function decryptOnce(
  secrets: Pick<SecretStore, "load">,
  botId: string,
  secret: { id: string; ciphertext: string },
): CachedToken {
  const cached = tokens.get(botId);
  if (
    cached?.secretId === secret.id &&
    cached.ciphertext === secret.ciphertext &&
    cached.expires > Date.now()
  )
    return cached;
  const entry: CachedToken = {
    secretId: secret.id,
    ciphertext: secret.ciphertext,
    token: Promise.resolve(null),
    expires: Date.now() + TOKEN_TTL_MS,
  };
  entry.token = secrets.load(secret.ciphertext, secret.id).catch((error: unknown) => {
    if (!(error instanceof SecretStoreUnavailableError) && !isPermanentDecryptFailure(error))
      tokens.delete(botId);
    if (error instanceof SecretStoreUnavailableError) throw error;
    return null;
  });
  tokens.set(botId, entry);
  return entry;
}

/**
 * The variables one bot's shell commands carry, or null when no token was minted for it. A missing
 * or unreadable token leaves the run exactly as it is today: an unverified label, never a failure
 * that would keep the bot from running.
 */
export async function wakeSenderEnvironment(input: {
  prisma: PrismaClient;
  secretStore: Pick<SecretStore, "load">;
  scope: { botId?: string; spaceId: string; userId: string };
  keyOutage?: "throw" | "unset";
}): Promise<{ env: Record<string, string>; redactions: string[] } | null> {
  const botId = input.scope.botId;
  if (!botId) return null;
  // Keyed on the owner too, so the lookup rides the (userId, spaceId) index and a row minted for
  // somebody else can never stand in for this bot's.
  const secret = await input.prisma.secret.findFirst({
    where: {
      spaceId: input.scope.spaceId,
      userId: input.scope.userId,
      kind: WAKE_SENDER_KIND_PREFIX + botId,
    },
    // The mint deletes before it inserts, and this read takes the newest row if that ever slips:
    // an ambiguous read would export yesterday's token into every command of the run (TASK-456).
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true, ciphertext: true },
  });
  if (!secret) return null;
  const token = await decryptOnce(input.secretStore, botId, secret).token.catch(
    (error: unknown) => {
      if (input.keyOutage === "unset") return null;
      throw error;
    },
  );
  if (!token) return null;
  return {
    env: {
      [WAKE_SENDER_BOT_ID_VARIABLE]: botId,
      [WAKE_SENDER_TOKEN_VARIABLE]: token,
    },
    // The token reaches the command's environment, so its output must never echo it back.
    redactions: [token],
  };
}

/**
 * The switch the API's sender gate reads, carried into the run's shell commands.
 *
 * A silent wake writes the shared thread store instead of POSTing, so no edge resolves the sender
 * token and the CLI cannot check one there: all it can know is whether this host requires a proven
 * sender at all, which it has to be told (TASK-499). Exported only when on, because an empty value
 * counts as set and would override a site config file.
 */
export function wakeSenderGateEnvironment(
  environ: Record<string, string | undefined> = process.env,
): Record<string, string> {
  return /^(1|true)$/i.test(environ[WAKE_SENDER_REQUIRED_VARIABLE] ?? "")
    ? { [WAKE_SENDER_REQUIRED_VARIABLE]: "1" }
    : {};
}
