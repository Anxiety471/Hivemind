import type { PlanLimitWindow } from "@rakazo/contracts";
import type { PlanLimitSource } from "../../../billing/plan-limit-source.js";
import {
  getJson,
  percent,
  periodFor,
  record,
  resetTime,
} from "../../../billing/plan-limit-source.js";
import {
  CHATGPT_OAUTH_PROVIDER,
  oauthCredentialAccountId,
} from "../../../runtime/pi/models/pi-oauth.js";

/** The account's primary and secondary windows, named by their length. */
export function parseChatGptPlanLimits(payload: unknown): PlanLimitWindow[] {
  const limits = record(record(payload).rate_limit);
  const windows: PlanLimitWindow[] = [];
  for (const key of ["primary_window", "secondary_window"]) {
    if (limits[key] == null) continue;
    const window = record(limits[key]);
    const period = periodFor(window.limit_window_seconds);
    if (!period) continue;
    windows.push({
      period,
      usedPercent: percent(window.used_percent),
      resetsAt: resetTime(window.reset_at),
    });
  }
  return windows;
}

/** The ChatGPT subscription behind a Codex sign-in: its account's rate-limit windows. */
export const CHATGPT_PLAN_LIMITS: PlanLimitSource = {
  provider: CHATGPT_OAUTH_PROVIDER,
  name: "ChatGPT",
  kind: "oauth",
  read: async (secret, fetchImpl) => {
    if (secret.kind !== "oauth") throw new Error("kind");
    const accountId = oauthCredentialAccountId(secret.credential);
    if (!accountId) throw new Error("account");
    return {
      windows: parseChatGptPlanLimits(
        await getJson(fetchImpl, "https://chatgpt.com/backend-api/wham/usage", {
          authorization: `Bearer ${secret.credential.access}`,
          "chatgpt-account-id": accountId,
          originator: "rakazo",
        }),
      ),
      balances: [],
    };
  },
};
