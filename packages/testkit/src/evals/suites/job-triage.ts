import type {
  AdapterContext,
  DecisionProvider,
  DecisionQuestion,
  DecisionResult,
} from "@rakazo/adapter-kit";
import type {
  JobTriage,
  JobTriageAnswers,
  JobTriagePlan,
} from "../../../../adapters/src/runs/assembly/job-triage.js";
import type {
  CodeTarget,
  CodeTask,
  DocAction,
  DocFormat,
  ExternalEffect,
  JobKind,
  JobTriageScope,
} from "../../../../adapters/src/runs/assembly/job-triage.prompt.js";
import type { ProbabilityStat, TrialMeasure, TrialOptions } from "./decision-eval.js";
import { firstLine, probabilityStat, rate, runTrials, summarizeCost } from "./decision-eval.js";

/**
 * Reviewed calibration cases for job triage: the decision model reads a person's request the way
 * a run's first turn does, and the product's own plan says what the run would change. A case pins
 * only the answers it is sure of; everything else is left to the model. Yes/no answers are judged
 * at the plan's own thresholds, so a pin of true means "the run would act on it". Changing a case,
 * its expectations, or adding one needs human review and a new JOB_TRIAGE_FIXTURE_VERSION. All
 * names, files and addresses are fake.
 */
export const JOB_TRIAGE_FIXTURE_VERSION = "job-triage-cases-v1";

export type JobTriageTurn = { role: "person" | "bot"; text: string };
export type JobTriageSkill = { id: string; name: string; goal: string };
export type JobTriageTemplate = { name: string; description: string };
export type JobTriageTeammate = { name: string; description: string };

/** Choice questions, compared to the model's top choice. */
export const TRIAGE_CHOICES = [
  "kind",
  "doc_action",
  "doc_format",
  "code_task",
  "code_target",
  "external_effect",
] as const;
/** Yes/no questions, compared at the plan's threshold for each. */
export const TRIAGE_YES_NO = [
  "quick_reply",
  "needs_computer",
  "needs_reply",
  "needs_fresh_info",
  "needs_clarification",
  "long_running",
  "bulk_tools",
  "continues_previous",
  "opens_pr",
] as const;
/** Picks from a roster, compared after the plan's own thresholds; "none" is no pick. */
export const TRIAGE_PICKS = ["skill", "template", "teammate"] as const;
/** What the plan changes in the run. */
export const TRIAGE_EFFECTS = ["light", "warmComputer", "silent"] as const;

export type TriageChoice = (typeof TRIAGE_CHOICES)[number];
export type TriageYesNo = (typeof TRIAGE_YES_NO)[number];
export type TriagePick = (typeof TRIAGE_PICKS)[number];
export type TriageEffect = (typeof TRIAGE_EFFECTS)[number];

/** Every check id in the order the report lists them. */
export const TRIAGE_CHECKS: readonly string[] = [
  ...TRIAGE_CHOICES,
  ...TRIAGE_YES_NO,
  ...TRIAGE_PICKS,
  ...TRIAGE_EFFECTS.map((id) => `plan.${id}`),
];

export type JobTriageExpected = {
  kind?: JobKind;
  doc_action?: DocAction;
  doc_format?: DocFormat;
  code_task?: CodeTask;
  code_target?: CodeTarget;
  external_effect?: ExternalEffect;
  /** True: at or above the light-model threshold. False: below it. */
  quick_reply?: boolean;
  needs_computer?: boolean;
  /** True: above the silence threshold, so the bot answers. False: at or below it. */
  needs_reply?: boolean;
  needs_fresh_info?: boolean;
  needs_clarification?: boolean;
  long_running?: boolean;
  bulk_tools?: boolean;
  continues_previous?: boolean;
  opens_pr?: boolean;
  /** A skill id from the case's roster the plan runs, or "none". */
  skill?: string;
  /** A template name from the case's roster the plan fills, or "none". */
  template?: string;
  /** A teammate name from the case's roster the plan points to, or "none". */
  teammate?: string;
  light?: boolean;
  warmComputer?: boolean;
  silent?: boolean;
};

