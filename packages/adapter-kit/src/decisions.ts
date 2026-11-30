import type { AdapterContext, AgentUsage, ModelCallObserver } from "./types.js";

/** A bounded semantic choice. Callers own criteria and the policy applied to an answer. */
export interface DecisionChoiceQuestion {
  type: "choice";
  instructions: string;
  criteria: Record<string, string>;
}
/** A yes/no question; the answer is the probability of yes. Phrase it so yes is the high value. */
export interface DecisionNoulQuestion {
  type: "noul";
  instructions: string;
  /** What counts as yes and as no, when the instructions alone leave the line unclear. */
  criteria?: { true: string; false: string };
}
export type DecisionQuestion = DecisionChoiceQuestion | DecisionNoulQuestion;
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
export interface DecisionChoiceAnswer {
  type: "choice";
  choice: string;
  confidence?: number;
  /** The model's probability per criteria key, when it reports them. */
  probabilities?: Record<string, number>;
}
export interface DecisionNoulAnswer {
  type: "noul";
  /** The probability that the answer is yes, from 0 to 1. */
  noul: number;
}
/** An answer of the same type as its question. */
export type DecisionAnswer = DecisionChoiceAnswer | DecisionNoulAnswer;
export interface DecisionResult {
  model: string;
  answers: Record<string, DecisionAnswer>;
  /**
   * Whether the numbers are calibrated probabilities. A chat model's pick is not: its noul is 0 or 1
   * and its choice has no probabilities, so a caller that acts only on a likely answer must not act.
   */
  calibrated: boolean;
  usage?: AgentUsage;
}

/** The choice answer to one question, or undefined when it is missing or of another type. */
export function choiceAnswer(
  result: Pick<DecisionResult, "answers">,
  id: string,
): DecisionChoiceAnswer | undefined {
  const answer = result.answers[id];
  return answer?.type === "choice" ? answer : undefined;
}

/** The probability of yes for one noul question, or undefined when it is missing. */
export function noulAnswer(
  result: Pick<DecisionResult, "answers">,
  id: string,
): number | undefined {
  const answer = result.answers[id];
  return answer?.type === "noul" ? answer.noul : undefined;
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
