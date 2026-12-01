import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import type { WebhookDeps } from "./webhook.js";
import { mountWebhookHttpRoutes, WEBHOOK_SECRET_KIND } from "./webhook.js";

const SECRET = "webhook-test-secret-value-32chars!!";
const TOKEN = `fake-reply-token-${"0123456789abcdefghijklmnopqrstuvwxyz".slice(0, 33)}`;

/** One recipient bot whose delivery starts a run. A message write would be a second, racing one. */
function deps() {
  const sendUserMessage = vi.fn(async (_input: Record<string, unknown>) => ({
    messageId: "msg-1",
    runId: "run-1",
    seq: 3,
  }));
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
  it("hands a usable token to the send, which writes it with the message", async () => {
    const { deps: fake, sendUserMessage, messageUpdate } = deps();
    const res = await post(fake, { source: "bot:engineer", message: "ready", replyToken: TOKEN });
    expect(res.status).toBe(200);
    expect(sendUserMessage).toHaveBeenCalledWith(
      expect.objectContaining({ wakeReplyToken: TOKEN, allowParallelRun: true }),
    );
    expect(messageUpdate).not.toHaveBeenCalled();
  });

  it("sends no token when the payload has none, an empty one, or a non-string", async () => {
    for (const replyToken of [undefined, "", "   ", 42, null]) {
      const { deps: fake, sendUserMessage, messageUpdate } = deps();
      const res = await post(fake, { source: "bot:engineer", message: "ready", replyToken });
      expect(res.status).toBe(200);
      expect(sendUserMessage).toHaveBeenCalledTimes(1);
      expect(sendUserMessage.mock.calls[0]![0]).not.toHaveProperty("wakeReplyToken");
      expect(sendUserMessage.mock.calls[0]![0]).not.toHaveProperty("allowParallelRun");
      expect(messageUpdate).not.toHaveBeenCalled();
    }
  });

  it("treats a token that fails the shape rule as absent, and still delivers", async () => {
    const padded = ` ${TOKEN} `;
    const withSpace = `${TOKEN.slice(0, 20)} ${TOKEN.slice(20)}`;
    for (const replyToken of ["e", "short-token-123", padded, withSpace, `${TOKEN}\n`]) {
      const { deps: fake, sendUserMessage, messageUpdate } = deps();
      const res = await post(fake, { source: "bot:engineer", message: "ready", replyToken });
      expect(res.status).toBe(200);
      expect(sendUserMessage).toHaveBeenCalledTimes(1);
      expect(sendUserMessage.mock.calls[0]![0]).not.toHaveProperty("wakeReplyToken");
      expect(sendUserMessage.mock.calls[0]![0]).not.toHaveProperty("allowParallelRun");
      expect(messageUpdate).not.toHaveBeenCalled();
    }
  });
});