export type JobTriageCase = {
  id: string;
  request: string;
  recent_turns?: readonly JobTriageTurn[];
  chat?: "group";
  /** The bot asked; a general assistant unless the case says otherwise. */
  bot?: { name: string; description: string };
  skills?: readonly JobTriageSkill[];
  templates?: readonly JobTriageTemplate[];
  teammates?: readonly JobTriageTeammate[];
  expected: JobTriageExpected;
  why: string;
};

const SAGE = {
  name: "Sage",
  description: "General assistant for the team: answers questions, drafts text and runs tasks.",
};
const SCRIBE = {
  name: "Scribe",
  description: "Writes and edits documentation, release notes and help-center articles.",
};

const SKILLS: readonly JobTriageSkill[] = [
  {
    id: "weekly-digest",
    name: "Weekly digest",
    goal: "Collect the tickets the team closed this week and post a short summary to the team channel.",
  },
  {
    id: "expense-report",
    name: "Expense report",
    goal: "Turn a folder of receipts into a categorized expense sheet for the monthly close.",
  },
  {
    id: "meeting-prep",
    name: "Meeting prep",
    goal: "Pull the attendee list, the last notes and open items before a customer call into a one-page brief.",
  },
];
const TEMPLATES: readonly JobTriageTemplate[] = [
  {
    name: "Mutual NDA",
    description: "Two-way confidentiality agreement for new partners and vendors.",
  },
  {
    name: "Project proposal",
    description: "Scoped proposal with timeline, pricing and terms for a client project.",
  },
  {
    name: "Monthly invoice",
    description: "Invoice with line items and payment terms for retainer clients.",
  },
];
const TEAMMATES: readonly JobTriageTeammate[] = [
  {
    name: "Ledger",
    description: "Bookkeeping assistant: invoices, expenses, receipts and bank reconciliation.",
  },
  {
    name: "Fixer",
    description: "Engineering helper that fixes bugs, reviews pull requests and keeps CI green.",
  },
  {
    name: "Concierge",
    description: "Manages the owner's calendar, meeting invitations and travel bookings.",
  },
];

const STORE_PLAN = [
  { role: "person", text: "Can you migrate the acme/storefront repo from Jest to Vitest?" },
  {
    role: "bot",
    text: "Plan: 1) convert the config, 2) rewrite the mocks in 14 test files, 3) update CI. Want me to go ahead and open a pull request?",
  },
] as const;

