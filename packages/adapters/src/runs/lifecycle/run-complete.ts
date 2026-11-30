import {
  DEFAULT_CONTEXT_STRATEGY,
  historyCompactJob,
  memoryRetainTurnJob,
  taskDetectJob,
} from "@rakazo/adapter-kit";
import type { MessageBlock } from "@rakazo/contracts";
import {
  BACKGROUND_HELPER_TRIGGER,
  containsSecret,
  displayName,
  isBackgroundRunTrigger,
  redactSecrets,
  withoutLastToolStepNotes,
} from "@rakazo/core";
import { getLogger } from "@rakazo/logging";
import { resolveBotWorkspacePath } from "../../computers/screens/computer-support.js";
import {
  answeredSteeringMessageIds,
  retainsConversationTurn,
} from "../../memory/conversation-memory.js";
import { reportBotMessageWait, returnBotMessageOutcome } from "../../messaging/bot-messages.js";
import { clearRoutineBackoff } from "../../routines/routine-backoff.js";
import { isStrategicInitiativeRun } from "../../routines/strategic-initiative.js";
import {
  COMPACTION_BATCH_SIZE,
  HISTORY_WINDOW_SIZE,
  shouldEnqueueCompaction,
} from "../../runtime/context/history-compaction.js";
import { scheduleRunSecretsExpiry } from "../../secrets/run-secrets-expiry.js";
import { returnHelperOutcome } from "../../tasks/background-helpers.js";
import { shouldEnqueueTaskDetect } from "../../tasks/task-detect.js";
import { detectEmptyResponse } from "../assembly/empty-response.js";
import { extractProseChoiceQuestion } from "../assembly/prose-choice-question.js";
import type { RunContext } from "../assembly/run-context.js";
import { persistTurnCheckpoint } from "../assembly/run-context.js";
import { redactBlocks } from "../assembly/run-messages.js";
import {
  completionMessageSegments,
  emptyDelegatedToolTurnShouldFail,
  runAllowsSilentEmpty,
  TOOL_STEPS_WITHOUT_RESPONSE,
} from "../assembly/run-replies.prompt.js";
import { deleteSpentOneShotRoutine } from "../assembly/run-routines.js";
import {
  isNoResponseReply,
  isPlaceholderReply,
  peerReplyWithoutSentinel,
  stripNoResponseReply,
  stripStrayNoResponse,
} from "../assembly/silent-reply.js";
import { appendTicketFactCheckIfNeeded } from "../assembly/ticket-fact-check.js";
import { saveLatestStepScreenshot } from "../turn/tool-step-calls.js";
import { buildModeTurnEndBlocks } from "./mode-turn-end.js";
import { enqueueSteeringContinuation, renewRunLease } from "./run-lifecycle.js";
import {
  completionMarksUnread,
  completionNotificationBody,
  completionNotificationPreview,
  notifyRun,
  runSendsFinishNotification,
} from "./run-notifications.js";
import {
  closeThinkingSegment,
  flushPendingTools,
  flushProgress,
  recordExplicitNoResponse,
  withReplyToolOutcomes,
} from "./run-progress.js";
import {
  assistantTurnSeparator,
  botMessageOutcomeFromMidTurn,
  finalBlocksAfterMidTurnProgress,
} from "./user-progress.js";

/**
 * Silence needs the send to still call the reply optional (a person who names the member while
 * it works makes it required) and nothing of this run already in the chat, such as an ask card.
 */
export async function groupSilenceStillAllowed(ctx: RunContext) {
  const { prisma } = ctx.deps;
  const current = await prisma.run.findUnique({
    where: { id: ctx.runId },
    select: { groupReplyOptional: true },
  });
  if (current?.groupReplyOptional !== true) return false;
  const earlier = await prisma.message.findFirst({
    where: { runId: ctx.runId, role: "bot" },
    select: { id: true },
  });
  return !earlier;
}

