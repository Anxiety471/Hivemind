import { randomUUID } from "node:crypto";
import type {
  AgentRuntime,
  DecisionProvider,
  JobPublisher,
  SecretStore,
} from "@rakazo/adapter-kit";
import { needsYouTriageJobKey, noulAnswer } from "@rakazo/adapter-kit";
import type { LabFeature, TicketAttentionTriage, TriageNeedsYouOutput } from "@rakazo/contracts";
import {
  hasPendingTicketDecision,
  isTicketCompletedStatus,
  TicketStatusSchema,
} from "@rakazo/contracts";
import type { BoardEvents, PrismaClient } from "@rakazo/db";
import {
  findModelCredential,
  readTicketAttentionTriage,
  readTicketDecision,
  recordUsage,
} from "@rakazo/db";
import { bestEffort, getLogger } from "@rakazo/logging";
import { decisionModel } from "../decisions/decision-models.js";
import { HttpDecisionProvider } from "../decisions/http-decision-provider.js";
import { LlmDecisionProvider } from "../decisions/llm-decision-provider.js";
import type { JudgeModelBot, JudgeModelDeps } from "../models/judge-model.js";
import { resolveJudgeModel } from "../models/judge-model.js";
import { effectiveModelRole } from "../models/model-roles.js";
import { isNeedsYouCandidate, NEEDS_YOU_MAX_STEERS, needsYouVerdict } from "./needs-you-rule.js";
import type { NeedsYouTicketState } from "./needs-you-triage.prompt.js";
import {
  NEEDS_YOU_TRIAGE_RUBRIC_VERSION,
  needsYouSteerComment,
  needsYouTriageQuestions,
  renderNeedsYouState,
} from "./needs-you-triage.prompt.js";
import { dispatchTicketWakeViaGo } from "./ticket-queue.js";
import { wakeTicketAssignee } from "./ticket-wake.js";

/** The direct triage's own budget; the backup job is due after it plus a margin. */
const TRIAGE_TIMEOUT_MS = 20_000;
const TRIAGE_CONCURRENCY = 4;
const TRIAGE_BATCH = 50;
const COMMENTS_READ = 3;
/** The model label of a judgment that could not run; such a verdict is judged again. */
const UNAVAILABLE_MODEL = "unavailable";

export type NeedsYouTriageDeps = {
  prisma: PrismaClient;
  jobs: JobPublisher;
  runtime: AgentRuntime;
  secrets: SecretStore;
  boardEvents: BoardEvents;
  deploymentLabs?: readonly LabFeature[];
  judge: Omit<JudgeModelDeps, "prisma" | "secrets">;
  timeoutMs?: number;
};

export type NeedsYouTriageResult = {
  status: "triaged" | "cached" | "skipped" | "changed";
  verdict?: TicketAttentionTriage["verdict"];
  steered?: boolean;
};

export type NeedsYouTriage = {
  /** Triages one ticket's current version when it is a candidate; never throws on the model. */
  triageTicket(spaceId: string, ticketId: string): Promise<NeedsYouTriageResult>;
  /** Triages the Space's open Needs-you tickets, a bounded batch at a time. */
  triageNeedsYou(spaceId: string): Promise<TriageNeedsYouOutput>;
};

type Judged = {
  model: string;
  /** The probability of yes per triage question, and whether those are calibrated. */
  answer: { nouls: Record<string, number>; calibrated: boolean } | null;
  /** The ticket came back after its steer cap; no model judged it. */
  handedBack?: boolean;
};

/** The model label of a ticket the triage did not judge because the steer cap was reached. */
const HANDED_BACK_MODEL = "guard";

function steersSoFar(record: TicketAttentionTriage | null): number {
  return record?.steerCount ?? 0;
}

/** The decision the triage stores; a failed judge keeps the ticket with the person. */
function storedVerdict(judged: Judged) {
  if (judged.handedBack) {
    return {
      verdict: "needs_person" as const,
      category: "returned" as const,
      probabilities: null,
      model: judged.model,
    };
  }
  if (!judged.answer) {
    return {
      verdict: "needs_person" as const,
      category: "unsure" as const,
      probabilities: null,
      model: judged.model,
    };
  }
  const { verdict, category } = needsYouVerdict(judged.answer.nouls, judged.answer.calibrated);
  return {
    verdict,
    category,
    probabilities: judged.answer.nouls,
    model: judged.model,
  };
}

