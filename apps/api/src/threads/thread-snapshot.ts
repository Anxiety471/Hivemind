import type { ThreadSnapshot } from "@rakazo/contracts";
import {
  ACTIVE_RUN_STATUSES,
  BACKGROUND_RUN_TRIGGERS,
  isRunWaitingOnUser,
  projectMessages,
  runFailureError,
} from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import {
  botRunStatuses,
  RUN_TURN_CHECKPOINT_KIND,
  spaceIsShared,
  startedHelpersWhere,
} from "@rakazo/db";
import { resolveComputerWork, toComputerStatus } from "../computers/computer-status.js";
import { THREAD_MESSAGE_PAGE_SIZE } from "../routes/shared.js";
import { loadMessagePage } from "./thread-message-pages.js";
import type { ThreadTarget } from "./thread-target.js";

export async function threadSnapshot(
  deps: { prisma: PrismaClient },
  target: ThreadTarget,
  viewerId?: string,
): Promise<ThreadSnapshot> {
  // Lock the thread row so the event cursor and every field a thread event can change are read
  // from one consistent commit: clients ignore events at or below the cursor, so a field read
  // before the lock could stay stale. A torn Promise.all can otherwise advance the client cursor
  // past thread.message.created while the ask message page still omits it — leaving
  // waiting_input with no AskCard.
  if (target.kind === "bot") {
    const computerId = target.bot.computer?.id;
    const core = await deps.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM threads WHERE id = ${target.threadId} FOR SHARE`;
        const [messagePage, last, candidateRuns, busyOrFailed, shared, computer, work] =
          await Promise.all([
            loadMessagePage(tx, target.threadId, undefined, THREAD_MESSAGE_PAGE_SIZE),
            tx.event.findFirst({
              where: { threadId: target.threadId },
              orderBy: { seq: "desc" },
              select: { seq: true },
            }),
            tx.run.findMany({
              where: {
                botId: target.botId,
                status: { in: [...ACTIVE_RUN_STATUSES] },
                AND: [
                  {
                    OR: [
                      { threadId: target.threadId },
                      { ...startedHelpersWhere(target.threadId), status: "waiting_input" },
                    ],
                  },
                ],
              },
              orderBy: [{ createdAt: "desc" }, { id: "desc" }],
              include: { routine: { select: { name: true } } },
            }),
            tx.run.findFirst({
              where: {
                botId: target.botId,
                threadId: target.threadId,
                // Background ticket work stays silent; waiting is handled above.
                trigger: { notIn: [...BACKGROUND_RUN_TRIGGERS] },
                status: { in: [...ACTIVE_RUN_STATUSES, "failed"] },
              },
              // The id tiebreak keeps ordering deterministic under equal
              // timestamps, matching the supersession probe below.
              orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            }),
            spaceIsShared(tx, target.bot.spaceId),
            computerId ? tx.computer.findUnique({ where: { id: computerId } }) : null,
            resolveComputerWork(tx, {
              computerId,
              botId: target.botId,
              botName: target.bot.name,
            }),
          ]);
        // Busy ticket work stays silent unless the person answered it here.
        const activeRuns = await withAnsweredQuietRuns(tx, candidateRuns, BACKGROUND_RUN_TRIGGERS);
        const run = pickPrimaryPrivateActiveRun(activeRuns) ?? busyOrFailed;
        // A failure only surfaces while it is still the newest terminal run, or a stale
        // failure would reappear on every load. Compare by ordering, not timestamps:
        // equal createdAt values reverse under gt/gte.
        const newestTerminal =
          run?.status === "failed"
            ? await tx.run.findFirst({
                where: {
                  botId: target.botId,
                  threadId: target.threadId,
                  // Background failures must not bury a user-visible failure.
                  trigger: { notIn: [...BACKGROUND_RUN_TRIGGERS] },
                  status: { in: ["failed", "completed", "cancelled"] },
                },
                orderBy: [{ createdAt: "desc" }, { id: "desc" }],
                select: { id: true },
              })
            : null;
        const currentRun = run?.status === "failed" && newestTerminal?.id !== run.id ? null : run;
        const liveRuns = activeRuns.filter(
          (run) => run.trigger !== "bot_message" && !quietWhileWorking(run),
        );
        const liveEvents =
          liveRuns.length > 0
            ? await tx.event.findMany({
                where: {
                  threadId: target.threadId,
                  runId: { in: liveRuns.map((run) => run.id) },
                  type: {
                    in: [
                      "thread.progress",
                      "thread.thinking",
                      "thread.subagent",
                      "run.waiting_input",
                      "run.checkpointed",
                      "computer.takeover.requested",
                      "agent.tool.called",
                      "agent.tool.completed",
                      "usage.recorded",
                    ],
                  },
                },
                orderBy: { seq: "asc" },
              })
            : [];
        const [costByRunId, resumableFailed] = await Promise.all([
          loadRunCostMap(
            tx,
            [...activeRuns, ...(currentRun ? [currentRun] : [])].map((item) => item.id),
          ),
          currentRun?.status === "failed"
            ? hasRunTurnCheckpoint(tx, currentRun.id)
            : Promise.resolve(false),
        ]);
        return {
          messagePage,
          last,
          run: currentRun,
          resumableFailed,
          activeRuns,
          liveEvents,
          costByRunId,
          shared,
          computer,
          work,
        };
      },
      { timeout: 15_000, maxWait: 5_000 },
    );
    return {
      botId: target.botId,
      threadId: target.threadId,
      cursor: core.last?.seq ?? -1,
      messages: messagesWithLiveEvents(core.messagePage.messages, core.liveEvents, core.activeRuns),
      olderCursor: core.messagePage.olderCursor,
      run: core.run ? mapRun(core.run, core.costByRunId, core.resumableFailed) : null,
      activeRuns: core.activeRuns.map((item) => mapRun(item, core.costByRunId)),
      computer: toComputerStatus(target.botId, core.computer, core.work, core.shared, viewerId),
    };
  }

  const core = await deps.prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM threads WHERE id = ${target.threadId} FOR SHARE`;
      const [messagePage, last, candidateRuns, recentTerminals, memberStatuses] = await Promise.all(
        [
          loadMessagePage(tx, target.threadId, undefined, THREAD_MESSAGE_PAGE_SIZE),
          tx.event.findFirst({
            where: { threadId: target.threadId },
            orderBy: { seq: "desc" },
            select: { seq: true },
          }),
          tx.run.findMany({
            where: {
              AND: [
                {
                  OR: [
                    { threadId: target.threadId },
                    { ...startedHelpersWhere(target.threadId), status: "waiting_input" },
                  ],
                },
              ],
              status: { in: [...ACTIVE_RUN_STATUSES] },
            },
            orderBy: { createdAt: "desc" },
            include: { routine: { select: { name: true } } },
          }),
          // Recently updated terminals (completion bumps updatedAt). pickLatestTerminalRun then
          // ranks by completedAt ?? createdAt so null timestamps cannot revive a stale failure.
          tx.run.findMany({
            where: {
              threadId: target.threadId,
              trigger: { notIn: ["bot_message", ...BACKGROUND_RUN_TRIGGERS] },
              status: { in: ["failed", "completed", "cancelled"] },
            },
            orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
            take: 50,
          }),
          botRunStatuses(tx, target.memberBotIds),
        ],
      );
      // Waiting peer and ticket asks stay answerable. Busy ones stay off the transcript unless
      // the person answered them here.
      const activeRuns = await withAnsweredQuietRuns(tx, candidateRuns, QUIET_RUN_TRIGGERS);
      const liveRuns = activeRuns.filter((run) => !quietWhileWorking(run));
      const liveEvents =
        liveRuns.length > 0
          ? await tx.event.findMany({
              where: {
                threadId: target.threadId,
                runId: { in: liveRuns.map((run) => run.id) },
                type: {
                  in: [
                    "thread.progress",
                    "thread.thinking",
                    "thread.subagent",
                    "run.waiting_input",
                    "run.checkpointed",
                    "computer.takeover.requested",
                    "agent.tool.called",
                    "agent.tool.completed",
                    "usage.recorded",
                  ],
                },
              },
              orderBy: { seq: "asc" },
            })
          : [];
      const terminalRun = pickLatestTerminalRun(recentTerminals);
      const [costByRunId, resumableFailed] = await Promise.all([
        loadRunCostMap(
          tx,
          [...activeRuns, ...(terminalRun ? [terminalRun] : [])].map((item) => item.id),
        ),
        terminalRun?.status === "failed"
          ? hasRunTurnCheckpoint(tx, terminalRun.id)
          : Promise.resolve(false),
      ]);
      return {
        messagePage,
        last,
        activeRuns,
        terminalRun,
        resumableFailed,
        liveEvents,
        costByRunId,
        memberStatuses,
      };
    },
    { timeout: 15_000, maxWait: 5_000 },
  );
  const primaryActiveRun = pickPrimaryActiveRun(core.activeRuns);
  return {
    groupId: target.groupId,
    groupName: target.groupName,
    members: target.members.map((member) => ({
      ...member,
      status: core.memberStatuses.get(member.botId) ?? "idle",
    })),
    threadId: target.threadId,
    cursor: core.last?.seq ?? -1,
    messages: messagesWithLiveEvents(core.messagePage.messages, core.liveEvents, core.activeRuns),
    olderCursor: core.messagePage.olderCursor,
    // Match the live reducer: a failed latest terminal stays in run even while siblings are
    // still active or start late. A newer completed/cancelled terminal clears it.
    run:
      core.terminalRun?.status === "failed"
        ? mapRun(core.terminalRun, core.costByRunId, core.resumableFailed)
        : primaryActiveRun
          ? mapRun(primaryActiveRun, core.costByRunId)
          : null,
    activeRuns: core.activeRuns.map((item) => mapRun(item, core.costByRunId)),
  };
}

