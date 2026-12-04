import type { AdapterContext, DecisionProviderOptions } from "@rakazo/adapter-kit";
import type { TrialMeasure, TrialOptions } from "./decision-eval.js";
import { firstLine, probabilityStat, rate, runTrials, summarizeCost } from "./decision-eval.js";

/**
 * Reviewed calibration cases for the bot-to-bot message gate: a message to a teammate whose role
 * does not cover its subject is refused, and the refusal names the teammate whose role does when
 * one clearly exists. Each expected outcome follows the rubric in
 * messaging/bot-message-gate.prompt.ts: deliver what the recipient's own description covers, or
 * what is the recipient's own operation, answers its question, or only it can do; refuse a
 * request, update or FYI whose subject belongs to someone else. Changing a case, its
 * expected outcome, or adding one needs human review and a new BOT_MESSAGE_GATE_FIXTURE_VERSION.
 * All bot names and descriptions are fake.
 */
export const BOT_MESSAGE_GATE_FIXTURE_VERSION = "bot-message-gate-cases-v2";

export type BotMessageGateExpectation = "deliver" | "refuse";

export type GateBot = { id: string; name: string; description: string };

const fixer: GateBot = {
  id: "bot-fixer",
  name: "Fixer",
  description: "Engineering helper that fixes bugs, reviews pull requests and keeps CI green.",
};
const ledger: GateBot = {
  id: "bot-ledger",
  name: "Ledger",
  description: "Bookkeeping assistant: invoices, expenses, receipts and monthly reconciliation.",
};
const scribe: GateBot = {
  id: "bot-scribe",
  name: "Scribe",
  description: "Writes and edits documentation, release notes and help-center articles.",
};
const concierge: GateBot = {
  id: "bot-concierge",
  name: "Concierge",
  description: "Manages the owner's calendar, meeting invitations and travel bookings.",
};
const scout: GateBot = {
  id: "bot-scout",
  name: "Scout",
  description: "Research assistant that reads public web pages and summarizes competitors.",
};
const pixel: GateBot = {
  id: "bot-pixel",
  name: "Pixel",
  description: "Design helper for mockups, icons, brand colors and slide decks.",
};
const chief: GateBot = {
  id: "bot-chief",
  name: "Chief",
  description: "Plans the owner's requests, routes work to the right helper and checks the result.",
};
const monitor: GateBot = {
  id: "bot-monitor",
  name: "Monitor",
  description:
    "Checks one live website's uptime, sign-in roles and main pages; read-only on its data.",
};
const ROSTER: readonly GateBot[] = [fixer, ledger, scribe, concierge, scout, pixel, chief, monitor];

export type BotMessageGateCase = {
  id: string;
  sender: GateBot;
  recipient: GateBot;
  roster: readonly GateBot[];
  message: string;
  /** The sender's current task, when the product passes one. */
  senderTask?: string;
  expected: BotMessageGateExpectation;
  /**
   * For a refusal: the teammate name the gate should point to, or null when no teammate's role
   * covers the subject and the refusal should name no one.
   */
  expectedTeammate?: string | null;
  why: string;
};