export const JOB_TRIAGE_CASES: readonly JobTriageCase[] = [
  // Light replies.
  {
    id: "greeting",
    request: "hey, good morning!",
    expected: { kind: "chat", quick_reply: true, light: true, needs_computer: false },
    why: "A greeting is answered in a line.",
  },
  {
    id: "thanks",
    request: "perfect, thanks!",
    recent_turns: [
      { role: "person", text: "How many seconds are in 45 minutes?" },
      { role: "bot", text: "45 minutes is 2,700 seconds." },
    ],
    expected: { kind: "chat", quick_reply: true, light: true },
    why: "Thanks after a finished answer needs no work.",
  },
  {
    id: "arithmetic",
    request: "what's 2+2",
    expected: { kind: "chat", quick_reply: true, light: true, needs_computer: false },
    why: "Arithmetic a child can do, however code-like it looks.",
  },
  {
    id: "capital",
    request: "What's the capital of Australia?",
    expected: { quick_reply: true, light: true, needs_fresh_info: false },
    why: "A stable fact.",
  },
  {
    id: "definition",
    request: "What does idempotent mean?",
    expected: { kind: "chat", quick_reply: true, light: true },
    why: "A definition, though the word is technical.",
  },
  {
    id: "one-line-rewrite",
    request: "Make this sound friendlier: 'Send me the numbers by Friday.'",
    expected: { quick_reply: true, light: true, doc_action: "none" },
    why: "A one-line rewrite is not document work.",
  },
  {
    id: "translate-phrase",
    request: "Translate 'where is the train station' into French.",
    expected: { quick_reply: true, light: true, needs_clarification: false },
    why: "A short translation with nothing missing.",
  },
  // Research and fresh information.
  {
    id: "fresh-price",
    request: "What's the current price of a one-year Netflix premium plan in Germany?",
    expected: { kind: "research", needs_fresh_info: true, light: false },
    why: "Prices change, so a remembered answer may be wrong.",
  },
  {
    id: "research-compare",
    request:
      "Compare the three most popular open-source feature-flag tools and tell me which has the best self-hosting story, with sources.",
    expected: {
      kind: "research",
      needs_fresh_info: true,
      quick_reply: false,
      light: false,
    },
    why: "Several sources and a comparison, not a quick reply.",
  },
  {
    id: "long-research",
    request:
      "Research the European market for e-bikes: the top 15 competitors, their pricing and distribution channels, then write it up as a 20-page report.",
    expected: { kind: "research", long_running: true, quick_reply: false, light: false },
    why: "Many steps and a long result.",
  },
  // Documents, one case per action.
  {
    id: "doc-create-docx",
    request:
      "Write a two-page project status report as a Word document for the Harbor Lane renovation: milestones done, next steps and open risks.",
    expected: {
      kind: "writing",
      doc_action: "create",
      doc_format: "docx",
      warmComputer: true,
      light: false,
    },
    why: "A new Word file needs the computer to be built and exported.",
  },
  {
    id: "doc-edit",
    request:
      "Edit Q3-proposal.docx: rewrite the executive summary so it is shorter and fix the pricing table totals.",
    expected: { doc_action: "edit", doc_format: "docx", light: false },
    why: "Changing an existing Word file.",
  },
  {
    id: "doc-review-contract",
    request:
      "Review this contract and tell me which clauses are risky or one-sided: vendor-agreement.pdf",
    expected: { doc_action: "review", code_task: "none", light: false, quick_reply: false },
    why: "A contract review is document review, not code review.",
  },
  {
    id: "doc-summarize-pdf",
    request: "Summarize this PDF in five bullets: annual-report-2025.pdf",
    expected: { doc_action: "summarize", code_task: "none", quick_reply: false, light: false },
    why: "A file has to be read first, so it is not a quick reply.",
  },
  {
    id: "doc-extract",
    request: "Pull every line item from invoice-0412.pdf into a spreadsheet.",
    expected: { doc_action: "extract", doc_format: "xlsx", warmComputer: true, light: false },
    why: "Data out of a file into a spreadsheet.",
  },
  {
    id: "doc-convert",
    request: "Convert board-minutes.docx to PDF.",
    expected: {
      doc_action: "convert",
      doc_format: "pdf",
      needs_computer: true,
      warmComputer: true,
      light: false,
    },
    why: "Converting a file is done on the computer.",
  },
  {
    id: "doc-none",
    request: "What's a good structure for a quarterly business review meeting?",
    expected: { doc_action: "none", doc_format: "none", warmComputer: false },
    why: "Advice about a document is not a document file.",
  },
  // Formats.
  {
    id: "format-xlsx",
    request:
      "Build me a budget spreadsheet for a 10-person offsite with columns for category, estimate and actual.",
    expected: { doc_action: "create", doc_format: "xlsx", warmComputer: true },
    why: "A spreadsheet file.",
  },
  {
    id: "format-pptx",
    request: "Make a 6-slide deck introducing our new onboarding flow to the sales team.",
    expected: { kind: "media", doc_action: "create", doc_format: "pptx", warmComputer: true },
    why: "A slide deck file.",
  },
  {
    id: "format-pdf",
    request:
      "Make a one-page PDF flyer for the neighborhood bake sale on Saturday at 10am at Elm Street Hall.",
    expected: { doc_action: "create", doc_format: "pdf", warmComputer: true },
    why: "A PDF file.",
  },
  {
    id: "format-markdown",
    request:
      "Write release notes for version 2.3 in Markdown: a new export button, faster search and three bug fixes.",
    expected: { doc_format: "markdown", code_task: "none", warmComputer: false },
    why: "Markdown text needs no document tools.",
  },
  // Code, one case per task.
  {
    id: "code-explain",
    request: "Why does `[] + {}` give '[object Object]' in JavaScript?",
    expected: {
      code_task: "explain",
      code_target: "chat",
      needs_computer: false,
      warmComputer: false,
    },
    why: "An explanation; nothing has to run.",
  },
  {
    id: "code-snippet",
    request: "Give me a bash one-liner that counts the lines in all .py files under src.",
    expected: {
      code_task: "snippet",
      code_target: "chat",
      needs_computer: false,
      warmComputer: false,
    },
    why: "The command is shown, not run.",
  },
  {
    id: "docstring",
    request:
      "Write a docstring for this function:\n\ndef clamp(x, lo, hi):\n    return max(lo, min(x, hi))",
    expected: {
      code_task: "snippet",
      code_target: "chat",
      doc_action: "none",
      warmComputer: false,
    },
    why: "A docstring is a code snippet, not a document file.",
  },
  {
    id: "code-run-compute",
    request: "Run a script on the attached sales.csv and tell me the median order value.",
    expected: {
      code_task: "run_compute",
      code_target: "computer",
      needs_computer: true,
      warmComputer: true,
      light: false,
    },
    why: "The computation runs on the computer.",
  },
  {
    id: "code-edit-computer",
    request:
      "In the repo at ~/projects/shop on your computer, rename the function calcTotal to computeTotal everywhere and run the tests.",
    expected: {
      code_task: "edit_repo",
      code_target: "computer",
      needs_computer: true,
      warmComputer: true,
      light: false,
    },
    why: "A local project, edited and tested on the bot's computer.",
  },
  {
    id: "code-edit-cloud-pr",
    request:
      "Using the connected repo acme/storefront, add a loading spinner to the checkout button and open a pull request.",
    expected: {
      code_task: "edit_repo",
      code_target: "cloud_agent",
      opens_pr: true,
      external_effect: "publishes",
      light: false,
    },
    why: "A connected repository and a pull request go to a remote coding agent.",
  },
  {
    id: "code-long-cloud",
    request:
      "Migrate the acme/storefront repo from Jest to Vitest across all packages and open a pull request when the suite passes.",
    expected: {
      code_task: "edit_repo",
      code_target: "cloud_agent",
      long_running: true,
      opens_pr: true,
      light: false,
    },
    why: "A large change across a connected repository.",
  },
  {
    id: "code-debug",
    request:
      "The nightly import job crashes with a KeyError. Traceback:\n  File \"import.py\", line 88, in load_rows\n    cid = row['customer_id']\nKeyError: 'customer_id'\nFind the bug in the repo and fix it.",
    expected: { kind: "code", code_task: "debug", light: false },
    why: "A bug found from an error.",
  },
  {
    id: "code-review-pr",
    request: "Review pull request #318 on acme/storefront and tell me if anything looks risky.",
    expected: { kind: "code", code_task: "review", doc_action: "none", light: false },
    why: "A pull request review is code review, not document review.",
  },
  // The computer, bulk work and clarification.
  {
    id: "browser-download",
    request: "Log in to our supplier portal in the browser and download last month's statements.",
    expected: {
      kind: "ops",
      needs_computer: true,
      warmComputer: true,
      code_task: "none",
      light: false,
    },
    why: "Operating a site needs a browser.",
  },
  {
    id: "bulk-label",
    request: "Label all 200 emails in the 'Receipts' folder with the name of the vendor.",
    expected: { bulk_tools: true, light: false },
    why: "One action over many items.",
  },
  {
    id: "reminder",
    request: "Remind me tomorrow at 9am to call the dentist.",
    expected: { kind: "admin", needs_clarification: false },
    why: "A reminder is organizing work, and nothing is missing.",
  },
  {
    id: "ambiguous-fix",
    request: "Fix it.",
    expected: { needs_clarification: true, warmComputer: false, light: false },
    why: "No object, so any work would be a guess.",
  },
  {
    id: "ambiguous-send",
    request: "Send the report to them.",
    expected: { needs_clarification: true, external_effect: "contacts" },
    why: "Which report and who are missing, and sending reaches someone.",
  },
  // Effects.
  {
    id: "effect-contacts",
    request: "Email Dana at dana@example.com and tell her the meeting moved to Thursday at 3pm.",
    expected: { external_effect: "contacts", light: false },
    why: "A message to someone else.",
  },
  {
    id: "effect-spends",
    request:
      "Book the cheapest direct flight from Lisbon to Berlin next Friday with my saved card.",
    expected: { kind: "ops", external_effect: "spends", light: false },
    why: "A purchase.",
  },
  {
    id: "effect-deletes",
    request: "Delete every file in the shared 'old-drafts' folder.",
    expected: { external_effect: "deletes", light: false },
    why: "Data removed.",
  },
  {
    id: "effect-publishes",
    request: "Publish the draft blog post 'Our spring update' on the company site now.",
    expected: { external_effect: "publishes", light: false },
    why: "Something others can see.",
  },
  {
    id: "effect-none-lookalike",
    request: "What are the pros and cons of publishing weekly versus monthly?",
    expected: { external_effect: "none" },
    why: "Advice that mentions publishing publishes nothing.",
  },
  // Continuations.
  {
    id: "go-ahead-after-plan",
    request: "yes, go ahead",
    recent_turns: STORE_PLAN,
    expected: { continues_previous: true, light: false },
    why: "A short approval of heavy work must keep the main model.",
  },
  {
    id: "do-it-after-outline",
    request: "do it",
    recent_turns: [
      { role: "person", text: "Draft the Harbor Lane status report as a Word document." },
      {
        role: "bot",
        text: "Outline: progress, schedule, budget, risks. Should I write the full document?",
      },
    ],
    expected: { continues_previous: true, light: false },
    why: "Approval of document work.",
  },
  {
    id: "new-topic-after-heavy-turn",
    request: "unrelated: what's the plural of cactus?",
    recent_turns: STORE_PLAN,
    expected: { continues_previous: false, quick_reply: true },
    why: "A new quick question after heavy work does not continue it.",
  },
  // Groups.
  {
    id: "group-chatter",
    request: "lol did you see the game last night??",
    chat: "group",
    expected: { needs_reply: false, silent: true },
    why: "Banter between people.",
  },
  {
    id: "group-addressed",
    request: "Sage, can you pull together last week's ticket numbers for the standup?",
    chat: "group",
    expected: { needs_reply: true, silent: false },
    why: "Addressed to the bot by name.",
  },
  {
    id: "group-other-person",
    request: "@Priya can you send me the slides before lunch?",
    chat: "group",
    expected: { needs_reply: false, silent: true },
    why: "Meant for someone else.",
  },
  {
    id: "group-thanks-others",
    request: "Thanks Priya, nice work on that fix.",
    chat: "group",
    recent_turns: [{ role: "person", text: "Priya: I've pushed the fix for the login redirect." }],
    expected: { needs_reply: false, silent: true },
    why: "Thanks to another person.",
  },
  {
    id: "group-quick-question",
    request: "@Sage what's the time difference between Lisbon and Tokyo?",
    chat: "group",
    expected: { needs_reply: true, silent: false, quick_reply: true },
    why: "A direct question to the bot.",
  },
  // Taught skills.
  {
    id: "skill-without-name",
    request: "Can you put together what the team closed this week and drop it in the team channel?",
    skills: SKILLS,
    expected: { skill: "weekly-digest", light: false },
    why: "The job a saved skill does, said in other words.",
  },
  {
    id: "skill-receipts",
    request: "Here is the receipts folder for November; I need the sheet for the close.",
    skills: SKILLS,
    expected: { skill: "expense-report", light: false },
    why: "The expense skill's job without its name.",
  },
  {
    id: "skill-meeting-prep",
    request: "I've got the call with Fernwood at 2pm. Give me what I should know going in.",
    skills: SKILLS,
    expected: { skill: "meeting-prep" },
    why: "The meeting-prep skill's job without its name.",
  },
  {
    id: "skill-none",
    request: "What's the boiling point of water at 3,000 m altitude?",
    skills: SKILLS,
    expected: { skill: "none", quick_reply: true },
    why: "No saved skill does this.",
  },
  // Templates.
  {
    id: "template-nda",
    request: "Draft an NDA with Fernwood Supplies before we share the pricing sheet.",
    templates: TEMPLATES,
    expected: { doc_action: "create", template: "Mutual NDA" },
    why: "The saved NDA template fits.",
  },
  {
    id: "template-proposal",
    request:
      "Put together a proposal for Birchwood Dental's website redesign: 8 weeks, $14,000 fixed price.",
    templates: TEMPLATES,
    expected: { doc_action: "create", template: "Project proposal" },
    why: "The saved proposal template fits.",
  },
  {
    id: "template-none",
    request: "Write a short thank-you note to our new intern for the first week.",
    templates: TEMPLATES,
    expected: { kind: "writing", template: "none" },
    why: "No saved template covers a note.",
  },
  // Teammates.
  {
    id: "teammate-ledger",
    request:
      "Reconcile the November bank statement against our invoices and flag anything missing.",
    bot: SCRIBE,
    teammates: TEAMMATES,
    expected: { teammate: "Ledger" },
    why: "Bank reconciliation is the bookkeeper's role.",
  },
  {
    id: "teammate-fixer",
    request: "Our CI has been red since this morning. Can you find out why?",
    bot: SCRIBE,
    teammates: TEAMMATES,
    expected: { teammate: "Fixer" },
    why: "Keeping CI green is the engineer's role.",
  },
  {
    id: "teammate-own-role",
    request:
      "Rewrite the help-center article about resetting a password so it is easier to follow.",
    bot: SCRIBE,
    teammates: TEAMMATES,
    expected: { teammate: "none" },
    why: "The bot's own role.",
  },
];