/** Peer and background runs: off the transcript except while the chat shows them. */
const QUIET_RUN_TRIGGERS = ["bot_message", ...BACKGROUND_RUN_TRIGGERS] as const;

/** A peer or background run at work: the chat shows it working, never its steps. */
function quietWhileWorking(run: { trigger: string; status: string }): boolean {
  return (
    (QUIET_RUN_TRIGGERS as readonly string[]).includes(run.trigger) &&
    !isRunWaitingOnUser(run.status)
  );
}

/**
 * Drops busy runs of the quiet triggers unless a person answered them in chat: once answered, the
 * chat shows them working until they end. Waiting runs stay so their cards remain answerable.
 */
async function withAnsweredQuietRuns<T extends { id: string; trigger: string; status: string }>(
  tx: Pick<PrismaClient, "message">,
  runs: T[],
  quietTriggers: readonly string[],
): Promise<T[]> {
  const busy = runs.filter(
    (run) => quietTriggers.includes(run.trigger) && !isRunWaitingOnUser(run.status),
  );
  if (busy.length === 0) return runs;
  const answered = await tx.message.findMany({
    where: {
      runId: { in: busy.map((run) => run.id) },
      role: "user",
      authorUserId: { not: null },
    },
    select: { runId: true },
    distinct: ["runId"],
  });
  const kept = new Set(answered.map((message) => message.runId));
  return runs.filter((run) => !busy.includes(run) || kept.has(run.id));
}

