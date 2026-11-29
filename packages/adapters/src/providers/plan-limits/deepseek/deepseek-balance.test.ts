import { describe, expect, it, vi } from "vitest";
import { DEEPSEEK_PLAN_LIMITS, parseDeepSeekBalance } from "./deepseek-balance.js";

// Shape of GET /user/balance, with made-up amounts.
const balanceBody = {
  is_available: true,
  balance_infos: [
    { currency: "USD", total_balance: "4.50", granted_balance: "0.00", topped_up_balance: "4.50" },
  ],
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

describe("parseDeepSeekBalance", () => {
  it("reads each currency's total balance as a number", () => {
    expect(
      parseDeepSeekBalance({
        is_available: false,
        balance_infos: [
          { currency: "CNY", total_balance: "110.00" },
          { currency: "USD", total_balance: "0" },
        ],
      }),
    ).toEqual([
      { amount: 110, currency: "CNY" },
      { amount: 0, currency: "USD" },
    ]);
  });

  it("rejects a body without balances or with a balance that is not a number", () => {
    expect(() => parseDeepSeekBalance({ is_available: true })).toThrow();
    expect(() =>
      parseDeepSeekBalance({ balance_infos: [{ currency: "USD", total_balance: "n/a" }] }),
    ).toThrow();
  });
});

describe("DEEPSEEK_PLAN_LIMITS", () => {
  it("reads the balance with the API key as a bearer token and reports no windows", async () => {
    const fetchImpl = vi.fn(async () => json(balanceBody));
    const reading = await DEEPSEEK_PLAN_LIMITS.read(
      { kind: "api_key", key: "sk-test" },
      fetchImpl as typeof fetch,
    );
    expect(reading).toEqual({ windows: [], balances: [{ amount: 4.5, currency: "USD" }] });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.deepseek.com/user/balance");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer sk-test");
    expect(init.redirect).toBe("error");
  });

  it("fails on an error status instead of reporting a balance", async () => {
    const fetchImpl = vi.fn(async () => json({ error: "nope" }, 401));
    await expect(
      DEEPSEEK_PLAN_LIMITS.read({ kind: "api_key", key: "sk-test" }, fetchImpl as typeof fetch),
    ).rejects.toThrow("http 401");
  });
});