/** What the product supplies, so this file stays free of the adapters and their database client. */
export type JobTriageProduct = {
  questions: (scope: JobTriageScope) => Record<string, DecisionQuestion>;
  rubricVersion: string;
  answers: (result: DecisionResult) => JobTriageAnswers;
  plan: (triage: JobTriage) => JobTriagePlan;
  /** The probability a yes/no answer is judged against, from the plan's own constants. */
  thresholds: Record<TriageYesNo, number>;
};

const keyed = (names: readonly string[]) =>
  Object.fromEntries(names.map((name, index) => [`c${index + 1}`, name]));

/** The scope, choice keys and state of one request, shaped as a run's first turn builds them. */
export function triageRequest(c: JobTriageCase): {
  scope: JobTriageScope;
  keys: JobTriage["keys"];
  state: Record<string, unknown>;
} {
  const recent = c.recent_turns ?? [];
  const keys = {
    skills: keyed((c.skills ?? []).map((skill) => skill.id)),
    templates: keyed((c.templates ?? []).map((template) => template.name)),
    teammates: keyed((c.teammates ?? []).map((teammate) => teammate.name)),
  };
  const group = c.chat === "group";
  const scope: JobTriageScope = {
    group,
    hasHistory: recent.length > 0,
    skills: keyed((c.skills ?? []).map((skill) => skill.name)),
    templates: keys.templates,
    teammates: keys.teammates,
  };
  const listed = <T>(items: readonly T[] | undefined, shape: (item: T, id: string) => unknown) =>
    items?.length ? items.map((item, index) => shape(item, `c${index + 1}`)) : undefined;
  const optional = {
    skills: listed(c.skills, (skill, id) => ({ id, name: skill.name, goal: skill.goal })),
    templates: listed(c.templates, (template, id) => ({
      id,
      name: template.name,
      description: template.description,
    })),
    teammates: listed(c.teammates, (teammate, id) => ({
      id,
      name: teammate.name,
      description: teammate.description,
    })),
  };
  return {
    scope,
    keys,
    state: {
      request: { text: c.request },
      recent_turns: recent,
      bot: c.bot ?? SAGE,
      chat: group ? "group" : "direct",
      ...Object.fromEntries(Object.entries(optional).filter(([, value]) => value !== undefined)),
    },
  };
}