/** Finalization deletes steering claims, so collect them before either completion path. */
export async function conversationRetentionMessages(
  ctx: RunContext,
): Promise<string[] | undefined> {
  const { run, thread } = ctx;
  if (
    !retainsConversationTurn({
      trigger: run.trigger,
      sourceMessageId: run.sourceMessageId,
      runBotId: run.botId,
      threadBotId: thread.botId,
      threadGroupId: thread.groupId,
      nonOwnerChatRun: ctx.source.messagingChannelRun,
      provider: ctx.memory.semantic,
    })
  )
    return undefined;
  return answeredSteeringMessageIds(ctx.deps, ctx.runId);
}

export async function enqueueConversationRetention(
  ctx: RunContext,
  messageIds: string[] | undefined,
) {
  if (!messageIds) return;
  await ctx.deps.jobs
    .enqueue(memoryRetainTurnJob(ctx.runId, messageIds))
    .catch((error) => getLogger().error("memory.retain-turn enqueue failed", error));
}

async function taskDetectMessages(ctx: RunContext): Promise<string[] | undefined> {
  const { run, thread } = ctx;
  if (
    !shouldEnqueueTaskDetect({
      ticketBoardEnabled: Boolean(ctx.source.ticketBoardEnabled),
      trigger: run.trigger,
      sourceMessageId: run.sourceMessageId,
      runBotId: run.botId,
      threadBotId: thread.botId,
      threadGroupId: thread.groupId,
      nonOwnerChatRun: ctx.source.messagingChannelRun,
    })
  )
    return undefined;
  return answeredSteeringMessageIds(ctx.deps, ctx.runId);
}

async function enqueueTaskDetection(ctx: RunContext, messageIds: string[] | undefined) {
  if (!messageIds) return;
  await ctx.deps.jobs
    .enqueue(taskDetectJob(ctx.runId, messageIds))
    .catch((error) => getLogger().error("task.detect enqueue failed", error));
}

