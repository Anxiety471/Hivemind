import type { PlanLimitWindow } from "@rakazo/contracts";
import type { PlanLimitSource } from "../../../billing/plan-limit-source.js";
import {
  getJson,
  PlanLimitHttpError,
  percent,
  record,
  resetTime,
} from "../../../billing/plan-limit-source.js";

/** The usage meters, by the limit each one counts: 5-hour, weekly and monthly. */
const METERS = [
  ["rolling", "session"],
  ["weekly", "week"],
  ["monthly", "month"],
] as const;

/** One window per meter the response carries; a missing meter is a limit the plan lacks. */
export function parseOpenCodeGoUsage(payload: unknown): PlanLimitWindow[] {
  const usage = record(record(payload).usage);
  const windows: PlanLimitWindow[] = [];
  for (const [key, period] of METERS) {
    if (usage[key] == null) continue;
    const meter = record(usage[key]);
    windows.push({
      period,
      usedPercent: percent(meter.percent),
      resetsAt: resetTime(meter.resetsAt),
    });
  }
  return windows;
}

/** A Go subscriber's API key: the 5-hour, weekly and monthly meters of that subscription. */
export const OPENCODE_GO_PLAN_LIMITS: PlanLimitSource = {
  provider: "opencode-go",
  name: "OpenCode Go",
  kind: "api_key",
  read: async (secret, fetchImpl) => {
    if (secret.kind !== "api_key") throw new Error("kind");
    try {
      return {
        windows: parseOpenCodeGoUsage(
          await getJson(fetchImpl, "https://opencode.ai/inference/go/v1/usage", {
            authorization: `Bearer ${secret.key}`,
          }),
        ),
        balances: [],
      };
    } catch (error) {
      // A key without a Go subscription has no allowance to show; that is not an error.
      if (error instanceof PlanLimitHttpError && error.status === 403)
        return { windows: [], balances: [] };
      throw error;
    }
  },
};
