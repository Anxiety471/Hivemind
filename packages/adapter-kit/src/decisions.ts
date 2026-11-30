import type { AdapterContext, AgentUsage, ModelCallObserver } from "./types.js";

/** A bounded semantic choice. Callers own criteria and the policy applied to an answer. */
export interface DecisionQuestion {
  type: "choice";
  instructions: string;
  criteria: Record<string, string>;
}
/** A PNG or JPEG image, base64 without a data: prefix. Referenced by key from state, instructions or criteria. */
export interface DecisionImageAsset {
  type: "image";
  format: "png" | "jpg";
  data_base64: string;
}
export interface DecisionRequest {
  model: string;
  state: Record<string, unknown>;
  questions: Record<string, DecisionQuestion>;
  /** Images keyed by reference string; every key must appear in state, instructions or criteria. */
  assets?: Record<string, DecisionImageAsset>;
}
export interface DecisionAnswer {
  type: "choice";
  choice: string;
  confidence?: number;
  /** The model's calibrated probability per criteria key, when it reports them. */
  probabilities?: Record<string, number>;
}
export interface DecisionResult {
  model: string;
  answers: Record<string, DecisionAnswer>;
  usage?: AgentUsage;
}
export interface DecisionProvider {
  decide(request: DecisionRequest, context: AdapterContext): Promise<DecisionResult>;
}
export interface DecisionProviderOptions {
  apiKey: string;
  fetch?: typeof fetch;
  callObserver?: ModelCallObserver;
  onUsage?: (
    event: AgentUsage & { type: "usage"; provider: string; model: string; callId: string },
  ) => Promise<unknown>;
}

export class DecisionProviderError extends Error {
  constructor(
    readonly kind: "authentication" | "invalid" | "invalid_response" | "busy" | "unavailable",
    /** The wait a busy provider asked for, which the shared retry policy honors. */
    readonly retryAfterMs?: number,
  ) {
    super("Decision provider could not complete the request");
  }
}