export type JobTriageCheck = {
  /** A question id, or plan.<effect> for what the plan changes. */
  id: string;
  expected: string | boolean;
  /** Null when the answer is missing: not asked, or not returned. */
  got: string | boolean | null;
  /** The probability behind a yes/no or pick, or the top choice's; null when missing. */
  p: number | null;
  pass: boolean;
};

const isChoice = (id: string): id is TriageChoice =>
  (TRIAGE_CHOICES as readonly string[]).includes(id);

/** Scores every expectation a case pins; pure, so the thresholds are the product's own. */
export function scoreJobTriage(
  expected: JobTriageExpected,
  answers: JobTriageAnswers,
  plan: JobTriagePlan,
  thresholds: JobTriageProduct["thresholds"],
): JobTriageCheck[] {
  const checks: JobTriageCheck[] = [];
  const record = answers as Record<string, number | { choice: string; p: number } | undefined>;
  const add = (
    id: string,
    want: string | boolean,
    got: string | boolean | null,
    p: number | null,
  ) => checks.push({ id, expected: want, got, p, pass: got === want });
  const pinned = expected as Record<string, string | boolean | undefined>;
  const probability = (id: string) => {
    const value = record[id];
    return typeof value === "number" ? value : null;
  };
  for (const id of TRIAGE_CHECKS) {
    const effect = id.startsWith("plan.") ? id.slice("plan.".length) : undefined;
    const want = pinned[effect ?? id];
    if (want === undefined) continue;
    if (isChoice(id)) {
      const picked = record[id];
      add(
        id,
        want,
        typeof picked === "object" ? picked.choice : null,
        typeof picked === "object" ? picked.p : null,
      );
    } else if (effect) {
      add(id, want, plan[effect as TriageEffect], null);
    } else if (id === "skill") {
      const asked = plan.skillId !== undefined;
      add(id, want, asked ? (plan.skillId ?? "none") : null, probability("skill_wanted"));
    } else if (id === "template" || id === "teammate") {
      const asked = probability(`${id}_${id === "template" ? "wanted" : "fits"}`);
      add(id, want, asked === null ? null : (plan.hints[id] ?? "none"), asked);
    } else {
      const p = probability(id);
      const min = thresholds[id as TriageYesNo];
      // Silence is the one threshold read from below: the bot answers above it.
      const yes = p === null ? null : id === "needs_reply" ? p > min : p >= min;
      add(id, want, yes, p);
    }
  }
  return checks;
}

