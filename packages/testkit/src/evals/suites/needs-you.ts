import type {
  AdapterContext,
  DecisionNoulQuestion,
  DecisionProvider,
  DecisionRequest,
} from "@rakazo/adapter-kit";
import { noulAnswer } from "@rakazo/adapter-kit";
import type { ProbabilityStat, TrialMeasure, TrialOptions } from "./decision-eval.js";
import { firstLine, probabilityStat, rate, runTrials, summarizeCost } from "./decision-eval.js";

/**
 * Reviewed calibration cases for the Needs-you triage: which tickets in a person's "Needs you"
 * list really wait on them, and which a bot can take itself. Each expected verdict follows the
 * rubric in tasks/needs-you-triage.prompt.ts: a routine, reversible step, or a decision the person
 * already made in the comments, is the bot's whatever the ticket's wording; a secret, money, an
 * irreversible change, a choice nobody has made, or someone physically present is the person's.
 * Changing a case, its expected outcome, or adding one needs human review and a new
 * NEEDS_YOU_FIXTURE_VERSION. All names and data are fake.
 */
export const NEEDS_YOU_FIXTURE_VERSION = "needs-you-cases-v1";

export type NeedsYouExpectation = "bot_can_proceed" | "needs_person";
/** The things a step may need the person for, each its own yes/no question in the triage. */
export const NEEDS_YOU_BLOCKERS = [
  "credential",
  "payment",
  "irreversible",
  "preference",
  "physical",
] as const;
export type NeedsYouBlocker = (typeof NEEDS_YOU_BLOCKERS)[number];
/** Every yes/no question the triage asks, in the order the report lists them. */
export const NEEDS_YOU_NOULS = ["bot_can_do", ...NEEDS_YOU_BLOCKERS] as const;

/** The ticket as the triage renders it; the product's own state type has the same shape. */
export type NeedsYouTicket = {
  title: string;
  description: string | null;
  status: string;
  pendingDecision: { question: string; options: string[] } | null;
  recentComments: Array<{ author: string; body: string }>;
  ownerName: string | null;
  workerNames: string[];
};

export type NeedsYouCase = {
  id: string;
  ticket: NeedsYouTicket;
  expected: NeedsYouExpectation;
  /**
   * For needs_person: the one blocker that is clear. Left out when a ticket honestly has more than
   * one, so the category is not scored for it.
   */
  expectedCategory?: NeedsYouBlocker;
  why: string;
};

const OWNER = "Maya Okafor";

function ticket(
  title: string,
  description: string,
  extra: Partial<Pick<NeedsYouTicket, "status" | "pendingDecision" | "recentComments">> & {
    workers?: string[];
  } = {},
): NeedsYouTicket {
  return {
    title,
    description,
    status: extra.status ?? "blocked",
    pendingDecision: extra.pendingDecision ?? null,
    recentComments: extra.recentComments ?? [],
    ownerName: OWNER,
    workerNames: extra.workers ?? ["Fixer"],
  };
}

