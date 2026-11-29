import type { OAuthCredential } from "@earendil-works/pi-ai";
import { describe, expect, it, vi } from "vitest";
import { serializeModelSecret } from "../models/model-secret.js";
import {
  ANTHROPIC_PLAN_LIMITS,
  parseClaudePlanLimits,
} from "../providers/plan-limits/anthropic/anthropic-plan-limits.js";
import { DEEPSEEK_PLAN_LIMITS } from "../providers/plan-limits/deepseek/deepseek-balance.js";
import { CHATGPT_PLAN_LIMITS } from "../providers/plan-limits/openai-codex/chatgpt-plan-limits.js";
import { ANTHROPIC_OAUTH_PROVIDER } from "../runtime/pi/models/pi-oauth.js";
import { PlanLimitsReader, readMemberPlanLimits } from "./plan-limits.js";

const NOW = Date.parse("2026-11-10T12:00:00Z");

function credential(overrides: Partial<OAuthCredential> = {}): OAuthCredential {
  return {
    type: "oauth",
    access: "access-token",
    refresh: "refresh-token",
    expires: NOW + 3_600_000,
    ...overrides,
  } as OAuthCredential;
}

const oauth = (overrides: Partial<OAuthCredential> = {}) => ({
  kind: "oauth" as const,
  credential: credential(overrides),
});

const claudeBody = {
  five_hour: { utilization: 42, resets_at: "2026-11-10T15:00:00Z" },
  seven_day: { utilization: 12.5, resets_at: "2026-11-14T00:00:00Z" },
};

const opencodeBody = {
  usage: {
    rolling: { status: "ok", percent: 30, resetsAt: "2026-11-21T15:00:00.000Z" },
    monthly: { status: "ok", percent: 50, resetsAt: "2026-12-01T00:00:00.000Z" },
  },
};

const deepseekBody = {
  is_available: true,
  balance_infos: [{ currency: "USD", total_balance: "4.50" }],
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

describe("PlanLimitsReader", () => {
  it("reuses a recent reading instead of asking the provider again", async () => {
    let now = NOW;
    const fetchImpl = vi.fn(async () => json(claudeBody));
    const reader = new PlanLimitsReader(fetchImpl as typeof fetch, () => now);
    await reader.read("k", ANTHROPIC_PLAN_LIMITS, oauth());
    now += 30_000;
    const again = await reader.read("k", ANTHROPIC_PLAN_LIMITS, oauth());
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(again?.windows[0]?.usedPercent).toBe(42);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.anthropic.com/api/oauth/usage");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer access-token");
  });

  it("keeps the last good reading when a later read fails", async () => {
    let now = NOW;
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(json(claudeBody))
      .mockResolvedValueOnce(json({ error: "nope" }, 500));
    const reader = new PlanLimitsReader(fetchImpl as typeof fetch, () => now);
    await reader.read("k", ANTHROPIC_PLAN_LIMITS, oauth());
    now += 120_000;
    expect((await reader.read("k", ANTHROPIC_PLAN_LIMITS, oauth()))?.windows).toHaveLength(2);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("reads nothing for an expired token or a reading with no windows or balance", async () => {
    const fetchImpl = vi.fn(async () => json({ balance_infos: [] }));
    const reader = new PlanLimitsReader(fetchImpl as typeof fetch, () => NOW);
    expect(await reader.read("b", ANTHROPIC_PLAN_LIMITS, oauth({ expires: NOW - 1 }))).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(await reader.read("c", DEEPSEEK_PLAN_LIMITS, { kind: "api_key", key: "sk" })).toBeNull();
  });

  it("needs the ChatGPT account the sign-in belongs to", async () => {
    const fetchImpl = vi.fn(async () =>
      json({
        rate_limit: { primary_window: { used_percent: 5, limit_window_seconds: 18_000 } },
      }),
    );
    const reader = new PlanLimitsReader(fetchImpl as typeof fetch, () => NOW);
    expect(await reader.read("a", CHATGPT_PLAN_LIMITS, oauth())).toBeNull();
    const signedIn = oauth({ accountId: "acct-1" } as Partial<OAuthCredential>);
    expect(await reader.read("b", CHATGPT_PLAN_LIMITS, signedIn)).toEqual({
      windows: [{ period: "session", usedPercent: 5, resetsAt: null }],
      balances: [],
    });
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>)["chatgpt-account-id"]).toBe("acct-1");
  });

  it("reads a prepaid balance from an API key", async () => {
    const fetchImpl = vi.fn(async () => json(deepseekBody));
    const reader = new PlanLimitsReader(fetchImpl as typeof fetch, () => NOW);
    expect(await reader.read("d", DEEPSEEK_PLAN_LIMITS, { kind: "api_key", key: "sk" })).toEqual({
      windows: [],
      balances: [{ amount: 4.5, currency: "USD" }],
    });
  });
});

