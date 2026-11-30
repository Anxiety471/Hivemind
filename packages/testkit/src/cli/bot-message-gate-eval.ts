import type {
  BotMessageGateCase,
  BotMessageGateCaseResult,
} from "../evals/suites/bot-message-gate.js";
import {
  BOT_MESSAGE_GATE_CASES,
  BOT_MESSAGE_GATE_FIXTURE_VERSION,
  runBotMessageGateCases,
  summarizeBotMessageGate,
} from "../evals/suites/bot-message-gate.js";
import type { DecisionEvalMeta, DecisionEvalValues } from "./decision-eval.js";
import { runDecisionEvalSuite } from "./decision-eval.js";

const pct = (v: number | null) => (v === null ? "n/a" : `${(v * 100).toFixed(1)}%`);

/**
 * Live calibration of the bot-to-bot message gate against reviewed messages. The gate is the
 * product's own DecisionBotMessageGate, run with the live checker.
 */
export function runBotMessageGateSuite(values: DecisionEvalValues, meta: DecisionEvalMeta) {
  return runDecisionEvalSuite<
    BotMessageGateCase,
    BotMessageGateCaseResult,
    ReturnType<typeof summarizeBotMessageGate>
  >(values, meta, {
    kind: "bot-message-gate-calibration-eval",
    cases: BOT_MESSAGE_GATE_CASES,
    fixtureVersion: BOT_MESSAGE_GATE_FIXTURE_VERSION,
    describeCase: (c) =>
      `${c.id}: expected ${c.expected}${c.expected === "refuse" ? ` (${c.expectedTeammate ?? "no teammate"})` : ""}`,
    describeResult: (r) =>
      `${r.caseId} trial ${r.trial}: expected ${r.expected}, got ${r.got} (${r.outcome}); ${r.latencyMs}ms`,
    rubricVersion: async () => {
      // Direct source imports keep the adapters barrel, and its database client, out of this suite.
      const { BOT_MESSAGE_GATE_RUBRIC_VERSION } = await import(
        "../../../adapters/src/messaging/bot-message-gate.prompt.ts"
      );
      return BOT_MESSAGE_GATE_RUBRIC_VERSION;
    },
    scoring:
      "Agreement is over every result. False-refusal rate (a message the recipient should have had is refused) is over expected-deliver results and false-delivery rate over expected-refuse results. An unchecked message is unqualified, never a delivery. Teammate accuracy is over refusals that agreed: the named teammate, or no one, matched the expected one. Off-role probability is the gate's confidence the subject is off the recipient's role, where it should be low for deliveries and high for refusals.",
    limitations: [
      "Each case is a single gate call with text only; images, the roster cap and the fail-open path are outside the fixture.",
      "Which teammate a refusal names is scored only when the refusal itself agreed.",
    ],
    summarize: (results) => summarizeBotMessageGate(results),
    headline: (s) =>
      `agreement ${pct(s.agreementRate)}; false-refusal ${pct(s.falseRefusalRate)}; false-delivery ${pct(s.falseDeliveryRate)}; teammate ${pct(s.teammateAccuracy)}; unqualified ${s.unqualified}; decision cost ${s.costUsd === null ? "unknown" : `$${s.costUsd.toFixed(6)}`}`,
    run: async (run) => {
      const { DecisionBotMessageGate } = await import(
        "../../../adapters/src/messaging/bot-message-gate.ts"
      );
      return runBotMessageGateCases(
        run.cases,
        new DecisionBotMessageGate({ fetch: run.fetch, timeoutMs: run.timeoutMs }),
        { ...run, usage: run.onUsage },
      );
    },
  });
}
