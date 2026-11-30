import type { AgentRunRequest } from "@rakazo/adapter-kit";
import { usableModelId } from "@rakazo/contracts";
import { appliedModelRole } from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import { resolveDeploymentModel } from "../../models/deployment-model.js";
import type { ModelCredential } from "../../models/model-selection.js";
import { findConnectedModelCredential } from "../../models/model-selection.js";
import type { RunHold } from "../lifecycle/run-attempt.js";
import { modelCreditBillingEnabled } from "../turn/run-model.js";
import type { JobTriageActions, JobTriagePlan } from "./job-triage.js";

/** The effort a request that needs careful reasoning gets when nobody chose one. */
const RAISED_THINKING: AgentRunRequest["model"]["thinkingLevel"] = "high";

type SelectedModel = {
  provider: string | null | undefined;
  id: string | null | undefined;
  thinkingLevel: AgentRunRequest["model"]["thinkingLevel"] | undefined;
  credential: ModelCredential;
};

/**
 * The model a triaged turn starts on: the first connected model of the member's Quick replies
 * list for a quick reply, else the selected model with raised effort for a hard request. A model
 * the run or its bot names keeps its model; an effort someone chose is kept. Records each change
 * in `actions`. Once running, a failing light model falls back along the main model's list.
 */
export async function triagedTurnModel(
  hold: RunHold,
  selected: SelectedModel,
  input: { plan: JobTriagePlan; namedModel: boolean; actions: JobTriageActions },
): Promise<SelectedModel> {
  const { deps, run } = hold;
  const { plan, actions } = input;
  if (plan.light && !input.namedModel) {
    const { primary, backups } = await appliedModelRole(deps.prisma, run, "light");
    const hostedProvider = (await modelCreditBillingEnabled(deps))
      ? resolveDeploymentModel().provider
      : undefined;
    for (const choice of primary ? [primary, ...backups] : backups) {
      const id = usableModelId(choice.modelId);
      if (!id) continue;
      const credential = await findConnectedModelCredential(
        deps.prisma,
        deps.secretStore,
        run,
        choice.provider,
        id,
        { credentialId: choice.credentialId },
      );
      if (!credential && choice.provider !== hostedProvider) {
        getLogger().info("job triage light model not connected", { provider: choice.provider });
        continue;
      }
      actions.light = true;
      return {
        provider: choice.provider,
        id,
        thinkingLevel: (choice.thinkingLevel ?? null) as SelectedModel["thinkingLevel"],
        credential,
      };
    }
  }
  if (plan.raiseEffort && !selected.thinkingLevel) {
    actions.raiseEffort = true;
    return { ...selected, thinkingLevel: RAISED_THINKING };
  }
  return selected;
}