/** The turn ended: apply a scripted runtime's files and memory, then finalize the reply. */
export async function completeRun(ctx: RunContext) {
  const { deps, run, runId, bot, thread } = ctx;
  const { reply } = ctx.state;
  recordExplicitNoResponse(reply, reply.assistantTurnText);
  ctx.computer.lazy.throwIfFailed();
  if (ctx.state.approval.pausePending || !ctx.state.lease.valid) return;
  ctx.tools.approvedReplays.assertDrained();
  reply.pendingProgress += reply.redactor.finish();
  await flushProgress(ctx);

  await applyScriptedTurns(ctx);

  await ctx.computer.checkpoint.flush();
  ctx.state.terminalCheckpointComplete = true;

  // A provider that ended while still reasoning keeps what it thought before the reply.
  await closeThinkingSegment(ctx);
  const { blocks, text, groupSilentEnd, emptyResponse } = await finalReply(ctx);
  if (!(await renewRunLease(deps, runId, ctx.workerId, ctx.fence))) return;
  // The board note is appended as its own block, so a prose choice can place it before its ask card.
  const boardCheck =
    !groupSilentEnd &&
    !emptyResponse &&
    !isBackgroundRunTrigger(run.trigger) &&
    run.trigger !== BACKGROUND_HELPER_TRIGGER &&
    !ctx.state.handedOff &&
    !ctx.source.peerMessage
      ? await appendTicketFactCheckIfNeeded(deps, run.spaceId, blocks)
      : { blocks, mismatches: [] };
  if (boardCheck.mismatches.length > 0) {
    getLogger().warn("agent.ticket_fact_mismatch", {
      "run.id": runId,
      count: boardCheck.mismatches.length,
      refs: boardCheck.mismatches.map((mismatch) => mismatch.ref),
    });
  }
  const boardNote = boardCheck.blocks.slice(blocks.length);
  let finalBlocks = boardCheck.blocks;
  const botMessageOutcome =
    run.trigger === "bot_message"
      ? botMessageOutcomeFromMidTurn(text, reply.midTurnUserTexts)
      : null;
  const marksUnread = emptyResponse
    ? false
    : completionMarksUnread(run.trigger, text, ctx.source.peerMessage?.repliesToRequest === true);
  await ctx.settleRunningHelpers();
  const [answeredMessageIds, taskDetectMessageIds] = await Promise.all([
    conversationRetentionMessages(ctx),
    taskDetectMessages(ctx),
  ]);
  if (!emptyResponse && (await pauseForProseChoice(ctx, blocks, groupSilentEnd, boardNote))) return;
  // What the turn's code, document and data mode calls produced closes the reply: one receipt per
  // mode, plus a card for every file the reply does not already show.
  if (ctx.state.modeTurns && !isBackgroundRunTrigger(run.trigger) && !groupSilentEnd) {
    const modeBlocks = buildModeTurnEndBlocks(ctx.state.modeTurns, finalBlocks);
    if (modeBlocks.length > 0) {
      finalBlocks = [...finalBlocks, ...redactBlocks(modeBlocks, ctx.secrets)];
    }
  }
  const completed = await deps.events.finalizeRun({
    spaceId: run.spaceId,
    threadId: thread.id,
    botId: bot.id,
    runId,
    taskId: run.taskId,
    attemptId: ctx.attempt.id,
    leaseOwner: ctx.workerId,
    leaseFence: ctx.fence,
    outcome: "completed",
    blocks: finalBlocks,
    markUnread: !groupSilentEnd && !emptyResponse && marksUnread,
    ...(emptyResponse ? { emptyResponse } : {}),
  });
  if (!completed) return;
  ctx.stopHeartbeatAfterCompletion();
  if (run.trigger === "routine" && run.routineId) {
    await clearRoutineBackoff(deps, { routineId: run.routineId, userId: run.userId });
    await deleteSpentOneShotRoutine(deps, {
      spaceId: run.spaceId,
      routineId: run.routineId,
      userId: run.userId,
    });
  }
  const { screenRelease } = ctx.state.computerUse;
  if (screenRelease) screenRelease.keepWarm = true;
  await enqueueSteeringContinuation(deps, completed.continuationRunId);
  if (botMessageOutcome) {
    // Prefer the final reply. If the turn only posted mid-turn progress, return that
    // text explicitly as status. Delivery uses a stable auto-outcome key; mark
    // botOutcomeReturnedAt only after a successful (or intentionally skipped) return
    // so a crash or failed delivery stays visible to the reconciler.
    await returnBotMessageOutcome(
      deps,
      { ...run, sourceMessageId: run.sourceMessageId },
      { id: bot.id, name: bot.name },
      botMessageOutcome.text,
      botMessageOutcome.intent,
    ).catch((error) => getLogger().error("bot message result return", error));
  }
  if (run.trigger === BACKGROUND_HELPER_TRIGGER) {
    await returnHelperOutcome(deps, run, { status: "completed", text }).catch((error) =>
      getLogger().error("background helper result return", error),
    );
  }
  const notifyBody = completionNotificationPreview(text);
  // Agent-to-agent work the chat stays read for is not news to the user either.
  if (
    runSendsFinishNotification(run.trigger) &&
    marksUnread &&
    notifyBody &&
    !completed.continuationRunId
  ) {
    await notifyRun(deps, run, {
      kind: "completion",
      title: `${displayName(bot.name, "Bot")} finished`,
      body: notifyBody,
      botId: bot.id,
      threadId: thread.id,
      runId: run.id,
    });
  }
  await enqueueConversationRetention(ctx, answeredMessageIds);
  await enqueueTaskDetection(ctx, taskDetectMessageIds);
  await enqueueHistoryCompaction(ctx);
}

/**
 * A reply that ends in a short option list the bot wrote out as prose becomes an ask card, so the
 * user answers with a tap. Returns true when the run paused or lost its lease, so completion stops.
 */
