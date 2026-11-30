import type {
  DecisionChoiceQuestion,
  DecisionNoulQuestion,
  DecisionQuestion,
} from "@rakazo/adapter-kit";

/** Bumped whenever the questions or criteria change, so stored answers stay attributable. */
export const JOB_TRIAGE_RUBRIC_VERSION = "job-triage-v1";

const REQUEST = "`request.text` (with `request.files`, when present)";
const CONTEXT =
  "Read `recent_turns` only to understand what the request refers to; judge the request itself.";

function noul(instructions: string, yes?: string, no?: string): DecisionNoulQuestion {
  return {
    type: "noul",
    instructions: `${instructions} ${CONTEXT}`,
    ...(yes && no ? { criteria: { true: yes, false: no } } : {}),
  };
}

function choice(instructions: string, criteria: Record<string, string>): DecisionChoiceQuestion {
  return { type: "choice", instructions: `${instructions} ${CONTEXT}`, criteria };
}

export const JOB_KINDS = {
  chat: "Conversation, a quick factual answer, advice or an opinion.",
  research: "Finding, comparing or checking information, usually from the web or sources.",
  code: "Writing, explaining, running, fixing or reviewing software or scripts.",
  writing: "Drafting or editing prose: messages, posts, documents, reports.",
  ops: "Operating accounts, apps, servers or services: settings, deploys, bookings, purchases.",
  media: "Making or editing images, video, audio or slides.",
  admin: "Organizing work: tasks, tickets, schedules, reminders, files, routines.",
} as const;
export type JobKind = keyof typeof JOB_KINDS;

export const DOC_ACTIONS = {
  none: "The request is not about a document file.",
  create: "Write a new document, report, letter, contract, deck or spreadsheet.",
  edit: "Change an existing document: rewrite a section, fix it, fill it in.",
  review: "Check or critique a document and say what is wrong or missing.",
  summarize: "Read a document and summarize or answer questions about it.",
  extract: "Pull data out of a document into a table, list or spreadsheet.",
  convert: "Turn a document into another format (for example DOCX to PDF).",
} as const;
export type DocAction = keyof typeof DOC_ACTIONS;

export const DOC_FORMATS = {
  none: "No document file is produced.",
  docx: "A Word document.",
  pdf: "A PDF.",
  xlsx: "A spreadsheet file.",
  pptx: "A slide deck file.",
  markdown: "Plain text or Markdown in chat or a text file.",
} as const;
export type DocFormat = keyof typeof DOC_FORMATS;

export const CODE_TASKS = {
  none: "The request is not about code.",
  explain: "Explain code, an error or a concept; no code needs to run.",
  snippet: "Write a short snippet or command shown in the reply.",
  run_compute: "Run code to compute, transform data or check something.",
  edit_repo: "Change code in a project or repository.",
  debug: "Find and fix a bug from errors, logs or failing behavior.",
  review: "Review a change or pull request.",
} as const;
export type CodeTask = keyof typeof CODE_TASKS;

export const CODE_TARGETS = {
  chat: "The answer is text in the reply.",
  computer: "The work runs on the bot's own computer (shell, files, browser).",
  cloud_agent: "The work goes to a remote coding agent on a connected repository.",
} as const;
export type CodeTarget = keyof typeof CODE_TARGETS;

export const EXTERNAL_EFFECTS = {
  none: "Nothing leaves the chat beyond reading.",
  contacts: "Sends a message, email or invite to someone.",
  spends: "Spends money or makes a purchase.",
  deletes: "Deletes or overwrites data.",
  publishes: "Publishes or deploys something others can see, including opening a pull request.",
} as const;
export type ExternalEffect = keyof typeof EXTERNAL_EFFECTS;

/** What the run can offer, which decides the questions worth asking. */
export type JobTriageScope = {
  group: boolean;
  hasHistory: boolean;
  /** Choice keys to display names, built from Space data. */
  skills: Record<string, string>;
  templates: Record<string, string>;
  teammates: Record<string, string>;
};

