import type { PlanLimitWindow } from "@rakazo/contracts";
import type { PlanLimitSource } from "../../../billing/plan-limit-source.js";
import { getJson, percent, record, resetTime } from "../../../billing/plan-limit-source.js";
import { ANTHROPIC_OAUTH_PROVIDER } from "../../../runtime/pi/models/pi-oauth.js";

/** Session and weekly windows; per-model weekly limits do not gate the shared allowance. */
export function parseClaudePlanLimits(payload: unknown): PlanLimitWindow[] {
  const body = record(payload);
  const windows: PlanLimitWindow[] = [];
  for (const [key, period] of [
    ["five_hour", "session"],
    ["seven_day", "week"],
  ] as const) {
    if (body[key] == null) continue;
    const window = record(body[key]);
    windows.push({
      period,
      usedPercent: percent(window.utilization),
      resetsAt: resetTime(window.resets_at),
    });
  }
  return windows;
}

/** The Claude subscription behind an OAuth sign-in: its session and weekly windows. */
export const ANTHROPIC_PLAN_LIMITS: PlanLimitSource = {
  provider: ANTHROPIC_OAUTH_PROVIDER,
  name: "Claude",
  kind: "oauth",
  read: async (secret, fetchImpl) => {
    if (secret.kind !== "oauth") throw new Error("kind");
    return {
      windows: parseClaudePlanLimits(
        await getJson(fetchImpl, "https://api.anthropic.com/api/oauth/usage", {
          authorization: `Bearer ${secret.credential.access}`,
          "anthropic-beta": "oauth-2025-04-20",
        }),
      ),
      balances: [],
    };
  },
};
