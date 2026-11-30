import type { AdapterContext, DecisionProviderOptions, DecisionResult } from "@rakazo/adapter-kit";
import { choiceAnswer, DecisionProviderError, noulAnswer } from "@rakazo/adapter-kit";
import { deadlineSignal } from "@rakazo/core";
import { recordUsage } from "@rakazo/db";
import { bestEffort, getLogger } from "@rakazo/logging";
import type { DecisionChecker } from "../../decisions/decision-checker.js";
import { decisionChecker } from "../../decisions/decision-checker.js";
import { HttpDecisionProvider } from "../../decisions/http-decision-provider.js";
import { listDocTemplates } from "../../tools/doc-templates.js";
import type { RunHold } from "../lifecycle/run-attempt.js";
import type {
  CodeTarget,
  CodeTask,
  DocAction,
  DocFormat,
  ExternalEffect,
  JobKind,
  JobTriageHints,
  JobTriageScope,
} from "./job-triage.prompt.js";
import { JOB_TRIAGE_RUBRIC_VERSION, jobTriageQuestions } from "./job-triage.prompt.js";
import { messageToAgentHistoryText } from "./reply-context.js";
import type { ConnectedRun, RunRecords, SavedTurn } from "./run-assembly-records.js";

/**
 * How long a run waits for the answers. The request starts before history and memory load, so
 * most of this overlaps work the run does anyway; a slower answer is dropped and the run starts as
 * it would without triage.
 */
export const JOB_TRIAGE_TIMEOUT_MS = 1_500;
/** Downgrading to the light model needs a likely yes; a wrong downgrade costs a worse answer. */
export const LIGHT_MODEL_MIN = 0.85;
export const RAISE_EFFORT_MIN = 0.7;
/** A wasted boot costs little next to a person waiting on one, so a coin flip is enough. */
export const WARM_COMPUTER_MIN = 0.5;
/** A group member stays silent only when an answer is very unlikely to be wanted. */
export const SILENT_MAX = 0.15;
export const CHOICE_MIN = 0.7;
export const HINT_MIN = 0.7;
export const CLARIFY_MIN = 0.8;
export const TEAMMATE_MIN = 0.85;
/** Anything past this weight in an effect, task or document answer keeps the main model. */
const VETO_MIN = 0.5;

const MAX_REQUEST_CHARS = 2_000;
const MAX_TURN_CHARS = 400;
const RECENT_TURNS = 3;
const MAX_CHOICES = 40;
const MAX_DESCRIPTION_CHARS = 240;
/** Triggers carrying a person's own words; the rest run fixed prompts. */
const TRIAGED_TRIGGERS: Record<string, true> = { user: true, messaging: true };

/** A choice and the probability the model put on it. */
type Picked<T extends string> = { choice: T; p: number };

/** The answers one triage got, keyed as the questions were; absent when not asked or not answered. */
export type JobTriageAnswers = {
  kind?: Picked<JobKind>;
  quick_reply?: number;
  deep_reasoning?: number;
  needs_computer?: number;
  references_past?: number;
  needs_fresh_info?: number;
  needs_clarification?: number;
  external_effect?: Picked<ExternalEffect>;
  doc_action?: Picked<DocAction>;
  doc_format?: Picked<DocFormat>;
  long_document?: number;
  code_task?: Picked<CodeTask>;
  code_target?: Picked<CodeTarget>;
  opens_pr?: number;
  long_running?: number;
  bulk_tools?: number;
  needs_reply?: number;
  continues_previous?: number;
  skill_wanted?: number;
  skill?: Picked<string>;
  template_wanted?: number;
  template?: Picked<string>;
  teammate_fits?: number;
  teammate?: Picked<string>;
};

export type JobTriage = {
  rubric: string;
  model: string;
  ms: number;
  answers: JobTriageAnswers;
  /** What each choice key stands for: skill ids, template names, teammate names. */
  keys: {
    skills: Record<string, string>;
    templates: Record<string, string>;
    teammates: Record<string, string>;
  };
};

/** What a run changes because of its triage. Every field defaults to today's behavior. */
export type JobTriagePlan = {
  light: boolean;
  raiseEffort: boolean;
  warmComputer: boolean;
  silent: boolean;
  longerHistory: boolean;
  documentsSkill: boolean;
  /** The taught skill id to run; null when triage said none, undefined when it was not asked. */
  skillId?: string | null;
  hints: JobTriageHints;
};

