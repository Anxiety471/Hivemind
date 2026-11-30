import type { DecisionEndpoint } from "../../../decisions/decision-models.js";

/** TypeSafe's System One API, which answers decision questions for its own models. */
export const TYPESAFE_DECISIONS: DecisionEndpoint = {
  url: "https://api.typesafe.ai/v1/systemone",
  // TypeSafe refuses image requests unless the caller opts in per request.
  headers: ({ images }): Record<string, string> =>
    images > 0 ? { "TypeSafe-Danger-Zone-Images": "true" } : {},
};
