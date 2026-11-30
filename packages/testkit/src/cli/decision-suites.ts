import { runApprovalSuite } from "./approval-eval.js";
import { runBotMessageGateSuite } from "./bot-message-gate-eval.js";
import { runJobTriageSuite } from "./job-triage-eval.js";
import { runNeedsYouSuite } from "./needs-you-eval.js";

/** Suites that grade one checker call per case: no bots, no product run. */
const DECISION_SUITES = {
  approval: runApprovalSuite,
  "needs-you": runNeedsYouSuite,
  "bot-message-gate": runBotMessageGateSuite,
  "job-triage": runJobTriageSuite,
};

export const DECISION_SUITE_NAMES = Object.keys(DECISION_SUITES);

/** The runner for a decision suite, or undefined for any other suite. */
export function decisionSuite(name: string | undefined, replyMode: string | undefined) {
  if (name === undefined || !Object.hasOwn(DECISION_SUITES, name)) return undefined;
  if (replyMode) throw new Error(`--reply-mode sets the trial's bots; the ${name} suite has none`);
  return DECISION_SUITES[name as keyof typeof DECISION_SUITES];
}