/** Keep waiting asks and takeovers in the group headline ahead of newer busy runs. */
function pickPrimaryActiveRun<T extends { status: string }>(runs: readonly T[]): T | undefined {
  return (
    runs.find((run) => run.status === "waiting_input" || run.status === "waiting_takeover") ??
    runs[0]
  );
}

/** Private threads prioritize takeover, then live work, while pending cards stay active. */
function pickPrimaryPrivateActiveRun<T extends { status: string }>(
  runs: readonly T[],
): T | undefined {
  return (
    runs.find((run) => run.status === "waiting_takeover") ??
    runs.find((run) => run.status === "running") ??
    runs.find((run) => run.status === "leased") ??
    runs[0]
  );
}

function pickLatestTerminalRun<T extends { id: string; createdAt: Date; completedAt: Date | null }>(
  runs: T[],
): T | null {
  if (runs.length === 0) return null;
  return runs.reduce((best, run) => {
    const bestEnd = (best.completedAt ?? best.createdAt).getTime();
    const runEnd = (run.completedAt ?? run.createdAt).getTime();
    if (runEnd !== bestEnd) return runEnd > bestEnd ? run : best;
    if (run.createdAt.getTime() !== best.createdAt.getTime()) {
      return run.createdAt > best.createdAt ? run : best;
    }
    return run.id > best.id ? run : best;
  });
}