describe("readMemberPlanLimits", () => {
  it("lists the member's connections a provider reports on and skips the rest", async () => {
    const rows = [
      { id: "c1", provider: ANTHROPIC_OAUTH_PROVIDER, label: "me@example.com", secretId: "s1" },
      { id: "c2", provider: ANTHROPIC_OAUTH_PROVIDER, label: "Anthropic key", secretId: "s2" },
      { id: "c3", provider: "openai-codex", label: "ChatGPT", secretId: "s3" },
      { id: "c4", provider: "deepseek", label: "DeepSeek", secretId: "s4" },
      { id: "c5", provider: "opencode-go", label: "OpenCode Go", secretId: "s5" },
    ];
    const plaintext: Record<string, string> = {
      s1: serializeModelSecret({ kind: "oauth", credential: credential() }),
      s2: serializeModelSecret({ kind: "api_key", key: "sk-anthropic" }),
      s3: serializeModelSecret({ kind: "oauth", reconnectRequired: true }),
      s4: serializeModelSecret({ kind: "api_key", key: "sk-deepseek" }),
      s5: serializeModelSecret({ kind: "api_key", key: "sk-go" }),
    };
    const prisma = {
      userModelCredential: { findMany: vi.fn(async () => rows) },
      secret: {
        findMany: vi.fn(async () =>
          rows.map((row) => ({ id: row.secretId, ciphertext: row.secretId })),
        ),
      },
    };
    const reader = new PlanLimitsReader(
      (async (url: string) =>
        json(
          url.includes("deepseek")
            ? deepseekBody
            : url.includes("opencode.ai")
              ? opencodeBody
              : claudeBody,
        )) as typeof fetch,
      () => NOW,
    );
    vi.spyOn(Date, "now").mockReturnValue(NOW);
    const plans = await readMemberPlanLimits(
      prisma as never,
      { load: async (ciphertext: string) => plaintext[ciphertext]! },
      "u1",
      reader,
      vi.fn(),
    );
    vi.restoreAllMocks();
    expect(plans).toEqual([
      {
        credentialId: "c1",
        name: "Claude",
        label: "me@example.com",
        windows: parseClaudePlanLimits(claudeBody),
      },
      {
        credentialId: "c4",
        name: "DeepSeek",
        label: "DeepSeek",
        windows: [],
        balances: [{ amount: 4.5, currency: "USD" }],
      },
      {
        credentialId: "c5",
        name: "OpenCode Go",
        label: "OpenCode Go",
        windows: [
          { period: "session", usedPercent: 30, resetsAt: "2026-11-21T15:00:00.000Z" },
          { period: "month", usedPercent: 50, resetsAt: "2026-12-01T00:00:00.000Z" },
        ],
      },
    ]);
  });

  it("starts a refresh for an expired sign-in", async () => {
    const rows = [
      { id: "c1", provider: ANTHROPIC_OAUTH_PROVIDER, label: "Claude", secretId: "s1" },
    ];
    const prisma = {
      userModelCredential: { findMany: vi.fn(async () => rows) },
      secret: { findMany: vi.fn(async () => [{ id: "s1", ciphertext: "x" }]) },
    };
    const expired = serializeModelSecret({
      kind: "oauth",
      credential: credential({ expires: 1 }),
    });
    const onExpired = vi.fn();
    const plans = await readMemberPlanLimits(
      prisma as never,
      { load: async () => expired },
      "u1",
      new PlanLimitsReader(vi.fn() as never),
      onExpired,
    );
    expect(plans).toEqual([]);
    expect(onExpired).toHaveBeenCalledWith("s1", ANTHROPIC_OAUTH_PROVIDER);
  });
});