async function pauseForProseChoice(
  ctx: RunContext,
  blocks: MessageBlock[],
  groupSilentEnd: boolean,
  boardNote: MessageBlock[],
): Promise<boolean> {
  const { deps, run, runId, bot, thread, workerId, fence } = ctx;
  const last = blocks.at(-1);
  if (
    groupSilentEnd ||
    isBackgroundRunTrigger(run.trigger) ||
    run.trigger === BACKGROUND_HELPER_TRIGGER ||
    run.trigger === "routine" ||
    run.trigger === "bot_message" ||
    ctx.state.handedOff ||
    ctx.source.peerMessage ||
    blocks.some((block) => block.kind === "ask") ||
    last?.kind !== "text"
  ) {
    return false;
  }
  const choice = extractProseChoiceQuestion(last.text);
  if (!choice) return false;
  const safeQuestion = redactSecrets(choice.question, ctx.secrets);
  const askBlock: MessageBlock = {
    kind: "ask",
    text: safeQuestion,
    status: "pending",
    actions: choice.actions,
  };
  // The bot's words before the question stay a text block, so markdown and links render as written.
  const preamble = choice.preamble
    ? [{ kind: "text" as const, text: redactSecrets(choice.preamble, ctx.secrets) }]
    : [];
  const hasRecommended = choice.actions.some((action) => action.recommended === true);
  getLogger().info("agent.prose_choice_promoted", {
    runId,
    optionCount: choice.actions.length,
    hasRecommended,
  });
  await persistTurnCheckpoint(ctx, undefined);
  const paused = await deps.events.pauseRunForInput({
    spaceId: run.spaceId,
    threadId: run.threadId,
    botId: run.botId,
    runId,
    attemptId: ctx.attempt.id,
    leaseOwner: workerId,
    leaseFence: fence,
    onPaused: scheduleRunSecretsExpiry(deps.jobs, runId),
    blocks: [...blocks.slice(0, -1), ...preamble, ...boardNote, askBlock],
    offeredActions: choice.actions,
  });
  if (!paused) return true;
  await enqueueSteeringContinuation(deps, paused.continuationRunId);
  await reportBotMessageWait(deps, run, bot, safeQuestion, ctx.attempt.id);
  await notifyRun(deps, run, {
    kind: "help",
    title: `${displayName(bot.name, "Bot")} needs an answer`,
    body: safeQuestion,
    botId: bot.id,
    threadId: thread.id,
  });
  ctx.stopHeartbeatAfterCompletion();
  return true;
}

/** A scripted runtime's turns carry the files and memory it writes. */
async function applyScriptedTurns(ctx: RunContext) {
  const { deps, run, runId, bot, thread, context } = ctx;
  for (const turn of isStrategicInitiativeRun(run) ? [] : (ctx.script ?? [])) {
    for (const file of turn.files ?? []) {
      ctx.computer.checkpoint.markDirty();
      await deps.sandbox.writeFile(
        await ctx.computer.get("script"),
        {
          path: resolveBotWorkspacePath(ctx.computer.mode, bot.id, file.path),
          content: new TextEncoder().encode(file.content),
        },
        context,
      );
    }
    for (const mem of turn.memory ?? []) {
      await deps.memory.commit(
        {
          scope: mem.scope,
          botId: mem.scope === "bot" ? bot.id : undefined,
          path: mem.path,
          content: mem.content,
          sourceRunId: runId,
          sourceThreadId: thread.id,
        },
        context,
      );
      await deps.events.append({
        spaceId: run.spaceId,
        threadId: thread.id,
        botId: bot.id,
        type: "memory.revised",
        runId,
        payload: { path: mem.path, scope: mem.scope },
      });
    }
  }
}