/** Every question one triage request asks; the run reads only those its scope made sense of. */
export function jobTriageQuestions(scope: JobTriageScope): Record<string, DecisionQuestion> {
  const questions: Record<string, DecisionQuestion> = {
    kind: choice(`Which kind of job is ${REQUEST}?`, JOB_KINDS),
    quick_reply: noul(
      `Can ${REQUEST} be fully answered in one short reply from general knowledge, without tools, files, a computer or several steps?`,
      "A greeting, thanks, a quick fact, a definition, a short opinion or a one-line rewrite.",
      "Anything that needs looking things up, running something, reading a file, several steps, careful reasoning or a long answer.",
    ),
    deep_reasoning: noul(
      `Does ${REQUEST} need careful multi-step reasoning: planning, math, debugging, weighing trade-offs or a hard analysis?`,
    ),
    needs_computer: noul(
      `Does ${REQUEST} need the bot's computer: a shell, files on disk, running code, a browser session or a desktop app?`,
      "Browsing or operating a site, running or building code, converting or exporting files, installing or testing something.",
      "Answering from knowledge, a quick web search, or working only with chat messages and connected apps.",
    ),
    references_past: noul(
      `Does ${REQUEST} refer to something from earlier conversations that is not in \`recent_turns\`: a past decision, a fact the person told the bot before, or earlier work?`,
    ),
    needs_fresh_info: noul(
      `Does a correct answer to ${REQUEST} depend on current information (news, prices, versions, schedules, live status) the bot may not know?`,
    ),
    needs_clarification: noul(
      `Is ${REQUEST} too ambiguous to start: a key detail is missing and guessing would likely waste the work?`,
      "The goal, target or a required input is unclear and different readings lead to different work.",
      "The request is clear enough to act on, or a sensible default exists.",
    ),
    external_effect: choice(
      `Which effect outside the chat will doing ${REQUEST} most likely have?`,
      EXTERNAL_EFFECTS,
    ),
    doc_action: choice(`What does ${REQUEST} ask to do with a document file?`, DOC_ACTIONS),
    doc_format: choice(`Which document format should the result of ${REQUEST} be?`, DOC_FORMATS),
    long_document: noul(
      `Does ${REQUEST} produce a long piece of writing (several pages) or read a long source document?`,
    ),
    code_task: choice(`What does ${REQUEST} ask to do with code?`, CODE_TASKS),
    code_target: choice(`Where should the work for ${REQUEST} happen?`, CODE_TARGETS),
    opens_pr: noul(`Does ${REQUEST} ask for a pull request or a pushed change to a repository?`),
    long_running: noul(
      `Will ${REQUEST} take more than about ten minutes of work: a large build, migration, research report or many steps?`,
    ),
    bulk_tools: noul(
      `Does ${REQUEST} repeat the same action over many items (for example label 50 emails, update every row, rename all files)?`,
    ),
  };
  if (scope.group) {
    questions.needs_reply = noul(
      `In this group chat, does ${REQUEST} need an answer from \`bot\`?`,
      "It asks the bot something, gives it work, or is clearly meant for it.",
      "It is chatter between people, meant for someone else, or needs no answer.",
    );
  }
  if (scope.hasHistory) {
    questions.continues_previous = noul(
      `Does ${REQUEST} continue or approve the work in \`recent_turns\` (for example "do it", "go ahead", "now the next one")?`,
    );
  }
  if (Object.keys(scope.skills).length > 0) {
    questions.skill_wanted = noul(
      `Does ${REQUEST} ask to run one of the saved skills in \`skills\`?`,
      "The request asks for the job a listed skill does.",
      "No listed skill does this job.",
    );
    questions.skill = choice(`Which skill in \`skills\` best does ${REQUEST}?`, scope.skills);
  }
  if (Object.keys(scope.templates).length > 0) {
    questions.template_wanted = noul(
      `Should the document for ${REQUEST} be made from one of the saved templates in \`templates\`?`,
    );
    questions.template = choice(
      `Which template in \`templates\` fits ${REQUEST} best?`,
      scope.templates,
    );
  }
  if (Object.keys(scope.teammates).length > 0) {
    questions.teammate_fits = noul(
      `Does the description of a teammate in \`teammates\` cover ${REQUEST} clearly better than \`bot.description\` does?`,
    );
    questions.teammate = choice(
      `Which teammate in \`teammates\` best covers ${REQUEST}?`,
      scope.teammates,
    );
  }
  return questions;
}

/** Tools a hint may name; a hint is left out when its tool is not offered. */
export const HINT_TOOLS = {
  docMode: "doc_mode",
  dataMode: "data_mode",
  codeMode: "code_mode",
  cloudAgent: "cloud_agent_launch",
  ticket: "ticket_create",
  webSearch: "web_search",
} as const;

/** The hints a triage plan adds to the end of this turn's prompt. */
export type JobTriageHints = {
  clarify?: boolean;
  freshInfo?: boolean;
  docMode?: "doc" | "data";
  template?: string;
  cloudAgent?: { openPr: boolean };
  handOff?: boolean;
  bulk?: boolean;
  teammate?: string;
};

/** One tagged note for the end of the turn's prompt, or undefined when no hint applies. */
export function jobTriageHintsPrompt(
  hints: JobTriageHints,
  offered: ReadonlySet<string>,
): string | undefined {
  const lines = [
    hints.clarify
      ? "If a detail you need is missing and guessing would waste the work, ask one short question before starting."
      : undefined,
    hints.freshInfo && offered.has(HINT_TOOLS.webSearch)
      ? "This likely depends on current information: check current sources before answering."
      : undefined,
    hints.docMode === "doc" && offered.has(HINT_TOOLS.docMode)
      ? "This is document work: use doc_mode."
      : undefined,
    hints.docMode === "data" && offered.has(HINT_TOOLS.dataMode)
      ? "This is table or spreadsheet work: use data_mode."
      : undefined,
    hints.template && offered.has(HINT_TOOLS.docMode)
      ? `The saved template "${hints.template}" likely fits: fill it with doc_mode.`
      : undefined,
    hints.cloudAgent && offered.has(HINT_TOOLS.cloudAgent)
      ? `This is repository work: cloud_agent_launch can do it${hints.cloudAgent.openPr ? " and open a pull request (openPr)" : ""}.`
      : undefined,
    hints.handOff && (offered.has(HINT_TOOLS.cloudAgent) || offered.has(HINT_TOOLS.ticket))
      ? "This is long work: hand it to a background agent or a ticket and reply with what you started instead of doing every step in this turn."
      : undefined,
    hints.bulk && offered.has(HINT_TOOLS.codeMode)
      ? "This repeats one action over many items: do it in one code_mode script."
      : undefined,
    hints.teammate
      ? `Teammate "${hints.teammate}" covers this better. If it is outside your role, say so and suggest them.`
      : undefined,
  ].filter(Boolean);
  return lines.length ? `<job_hints>\n${lines.join("\n")}\n</job_hints>` : undefined;
}
