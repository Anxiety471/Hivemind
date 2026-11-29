import { describe, expect, it } from "vitest";
import { parseChatGptPlanLimits } from "./chatgpt-plan-limits.js";

describe("parseChatGptPlanLimits", () => {
  it("names each window by its length", () => {
    expect(
      parseChatGptPlanLimits({
        rate_limit: {
          primary_window: {
            used_percent: 7,
            limit_window_seconds: 18_000,
            reset_at: 1_794_326_400,
          },
          secondary_window: { used_percent: 120, limit_window_seconds: 604_800, reset_at: null },
        },
      }),
    ).toEqual([
      { period: "session", usedPercent: 7, resetsAt: "2026-11-10T16:00:00.000Z" },
      { period: "week", usedPercent: 100, resetsAt: null },
    ]);
  });

  it("rejects a body without rate limits", () => {
    expect(() => parseChatGptPlanLimits({})).toThrow();
  });
});
