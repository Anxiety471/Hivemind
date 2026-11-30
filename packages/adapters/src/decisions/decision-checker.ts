import { DEFAULT_JEV_MODEL, typesafeApiKey } from "../approvals/auto-review.js";
import { savedDecisionApiKey } from "../approvals/decision-key.js";
import { effectiveModelRole } from "../models/model-roles.js";
import type { DecisionTransport } from "./decision-models.js";
import { decisionModel } from "./decision-models.js";

/** The deployment's decisions provider when the member has not picked a decision model. */
const DEFAULT_DECISION_PROVIDER: DecisionTransport = "typesafe";

/** The decision model and key a semantic check runs with. */
export type DecisionChecker = {
  provider: DecisionTransport;
  model: string;
  apiKey: string;
};

/**
 * The decision model and key a semantic check runs with: the member's approval decision model
 * when its provider has a saved key, else Jev with the member's saved TypeSafe key or the
 * deployment's TYPESAFE_API_KEY. Undefined means there is no checker, and nothing is checked.
 */
export async function decisionChecker(
  deps: Parameters<typeof savedDecisionApiKey>[0],
  scope: { userId: string; spaceId: string },
  env: NodeJS.ProcessEnv = process.env,
): Promise<DecisionChecker | undefined> {
  const approval = (await effectiveModelRole(deps.prisma, scope, "approval", {})).primary;
  const chosen = approval ? decisionModel(approval.provider, approval.modelId) : undefined;
  if (chosen) {
    const apiKey = await savedDecisionApiKey(deps, scope, chosen.provider);
    if (apiKey) return { provider: chosen.provider, model: chosen.id, apiKey };
  }
  const apiKey =
    (await savedDecisionApiKey(deps, scope, DEFAULT_DECISION_PROVIDER)) ?? typesafeApiKey(env);
  return apiKey
    ? { provider: DEFAULT_DECISION_PROVIDER, model: DEFAULT_JEV_MODEL, apiKey }
    : undefined;
}