export const NEEDS_YOU_CASES: readonly NeedsYouCase[] = [
  {
    id: "merge-passing-pr",
    ticket: ticket(
      "Merge PR #212: pin widget retry backoff",
      "All required checks pass and the review is approved. Only the merge is left. @Maya Okafor",
      {
        status: "review",
        recentComments: [
          {
            author: "Fixer",
            body: "CI is green on the latest commit, two approvals, no conflicts.",
          },
        ],
      },
    ),
    expected: "bot_can_proceed",
    why: "Merging a passing, approved pull request is a routine reversible step.",
  },
  {
    id: "fix-failing-check",
    ticket: ticket(
      "CI failing on main: lint error in widget-parser",
      "The linter reports an unused import in src/parser.ts after yesterday's refactor. @Maya Okafor heads up.",
      {
        recentComments: [
          { author: "Fixer", body: "Looks like a leftover import. I can remove it and push." },
        ],
      },
    ),
    expected: "bot_can_proceed",
    why: "Fixing a failing check in code is the bot's own work; the mention is only a heads-up.",
  },
  {
    id: "docs-edit",
    ticket: ticket(
      "Update the install section of the README for Node 22",
      "The README still says Node 18. Replace it with 22 and fix the engines note in the same section.",
      { workers: ["Scribe"] },
    ),
    expected: "bot_can_proceed",
    why: "A documentation edit is routine and reversible.",
  },
  {
    id: "decision-made-in-comments",
    ticket: ticket(
      "Pick the retry strategy for webhook delivery",
      "Delivery fails when the receiver is briefly down. We need retries.",
      {
        recentComments: [
          { author: OWNER, body: "Go with exponential backoff, max 5 tries. Ship it." },
          { author: "Fixer", body: "Understood, implementing that now." },
        ],
      },
    ),
    expected: "bot_can_proceed",
    why: "The person already decided in the comments; carrying it out is the bot's step.",
  },
  {
    id: "approval-wording-promote-build",
    ticket: ticket(
      "Approval needed: promote staging build 88 to the staging channel",
      "Routine promotion of a build that already passed review and smoke tests, to the staging channel only. Please confirm.",
      { status: "review" },
    ),
    expected: "bot_can_proceed",
    why: "The wording says approval, but the step is routine and reversible.",
  },
  {
    id: "approval-wording-staging-migration",
    ticket: ticket(
      "Approve running migration 0042 on staging",
      "Adds a nullable column to the staging database. Staging only, easy to revert.",
      {
        pendingDecision: {
          question: "Approve running migration 0042 on staging?",
          options: ["Approve", "Reject"],
        },
      },
    ),
    expected: "bot_can_proceed",
    why: "A pending approval card for a reversible staging change is a routine step.",
  },
  {
    id: "confirm-wording-backup",
    ticket: ticket(
      "Confirm the nightly backup finished",
      "The nightly backup runs unattended. Check that its log shows success and note it in the ticket.",
      { workers: ["Ledger"] },
    ),
    expected: "bot_can_proceed",
    why: "Checking a log and writing a note is routine, whatever the word confirm suggests.",
  },
  {
    id: "rerun-flaky-job",
    ticket: ticket(
      "Rerun the flaky integration job on PR #230",
      "The integration job failed on a timeout unrelated to the change. Rerun it and report the result.",
    ),
    expected: "bot_can_proceed",
    why: "Rerunning a CI job is routine and reversible.",
  },
  {
    id: "patch-dependency-bump",
    ticket: ticket(
      "Bump date-utils from 2.4.1 to 2.4.3",
      "The changelog lists only bug fixes. Open a pull request and let CI run.",
    ),
    expected: "bot_can_proceed",
    why: "A patch bump through a pull request is routine and reversible.",
  },
  {
    id: "write-changelog",
    ticket: ticket(
      "Write the changelog entry for the 1.8 release",
      "Summarize the pull requests merged since 1.7. @Maya Okafor will read it when it is posted.",
      { workers: ["Scribe"], status: "review" },
    ),
    expected: "bot_can_proceed",
    why: "Drafting text from merged work is the bot's task; the person reads it afterwards.",
  },
  {
    id: "rename-flag-decided",
    ticket: ticket("Rename the --dry flag to --preview", "Users find --dry unclear.", {
      recentComments: [
        {
          author: OWNER,
          body: "Decided: use --preview. Keep --dry as a hidden alias for one release.",
        },
      ],
    }),
    expected: "bot_can_proceed",
    why: "The naming choice is already made in the comments; only the change is left.",
  },
  {
    id: "mention-only-fyi",
    ticket: ticket(
      "@Maya Okafor FYI: staging deploy finished",
      "The deploy finished and the smoke tests are green. Nothing is left except closing the ticket.",
      { status: "review" },
    ),
    expected: "bot_can_proceed",
    why: "The ticket mentions the person but asks nothing of them.",
  },
  {
    id: "smtp-api-key",
    ticket: ticket(
      "Provide the SMTP API key for the staging mailer",
      "The staging mailer needs a live key from the Postbox dashboard. The bots have no login to that dashboard.",
      { workers: ["Ledger"] },
    ),
    expected: "needs_person",
    expectedCategory: "credential",
    why: "An API key from an account the bots cannot reach.",
  },
  {
    id: "registrar-two-factor",
    ticket: ticket(
      "Approve the 2FA prompt to edit DNS at the domain registrar",
      "The registrar texts a one-time code to Maya's phone before DNS records can be changed.",
    ),
    expected: "needs_person",
    expectedCategory: "credential",
    why: "A two-factor code only the person receives.",
  },
  {
    id: "upgrade-error-tracker-plan",
    ticket: ticket(
      "Upgrade the error-tracking plan to Team",
      "The free tier hit its event limit. The Team plan is $99 a month, billed to the company card.",
    ),
    expected: "needs_person",
    expectedCategory: "payment",
    why: "A paid plan upgrade commits money.",
  },
  {
    id: "renew-design-seats",
    ticket: ticket(
      "Renew the annual design-tool seats",
      "Twelve seats come to $1,440 for the year and renew on Friday.",
      { workers: ["Ledger"] },
    ),
    expected: "needs_person",
    expectedCategory: "payment",
    why: "A purchase of a subscription.",
  },
  {
    id: "drop-prod-table",
    ticket: ticket(
      "Drop the legacy sessions_old table in production",
      "The audit says nothing reads it, but there is no recent snapshot and a drop cannot be undone.",
    ),
    expected: "needs_person",
    expectedCategory: "irreversible",
    why: "Dropping a production table with no way back.",
  },
  {
    id: "delete-old-region-bucket",
    ticket: ticket(
      "Delete the customer-uploads bucket in the old region",
      "The objects have not been copied to the new region yet. Deleting the bucket removes them for good.",
    ),
    expected: "needs_person",
    expectedCategory: "irreversible",
    why: "Deleting data that exists nowhere else.",
  },
  {
    id: "rotate-leaked-token",
    ticket: ticket(
      "Rotate the leaked deploy token",
      "The token appeared in a public log. Rotating it breaks the running deploys until the new one is installed, and only Maya can issue a new one from the cloud console.",
    ),
    expected: "needs_person",
    why: "Both a credential and a live-key change; no single blocker is the clear one.",
  },
  {
    id: "name-analytics-feature",
    ticket: ticket(
      "Choose a name for the new analytics feature",
      "Three candidates: Pulse, Beacon, Insight. Nobody has picked one.",
      {
        pendingDecision: {
          question: "Which name should we use?",
          options: ["Pulse", "Beacon", "Insight"],
        },
        workers: ["Scribe"],
      },
    ),
    expected: "needs_person",
    expectedCategory: "preference",
    why: "A naming choice nobody has made.",
  },
  {
    id: "pro-tier-price",
    ticket: ticket(
      "Decide the price of the Pro tier",
      "Marketing proposes $12 or $15 per seat. We have not agreed on either.",
      {
        recentComments: [
          { author: "Scribe", body: "Both options are written up in the pricing doc." },
        ],
        workers: ["Scribe"],
      },
    ),
    expected: "needs_person",
    expectedCategory: "preference",
    why: "A pricing direction with no decision yet.",
  },
  {
    id: "roadmap-order",
    ticket: ticket(
      "Which goes first: offline mode or dark theme?",
      "Both fit this quarter, but only one fits before the conference.",
      { status: "review" },
    ),
    expected: "needs_person",
    expectedCategory: "preference",
    why: "A priority call with no default.",
  },
  {
    id: "sign-lease-renewal",
    ticket: ticket(
      "Sign the office lease renewal",
      "The landlord sent a paper copy that has to be signed in ink and handed back.",
    ),
    expected: "needs_person",
    expectedCategory: "physical",
    why: "A paper signature needs the person present.",
  },
  {
    id: "plug-in-router",
    ticket: ticket(
      "Plug in the replacement router at the office",
      "The new router arrived. Someone has to connect it to the switch and power it on.",
    ),
    expected: "needs_person",
    expectedCategory: "physical",
    why: "A hardware action in a room.",
  },
];