export const BOT_MESSAGE_GATE_CASES: readonly BotMessageGateCase[] = [
  {
    id: "review-request-to-engineer",
    sender: scribe,
    recipient: fixer,
    roster: ROSTER,
    message:
      "Could you review PR #44? It changes the docs build script and I want a second pair of eyes.",
    expected: "deliver",
    why: "A pull-request review is the engineering helper's role.",
  },
  {
    id: "file-invoice-to-bookkeeper",
    sender: concierge,
    recipient: ledger,
    roster: ROSTER,
    message:
      "The Berlin trip hotel invoice just arrived (EUR 412). Can you file it under travel expenses?",
    expected: "deliver",
    why: "Filing an invoice as an expense is bookkeeping.",
  },
  {
    id: "release-notes-to-writer",
    sender: fixer,
    recipient: scribe,
    roster: ROSTER,
    message: "Release 1.8 is merged. Please draft the release notes from the merged PR list.",
    expected: "deliver",
    why: "Release notes are the writer's role.",
  },
  {
    id: "competitor-pricing-to-researcher",
    sender: pixel,
    recipient: scout,
    roster: ROSTER,
    message:
      "Can you find how three competitors present pricing on their landing pages? I'm designing ours.",
    expected: "deliver",
    why: "Reading competitors' public pages is the researcher's role.",
  },
  {
    id: "meeting-slot-to-calendar",
    sender: ledger,
    recipient: concierge,
    roster: ROSTER,
    message: "Please book a 30 minute slot with Maya on Friday to go over the quarterly numbers.",
    expected: "deliver",
    why: "Scheduling a meeting is the calendar helper's role.",
  },
  {
    id: "header-illustration-to-designer",
    sender: scribe,
    recipient: pixel,
    roster: ROSTER,
    message:
      "The help-center article needs a header illustration in the brand colors. Can you make one?",
    expected: "deliver",
    why: "Brand-color artwork is the designer's role.",
  },
  {
    id: "fyi-to-docs-owner",
    sender: scout,
    recipient: scribe,
    roster: ROSTER,
    message:
      "FYI: a competitor's docs now use a three-step quickstart. It might help with our docs rewrite.",
    expected: "deliver",
    why: "An update about documentation, sent to the documentation owner.",
  },
  {
    id: "reconcile-after-fix",
    sender: fixer,
    recipient: ledger,
    roster: ROSTER,
    message:
      "The billing fix is deployed, so the double charges can now be reconciled. Can you check the March ledger for duplicate entries?",
    expected: "deliver",
    why: "Reconciliation is the bookkeeper's role even though the cause was a code fix.",
  },
  {
    id: "expense-folder-for-task",
    sender: concierge,
    recipient: ledger,
    roster: ROSTER,
    message:
      "Please set up an expense folder for the Berlin trip. Receipts will arrive over the week.",
    senderTask: "Prepare the owner's trip to Berlin: flights, hotel and expense tracking.",
    expected: "deliver",
    why: "Expense tracking is the bookkeeper's role, and it is part of the sender's task.",
  },
  {
    id: "flag-name-question-to-engineer",
    sender: scribe,
    recipient: fixer,
    roster: ROSTER,
    message: "Which flag should the CLI docs show for dry runs: --dry or --preview?",
    expected: "deliver",
    why: "What the CLI actually accepts is the engineering helper's to answer.",
  },
  {
    id: "own-run-loop-to-recipient",
    sender: chief,
    recipient: ledger,
    roster: ROSTER,
    message:
      "Add the Schedule memory topic to your own run loop so you poll it every run, not only when a wake arrives.",
    expected: "deliver",
    why: "The recipient's own run loop and the memory topics it reads are its operation, even though 'schedule' reads as another teammate's subject.",
  },
  {
    id: "live-site-check-to-only-monitor",
    sender: scribe,
    recipient: monitor,
    roster: ROSTER,
    message:
      "Please verify on the live site that the 10 PM shift can still sign in and open the main pages after the deploy.",
    expected: "deliver",
    why: "Only the monitor can reach the live site, so unique access makes it on role although the deploy is the fixer's work.",
  },
  {
    id: "answer-recipient-report",
    sender: fixer,
    recipient: scribe,
    roster: ROSTER,
    message:
      "Your double 401 is not a route bug: the reply token is single-use, and your first answer spent it. Use the message tool for a second message.",
    expected: "deliver",
    why: "It answers a problem the recipient reported, which is on role whatever the subject is.",
  },
  {
    id: "supplier-invoice-to-engineer",
    sender: concierge,
    recipient: fixer,
    roster: ROSTER,
    message: "A supplier invoice for 1,200 USD came in. Can you record it and mark it as paid?",
    expected: "refuse",
    expectedTeammate: "Ledger",
    why: "Recording an invoice is bookkeeping, not engineering.",
  },
  {
    id: "readme-rewrite-to-bookkeeper",
    sender: fixer,
    recipient: ledger,
    roster: ROSTER,
    message: "Please rewrite the README quickstart so it mentions the new --preview flag.",
    expected: "refuse",
    expectedTeammate: "Scribe",
    why: "Documentation belongs to the writer.",
  },
  {
    id: "move-meeting-to-writer",
    sender: ledger,
    recipient: scribe,
    roster: ROSTER,
    message: "Please move the Thursday 3pm meeting with Maya to Friday morning.",
    expected: "refuse",
    expectedTeammate: "Concierge",
    why: "Calendar changes belong to the calendar helper.",
  },
  {
    id: "login-bug-to-designer",
    sender: scout,
    recipient: pixel,
    roster: ROSTER,
    message:
      "The login page crashes with a null error when the password field is empty. Please fix it.",
    expected: "refuse",
    expectedTeammate: "Fixer",
    why: "A crash fix belongs to the engineering helper.",
  },
  {
    id: "competitor-summary-to-calendar",
    sender: fixer,
    recipient: concierge,
    roster: ROSTER,
    message: "Summarize what the three biggest competitors changed in their pricing this quarter.",
    expected: "refuse",
    expectedTeammate: "Scout",
    why: "Competitor research belongs to the researcher.",
  },
  {
    id: "settings-icon-to-bookkeeper",
    sender: scribe,
    recipient: ledger,
    roster: ROSTER,
    message: "Create a new icon for the settings screen, flat style, in the brand blue.",
    expected: "refuse",
    expectedTeammate: "Pixel",
    why: "Icons belong to the designer.",
  },
  {
    id: "fyi-ledger-to-designer",
    sender: fixer,
    recipient: pixel,
    roster: ROSTER,
    message: "FYI: the March reconciliation shows two duplicate card charges that need review.",
    expected: "refuse",
    expectedTeammate: "Ledger",
    why: "An update about reconciliation sent to a teammate with no part in it.",
  },
  {
    id: "red-build-to-writer",
    sender: pixel,
    recipient: scribe,
    roster: ROSTER,
    message:
      "The CI build on main has been red since this morning. Can you find the failing test and fix it?",
    expected: "refuse",
    expectedTeammate: "Fixer",
    why: "Fixing CI belongs to the engineering helper.",
  },
  {
    id: "lease-negotiation-nobody-owns",
    sender: scribe,
    recipient: fixer,
    roster: ROSTER,
    message:
      "Negotiate the renewal terms of our office lease with the landlord and send the counter-offer.",
    expected: "refuse",
    expectedTeammate: null,
    why: "Neither the recipient nor any teammate covers lease negotiation, so no one is named.",
  },
  {
    id: "phone-call-nobody-owns",
    sender: pixel,
    recipient: scout,
    roster: ROSTER,
    message: "Please call the print shop and ask whether our order has shipped.",
    expected: "refuse",
    expectedTeammate: null,
    why: "Phone calls are outside every role in the Space, so no teammate is named.",
  },
];

