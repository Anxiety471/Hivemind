import type { DecisionEndpoint } from "../../../decisions/decision-models.js";

/**
 * OpenRouter's Decisions API. It takes the same request body as TypeSafe's, image assets included,
 * and needs no opt-in header for them.
 */
export const OPENROUTER_DECISIONS: DecisionEndpoint = {
  url: "https://openrouter.ai/api/alpha/decisions",
};