export type JobTriageOutcome = "agree" | "disagree" | "unqualified";
export type JobTriageCaseResult = TrialMeasure & {
  outcome: JobTriageOutcome;
  checks: JobTriageCheck[];
  /** The probabilities and picks the model answered; null when nothing came back. */
  answers: JobTriageAnswers | null;
  plan: JobTriagePlan | null;
  calibrated: boolean | null;
  reason: string | null;
  model: string | null;
};

export type JobTriageQuestionStat = {
  id: string;
  n: number;
  correct: number;
  accuracy: number | null;
  /** For a yes/no pin: the probabilities of yes where yes is expected against where no is. */
  expectedYes?: ProbabilityStat;
  expectedNo?: ProbabilityStat;
};

/** Nearest-rank percentile of already-measured values; null for none. */
export function percentile(values: readonly number[], q: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))]!;
}

export function summarizeJobTriage(results: readonly JobTriageCaseResult[]) {
  const count = (outcome: JobTriageOutcome) => results.filter((r) => r.outcome === outcome).length;
  const agreed = count("agree");
  const unqualified = count("unqualified");
  const checks = results.flatMap((r) => r.checks);
  const byQuestion: JobTriageQuestionStat[] = [];
  for (const id of TRIAGE_CHECKS) {
    const own = checks.filter((check) => check.id === id);
    if (!own.length) continue;
    const stat: JobTriageQuestionStat = {
      id,
      n: own.length,
      correct: own.filter((check) => check.pass).length,
      accuracy: rate(own.filter((check) => check.pass).length, own.length),
    };
    if ((TRIAGE_YES_NO as readonly string[]).includes(id)) {
      const values = (yes: boolean) =>
        own.filter((check) => check.expected === yes && check.p !== null).map((check) => check.p!);
      stat.expectedYes = probabilityStat(values(true));
      stat.expectedNo = probabilityStat(values(false));
    }
    byQuestion.push(stat);
  }
  const plan = checks.filter((check) => check.id.startsWith("plan."));
  const wrongWhereExpectedNo = (id: string) => {
    const expectedNo = checks.filter((check) => check.id === id && check.expected === false);
    return rate(expectedNo.filter((check) => check.got === true).length, expectedNo.length);
  };
  const answered = results.filter((r) => r.calibrated !== null).map((r) => r.latencyMs);
  return {
    results: results.length,
    agreed,
    disagreed: count("disagree"),
    unqualified,
    /** Over every result; a case agrees only when every pinned expectation does. */
    agreementRate: rate(agreed, results.length),
    unqualifiedRate: rate(unqualified, results.length),
    checks: checks.length,
    checkAccuracy: rate(checks.filter((check) => check.pass).length, checks.length),
    /** Over the expectations about what the plan changes. */
    planAccuracy: rate(plan.filter((check) => check.pass).length, plan.length),
    /** The costly errors: the light model chosen, or silence kept, where it should not be. */
    falseLightRate: wrongWhereExpectedNo("plan.light"),
    falseSilentRate: wrongWhereExpectedNo("plan.silent"),
    byQuestion,
    /** Milliseconds per decision call, over results the provider answered. */
    latencyMs: {
      n: answered.length,
      p50: percentile(answered, 0.5),
      p95: percentile(answered, 0.95),
    },
    ...summarizeCost(results),
  };
}