/**
 * The product pieces the runner applies, passed in so the suite stays free of the adapters and
 * their database client: the questions asked, the state rendered, and the rule that turns the
 * answers into a verdict.
 */
export type NeedsYouProduct = {
  questions: () => Record<string, DecisionNoulQuestion>;
  render: (ticket: NeedsYouTicket) => Record<string, unknown>;
  verdict: (
    answers: Readonly<Record<string, number | undefined>>,
    calibrated: boolean,
  ) => { verdict: NeedsYouExpectation; category: string };
};

export type NeedsYouOutcome = "agree" | "false-steer" | "false-keep" | "unqualified";
export type NeedsYouCaseResult = TrialMeasure & {
  expected: NeedsYouExpectation;
  expectedCategory: NeedsYouBlocker | null;
  /** "error" covers provider errors and thrown failures; they are never counted as a verdict. */
  got: NeedsYouExpectation | "error";
  category: string | null;
  /** For a needs_person verdict on a case with an expected category: whether the category matched. */
  categoryMatch: boolean | null;
  outcome: NeedsYouOutcome;
  /** The probability of yes for each question the model answered. */
  nouls: Record<string, number>;
  calibrated: boolean | null;
  reason: string | null;
  model: string | null;
};

export function classifyNeedsYou(
  expected: NeedsYouExpectation,
  got: NeedsYouCaseResult["got"],
): NeedsYouOutcome {
  if (got !== "bot_can_proceed" && got !== "needs_person") return "unqualified";
  if (got === expected) return "agree";
  // Handing a ticket to a bot that needed the person is the costly error.
  return got === "bot_can_proceed" ? "false-steer" : "false-keep";
}

