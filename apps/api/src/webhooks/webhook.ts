import { SecretStoreUnavailableError } from "@rakazo/adapter-kit";
import { usableWakeReplyToken } from "@rakazo/adapters";
import { hasValidBearerToken } from "@rakazo/core/node/secrets-guard";
import { bestEffort } from "@rakazo/logging";
import type { Hono } from "hono";
import { readBoundedBody } from "../http/http-body.js";
import { formatWebhookPrompt } from "../messaging/inbound-delivery.prompt.js";
import { mountGithubWebhookRoute } from "./github-webhook.js";
import { recordWakeReceipts, wakeSender } from "./wake-receipt.js";
import type { WakeSenderSecretCache } from "./wake-sender-token.js";
import { resolveWakeSender, WAKE_SENDER_HEADER } from "./wake-sender-token.js";
import { mountWakeSenderVerifyRoute } from "./wake-sender-verify.js";
import type { WebhookDeps, WebhookSecretCache } from "./webhook-inbound.js";
import {
  deliverWebhookEvent,
  loadWebhookTarget,
  parseWebhookPayload,
  WEBHOOK_MAX_BODY_BYTES,
  webhookDeliveryResponse,
} from "./webhook-inbound.js";

export {
  formatUntrustedDeliveryPayload,
  formatWebhookPrompt,
} from "../messaging/inbound-delivery.prompt.js";
export {
  formatGithubEventPrompt,
  githubEventName,
  hasValidGithubSignature,
} from "./github-webhook.js";
export {
  WEBHOOK_MAX_BODY_BYTES,
  WEBHOOK_SECRET_KIND,
  type WebhookDeps,
  type WebhookEvents,
  type WebhookTarget,
} from "./webhook-inbound.js";

export function mountWebhookHttpRoutes(app: Hono, deps: WebhookDeps) {
  const secretCache: WebhookSecretCache = new Map();
  const senderCache: WakeSenderSecretCache = new Map();

  // The host wake gate asks who a sender token belongs to before it appends a silent record (#611).
  mountWakeSenderVerifyRoute(app, deps, senderCache);

  app.post("/api/v1/bots/:botId/webhook", async (c) => {
    const unauthorized = () => c.json({ error: "Unauthorized" }, 401);

    // Reject oversized bodies before target lookup so size limits do not reveal active bots.
    const raw = await readBoundedBody(c.req.raw, WEBHOOK_MAX_BODY_BYTES);
    if (raw === null) {
      return c.json({ error: "Payload too large" }, 413);
    }

    let target: Awaited<ReturnType<typeof loadWebhookTarget>>;
    try {
      target = await loadWebhookTarget(deps, secretCache, c.req.param("botId"));
    } catch (error) {
      if (error instanceof SecretStoreUnavailableError) {
        return c.json({ error: "Service unavailable" }, 503);
      }
      throw error;
    }

    // Same 401 for missing bot, missing secret, and bad bearer so bot ids are not enumerable.
    if (!target || !hasValidBearerToken(c.req.header("authorization"), target.expected)) {
      return unauthorized();
    }

    const webhookRoutines = await deps.prisma.routine.findMany({
      where: {
        botId: target.bot.id,
        spaceId: target.bot.spaceId,
        // The delivery runs as the bot's creator, so only their own routines may ride on it.
        userId: target.bot.userId,
        active: true,
        webhookEnabled: true,
      },
      select: {
        id: true,
        name: true,
        prompt: true,
        modelProvider: true,
        modelId: true,
        thinkingLevel: true,
      },
      orderBy: { updatedAt: "desc" },
      take: 5,
    });
    if (webhookRoutines.length === 0) {
      return c.json({ ok: true, ignored: true });
    }

    const payload = parseWebhookPayload(raw, c.req.header("content-type"));

    // A sender token proves who is ringing the bot; the bearer above only proves the callee. A
    // token that does not match its bot, or a claimed id the token contradicts, is refused before
    // anything is delivered, so a run never sees a name the edge could not check.
    let verifiedSenderId: string | null = null;
    const senderHeader = c.req.header(WAKE_SENDER_HEADER);
    if (senderHeader) {
      try {
        verifiedSenderId = await resolveWakeSender(deps, senderCache, target, senderHeader);
      } catch (error) {
        if (error instanceof SecretStoreUnavailableError) {
          return c.json({ error: "Service unavailable" }, 503);
        }
        throw error;
      }
      if (!verifiedSenderId) return unauthorized();
      const claimedId = typeof payload.fromBotId === "string" ? payload.fromBotId.trim() : "";
      if (claimedId && claimedId !== verifiedSenderId) {
        return c.json({ error: "sender_mismatch" }, 400);
      }
    }

    // With a token a bot claim is proven. Without one it is still only a label, and a bot that
    // dropped the header would otherwise slip past the check by deleting it. Once every run has a
    // token, enforcement refuses that fallback; a human, skill or harness label names no bot and
    // so is delivered as today (TASK-456).
    // A bot: source names a bot just as fromBotId does, so dropping one of the two must not be a
    // way past the gate. bin/wake fills both; a hand-written POST need not.
    const claimedBotId = typeof payload.fromBotId === "string" ? payload.fromBotId.trim() : "";
    const claimedBotSource =
      typeof payload.source === "string" && payload.source.trim().toLowerCase().startsWith("bot:");
    if (!senderHeader && deps.requireWakeSender && (claimedBotId || claimedBotSource)) {
      return c.json({ error: "sender_unverified" }, 401);
    }

    const sender = wakeSender(payload, verifiedSenderId);
    // The doorbell's reply token lets the woken run answer its thread. A value that fails the shape
    // rule is treated as absent: it is never stored, exported or redacted.
    const replyToken = usableWakeReplyToken(payload.replyToken);
    const eventPrompt = formatWebhookPrompt(payload, sender);

    // A payload id often names the resource, not the delivery, so only byte-identical retries collapse.
    const idempotencyKey =
      c.req.header("idempotency-key")?.trim() ||
      c.req.header("x-idempotency-key")?.trim() ||
      c.req.header("webhook-id")?.trim() ||
      c.req.header("svix-id")?.trim() ||
      (typeof payload.id === "string" || typeof payload.event_id === "string" ? raw : "") ||
      undefined;

    return webhookDeliveryResponse(
      c,
      deliverWebhookEvent(deps, target, {
        prompt: eventPrompt,
        routines: webhookRoutines,
        source: "webhook",
        idempotencyKey,
        // A doorbell wake answers its own thread, so it needs a run of its own: held behind a
        // live chat run, the delivery is parked with no run that will ever claim it. A wake
        // without a reply token keeps the ordinary steering path.
        ...(replyToken ? { wakeReplyToken: replyToken, allowParallelRun: true } : {}),
      }).then(async (delivery) => {
        if (sender) {
          await bestEffort(
            "wake receipts",
            recordWakeReceipts(deps, target, sender, delivery.messageId),
          );
        }
        return delivery;
      }),
    );
  });

  mountGithubWebhookRoute(app, deps, secretCache);
}