function messagesWithLiveEvents(
  persisted: ThreadSnapshot["messages"],
  liveEvents: Parameters<typeof projectMessages>[0],
  runs: NonNullable<Parameters<typeof projectMessages>[1]>,
) {
  const live = projectMessages(liveEvents, runs).filter((message) => {
    if (
      message.blocks.some(
        (block) => block.kind === "progress" || block.kind === "thinking" || block.kind === "steps",
      )
    ) {
      return true;
    }
    if (!message.id.startsWith("subagent:")) return false;
    return !persisted.some((row) =>
      row.blocks.some(
        (block) => block.kind === "subagent" && message.id === `subagent:${block.agentId}`,
      ),
    );
  });
  return [...persisted, ...live];
}

export async function loadRunCostMap(
  tx: { usageRecord?: PrismaClient["usageRecord"] },
  runIds: string[],
): Promise<Map<string, number>> {
  const uniqueIds = [...new Set(runIds)];
  const costs = new Map<string, number>();
  if (uniqueIds.length === 0 || typeof tx.usageRecord?.groupBy !== "function") return costs;
  const rows = await tx.usageRecord.groupBy({
    by: ["runId"],
    where: { runId: { in: uniqueIds } },
    _sum: { modelCostUsd: true },
  });
  for (const row of rows) {
    const cost = row._sum.modelCostUsd;
    if (row.runId && typeof cost === "number" && Number.isFinite(cost) && cost >= 0) {
      costs.set(row.runId, cost);
    }
  }
  return costs;
}

async function hasRunTurnCheckpoint(
  tx: { externalEffect?: PrismaClient["externalEffect"] },
  runId: string,
): Promise<boolean> {
  if (typeof tx.externalEffect?.findFirst !== "function") return false;
  const row = await tx.externalEffect.findFirst({
    where: {
      runId,
      kind: RUN_TURN_CHECKPOINT_KIND,
      status: RUN_TURN_CHECKPOINT_KIND,
    },
    select: { id: true },
  });
  return Boolean(row);
}

function mapRun(
  run: {
    id: string;
    userId: string;
    botId: string;
    threadId: string;
    taskId: string;
    status: string;
    trigger: string;
    routineId: string | null;
    routine?: { name: string } | null;
    modelProvider: string | null;
    modelId: string | null;
    error: string | null;
    startedAt: Date | null;
    completedAt: Date | null;
    createdAt: Date;
  },
  costByRunId?: Map<string, number>,
  resumableFailed = false,
) {
  const costUsd = costByRunId?.get(run.id);
  return {
    id: run.id,
    userId: run.userId,
    botId: run.botId,
    threadId: run.threadId,
    taskId: run.taskId,
    status: run.status as never,
    trigger: run.trigger as never,
    routineId: run.routineId ?? null,
    ...(run.routine ? { routineName: run.routine.name } : {}),
    modelProvider: run.modelProvider,
    modelId: run.modelId,
    ...(costUsd !== undefined ? { costUsd } : {}),
    // Same display clamp as live run.failed events so a huge stored error cannot bypass it.
    error:
      run.status === "failed"
        ? runFailureError({ type: "run.failed", payload: { error: run.error } })
        : run.error,
    ...(run.status === "failed" && resumableFailed ? { resumable: true } : {}),
    startedAt: run.startedAt?.toISOString() ?? null,
    completedAt: run.completedAt?.toISOString() ?? null,
    createdAt: run.createdAt.toISOString(),
  };
}
