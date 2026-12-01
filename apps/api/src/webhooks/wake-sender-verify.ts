import { SecretStoreUnavailableError } from "@rakazo/adapter-kit";
import { runAsSystem } from "@rakazo/db";
import type { Hono } from "hono";
import { readBoundedBody } from "../http/http-body.js";
import type { WakeSenderSecretCache } from "./wake-sender-token.js";
import { resolveWakeSender } from "./wake-sender-token.js";
import type { WebhookDeps } from "./webhook-inbound.js";

/**
 * The loopback reader the wake store gate asks before it appends a record that claims a bot
 * (wake #611).
 *
 * A silent wake never reaches the HTTP edge: the CLI appends to the shared thread store through
 * the host gate, so nothing upstream resolves an X-Wake-Sender header for it. The gate is the
 * only boundary there, and it holds no secret store and cannot decrypt, so it asks this route -
 * one implementation of "which bot is this token", the same one the webhook path uses, and one
 * source of truth for the secret.
 *
 * Loopback in the same sense as /internal/health: a request carrying a forwarding header came
 * through the public proxy, so it gets a 404 instead of an answer. The route answers with a bot
 * id or with nothing, never the token and never the expected value, so a refusal teaches the
 * caller nothing it did not already hold.
 *
 * It reads as a system, not as a tenant: `bots` and `secrets` are row-level-secured, this
 * request carries no session to scope them with, and its lookup is by bot id alone because the
 * caller has nothing else to give. Without the bypass both reads come back empty and every
 * proof is refused, which is what the first install of this route did (#611 follow-up).
 */
export const WAKE_SENDER_VERIFY_PATH = "/internal/wake-sender";

/** A bot id and a token; small enough that one read of the body is the whole request. */
const BODY_MAX_BYTES = 4096;
const BOT_ID_MAX = 64;

export function mountWakeSenderVerifyRoute(
  app: Hono,
  deps: WebhookDeps,
  cache: WakeSenderSecretCache,
) {
  app.post(WAKE_SENDER_VERIFY_PATH, async (c) => {
    if (c.req.header("x-forwarded-for") || c.req.header("forwarded")) return c.notFound();
    const raw = await readBoundedBody(c.req.raw, BODY_MAX_BYTES);
    if (raw === null) return c.json({ ok: false }, 413);
    let claim: Record<string, unknown>;
    try {
      claim = JSON.parse(raw || "{}");
    } catch {
      return c.json({ ok: false }, 400);
    }
    if (!claim || typeof claim !== "object") return c.json({ ok: false }, 400);
    const botId = typeof claim.botId === "string" ? claim.botId.trim() : "";
    const token = typeof claim.token === "string" ? claim.token.trim() : "";
    if (!botId || !token || botId.length > BOT_ID_MAX) return c.json({ ok: false }, 400);
    try {
      const verified = await runAsSystem(
        "verify a wake sender proof for the store gate",
        async () => {
          const bot = await deps.prisma.bot.findFirst({
            where: { id: botId, archivedAt: null },
            select: { id: true, spaceId: true },
          });
          if (!bot) return null;
          return resolveWakeSender(deps, cache, { bot }, `${bot.id}:${token}`);
        },
      );
      return verified ? c.json({ ok: true, botId: verified }) : c.json({ ok: false }, 401);
    } catch (error) {
      if (error instanceof SecretStoreUnavailableError) return c.json({ ok: false }, 503);
      throw error;
    }
  });
}
