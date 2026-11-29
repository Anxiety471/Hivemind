import type { PlanBalance } from "@rakazo/contracts";
import type { PlanLimitSource } from "../../../billing/plan-limit-source.js";
import { getJson, record } from "../../../billing/plan-limit-source.js";

/** The balances `GET /user/balance` reports: one per currency, the total left to spend. */
export function parseDeepSeekBalance(payload: unknown): PlanBalance[] {
  const body = record(payload);
  if (!Array.isArray(body.balance_infos)) throw new Error("schema");
  return body.balance_infos.map((entry) => {
    const info = record(entry);
    const amount = typeof info.total_balance === "string" ? Number(info.total_balance) : NaN;
    if (typeof info.currency !== "string" || !Number.isFinite(amount)) throw new Error("schema");
    return { amount, currency: info.currency };
  });
}

/** A DeepSeek API key's prepaid balance. Its key is the only credential the endpoint takes. */
export const DEEPSEEK_PLAN_LIMITS: PlanLimitSource = {
  provider: "deepseek",
  name: "DeepSeek",
  kind: "api_key",
  read: async (secret, fetchImpl) => {
    if (secret.kind !== "api_key") throw new Error("kind");
    return {
      windows: [],
      balances: parseDeepSeekBalance(
        await getJson(fetchImpl, "https://api.deepseek.com/user/balance", {
          authorization: `Bearer ${secret.key}`,
        }),
      ),
    };
  },
};
