import { describe, expect, it } from "vitest";
import { parseClaudePlanLimits } from "./anthropic-plan-limits.js";

const claudeBody = {
  five_hour: { utilization: 42, resets_at: "2026-11-10T15:00:00Z" },
  seven_day: { utilization: 12.5, resets_at: "2026-11-14T00:00:00Z" },
  seven_day_opus: { utilization: 90, resets_at: "2026-11-14T00:00:00Z" },
};

describe("parseClaudePlanLimits", () => {
  it("reads the shared session and weekly windows and skips per-model ones", () => {
    expect(parseClaudePlanLimits(claudeBody)).toEqual([
      { period: "session", usedPercent: 42, resetsAt: "2026-11-10T15:00:00.000Z" },
      { period: "week", usedPercent: 12.5, resetsAt: "2026-11-14T00:00:00.000Z" },
    ]);
  });

  it("leaves out a window the plan does not have", () => {
    expect(
      parseClaudePlanLimits({ five_hour: { utilization: 3, resets_at: null }, seven_day: null }),
    ).toEqual([{ period: "session", usedPercent: 3, resetsAt: null }]);
  });
});
