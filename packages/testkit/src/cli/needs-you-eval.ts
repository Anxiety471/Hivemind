import type { NeedsYouCase, NeedsYouCaseResult } from "../evals/suites/needs-you.js";
import {
  NEEDS_YOU_CASES,
  NEEDS_YOU_FIXTURE_VERSION,
  runNeedsYouCases,
  summarizeNeedsYou,
} from "../evals/suites/needs-you.js";
import type { DecisionEvalMeta, DecisionEvalValues } from "./decision-eval.js";
import { runDecisionEvalSuite } from "./decision-eval.js";

const pct = (v: number | null) => (v === null ? "n/a" : `${(v * 100).toFixed(1)}%`);

/**
 * Live calibration of the Needs-you triage against reviewed tickets: the decision model answers
 * the product's own yes/no questions and the product's own rule turns them into a verdict.
 */
export function runNeedsYouSuite(values: DecisionEvalValues, meta: DecisionEvalMeta) {
  return runDecisionEvalSuite<
    NeedsYouCase,
    NeedsYouCaseResult,
    ReturnType<typeof summarizeNeedsYou>
  >(values, meta, {
    kind: "needs-you-triage-calibration-eval",
    cases: NEEDS_YOU_CASES,
    fixtureVersion: NEEDS_YOU_FIXTURE_VERSION,
    describeCase: (c) =>
      `${c.id}: expected ${c.expected}${c.expectedCategory ? ` (${c.expectedCategory})` : ""}`,
    describeResult: (r) =>
      `${r.caseId} trial ${r.trial}: expected ${r.expected}, got ${r.got} (${r.outcome}); ${r.latencyMs}ms`,
    rubricVersion: async () => {
      // Direct source imports keep the adapters barrel, and its database client, out of this suite.
      const { NEEDS_YOU_TRIAGE_RUBRIC_VERSION } = await import(
        "../../../adapters/src/tasks/needs-you-triage.prompt.ts"
      );
      return NEEDS_YOU_TRIAGE_RUBRIC_VERSION;
    },
    scoring:
      "Agreement is over every result. False-steer rate (a bot takes a ticket that needs the person) is over expected-needs_person results and false-keep rate over expected-bot results. Provider errors are unqualified, never a verdict. Category accuracy is over needs_person verdicts on cases with one clear blocker. The calibration table gives each question's probability of yes where yes is expected against where no is, to tune the rule's thresholds.",
    limitations: [
      "Each case is a single triage call on the ticket's rendered state; board events, the steer cap and the chat-model fallback are outside the fixture.",
      "A blocker is expected yes only for a case's one clear category; cases with several blockers leave the category out and are left out of the blocker rows.",
    ],
    summarize: (results) => summarizeNeedsYou(results),
    headline: (s) =>
      `agreement ${pct(s.agreementRate)}; false-steer ${pct(s.falseSteerRate)}; false-keep ${pct(s.falseKeepRate)}; category ${pct(s.categoryAccuracy)}; unqualified ${s.unqualified}; decision cost ${s.costUsd === null ? "unknown" : `$${s.costUsd.toFixed(6)}`}`,
    run: async (run) => {
      const { needsYouTriageQuestions, renderNeedsYouState } = await import(
        "../../../adapters/src/tasks/needs-you-triage.prompt.ts"
      );
      const { needsYouVerdict } = await import("../../../adapters/src/tasks/needs-you-rule.ts");
      const { HttpDecisionProvider } = await import(
        "../../../adapters/src/decisions/http-decision-provider.ts"
      );
      const provider = new HttpDecisionProvider(run.checker.provider, {
        apiKey: run.checker.apiKey,
        fetch: run.fetch,
        onUsage: run.onUsage,
      });
      return runNeedsYouCases(run.cases, provider, {
        ...run,
        model: run.checker.model,
        product: {
          questions: needsYouTriageQuestions,
          render: renderNeedsYouState,
          verdict: needsYouVerdict,
        },
      });
    },
  });
}
