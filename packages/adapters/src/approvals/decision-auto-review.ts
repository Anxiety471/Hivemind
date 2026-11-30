import type {
  AdapterContext,
  AdapterDescriptor,
  AutoReviewCapabilities,
  AutoReviewProvider,
  AutoReviewRequest,
  AutoReviewResult,
  DecisionProvider,
} from "@rakazo/adapter-kit";
import { choiceAnswer, DecisionProviderError, noulAnswer } from "@rakazo/adapter-kit";
import {
  autoReviewMinPassProbability,
  autoReviewTimeoutMs,
  reviewArgsTooLong,
  sanitizeAutoReviewReason,
  TOO_LONG_TO_REVIEW,
} from "./auto-review.js";
import {
  AUTO_REVIEW_RISKS,
  autoReviewDecisionQuestion,
  autoReviewRiskQuestions,
  MAX_OWNER_WORDS_CHARS,
  truncateReviewText,
} from "./auto-review.prompt.js";

const MAX_TASK_CHARS = 400;
const MAX_BOT_CHARS = 240;
export const APPROVAL_DECISION_RUBRIC_VERSION = "approval-v4";
/** A risk question answered at least this likely asks even when pass clears its bar. */
export const AUTO_REVIEW_RISK_ASKS = 0.9;
/** A risk at least this likely is the reason given for an ask. */
const AUTO_REVIEW_RISK_NAMED = 0.5;

export class DecisionAutoReviewProvider implements AutoReviewProvider {
  constructor(
    private readonly options: {
      provider: DecisionProvider;
      providerId: string;
      model: string;
      minPassProbability?: number;
      timeoutMs?: number;
    },
  ) {}
  describe(): AdapterDescriptor<AutoReviewCapabilities> {
    return {
      id: this.options.providerId,
      contractVersion: "1",
      adapterVersion: "0.1.0",
      capabilities: { offline: false, keyless: false },
    };
  }
  async review(request: AutoReviewRequest, context: AdapterContext): Promise<AutoReviewResult> {
    const modelLabel = `${this.options.providerId}/${this.options.model}`;
    if (reviewArgsTooLong(request)) {
      return { decision: "ask", model: modelLabel, reason: TOO_LONG_TO_REVIEW };
    }
    try {
      const result = await this.options.provider.decide(
        {
          model: this.options.model,
          state: {
            rubricVersion: APPROVAL_DECISION_RUBRIC_VERSION,
            toolName: request.toolName,
            connectorKind: request.connectorKind,
            args: request.args,
            userTask: truncateReviewText(
              request.userTask,
              request.newSite || request.memoryWrite ? MAX_OWNER_WORDS_CHARS : MAX_TASK_CHARS,
            ),
            botDescription: truncateReviewText(request.botDescription, MAX_BOT_CHARS),
            matchingRules: request.matchingRules.map((rule) => ({
              effect: rule.effect,
              matchKind: rule.matchKind,
              matchValue: rule.matchValue,
            })),
            ...(request.newSite ? { newSite: true } : {}),
            ...(request.memoryWrite ? { memoryWrite: true } : {}),
          },
          questions: {
            decision: autoReviewDecisionQuestion(request),
            // Site fetches and memory saves have their own criteria; the risks are an action's.
            ...(request.newSite || request.memoryWrite ? {} : autoReviewRiskQuestions()),
          },
        },
        {
          ...context,
          signal: AbortSignal.any([
            context.signal,
            AbortSignal.timeout(this.options.timeoutMs ?? autoReviewTimeoutMs()),
          ]),
        },
      );
      const answer = choiceAnswer(result, "decision");
      const model = `${this.options.providerId}/${result.model}`;
      if (answer?.choice !== "pass" && answer?.choice !== "ask")
        return { decision: "error", model, reason: "Checker returned no decision." };
      const passProbability = answer.probabilities?.pass;
      const risks = Object.keys(AUTO_REVIEW_RISKS)
        .map((id) => ({ id, probability: noulAnswer(result, id) }))
        .filter(
          (risk): risk is { id: keyof typeof AUTO_REVIEW_RISKS; probability: number } =>
            risk.probability !== undefined,
        );
      const scores = result.calibrated
        ? {
            ...(passProbability === undefined ? {} : { pass: passProbability }),
            ...Object.fromEntries(risks.map(({ id, probability }) => [id, probability])),
          }
        : undefined;
      // The first of equally likely risks names the reason.
      const top = risks.reduce<(typeof risks)[number] | undefined>(
        (best, risk) => (best && best.probability >= risk.probability ? best : risk),
        undefined,
      );
      const ask = (): AutoReviewResult => ({
        decision: "ask",
        model,
        // Without a likely risk the ask carries no reason: "the checker was unsure" tells the person nothing.
        ...(top && top.probability >= AUTO_REVIEW_RISK_NAMED
          ? { reason: AUTO_REVIEW_RISKS[top.id].reason }
          : {}),
        ...(scores ? { scores } : {}),
      });
      if (
        answer.choice === "ask" ||
        !result.calibrated ||
        passProbability === undefined ||
        passProbability < (this.options.minPassProbability ?? autoReviewMinPassProbability()) ||
        (top !== undefined && top.probability >= AUTO_REVIEW_RISK_ASKS)
      )
        return ask();
      return { decision: "pass", model, ...(scores ? { scores } : {}) };
    } catch (error) {
      const reason =
        error instanceof DecisionProviderError
          ? {
              authentication: "Checker could not authenticate.",
              invalid_response: "Checker returned no decision.",
              invalid: "Checker request was invalid.",
              busy: "Checker is busy.",
              unavailable: "Checker timed out or failed.",
            }[error.kind]
          : "Checker returned no decision.";
      return { decision: "error", model: modelLabel, reason: sanitizeAutoReviewReason(reason) };
    }
  }
}
