import { currentDbContext } from "@rakazo/db";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import type { WakeSenderSecretCache } from "./wake-sender-token.js";
import { mountWakeSenderVerifyRoute, WAKE_SENDER_VERIFY_PATH } from "./wake-sender-verify.js";
import type { WebhookDeps } from "./webhook-inbound.js";

const TOKEN = "sender-token-value-32-characters!!";
const BOT = { id: "bot-1", spaceId: "ws-1", userId: "user-1" };

function mount(overrides: { bot?: typeof BOT | null; load?: () => string | null } = {}) {
  const bot = overrides.bot === undefined ? BOT : overrides.bot;
  // Which row-level-security context each read ran in: both tables are RLS-gated, so a read
  // outside a system scope sees nothing at all (#611 follow-up).
  const seen: { bot?: string; secret?: string } = {};
  const deps = {
    prisma: {
      bot: {
        findFirst: vi.fn(async (args: { where?: { id?: string } }) => {
          seen.bot = currentDbContext()?.kind;
          return bot && (!args.where?.id || args.where.id === bot.id) ? bot : null;
        }),
      },
      secret: {
        findFirst: vi.fn(async () => {
          seen.secret = currentDbContext()?.kind;
          return { id: "secret-1", ciphertext: "cipher" };
        }),
      },
    },
    secrets: { load: async () => (overrides.load ?? (() => TOKEN))() },
    events: { sendUserMessage: vi.fn(), notify: vi.fn() },
    jobs: { enqueue: vi.fn() },
  } as unknown as WebhookDeps;
  const app = new Hono();
  const cache: WakeSenderSecretCache = new Map();
  mountWakeSenderVerifyRoute(app, deps, cache);
  return { app, seen };
}

function ask(app: Hono, body: unknown, headers: Record<string, string> = {}) {
  return app.request(WAKE_SENDER_VERIFY_PATH, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("POST /internal/wake-sender", () => {
  it("names the bot whose sender token this is", async () => {
    const res = await ask(mount().app, { botId: BOT.id, token: TOKEN });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, botId: BOT.id });
  });

  it("reads the bot and its secret as a system, so row-level security does not hide them", async () => {
    const { app, seen } = mount();
    expect((await ask(app, { botId: BOT.id, token: TOKEN })).status).toBe(200);
    expect(seen.bot).toBe("system");
    expect(seen.secret).toBe("system");
  });

  it("refuses a token that is not that bot's, without echoing it", async () => {
    const res = await ask(mount().app, { botId: BOT.id, token: "not-the-token" });
    expect(res.status).toBe(401);
    expect(await res.text()).not.toContain("not-the-token");
  });

  it("refuses a bot nobody owns", async () => {
    const res = await ask(mount({ bot: null }).app, { botId: "bot-9", token: TOKEN });
    expect(res.status).toBe(401);
  });

  it("refuses a secret it cannot decrypt", async () => {
    const res = await ask(mount({ load: () => null }).app, { botId: BOT.id, token: TOKEN });
    expect(res.status).toBe(401);
  });

  it("answers 404 through the public proxy, so the route is loopback only", async () => {
    const res = await ask(
      mount().app,
      { botId: BOT.id, token: TOKEN },
      { "x-forwarded-for": "203.0.113.9" },
    );
    expect(res.status).toBe(404);
  });

  it("refuses a body that is not an object with a bot id and a token", async () => {
    expect((await ask(mount().app, "not json")).status).toBe(400);
    expect((await ask(mount().app, { botId: BOT.id })).status).toBe(400);
    expect((await ask(mount().app, { botId: BOT.id, token: "x".repeat(5000) })).status).toBe(413);
  });
});