export function createNeedsYouTriage(deps: NeedsYouTriageDeps): NeedsYouTriage {
  const timeoutMs = deps.timeoutMs ?? TRIAGE_TIMEOUT_MS;

  /** The decision model when a decision connection is set for the approval role, else the chat model. */
  async function askDecisionModel(
    scope: { spaceId: string; userId: string; botId: string },
    bot: JudgeModelBot & { id: string },
    ticketId: string,
    state: Record<string, unknown>,
  ): Promise<Judged> {
    const approval = (await effectiveModelRole(deps.prisma, scope, "approval", {})).primary;
    const decision = approval ? decisionModel(approval.provider, approval.modelId) : undefined;
    const connected =
      decision && approval
        ? await findModelCredential(deps.prisma, scope, decision.provider)
        : null;
    const operationId = `needs-you:${ticketId}:${randomUUID()}`;
    const onUsage = (event: Parameters<typeof recordUsage>[1]) =>
      recordUsage(deps.prisma, event, {
        spaceId: scope.spaceId,
        userId: scope.userId,
        botId: scope.botId,
        operationId,
        operationKind: "setup",
      }).then(() => undefined);
    let provider: DecisionProvider;
    let model: string;
    if (decision && approval && connected) {
      const key = await resolveJudgeModel(
        {
          ...deps.judge,
          prisma: deps.prisma,
          secrets: deps.secrets,
          providerOverride: approval.provider,
          modelOverride: approval.modelId,
        },
        bot,
      );
      provider = new HttpDecisionProvider(decision.provider, {
        apiKey: key?.model.apiKey ?? "",
        onUsage,
      });
      model = decision.id;
    } else {
      const chat = await resolveJudgeModel(
        { ...deps.judge, prisma: deps.prisma, secrets: deps.secrets },
        bot,
      );
      if (!chat) throw new Error("no model can run the triage");
      provider = new LlmDecisionProvider({
        runtime: deps.runtime,
        model: chat.model,
        ...(chat.backups ? { backups: chat.backups } : {}),
        onUsage,
      });
      model = chat.model.id;
    }
    const questions = needsYouTriageQuestions();
    const result = await provider.decide(
      { model, state, questions },
      {
        operationId,
        traceId: operationId,
        spaceId: scope.spaceId,
        userId: scope.userId,
        botId: scope.botId,
        signal: AbortSignal.timeout(timeoutMs),
      },
    );
    const nouls: Record<string, number> = {};
    for (const id of Object.keys(questions)) {
      const noul = noulAnswer(result, id);
      if (noul !== undefined) nouls[id] = noul;
    }
    return { model: result.model, answer: { nouls, calibrated: result.calibrated } };
  }

  async function triageTicket(spaceId: string, ticketId: string): Promise<NeedsYouTriageResult> {
    const ticket = await deps.prisma.ticket.findFirst({
      where: { id: ticketId, spaceId },
      include: {
        board: { select: { ticketPrefix: true } },
        comments: {
          orderBy: { createdAt: "desc" },
          take: COMMENTS_READ,
          include: {
            authorBot: { select: { name: true } },
            authorUser: { select: { name: true } },
          },
        },
      },
    });
    if (!ticket) return { status: "skipped" };
    const parsedStatus = TicketStatusSchema.safeParse(ticket.status);
    if (!parsedStatus.success || isTicketCompletedStatus(parsedStatus.data)) {
      return { status: "skipped" };
    }
    const decision = readTicketDecision(ticket);
    const pendingDecision = hasPendingTicketDecision({ decision });
    if (
      !isNeedsYouCandidate({
        status: ticket.status,
        title: ticket.title,
        description: ticket.description,
        pendingDecision,
      })
    ) {
      return { status: "skipped" };
    }
    const version = ticket.updatedAt.toISOString();
    const stored = readTicketAttentionTriage(ticket);
    // A failed judgment is retried on the next check; any other verdict stands for its version.
    if (stored?.ticketUpdatedAt === version && stored.model !== UNAVAILABLE_MODEL) {
      return { status: "cached", verdict: stored.verdict, steered: false };
    }

    const workerIds =
      ticket.workerBotIds.length > 0
        ? ticket.workerBotIds
        : ticket.assigneeBotId
          ? [ticket.assigneeBotId]
          : [];
    const anchorId = workerIds[0] ?? ticket.ownerBotId;
    const names = await deps.prisma.bot.findMany({
      where: {
        id: { in: [...new Set([...workerIds, ...(ticket.ownerBotId ? [ticket.ownerBotId] : [])])] },
        spaceId,
      },
      select: { id: true, name: true, userId: true, modelProvider: true, modelId: true },
    });
    const anchor = names.find((bot) => bot.id === anchorId) ?? names[0];
    const nameOf = new Map(names.map((bot) => [bot.id, bot.name]));
    const state: NeedsYouTicketState = {
      title: ticket.title,
      description: ticket.description,
      status: ticket.status,
      pendingDecision:
        pendingDecision && decision
          ? { question: decision.question, options: decision.options.map((option) => option.label) }
          : null,
      recentComments: ticket.comments
        .slice()
        .reverse()
        .map((comment) => ({
          author: comment.authorBot?.name ?? comment.authorUser?.name ?? "system",
          body: comment.body,
        })),
      ownerName: ticket.ownerBotId
        ? (nameOf.get(ticket.ownerBotId) ?? null)
        : ticket.ownerUserId
          ? "the person"
          : null,
      workerNames: workerIds
        .map((id) => nameOf.get(id))
        .filter((name): name is string => Boolean(name)),
    };

    let judged: Judged;
    if (stored && steersSoFar(stored) >= NEEDS_YOU_MAX_STEERS) {
      judged = { model: HANDED_BACK_MODEL, answer: null, handedBack: true };
    } else if (!anchor) {
      judged = { model: "none", answer: null };
    } else {
      try {
        judged = await askDecisionModel(
          { spaceId, userId: anchor.userId, botId: anchor.id },
          { ...anchor, spaceId },
          ticketId,
          renderNeedsYouState(state),
        );
      } catch (error) {
        // Fail safe: an unusable model keeps the ticket with the person.
        getLogger().warn("needs-you triage failed", {
          "ticket.id": ticketId,
          reason: error instanceof Error ? error.name : "unknown",
        });
        judged = { model: UNAVAILABLE_MODEL, answer: null };
      }
    }
    const verdict = storedVerdict(judged);
    const triagedAt = new Date().toISOString();
    const steerText =
      verdict.verdict === "bot_can_proceed"
        ? needsYouSteerComment(verdict.probabilities?.bot_can_do ?? 0)
        : null;
    const botId = anchor?.id ?? null;

    const outcome = await deps.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM tickets WHERE id = ${ticketId} AND "spaceId" = ${spaceId} FOR UPDATE`;
      const current = await tx.ticket.findFirst({ where: { id: ticketId, spaceId } });
      // A write that landed while the model was judging owns its own triage.
      if (!current || current.updatedAt.toISOString() !== version) return null;
      // The steer count is read under the lock, so two triages cannot both steer the same ticket.
      const prior = readTicketAttentionTriage(current);
      const priorSteers = steersSoFar(prior);
      const steering = Boolean(steerText && botId) && priorSteers < NEEDS_YOU_MAX_STEERS;
      if (steering && steerText && botId) {
        const steeredAt = new Date();
        const record: TicketAttentionTriage = {
          ...verdict,
          rubricVersion: NEEDS_YOU_TRIAGE_RUBRIC_VERSION,
          ticketUpdatedAt: steeredAt.toISOString(),
          triagedAt,
          steerCount: priorSteers + 1,
          steeredAt: steeredAt.toISOString(),
        };
        await tx.ticket.update({
          where: { id: ticketId },
          data: {
            ownerBotId: botId,
            ownerUserId: null,
            attentionTriage: record,
            updatedAt: steeredAt,
          },
        });
        await tx.ticketComment.create({
          data: { ticketId, spaceId, authorBotId: null, authorUserId: null, body: steerText },
        });
        return { steered: true, record };
      }
      // A bot verdict the cap blocks stays with the person, as a ticket handed back.
      const next =
        verdict.verdict === "bot_can_proceed"
          ? storedVerdict({ model: judged.model, answer: null, handedBack: true })
          : verdict;
      const record: TicketAttentionTriage = {
        ...next,
        rubricVersion: NEEDS_YOU_TRIAGE_RUBRIC_VERSION,
        ticketUpdatedAt: version,
        triagedAt,
        // The steer count outlives every verdict written after it.
        ...(priorSteers > 0 ? { steerCount: priorSteers, steeredAt: prior?.steeredAt } : {}),
      };
      // The verdict is not a change to the ticket, so its version stays put.
      await tx.ticket.update({
        where: { id: ticketId },
        data: { attentionTriage: record, updatedAt: current.updatedAt },
      });
      return { steered: false, record };
    });
    if (!outcome) return { status: "changed" };

    if (outcome.steered && botId && steerText) {
      const note = steerText;
      const dispatched = await dispatchTicketWakeViaGo({ spaceId, ticketId, botId, note });
      if (!dispatched) {
        await wakeTicketAssignee(
          { prisma: deps.prisma, jobs: deps.jobs, deploymentLabs: deps.deploymentLabs },
          { spaceId, ticketId, botId, note },
        );
      }
    }
    await bestEffort(
      "cancel the triage backup job",
      deps.jobs.cancel(needsYouTriageJobKey(ticketId)),
    );
    await bestEffort(
      "publish the board change",
      deps.boardEvents.notify(spaceId, { boardId: ticket.boardId, ticketId }),
    );
    return { status: "triaged", verdict: outcome.record.verdict, steered: outcome.steered };
  }

  async function triageNeedsYou(spaceId: string): Promise<TriageNeedsYouOutput> {
    const rows = await deps.prisma.ticket.findMany({
      where: { spaceId, status: { in: ["blocked", "review"] } },
      orderBy: { updatedAt: "desc" },
      take: TRIAGE_BATCH * 4,
    });
    const candidates = rows
      .filter((row) =>
        isNeedsYouCandidate({
          status: row.status,
          title: row.title,
          description: row.description,
          pendingDecision: hasPendingTicketDecision({ decision: readTicketDecision(row) }),
        }),
      )
      .slice(0, TRIAGE_BATCH);
    const results = await mapLimited(candidates, TRIAGE_CONCURRENCY, (row) =>
      triageTicket(spaceId, row.id),
    );
    return {
      checked: results.filter((result) => result.status !== "skipped").length,
      needsYou: results.filter((result) => result.verdict === "needs_person").length,
      steered: results.filter((result) => result.steered).length,
    };
  }

  return { triageTicket, triageNeedsYou };
}

async function mapLimited<T, R>(
  items: readonly T[],
  limit: number,
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      out[index] = await run(items[index]!);
    }
  });
  await Promise.all(workers);
  return out;
}