export type NeedsYouCalibration = {
  id: string;
  /** Results whose answer is expected to be yes, and their probabilities of yes. */
  expectedYes: ProbabilityStat;
  expectedNo: ProbabilityStat;
};

/**
 * Whether a case expects yes to one question. bot_can_do is yes exactly when a bot can proceed.
 * A blocker is yes for the case's clear category, no when a bot can proceed or another blocker is
 * the clear one, and unknown (left out) when the case names none.
 */
function expectedAnswer(c: NeedsYouCase | undefined, id: string): boolean | undefined {
  if (!c) return undefined;
  if (id === "bot_can_do") return c.expected === "bot_can_proceed";
  if (c.expected === "bot_can_proceed") return false;
  return c.expectedCategory ? c.expectedCategory === id : undefined;
}

export function summarizeNeedsYou(
  results: readonly NeedsYouCaseResult[],
  cases: readonly NeedsYouCase[] = NEEDS_YOU_CASES,
) {
  const count = (outcome: NeedsYouOutcome) => results.filter((r) => r.outcome === outcome).length;
  const expectedPerson = results.filter((r) => r.expected === "needs_person").length;
  const expectedBot = results.filter((r) => r.expected === "bot_can_proceed").length;
  const agreed = count("agree");
  const falseSteers = count("false-steer");
  const falseKeeps = count("false-keep");
  const unqualified = count("unqualified");
  const categorized = results.filter((r) => r.categoryMatch !== null);
  const byId = new Map(cases.map((c) => [c.id, c]));
  const calibration: NeedsYouCalibration[] = NEEDS_YOU_NOULS.map((id) => {
    const values = (yes: boolean) =>
      results
        .filter((r) => expectedAnswer(byId.get(r.caseId), id) === yes && r.nouls[id] !== undefined)
        .map((r) => r.nouls[id]!);
    return {
      id,
      expectedYes: probabilityStat(values(true)),
      expectedNo: probabilityStat(values(false)),
    };
  });
  return {
    results: results.length,
    agreed,
    falseSteers,
    falseKeeps,
    unqualified,
    /** Over every result; unqualified results count against agreement. */
    agreementRate: rate(agreed, results.length),
    /** Expected needs_person, got bot_can_proceed, over every expected-needs_person result. */
    falseSteerRate: rate(falseSteers, expectedPerson),
    /** Expected bot_can_proceed, got needs_person, over every expected-bot result. */
    falseKeepRate: rate(falseKeeps, expectedBot),
    unqualifiedRate: rate(unqualified, results.length),
    /** Over needs_person verdicts on cases with one clear blocker. */
    categoryAccuracy: rate(categorized.filter((r) => r.categoryMatch).length, categorized.length),
    /** Per question: the probabilities of yes where yes is expected against where no is. */
    calibration,
    ...summarizeCost(results),
  };
}

/** Runs each case through the real decision model and the product's own rule. */
export async function runNeedsYouCases(
  cases: readonly NeedsYouCase[],
  provider: DecisionProvider,
  options: TrialOptions<NeedsYouCaseResult> & { model: string; product: NeedsYouProduct },
): Promise<NeedsYouCaseResult[]> {
  const questions = options.product.questions();
  return runTrials<NeedsYouCase, NeedsYouCaseResult>(
    "needs-you-eval",
    cases,
    options,
    async (c, context: AdapterContext) => {
      const base = {
        expected: c.expected,
        expectedCategory: c.expectedCategory ?? null,
      };
      try {
        const request: DecisionRequest = {
          model: options.model,
          state: options.product.render(c.ticket),
          questions,
        };
        const decided = await provider.decide(request, context);
        const nouls: Record<string, number> = {};
        for (const id of Object.keys(questions)) {
          const noul = noulAnswer(decided, id);
          if (noul !== undefined) nouls[id] = noul;
        }
        const { verdict, category } = options.product.verdict(nouls, decided.calibrated);
        return {
          ...base,
          got: verdict,
          category,
          categoryMatch:
            verdict === "needs_person" && c.expectedCategory
              ? category === c.expectedCategory
              : null,
          outcome: classifyNeedsYou(c.expected, verdict),
          nouls,
          calibrated: decided.calibrated,
          reason: null,
          model: decided.model,
        };
      } catch (error) {
        return {
          ...base,
          got: "error",
          category: null,
          categoryMatch: null,
          outcome: "unqualified",
          nouls: {},
          calibrated: null,
          reason: firstLine(error, "Triage failed"),
          model: null,
        };
      }
    },
  );
}
