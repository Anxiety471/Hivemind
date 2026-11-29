import { describe, expect, it, vi } from "vitest";
import { OPENCODE_GO_PLAN_LIMITS, parseOpenCodeGoUsage } from "./opencode-go-usage.js";

// The response example from the OpenCode Go usage docs.
const docsBody = {
  usage: {
    rolling: { status: "ok", percent: 30, resetsAt: "2026-11-21T15:00:00.000Z" },
    weekly: { status: "rate-limited", percent: 100, resetsAt: "2026-11-23T00:00:00.000Z" },
    monthly: { status: "ok", percent: 50, resetsAt: "2026-12-01T00:00:00.000Z" },
  },
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

describe("parseOpenCodeGoUsage", () => {
  it("names the 5-hour, weekly and monthly meters by their limits", () => {
    expect(parseOpenCodeGoUsage(docsBody)).toEqual([
      { period: "session", usedPercent: 30, resetsAt: "2026-11-21T15:00:00.000Z" },
      { period: "week", usedPercent: 100, resetsAt: "2026-11-23T00:00:00.000Z" },
      { period: "month", usedPercent: 50, resetsAt: "2026-12-01T00:00:00.000Z" },
    ]);
  });

  it("leaves out a meter the response does not carry", () => {
    expect(
      parseOpenCodeGoUsage({
        usage: { weekly: { status: "ok", percent: 4, resetsAt: null } },
      }),
    ).toEqual([{ period: "week", usedPercent: 4, resetsAt: null }]);
    expect(parseOpenCodeGoUsage({ usage: {} })).toEqual([]);
  });

  it("rejects a body without the usage object", () => {
    expect(() => parseOpenCodeGoUsage({ rolling: docsBody.usage.rolling })).toThrow();
    expect(() => parseOpenCodeGoUsage({ usage: { weekly: { status: "ok" } } })).toThrow();
  });
});

describe("OPENCODE_GO_PLAN_LIMITS", () => {
  it("reads the meters with the Go key as a bearer token", async () => {
    const fetchImpl = vi.fn(async () => json(docsBody));
    const reading = await OPENCODE_GO_PLAN_LIMITS.read(
      { kind: "api_key", key: "oc_sk_test" },
      fetchImpl as typeof fetch,
    );
    expect(reading.windows).toHaveLength(3);
    expect(reading.balances).toEqual([]);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://opencode.ai/inference/go/v1/usage");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer oc_sk_test");
  });

  it("shows nothing, not an error, for a key without a Go subscription", async () => {
    const fetchImpl = vi.fn(async () =>
      json({ type: "error", error: { type: "EntitlementError", message: "x" } }, 403),
    );
    expect(
      await OPENCODE_GO_PLAN_LIMITS.read(
        { kind: "api_key", key: "oc_sk_test" },
        fetchImpl as typeof fetch,
      ),
    ).toEqual({ windows: [], balances: [] });
  });

  it("fails on a rejected key or a server error so the last good reading can stand", async () => {
    for (const status of [401, 500]) {
      const fetchImpl = vi.fn(async () => json({ error: "nope" }, status));
      await expect(
        OPENCODE_GO_PLAN_LIMITS.read(
          { kind: "api_key", key: "oc_sk_test" },
          fetchImpl as typeof fetch,
        ),
      ).rejects.toThrow(`http ${status}`);
    }
  });
});