export const NO_TRIAGE_PLAN: JobTriagePlan = {
  light: false,
  raiseEffort: false,
  warmComputer: false,
  silent: false,
  longerHistory: false,
  documentsSkill: false,
  hints: {},
};

export interface JobTriager {
  triage(input: JobTriageInput, context: AdapterContext): Promise<JobTriage | undefined>;
}

export type JobTriageInput = {
  checker: DecisionChecker;
  scope: JobTriageScope;
  keys: JobTriage["keys"];
  state: Record<string, unknown>;
  usage?: DecisionProviderOptions["onUsage"];
};

function truncate(value: string, max: number): string {
  const text = value.trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** The answers a calibrated result carries; an uncalibrated one says nothing a run may act on. */
export function jobTriageAnswers(result: DecisionResult): JobTriageAnswers {
  if (!result.calibrated) return {};
  const answers: JobTriageAnswers = {};
  const record = answers as Record<string, number | Picked<string>>;
  for (const [id, answer] of Object.entries(result.answers)) {
    if (answer.type === "noul") record[id] = noulAnswer(result, id) as number;
    else {
      const chosen = choiceAnswer(result, id);
      const p = chosen?.probabilities?.[chosen.choice];
      if (chosen && p !== undefined) record[id] = { choice: chosen.choice, p };
    }
  }
  return answers;
}

export class DecisionJobTriager implements JobTriager {
  constructor(private readonly options: { fetch?: typeof fetch; timeoutMs?: number } = {}) {}

  async triage(input: JobTriageInput, context: AdapterContext): Promise<JobTriage | undefined> {
    const startedAt = Date.now();
    try {
      const provider = new HttpDecisionProvider(input.checker.provider, {
        apiKey: input.checker.apiKey,
        fetch: this.options.fetch,
        onUsage: input.usage,
      });
      const result = await provider.decide(
        {
          model: input.checker.model,
          state: { rubricVersion: JOB_TRIAGE_RUBRIC_VERSION, ...input.state },
          questions: jobTriageQuestions(input.scope),
        },
        {
          ...context,
          signal: deadlineSignal(this.options.timeoutMs ?? JOB_TRIAGE_TIMEOUT_MS, context.signal),
        },
      );
      const triage: JobTriage = {
        rubric: JOB_TRIAGE_RUBRIC_VERSION,
        model: result.model,
        ms: Date.now() - startedAt,
        answers: jobTriageAnswers(result),
        keys: input.keys,
      };
      getLogger().info("job triage answered", {
        model: triage.model,
        ms: triage.ms,
        kind: triage.answers.kind?.choice,
        rubric: JOB_TRIAGE_RUBRIC_VERSION,
      });
      return triage;
    } catch (error) {
      // The run starts as it would without triage. Only the kind is logged.
      getLogger().warn("job triage unanswered", {
        kind: error instanceof DecisionProviderError ? error.kind : "unknown",
        ms: Date.now() - startedAt,
        rubric: JOB_TRIAGE_RUBRIC_VERSION,
      });
      return undefined;
    }
  }
}

/** The triager for this deployment; `RAKAZO_JOB_TRIAGE=off` turns it off altogether. */
export function createJobTriager(
  env: NodeJS.ProcessEnv = process.env,
  options: { fetch?: typeof fetch } = {},
): JobTriager | undefined {
  if (env.RAKAZO_JOB_TRIAGE?.trim().toLowerCase() === "off") return undefined;
  return new DecisionJobTriager({ fetch: options.fetch });
}

const keyed = (names: readonly string[]) =>
  Object.fromEntries(names.slice(0, MAX_CHOICES).map((name, index) => [`c${index + 1}`, name]));

/**
 * Starts this run's triage without waiting on it. The promise never rejects: it resolves to
 * undefined when the run is not one a person started, resumes a saved turn, has no decision
 * checker, or the answer does not come in time.
 */
export function startJobTriage(
  hold: RunHold,
  parts: { saved: SavedTurn; records: RunRecords; connected: ConnectedRun },
): Promise<JobTriage | undefined> {
  const { deps, run } = hold;
  const triager = deps.jobTriager;
  if (
    !triager ||
    !TRIAGED_TRIGGERS[run.trigger] ||
    parts.saved.turnCheckpoint ||
    deps.runtime.describe().capabilities.scripted
  ) {
    return Promise.resolve(undefined);
  }
  return bestEffort("job triage", triageRun(triager, hold, parts));
}

async function triageRun(
  triager: JobTriager,
  hold: RunHold,
  parts: { records: RunRecords; connected: ConnectedRun },
): Promise<JobTriage | undefined> {
  const { deps, run } = hold;
  const { bot, messages, savedSkills, task, docModeEnabled, nonOwnerChatRun } = parts.records;
  const scope = { userId: run.userId, spaceId: run.spaceId };
  const [checker, templates, teammates] = await Promise.all([
    decisionChecker(deps, scope),
    docModeEnabled ? listDocTemplates(deps.prisma, run.spaceId) : Promise.resolve([]),
    deps.prisma.bot.findMany({
      where: { spaceId: run.spaceId, archivedAt: null, id: { not: bot.id } },
      select: { name: true, description: true },
      orderBy: { position: "asc" },
      take: MAX_CHOICES,
    }),
  ]);
  if (!checker) return undefined;
  const source = messages.find((message) => message.id === run.sourceMessageId);
  const requestText = (source ? messageToAgentHistoryText(source) : "") || task.prompt;
  if (!requestText.trim()) return undefined;
  // Newest first; the turns before the request, oldest first.
  const earlier = messages
    .filter((message) => message.id !== run.sourceMessageId && message.role !== "system")
    .slice(0, RECENT_TURNS)
    .reverse()
    .map((message) => ({
      role: message.role === "user" ? "person" : "bot",
      text: truncate(messageToAgentHistoryText(message), MAX_TURN_CHARS),
    }))
    .filter((turn) => turn.text);
  // The same skills buildTurnPrompt may run; it still checks who taught the one picked.
  const skills = (nonOwnerChatRun ? [] : savedSkills).slice(0, MAX_CHOICES);
  const describedTeammates = teammates.filter((teammate) => teammate.description.trim());
  const keys: JobTriage["keys"] = {
    skills: keyed(skills.map((skill) => skill.id)),
    templates: keyed(templates.map((template) => template.name)),
    teammates: keyed(describedTeammates.map((teammate) => teammate.name)),
  };
  const triageScope: JobTriageScope = {
    group: Boolean(run.groupReplyOptional),
    hasHistory: earlier.length > 0,
    skills: keyed(skills.map((skill) => truncate(skill.name || skill.goal, 80))),
    templates: keys.templates,
    teammates: keys.teammates,
  };
  return triager.triage(
    {
      checker,
      scope: triageScope,
      keys,
      state: {
        request: { text: truncate(requestText, MAX_REQUEST_CHARS) },
        recent_turns: earlier,
        bot: { name: bot.name, description: truncate(bot.description, MAX_DESCRIPTION_CHARS) },
        chat: triageScope.group ? "group" : "direct",
        ...(skills.length
          ? {
              skills: skills.map((skill, index) => ({
                id: `c${index + 1}`,
                name: truncate(skill.name || skill.goal, 80),
                goal: truncate(skill.goal, MAX_DESCRIPTION_CHARS),
              })),
            }
          : {}),
        ...(templates.length
          ? {
              templates: templates.slice(0, MAX_CHOICES).map((template, index) => ({
                id: `c${index + 1}`,
                name: template.name,
                description: truncate(template.description, MAX_DESCRIPTION_CHARS),
              })),
            }
          : {}),
        ...(describedTeammates.length
          ? {
              teammates: describedTeammates.slice(0, MAX_CHOICES).map((teammate, index) => ({
                id: `c${index + 1}`,
                name: teammate.name,
                description: truncate(teammate.description, MAX_DESCRIPTION_CHARS),
              })),
            }
          : {}),
      },
      usage: (event) =>
        recordUsage(deps.prisma, event, {
          spaceId: run.spaceId,
          userId: run.userId,
          botId: bot.id,
          parentRunId: run.id,
          runId: run.id,
          operationId: `job-triage:${run.id}`,
          operationKind: "setup",
        }),
    },
    parts.connected.context,
  );
}

const likely = (value: number | undefined, min: number) => (value ?? 0) >= min;
const pickedIs = <T extends string>(
  value: Picked<T> | undefined,
  choices: readonly T[],
  min: number,
) => Boolean(value && value.p >= min && choices.includes(value.choice));

/** What the answers change, from the thresholds above. Pure, so evals and tests share it. */
export function jobTriagePlan(triage: JobTriage | undefined): JobTriagePlan {
  if (!triage) return NO_TRIAGE_PLAN;
  const a = triage.answers;
  const officeFile = pickedIs(a.doc_format, ["docx", "pdf", "xlsx", "pptx"], WARM_COMPUTER_MIN);
  const heavyCode = pickedIs(
    a.code_task,
    ["run_compute", "edit_repo", "debug", "review"],
    VETO_MIN,
  );
  const documentWork = pickedIs(
    a.doc_action,
    ["create", "edit", "review", "extract", "convert"],
    VETO_MIN,
  );
  const deep =
    likely(a.deep_reasoning, RAISE_EFFORT_MIN) || likely(a.long_document, RAISE_EFFORT_MIN);
  const needsComputer = likely(a.needs_computer, WARM_COMPUTER_MIN);
  const clarify = likely(a.needs_clarification, CLARIFY_MIN);
  // Anything that does real work, has an effect or continues earlier work keeps the main model.
  const keepsMainModel =
    deep ||
    needsComputer ||
    heavyCode ||
    documentWork ||
    officeFile ||
    likely(a.continues_previous, HINT_MIN) ||
    likely(a.long_running, VETO_MIN) ||
    pickedIs(a.external_effect, ["contacts", "spends", "deletes", "publishes"], VETO_MIN);
  const cloudAgent = pickedIs(a.code_target, ["cloud_agent"], 0.6);
  const teammateKey =
    likely(a.teammate_fits, TEAMMATE_MIN) && a.teammate && a.teammate.p >= TEAMMATE_MIN
      ? triage.keys.teammates[a.teammate.choice]
      : undefined;
  const templateName =
    likely(a.template_wanted, CHOICE_MIN) && a.template && a.template.p >= CHOICE_MIN
      ? triage.keys.templates[a.template.choice]
      : undefined;
  return {
    light: likely(a.quick_reply, LIGHT_MODEL_MIN) && !keepsMainModel,
    raiseEffort: deep,
    warmComputer:
      !clarify && (needsComputer || officeFile || pickedIs(a.code_target, ["computer"], 0.6)),
    silent: a.needs_reply !== undefined && a.needs_reply <= SILENT_MAX,
    longerHistory: likely(a.references_past, HINT_MIN),
    documentsSkill: officeFile,
    ...(a.skill_wanted !== undefined && a.skill
      ? {
          skillId:
            likely(a.skill_wanted, CHOICE_MIN) && a.skill.p >= CHOICE_MIN
              ? (triage.keys.skills[a.skill.choice] ?? null)
              : null,
        }
      : {}),
    hints: {
      ...(clarify ? { clarify: true } : {}),
      ...(likely(a.needs_fresh_info, HINT_MIN) ? { freshInfo: true } : {}),
      ...(pickedIs(a.doc_action, ["create", "edit", "review", "convert"], HINT_MIN)
        ? { docMode: "doc" as const }
        : pickedIs(a.doc_action, ["extract"], HINT_MIN)
          ? { docMode: "data" as const }
          : {}),
      ...(templateName ? { template: templateName } : {}),
      ...(cloudAgent ? { cloudAgent: { openPr: likely(a.opens_pr, HINT_MIN) } } : {}),
      ...(likely(a.long_running, HINT_MIN) ? { handOff: true } : {}),
      ...(likely(a.bulk_tools, HINT_MIN) ? { bulk: true } : {}),
      ...(teammateKey ? { teammate: teammateKey } : {}),
    },
  };
}

/** The plan's actions a run took, for the stored record. */
export type JobTriageActions = Partial<
  Record<
    | "light"
    | "raiseEffort"
    | "warmComputer"
    | "silent"
    | "longerHistory"
    | "documentsSkill"
    | "skill"
    | "hints",
    boolean
  >
>;

/** Stores what triage answered and what the run did with it; never fails the run. */
export function saveJobTriage(
  hold: RunHold,
  triage: JobTriage | undefined,
  actions: JobTriageActions,
): void {
  if (!triage) return;
  const { deps, runId, workerId, fence } = hold;
  void bestEffort(
    "job triage record",
    deps.prisma.run.updateMany({
      where: { id: runId, leaseOwner: workerId, leaseFence: fence },
      data: {
        jobTriage: {
          rubric: triage.rubric,
          model: triage.model,
          ms: triage.ms,
          answers: triage.answers,
          actions,
        },
      },
    }),
  );
}