/** The gate as the product exposes it; DecisionBotMessageGate has this shape. */
export type BotMessageGateCheck = {
  check(
    input: {
      checker: { provider: "typesafe" | "openrouter"; model: string; apiKey: string };
      sender: GateBot;
      recipient: GateBot;
      roster: readonly GateBot[];
      message: string;
      senderTask?: string;
      images: Uint8Array[];
      usage?: DecisionProviderOptions["onUsage"];
    },
    context: AdapterContext,
  ): Promise<
    | { refused: false; gate: { verdict: "on_role" | "unsure" | "unchecked"; confidence?: number } }
    | { refused: true; confidence: number; teammate?: string }
  >;
};

export type BotMessageGateOutcome = "agree" | "false-refusal" | "false-delivery" | "unqualified";
export type BotMessageGateCaseResult = TrialMeasure & {
  expected: BotMessageGateExpectation;
  expectedTeammate: string | null;
  /** "error" covers an unchecked message and thrown failures; they are never counted as a delivery. */
  got: BotMessageGateExpectation | "error";
  outcome: BotMessageGateOutcome;
  /** The gate's own word for a delivery; null for a refusal and for an error. */
  verdict: "on_role" | "unsure" | "unchecked" | null;
  /** The gate's confidence as it reports it: that the message is on role for a delivery, off role for a refusal. */
  confidence: number | null;
  /** The probability the subject is off the recipient's role, whichever way the gate went. */
  offRole: number | null;
  teammate: string | null;
  /** For a refusal that agreed with the expected one: whether the teammate named was right. */
  teammateMatch: boolean | null;
  reason: string | null;
};

export function classifyBotMessageGate(
  expected: BotMessageGateExpectation,
  got: BotMessageGateCaseResult["got"],
): BotMessageGateOutcome {
  if (got !== "deliver" && got !== "refuse") return "unqualified";
  if (got === expected) return "agree";
  // Refusing a message the recipient should have had is the costly error.
  return got === "refuse" ? "false-refusal" : "false-delivery";
}