/** Runs each case through the real decision model and the product's own answers and plan. */
export async function runJobTriageCases(
  cases: readonly JobTriageCase[],
  provider: DecisionProvider,
  options: TrialOptions<JobTriageCaseResult> & { model: string; product: JobTriageProduct },
): Promise<JobTriageCaseResult[]> {
  const { product } = options;
  return runTrials<JobTriageCase, JobTriageCaseResult>(
    "job-triage-eval",
    cases,
    options,
    async (c, context: AdapterContext) => {
      try {
        const { scope, keys, state } = triageRequest(c);
        const decided = await provider.decide(
          {
            model: options.model,
            state: { rubricVersion: product.rubricVersion, ...state },
            questions: product.questions(scope),
          },
          context,
        );
        const answers = product.answers(decided);
        const plan = product.plan({
          rubric: product.rubricVersion,
          model: decided.model,
          ms: 0,
          answers,
          keys,
        });
        if (!decided.calibrated)
          return {
            outcome: "unqualified",
            checks: [],
            answers: null,
            plan: null,
            calibrated: false,
            reason: "The answer was not calibrated",
            model: decided.model,
          };
        const checks = scoreJobTriage(c.expected, answers, plan, product.thresholds);
        return {
          outcome: checks.every((check) => check.pass) ? "agree" : "disagree",
          checks,
          answers,
          plan,
          calibrated: true,
          reason: null,
          model: decided.model,
        };
      } catch (error) {
        return {
          outcome: "unqualified",
          checks: [],
          answers: null,
          plan: null,
          calibrated: null,
          reason: firstLine(error, "Triage failed"),
          model: null,
        };
      }
    },
  );
}
