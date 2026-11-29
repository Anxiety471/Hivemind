import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import type { WebhookDeps } from "./webhook.js";
import { mountWebhookHttpRoutes, WEBHOOK_SECRET_KIND } from "./webhook.js";

const SECRET = "webhook-test-secret-value-32chars!!";

/** One recipient bot whose delivery starts a run; the message write is observable. */
function deps() {
  const sendUserMessage = vi.fn(async () => ({ messageId: "msg-1", runId: "run-1", seq: 3 }));
  const messageUpdate = vi.fn(async () => ({ id: "msg-1" }));
  const prisma = {
    user: { findUnique: vi.fn(async () => ({ deactivatedAt: null })) },
    bot: {
      findUnique: vi.fn(async () => ({
        id: "bot-1",
        spaceId: "ws-1",
        userId: "user-1",
        webhookSecretId: "secret-1",
        thread: { id: "thread-1" },
      })),
    },
    secret: {
      findUnique: vi.fn(async () => ({
        id: "secret-1",
        ciphertext: "cipher",
        kind: WEBHOOK_SECRET_KIND,
        userId: "user-1",
        spaceId: "ws-1",
      })),
    },
    routine: {
      findMany: vi.fn(async () => [
        {
          id: "routine-1",
          name: "Triage",
          prompt: "Triage this event.",
          modelProvider: null,
          modelId: null,
          thinkingLevel: null,
        },
      ]),
    },
    message: { update: messageUpdate },
  };
  const deps = {
    prisma: prisma as unknown as WebhookDeps["prisma"],
    secrets: { load: async () => SECRET } as unknown as WebhookDeps["secrets"],
    events: { sendUserMessage, notify: vi.fn(async () => {}) },
    jobs: { enqueue: vi.fn(async () => undefined) } as unknown as WebhookDeps["jobs"],
  };
  return { deps, sendUserMessage, messageUpdate };
}

async function post(deps: WebhookDeps, payload: Record<string, unknown>) {
  const app = new Hono();
  mountWebhookHttpRoutes(app, deps);
  return app.request("/api/v1/bots/bot-1/webhook", {
    method: "POST",
    headers: { authorization: `Bearer ${SECRET}`, "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
}

describe("a wake's reply token on the message it delivers", () => {
  it("stores the payload's replyToken on the delivered message, after it is sent", async () => {
    const { deps: fake, sendUserMessage, messageUpdate } = deps();
    const res = await post(fake, {
      source: "bot:engineer",
      message: "ready",
      replyToken: "fake-reply-token-1",
    });
    expect(res.status).toBe(200);
    expect(messageUpdate).toHaveBeenCalledTimes(1);
    expect(messageUpdate).toHaveBeenCalledWith({
      where: { id: "msg-1" },
      data: { wakeReplyToken: "fake-reply-token-1" },
      select: { id: true },
    });
    expect(messageUpdate.mock.invocationCallOrder[0]).toBeGreaterThan(
      sendUserMessage.mock.invocationCallOrder[0]!,
    );
  });

  it("stores nothing when the payload has no reply token or an empty one", async () => {
    for (const replyToken of [undefined, "", "   ", 42, null]) {
      const { deps: fake, sendUserMessage, messageUpdate } = deps();
      const res = await post(fake, { source: "bot:engineer", message: "ready", replyToken });
      expect(res.status).toBe(200);
      expect(sendUserMessage).toHaveBeenCalledTimes(1);
      expect(messageUpdate).not.toHaveBeenCalled();
    }
  });

  it("keeps the delivery when the token write fails", async () => {
    const { deps: fake, sendUserMessage, messageUpdate } = deps();
    messageUpdate.mockRejectedValueOnce(new Error("fake write outage"));
    const res = await post(fake, {
      source: "bot:engineer",
      message: "ready",
      replyToken: "fake-reply-token-1",
    });
    expect(res.status).toBe(200);
    expect(sendUserMessage).toHaveBeenCalledTimes(1);
    expect(await res.json()).toEqual({ ok: true, messageId: "msg-1", runId: "run-1", seq: 3 });
  });
});
