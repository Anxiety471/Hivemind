import type { JobTriageCase, JobTriageCaseResult } from "../evals/suites/job-triage.js";
import {
  JOB_TRIAGE_CASES,
  JOB_TRIAGE_FIXTURE_VERSION,
  runJobTriageCases,
  summarizeJobTriage,
} from "../evals/suites/job-triage.js";
import type { DecisionEvalMeta, DecisionEvalValues } from "./decision-eval.js";
import { runDecisionEvalSuite } from "./decision-eval.js";

const pct = (v: number | null) => (v === null ? "n/a" : `${(v * 100).toFixed(1)}%`);
const ms = (v: number | null) => (v === null ? "n/a" : `${v}ms`);

/**
 * Live calibration of job triage against reviewed requests: the decision model answers the
 * product's own questions, and the product's own answers and plan are scored against what each
 * case pins.
 */
export function runJobTriageSuite(values: DecisionEvalValues, meta: DecisionEvalMeta) {
  return runDecisionEvalSuite<
    JobTriageCase,
    JobTriageCaseResult,
    ReturnType<typeof summarizeJobTriage>
  >(values, meta, {
    kind: "job-triage-calibration-eval",
    cases: JOB_TRIAGE_CASES,
    fixtureVersion: JOB_TRIAGE_FIXTURE_VERSION,
    describeCase: (c) =>
      `${c.id}: ${Object.entries(c.expected)
        .map(([key, value]) => `${key}=${value}`)
        .join(" ")}`,
    describeResult: (r) =>
      `${r.caseId} trial ${r.trial}: ${r.outcome}${r.checks
        .filter((check) => !check.pass)
        .map((check) => ` [${check.id}: expected ${check.expected}, got ${check.got ?? "none"}]`)
        .join("")}; ${r.latencyMs}ms`,
    rubricVersion: async () => {
      // Direct source imports keep the adapters barrel, and its database client, out of this suite.
      const { JOB_TRIAGE_RUBRIC_VERSION } = await import(
        "../../../adapters/src/runs/assembly/job-triage.prompt.ts"
      );
      return JOB_TRIAGE_RUBRIC_VERSION;
    },
    scoring:
      "A case agrees when every answer it pins agrees; provider errors and uncalibrated answers are unqualified, never a verdict. Choice questions compare the model's top choice. Yes/no questions compare the probability of yes at the plan's own threshold: quick_reply at the light-model minimum, needs_computer at the computer-warm minimum, needs_reply above the silence maximum, the hint questions at their hint minimum and needs_clarification at its minimum. Skill, template and teammate compare what the plan would pick, after its wanted/fits question and probability thresholds. plan.light, plan.warmComputer and plan.silent compare the plan's own effects. False-light rate is over expectations of no light model and false-silent rate over expectations that the bot answers. Latency is the wall time of one decision call, reported as p50 and p95. The per-question table gives the probabilities of yes where yes is expected against where no is, to tune the thresholds.",
    limitations: [
      "Each case is a single triage call on the request, its last turns and the rosters; Space data limits, attachments and the call's deadline are outside the fixture.",
      "Latency is measured from the eval host and includes its network path, so it bounds the product's wait only roughly.",
      "A case pins only the answers its reviewers are sure of; unpinned answers are unscored.",
    ],
    summarize: (results) => summarizeJobTriage(results),
    headline: (s) =>
      `agreement ${pct(s.agreementRate)}; checks ${pct(s.checkAccuracy)} (${s.checks}); plan ${pct(s.planAccuracy)}; false-light ${pct(s.falseLightRate)}; false-silent ${pct(s.falseSilentRate)}; unqualified ${s.unqualified}; latency p50 ${ms(s.latencyMs.p50)} p95 ${ms(s.latencyMs.p95)}; decision cost ${s.costUsd === null ? "unknown" : `$${s.costUsd.toFixed(6)}`}`,
    run: async (run) => {
      const prompt = await import("../../../adapters/src/runs/assembly/job-triage.prompt.ts");
      const triage = await import("../../../adapters/src/runs/assembly/job-triage.ts");
      const { HttpDecisionProvider } = await import(
        "../../../adapters/src/decisions/http-decision-provider.ts"
      );
      const provider = new HttpDecisionProvider(run.checker.provider, {
        apiKey: run.checker.apiKey,
        fetch: run.fetch,
        onUsage: run.onUsage,
      });
      return runJobTriageCases(run.cases, provider, {
        ...run,
        model: run.checker.model,
        product: {
          questions: prompt.jobTriageQuestions,
          rubricVersion: prompt.JOB_TRIAGE_RUBRIC_VERSION,
          answers: triage.jobTriageAnswers,
          plan: triage.jobTriagePlan,
          thresholds: {
            quick_reply: triage.LIGHT_MODEL_MIN,
            needs_computer: triage.WARM_COMPUTER_MIN,
            needs_reply: triage.SILENT_MAX,
            needs_fresh_info: triage.HINT_MIN,
            needs_clarification: triage.CLARIFY_MIN,
            long_running: triage.HINT_MIN,
            bulk_tools: triage.HINT_MIN,
            continues_previous: triage.HINT_MIN,
            opens_pr: triage.HINT_MIN,
          },
        },
      });
    },
  });
}