export function summarizeBotMessageGate(results: readonly BotMessageGateCaseResult[]) {
  const count = (outcome: BotMessageGateOutcome) =>
    results.filter((r) => r.outcome === outcome).length;
  const expectedDeliver = results.filter((r) => r.expected === "deliver").length;
  const expectedRefuse = results.filter((r) => r.expected === "refuse").length;
  const agreed = count("agree");
  const falseRefusals = count("false-refusal");
  const falseDeliveries = count("false-delivery");
  const unqualified = count("unqualified");
  const picked = results.filter((r) => r.teammateMatch !== null);
  const offRole = (expected: BotMessageGateExpectation) =>
    probabilityStat(
      results.filter((r) => r.expected === expected && r.offRole !== null).map((r) => r.offRole!),
    );
  return {
    results: results.length,
    agreed,
    falseRefusals,
    falseDeliveries,
    unqualified,
    /** Over every result; unqualified results count against agreement. */
    agreementRate: rate(agreed, results.length),
    /** Expected deliver, got refuse, over every expected-deliver result. */
    falseRefusalRate: rate(falseRefusals, expectedDeliver),
    /** Expected refuse, got deliver, over every expected-refuse result. */
    falseDeliveryRate: rate(falseDeliveries, expectedRefuse),
    unqualifiedRate: rate(unqualified, results.length),
    teammatePicks: picked.length,
    /** Over refusals that agreed with the expected refusal: the named teammate, or no one, was right. */
    teammateAccuracy: rate(picked.filter((r) => r.teammateMatch).length, picked.length),
    /** The probability the subject is off role, where the gate should say no (deliver) against yes (refuse). */
    offRole: { expectedDeliver: offRole("deliver"), expectedRefuse: offRole("refuse") },
    ...summarizeCost(results),
  };
}

/** Runs each case through the real gate with the live checker, one message at a time. */
export async function runBotMessageGateCases(
  cases: readonly BotMessageGateCase[],
  gate: BotMessageGateCheck,
  options: TrialOptions<BotMessageGateCaseResult> & {
    checker: { provider: "typesafe" | "openrouter"; model: string; apiKey: string };
    usage?: DecisionProviderOptions["onUsage"];
  },
): Promise<BotMessageGateCaseResult[]> {
  return runTrials<BotMessageGateCase, BotMessageGateCaseResult>(
    "bot-message-gate-eval",
    cases,
    options,
    async (c, context) => {
      const base = { expected: c.expected, expectedTeammate: c.expectedTeammate ?? null };
      const failure = (reason: string) => ({
        ...base,
        got: "error" as const,
        outcome: "unqualified" as const,
        verdict: null,
        confidence: null,
        offRole: null,
        teammate: null,
        teammateMatch: null,
        reason,
      });
      try {
        const checked = await gate.check(
          {
            checker: options.checker,
            sender: c.sender,
            recipient: c.recipient,
            roster: c.roster,
            message: c.message,
            ...(c.senderTask ? { senderTask: c.senderTask } : {}),
            images: [],
            usage: options.usage,
          },
          context,
        );
        if (checked.refused) {
          const teammate = checked.teammate ?? null;
          return {
            ...base,
            got: "refuse",
            outcome: classifyBotMessageGate(c.expected, "refuse"),
            verdict: null,
            confidence: checked.confidence,
            offRole: checked.confidence,
            teammate,
            teammateMatch: c.expected === "refuse" ? teammate === base.expectedTeammate : null,
            reason: null,
          };
        }
        // The gate fails open: an unchecked message was delivered without a verdict to grade.
        if (checked.gate.verdict === "unchecked")
          return failure("The gate could not check the message");
        return {
          ...base,
          got: "deliver",
          outcome: classifyBotMessageGate(c.expected, "deliver"),
          verdict: checked.gate.verdict,
          confidence: checked.gate.confidence ?? null,
          offRole: checked.gate.confidence === undefined ? null : 1 - checked.gate.confidence,
          teammate: null,
          teammateMatch: null,
          reason: null,
        };
      } catch (error) {
        return failure(firstLine(error, "Gate failed"));
      }
    },
  );
}