/** The reply the run finalizes with, after silence, fallbacks and redaction. */
async function finalReply(ctx: RunContext) {
  const { run } = ctx;
  const { reply } = ctx.state;
  // Preserve the last held-back preview as a normal final reply when the
  // model supplies none, unless it chose silence or already delivered that text.
  // Persisting peer results here also lets outcome delivery retry after completion.
  recordExplicitNoResponse(reply, reply.lastDiscardedMidTurnNarration);
  // When nothing follows the last step, the notes since the last interim message are the reply.
  // Messages mode keeps only the latest one; the earlier ones were private working.
  const fallbackNotes =
    ctx.replyMode === "messages" ? reply.workingNotes.slice(-1) : reply.workingNotes;
  if (
    !isBackgroundRunTrigger(run.trigger) &&
    !ctx.state.handedOff &&
    !reply.explicitNoResponse &&
    reply.workingNotes.length > 0 &&
    !reply.textSinceLastStep.trim()
  ) {
    flushPendingTools(reply);
    reply.messageSegments = withoutLastToolStepNotes(reply.messageSegments, fallbackNotes.length);
    const notes = fallbackNotes.join("\n\n");
    const separator = assistantTurnSeparator(reply.assembled, notes);
    reply.assembled += separator + notes;
    reply.currentTextSegment += separator + notes;
  }
  // Runs that hold their narration back keep only the last held-back preview.
  if (
    !isBackgroundRunTrigger(run.trigger) &&
    !ctx.state.handedOff &&
    !reply.explicitNoResponse &&
    !reply.assembled.trim() &&
    reply.lastDiscardedMidTurnNarration &&
    !reply.midTurnUserTexts.includes(reply.lastDiscardedMidTurnNarration)
  ) {
    reply.assembled = reply.lastDiscardedMidTurnNarration;
    reply.currentTextSegment = reply.assembled;
  }
  flushPendingTools(reply);
  await saveLatestStepScreenshot(ctx);
  reply.messageSegments = withReplyToolOutcomes(reply);
  // Silent-allowed runs can choose an explicit NO_RESPONSE or finish empty.
  // Other runs still drop a stray sentinel at the edges of a real reply.
  // A member a group message named nobody for may end silently with the sentinel, a placeholder
  // such as a lone dot, or nothing at all, as long as it did no work: tool steps or a posted
  // message are still shown. Reasoning is not an answer either, so it never makes the empty
  // answer below look like one.
  const groupSilentEnd =
    ctx.groupReplyOptional &&
    !ctx.allowSilentEmptyRun &&
    (isNoResponseReply(reply.assembled, reply.messageSegments) ||
      isPlaceholderReply(reply.assembled, reply.messageSegments) ||
      !(
        reply.assembled.trim() || reply.messageSegments.some((block) => block.kind !== "thinking")
      )) &&
    !reply.publishedMidTurnUserMessage &&
    !reply.publishedTerminalSubagent &&
    // Reasoning is something a person watched the bot do, not a reply: like text, it never
    // turns a silent member's empty answer into an activity bubble.
    reply.messageSegments.every((block) => block.kind === "text" || block.kind === "thinking") &&
    (await groupSilenceStillAllowed(ctx));
  const silentReply = groupSilentEnd
    ? { assembled: "", blocks: [] }
    : ctx.allowSilentEmptyRun || ctx.groupReplyOptional
      ? stripNoResponseReply(reply.assembled, reply.messageSegments)
      : (ctx.source.peerMessage?.intent === "request" ||
            ctx.source.peerMessage?.intent === "question") &&
          !reply.publishedMidTurnUserMessage
        ? peerReplyWithoutSentinel(reply.assembled, reply.messageSegments)
        : stripStrayNoResponse(reply.assembled, reply.messageSegments);
  const emptyResponse = detectEmptyResponse({
    assembled: silentReply.assembled,
    blocks: silentReply.blocks,
    sourceBlocks: reply.messageSegments,
    runtimeEmptyResponse: Boolean(reply.emptyResponse),
    emptyResponseReminders: reply.emptyResponseReminders,
    emptyResponseText: ctx.emptyResponseText,
    allowSilentEmpty: ctx.allowSilentEmptyRun,
    groupSilentEnd,
    handedOff: ctx.state.handedOff,
    backgroundRun: isBackgroundRunTrigger(run.trigger),
    publishedMidTurnUserMessage: reply.publishedMidTurnUserMessage,
    publishedTerminalSubagent: reply.publishedTerminalSubagent,
    explicitNoResponse: reply.explicitNoResponse,
  });
  if (emptyResponse) {
    // Metadata only: never the user's or the model's prose, nor its reasoning.
    getLogger().warn("run.empty_response", {
      "run.id": ctx.runId,
      "space.id": run.spaceId,
      "thread.id": ctx.thread.id,
      "bot.id": ctx.bot.id,
      "run.trigger": run.trigger,
      ...(run.modelProvider ? { "model.provider": run.modelProvider } : {}),
      ...(run.modelId ? { "model.id": run.modelId } : {}),
      reason: emptyResponse.reason,
      hadThinking: emptyResponse.hadThinking,
      thinkingChars: emptyResponse.thinkingChars,
      reminders: emptyResponse.reminders,
    });
    return { blocks: [], text: "", groupSilentEnd, emptyResponse };
  }
  let completionBlocks = silentReply.blocks;
  if (!silentReply.assembled || isBackgroundRunTrigger(run.trigger)) {
    // Mid-turn progress already posted durable chat messages; skip the empty
    // "…" fallback so we do not add a junk final bubble.
    completionBlocks = completionMessageSegments(completionBlocks, {
      allowSilentEmpty:
        ctx.allowSilentEmptyRun || reply.publishedMidTurnUserMessage || groupSilentEnd,
      emptyResponseText: ctx.emptyResponseText,
      suppressOutput: ctx.state.handedOff || isBackgroundRunTrigger(run.trigger),
      skipEmptyFallback: reply.publishedTerminalSubagent || reply.publishedMidTurnUserMessage,
    });
  }
  const blocks = ctx.state.handedOff
    ? []
    : finalBlocksAfterMidTurnProgress(
        redactBlocks(completionBlocks, ctx.secrets),
        reply.publishedMidTurnUserMessage || runAllowsSilentEmpty(run.trigger),
      );
  const text = ctx.state.handedOff
    ? ""
    : redactSecrets(completionNotificationBody(silentReply.assembled, blocks), ctx.secrets);
  if (containsSecret(text, ctx.secrets)) {
    throw new Error("refusing to persist a secret in the thread");
  }
  // Tool steps succeeded and the only completion text is the synthetic
  // empty notice. That is a missed final answer or a swallowed provider
  // failure, not a successful delegated summary.
  if (
    !ctx.state.handedOff &&
    !silentReply.assembled.trim() &&
    emptyDelegatedToolTurnShouldFail(completionBlocks)
  ) {
    throw new Error(TOOL_STEPS_WITHOUT_RESPONSE);
  }
  return { blocks, text, groupSilentEnd, emptyResponse: null };
}

// Last, and never fatal: the run is already finalized, so a failure here must not reach
// the failure path, where a second finalizeRun would match no rows and silently
// skip the completion notification.
async function enqueueHistoryCompaction(ctx: RunContext) {
  const { deps, run, thread } = ctx;
  try {
    const updatedThread = await deps.prisma.thread.findUniqueOrThrow({
      where: { id: thread.id },
      select: {
        nextMessageSeq: true,
        historyCompactedUpToSeq: true,
      },
    });
    if (
      (deps.contextStrategy ?? DEFAULT_CONTEXT_STRATEGY) === "current" &&
      shouldEnqueueCompaction(
        updatedThread.nextMessageSeq,
        updatedThread.historyCompactedUpToSeq,
        HISTORY_WINDOW_SIZE,
        COMPACTION_BATCH_SIZE,
      )
    ) {
      await deps.jobs.enqueue(historyCompactJob(thread.id, run.userId));
    }
  } catch (error) {
    getLogger().error("history.compact enqueue failed", error);
  }
}
