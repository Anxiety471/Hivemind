import type { ModelCatalogEntry } from "@rakazo/contracts";
import { OPENROUTER_DECISIONS } from "../providers/decision/openrouter/openrouter-decisions.js";
import { TYPESAFE_DECISIONS } from "../providers/decision/typesafe/typesafe-decisions.js";

/** The decisions API a model is sent to. The provider it is listed under is the key that runs it. */
export type DecisionTransport = "openrouter" | "typesafe";

/** Where one decisions API takes requests, and the headers a request needs there. */
export type DecisionEndpoint = {
  url: string;
  headers?: (request: { images: number }) => Record<string, string>;
};

const endpoints: Record<DecisionTransport, DecisionEndpoint> = {
  openrouter: OPENROUTER_DECISIONS,
  typesafe: TYPESAFE_DECISIONS,
};

export function decisionEndpoint(transport: DecisionTransport): DecisionEndpoint {
  return endpoints[transport];
}

/** Protocol/pricing belongs to the adapter catalog, never approval policy. */
const models: Array<{
  transport: DecisionTransport;
  providerName: string;
  id: string;
  label: string;
  inputUsdPerMillion: number;
  catalogProbe?: boolean;
}> = [
  {
    transport: "openrouter",
    providerName: "OpenRouter",
    id: "typesafe/jev-1.14",
    label: "Jev 1.14",
    inputUsdPerMillion: 0.042,
  },
  // The versioned id: the alias would move to a newer release without a settings change.
  {
    transport: "typesafe",
    providerName: "TypeSafe",
    id: "jev-1.14.0",
    label: "Jev 1.14 (TypeSafe)",
    inputUsdPerMillion: 0.042,
    // The key can be tested against TypeSafe's model list before it is saved.
    catalogProbe: true,
  },
];

export function decisionModel(provider: string, id: string) {
  const model = models.find((entry) => entry.transport === provider && entry.id === id);
  return model
    ? {
        provider: model.transport,
        id: model.id,
        label: model.label,
        inputUsdPerMillion: model.inputUsdPerMillion,
      }
    : undefined;
}

/** Decision models for the approval role. Each is listed under the provider whose key runs it. */
export function decisionModelCatalog(): ModelCatalogEntry[] {
  return models.map((model) => ({
    provider: model.transport,
    providerName: model.providerName,
    id: model.id,
    label: model.label,
    protocol: "decisions",
    billing: "Uses your API key",
    auth: "api-key",
    ...(model.catalogProbe ? { catalogProbe: true } : {}),
  }));
}
