import type { AgentRunRequest } from "@rakazo/adapter-kit";
import {
  blocksToAgentHistoryText,
  expandSkillReferencesInPrompt,
  extractExpandedSkillNames,
  formatForcedSkillPrompt,
  formatRelevantSkillsHint,
  formatSkillModeCatalogInstruction,
  formatSkillRunPrompt,
  formatSkillsCatalogInstruction,
  mergeSkillNames,
  promptInvokesSkill,
  redactSecrets,
  renderBotDirectory,
} from "@rakazo/core";
import { mayBeChannelMessage } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { loadBotGroupDirectory } from "../../bots/group-handoff.js";
import { parsePlaybook } from "../../bots/teaching-session.js";
import { lateRoutineRunInstruction } from "../../routines/routine-lateness.prompt.js";
import { routineRunInstruction } from "../../routines/routine-run.prompt.js";
import { formatCompactedSummary } from "../../runtime/context/history-compaction.prompt.js";
import { inferScript } from "../../runtime/scripted-runtime.js";
import { DOCUMENTS_SKILL_NAME } from "../../tools/builtin-skills.prompt.js";
import { partitionTools } from "../../tools/builtin-tool-bridge.js";
import type { FleetRun } from "../../tools/fleet-tools.js";
import { SKILL_MODE } from "../../tools/skill-mode.tool-definition.js";
import { matchRelevantSkillsForPrompt } from "../../tools/skill-search.js";
import {
  buildSearchableSkills,
  filterRunAgentSkills,
  filterRunTaughtSkills,
} from "../../tools/skill-tools.js";
import {
  createModeTurnState,
  recordDataModeTurn,
  recordDocModeTurn,
} from "../lifecycle/mode-turn-end.js";
import type { RunExecutorServices, RunHold } from "../lifecycle/run-attempt.js";
import { buildApprovalContinuation } from "../lifecycle/run-effects.js";
import { createReplyState } from "../lifecycle/run-progress.js";
import { codeModeCallableTools } from "../tools/run-tool-selection.js";
import { registerDataModeTurnRecorder } from "../tools/run-tools-data-mode.js";
import { registerDocModeTurnRecorder } from "../tools/run-tools-doc-mode.js";
import { historyMyChatsAllowed } from "../tools/run-tools-memory.js";
import { withLatestStepScreenshot, withRecentTurnImages } from "../turn/run-turn-images.js";
import { missingTurnImagesInstruction } from "../turn/run-turn-images.prompt.js";
import { formatCurrentTimeInstruction } from "./current-time.prompt.js";
import type { JobTriageActions, JobTriagePlan } from "./job-triage.js";
import { jobTriageHintsPrompt } from "./job-triage.prompt.js";
import { operatorInstruction } from "./operator-instructions.js";
import { loadReplyContext } from "./reply-context.js";
import type {
  ComputerInstructions,
  PreparedRunComputer,
  RunCapabilities,
  SelectedRunTools,
  StartedTurnModel,
} from "./run-assembly-capabilities.js";
import type { ThreadHistory, TurnContext } from "./run-assembly-history.js";
import type { ConnectedRun, RunRecords, SavedTurn } from "./run-assembly-records.js";
import type { RunContext, RunState } from "./run-context.js";
import { restoreTurnCheckpointEffects } from "./run-context.js";
import {
  BOT_DIRECTORY_LIMIT,
  connectedPluginsInstruction,
  taughtSkillsInstruction,
  voiceCallInstruction,
} from "./run-instructions.prompt.js";
import { messageBlocksText } from "./run-replies.prompt.js";
import { loadSharedSpaceNote } from "./shared-space-note.js";

export async function createRunContext(
  services: RunExecutorServices,
  hold: RunHold,
  parts: {
    saved: SavedTurn;
    records: RunRecords;
    connected: ConnectedRun;
    turnContext: TurnContext;
    model: StartedTurnModel;
    computer: PreparedRunComputer;
    capabilities: RunCapabilities;
    tools: SelectedRunTools;
    computerInstructions: ComputerInstructions;
  },
) {
  const { web, mediaGeneration, paidServices, browser } = services;
  const {
    deps,
    run,
    runId,
    workerId,
    fence,
    attempt,
    lease,
    computerUse,
    runningHelpers,
    settleHelpers,
    stopHeartbeatAfterCompletion,
    secrets: runSecrets,
  } = hold;
  const { heldForTakeover, takeoverResume } = hold.takeover;
  const { storedTurnCheckpoint } = parts.saved;
  const {
    bot,
    channelId,
    historySearchBeforeSeq,
    nonOwnerChatRun,
    peerMessage,
    task,
    thread,
    conversationThread,
    conversationRun,
    origin,
    ticketBoardEnabled,
    helperDepth,
  } = parts.records;
  const { connectedPlugins, context, memoryScope, runAbortController, semanticMemory } =
    parts.connected;
  const { allowSilentEmptyRun, emptyResponseText, groupReplyOptional } = parts.turnContext;
  const { scripted } = parts.model;
  const {
    computerKind,
    computerMode,
    earlierFiles,
    getRunComputer,
    graphical,
    runComputer,
    storedComputer,
    workspaceCheckpoint,
  } = parts.computer;
  const {
    acceptsImages,
    callClientNonceForRun,
    callEndRun,
    cloudAgent,
    disabledBuiltinTools,
    graphicalToolsAllowed,
    ownerStartedRun,
    pageBrowserAllowed,
    replyMode,
    sourceMessage,
    userComputerOwnerId,
    voiceCall,
  } = parts.capabilities;
  const {
    approvedEffectReplays,
    connectorTools,
    initiallyTainted,
    searchResultUrls,
    strategicBuiltins,
    tools,
    listedTools,
    trustLoaders,
  } = parts.tools;
  const { hostEnvironment } = parts.computerInstructions;
  const reply = await createReplyState(deps, run, runSecrets, sourceMessage);
  const script = scripted ? inferScript(task.prompt, takeoverResume?.checkpoint) : undefined;
  const state: RunState = {
    lease,
    computerUse,
    runningHelpers,
    reply,
    approval: { pausePending: false, request: undefined },
    effects: {
      counts: new Map(),
      occurrences: [],
      restoredPending: undefined,
      consumedIds: new Set(),
      pendingTurnCheckpoints: new Map(),
      storedTurnCheckpoint,
    },
    screen: {
      lastFrameId: undefined,
      unchangedVisualStreak: { count: 0 },
      turn: { controlFence: undefined, mustLook: false },
    },
    toolCallStreak: { key: undefined, count: 0 },
    modeTurns: createModeTurnState(),
    overLimitActionCalls: 0,
    toolResults: new Map(),
    tainted: initiallyTainted,
    ownerSettingsRefused: false,
    // A resumed turn replaces this with the baseline its saved prompt was built from.
    ownInstructionsBaseline: bot.instructions ?? "",
    earlierAttempt: undefined,
    walletHosts: new Set(),
    vaultUses: new Set(),
    handedOff: false,
    terminalCheckpointComplete: false,
    failureCheckpoint: undefined,
  };
  /** Fleet tools take every scope from the run, never from arguments. */
  const fleetRun: FleetRun = {
    spaceId: run.spaceId,
    userId: run.userId,
    botId: bot.id,
    groupId: conversationThread.groupId ?? null,
    threadId: conversationThread.id,
    runId,
  };

  const ctx: RunContext = {
    deps,
    providers: { web, mediaGeneration, paidServices, browser, cloudAgent },
    run,
    runId,
    workerId,
    fence,
    attempt,
    bot,
    thread,
    task,
    context,
    abortController: runAbortController,
    runtimeAbortController: new AbortController(),
    fleetRun,
    secrets: runSecrets,
    source: {
      ownerStartedRun,
      messagingChannelRun: nonOwnerChatRun,
      channelId,
      historySearchBeforeSeq,
      conversationThreadId: conversationThread.id,
      myChatsAllowed: historyMyChatsAllowed(
        conversationRun,
        origin?.sourceMessage ?? sourceMessage,
        nonOwnerChatRun ||
          Boolean(
            channelId ||
              conversationThread.externalConversationId ||
              (sourceMessage && mayBeChannelMessage(sourceMessage)),
          ),
      ),
      voiceCall,
      callEndRun,
      callClientNonce: callClientNonceForRun,
      peerMessage,
      userComputerOwner: userComputerOwnerId,
      ticketBoardEnabled,
      helperDepth,
    },
    computer: {
      stored: storedComputer,
      kind: computerKind,
      mode: computerMode,
      get lease() {
        return hold.computerLease;
      },
      lazy: runComputer,
      get: getRunComputer,
      copyEarlierFiles: earlierFiles.add,
      checkpoint: workspaceCheckpoint,
      hostEnvironment,
      graphical,
      graphicalToolsAllowed,
      pageBrowserAllowed,
      acceptsImages,
      heldForTakeover,
    },
    tools: {
      offered: tools,
      listed: listedTools,
      builtins: strategicBuiltins,
      connector: connectorTools,
      disabled: disabledBuiltinTools,
      connectedPlugins,
      approvedReplays: approvedEffectReplays,
    },
    trust: { ...trustLoaders, searchResultUrls },
    memory: {
      semantic: semanticMemory,
      scope: memoryScope,
    },
    scripted,
    script,
    allowSilentEmptyRun,
    groupReplyOptional,
    emptyResponseText,
    replyMode,
    state,
    settleRunningHelpers: settleHelpers,
    stopHeartbeatAfterCompletion,
  };
  // Each mode call reports what it produced into the turn's one mode state, which the turn-end
  // hook turns into the receipt blocks the reply carries.
  registerDocModeTurnRecorder(ctx, (event) => recordDocModeTurn(ctx.state.modeTurns, event));
  registerDataModeTurnRecorder(ctx, (event) => recordDataModeTurn(ctx.state.modeTurns, event));
  return ctx;
}

export async function buildTurnPrompt(
  hold: RunHold,
  parts: {
    saved: SavedTurn;
    records: RunRecords;
    connected: ConnectedRun;
    thread: ThreadHistory;
    turnContext: TurnContext;
    model: StartedTurnModel;
    computer: PreparedRunComputer;
    capabilities: RunCapabilities;
    tools: SelectedRunTools;
    ctx: RunContext;
    triage: { plan: JobTriagePlan; actions: JobTriageActions };
  },
) {
  const { deps, run, current, executionStartedAt, firstLateSince, secrets: runSecrets } = hold;
  const { takeoverResume } = hold.takeover;
  const { checkpointModelResolver, savedComputerMode } = parts.saved;
  let { turnCheckpoint } = parts.saved;
  const { agentSkills, bot, nonOwnerChatRun, savedSkills, task, thread, conversationThread } =
    parts.records;
  const { connectedPlugins, context } = parts.connected;
  const { compactedHistory, people } = parts.thread;
  const {
    currentTurnImages,
    currentTurnMessage,
    history,
    historyMessages,
    recalledMemory,
    turnBlocks,
    ticketContext,
  } = parts.turnContext;
  const { resolved, runModelId, runModelProvider } = parts.model;
  const { attachedFilesPrompt, modelSeesImages } = parts.computer;
  const { callEndRun, disabledBuiltinTools, ownerStartedRun, voiceCall } = parts.capabilities;
  const { approvedEffects, tools, listedTools } = parts.tools;
  const { ctx } = parts;
  const pluginLine = connectedPluginsInstruction(connectedPlugins);
  const offeredToolNames = new Set(tools.map((tool) => tool.name));
  const skillModeOffered = offeredToolNames.has(SKILL_MODE);
  const runSavedSkills = nonOwnerChatRun ? [] : savedSkills;
  const runAgentSkills = filterRunAgentSkills(agentSkills, offeredToolNames, nonOwnerChatRun);
  const scopedTaughtSkills = filterRunTaughtSkills(runSavedSkills, {
    ownerStartedRun,
    userId: run.userId,
    nonOwnerChatRun,
  });
  const taughtSkillIndex = runSavedSkills.slice(0, 20);
  const taughtSkillCatalog = scopedTaughtSkills.map((skill) => ({
    name: skill.name || skill.goal.slice(0, 80),
    whenToUse: parsePlaybook(skill.playbook).whenToUse || skill.goal,
  }));
  const taughtSkillsLine = skillModeOffered
    ? undefined
    : taughtSkillsInstruction(
        taughtSkillIndex.map((skill) => ({
          name: skill.name || skill.goal.slice(0, 80),
          whenToUse: parsePlaybook(skill.playbook).whenToUse || skill.goal,
        })),
      );
  const agentSkillsLine = skillModeOffered
    ? formatSkillModeCatalogInstruction(runAgentSkills, taughtSkillCatalog)
    : formatSkillsCatalogInstruction(runAgentSkills);
  const missingImagesInstruction = missingTurnImagesInstruction(turnBlocks, currentTurnImages);
  const rawTaskPrompt = [task.prompt, attachedFilesPrompt, missingImagesInstruction]
    .filter(Boolean)
    .join("\n\n");
  const invokedPromptSkills = extractExpandedSkillNames(rawTaskPrompt, runAgentSkills);
  const expandedPrompt = expandSkillReferencesInPrompt(rawTaskPrompt, runAgentSkills);
  const { plan, actions } = parts.triage;
  // An office file is likely: the Documents skill comes with the request instead of costing the
  // model a skill_mode call. It is offered only when the run has the computer it needs.
  const documentsSkill =
    plan.documentsSkill && invokedPromptSkills.length === 0
      ? runAgentSkills.find((skill) => skill.name === DOCUMENTS_SKILL_NAME)
      : undefined;
  if (documentsSkill) actions.documentsSkill = true;
  const taskPrompt = documentsSkill
    ? formatForcedSkillPrompt(documentsSkill.name, documentsSkill.content, expandedPrompt)
    : expandedPrompt;
  // Taught skills are the space's. Only a person's own message may pull in one someone
  // else taught; any other run follows only those its own person taught.
  const mayInvoke = (skill: (typeof runSavedSkills)[number]) =>
    ownerStartedRun || skill.userId === run.userId;
  // Triage catches a request for a skill in other words; naming the skill still runs it.
  const triagedSkill = plan.skillId
    ? runSavedSkills.find((skill) => skill.id === plan.skillId && mayInvoke(skill))
    : undefined;
  if (triagedSkill) actions.skill = true;
  const invokedSkill =
    triagedSkill ??
    runSavedSkills.find(
      (skill) => mayInvoke(skill) && promptInvokesSkill(expandedPrompt, skill.name || skill.goal),
    );
  const invokedRunSkills = mergeSkillNames(invokedPromptSkills, [
    ...(documentsSkill ? [documentsSkill.name] : []),
    ...(invokedSkill ? [invokedSkill.name || invokedSkill.goal.slice(0, 80)] : []),
  ]);
  if (invokedRunSkills.length > 0) {
    ctx.state.reply.invokedSkills = mergeSkillNames(
      ctx.state.reply.invokedSkills,
      invokedRunSkills,
    );
  }
  const basePrompt = invokedSkill
    ? `${formatSkillRunPrompt(
        invokedSkill.name || invokedSkill.goal.slice(0, 80),
        parsePlaybook(invokedSkill.playbook),
      )}\n\n${taskPrompt}`
    : taskPrompt;
  if (turnCheckpoint) {
    turnCheckpoint = restoreTurnCheckpointEffects(
      ctx,
      turnCheckpoint,
      {
        provider: runModelProvider,
        id: runModelId,
      },
      savedComputerMode?.mode,
    );
    if (checkpointModelResolver && !turnCheckpoint)
      throw new Error("Pinned computer mode checkpoint cannot be restored");
  }
  const approvalContinuation = turnCheckpoint
    ? undefined
    : buildApprovalContinuation(
        approvedEffects,
        (request) => redactSecrets(JSON.stringify(request), runSecrets),
        {
          exposedToolNames: new Set(partitionTools(listedTools).listed.map((tool) => tool.name)),
          scriptToolNames: new Set(codeModeCallableTools(tools).map((tool) => tool.name)),
        },
      );
  const replyContext = await loadReplyContext(deps.prisma, thread.id, run.sourceMessageId);
  let userTimeZone: string | null | undefined;
  try {
    userTimeZone = (
      await deps.prisma.user.findUnique({
        where: { id: run.userId },
        select: { timezone: true },
      })
    )?.timezone;
  } catch {
    // Timezone is optional context; a lookup failure must not prevent a run.
  }
  let routineNote: string | undefined;
  let lateRoutineNote: string | undefined;
  const lateSince = current.lateSince ?? firstLateSince;
  // Daily check-ins share the routine trigger but belong to no routine.
  if (run.trigger === "routine" && run.routineId) {
    const routine = await bestEffort(
      "load the routine for its run's prompt",
      deps.prisma.routine.findUnique({
        where: { id: run.routineId },
        select: { name: true, timezone: true },
      }),
    );
    routineNote = routineRunInstruction(routine?.name, parts.records.historyReach === "recent");
    if (routine && lateSince)
      lateRoutineNote = lateRoutineRunInstruction(lateSince, executionStartedAt, routine.timezone);
  }
  const sharedSpaceNote = people
    ? await loadSharedSpaceNote(deps.prisma, run.spaceId, run.userId)
    : undefined;
  const spacePromptRow = await bestEffort(
    "load space system prompt append",
    deps.prisma.space.findUnique({
      where: { id: run.spaceId },
      select: { systemPromptAppend: true },
    }),
  );
  const skillHint =
    skillModeOffered && run.trigger !== "created" && !nonOwnerChatRun
      ? skillHintInput(rawTaskPrompt, {
          ticket: ticketContext,
          previousMessages: previousPromptMessages(historyMessages, currentTurnMessage?.id),
        })
      : undefined;
  const relevantSkillsHint = skillHint
    ? formatRelevantSkillsHint(
        matchRelevantSkillsForPrompt(
          skillHint.prompt,
          buildSearchableSkills(runAgentSkills, scopedTaughtSkills),
          { maxHints: 3, excludeNames: invokedRunSkills, contextText: skillHint.contextText },
        ),
      )
    : undefined;
  // Per-turn like the time, so the cacheable prefix stays the same for every request.
  const jobHints = jobTriageHintsPrompt(plan.hints, offeredToolNames);
  if (jobHints) actions.hints = true;
  const prompt = [
    replyContext,
    routineNote,
    run.trigger === "reaction" && replyContext ? undefined : basePrompt,
    takeoverResume?.promptNote,
    approvalContinuation,
    // A hang-up turn is read, not heard: no spoken-reply constraint.
    voiceCall && !callEndRun ? voiceCallInstruction(disabledBuiltinTools) : undefined,
    // Per-turn, not in the system prompt: the timestamp changes every call and would break the cacheable prefix.
    // Tagged so it is never read as part of what the user asked for, such as text to save.
    `<current_time>\n${formatCurrentTimeInstruction(
      deps.now?.() ?? new Date(),
      userTimeZone,
      previousMessageAt(historyMessages, currentTurnMessage?.id),
    )}\n</current_time>`,
    relevantSkillsHint,
    lateRoutineNote,
    sharedSpaceNote,
    jobHints,
  ]
    .filter(Boolean)
    .join("\n\n");
  // The person's own words, not the assembled prompt (quotes, time, skills), for the reply-language check.
  const requestText =
    run.trigger === "routine"
      ? task.prompt
      : run.trigger === "user" || run.trigger === "messaging"
        ? messageBlocksText(currentTurnMessage?.role === "user" ? currentTurnMessage.blocks : []) ||
          undefined
        : undefined;
  const historicalContext: AgentRunRequest["history"] = [];
  if (compactedHistory.usedLocalSummary && compactedHistory.summary) {
    historicalContext.push({
      role: "user",
      content: redactSecrets(
        formatCompactedSummary(compactedHistory.summary, thread.historyCompactedUpToSeq!),
        runSecrets,
      ),
    });
  }
  if (recalledMemory) {
    historicalContext.push({
      role: "user",
      content: redactSecrets(recalledMemory, runSecrets),
    });
  }
  const modelImageBudget =
    resolved.maxImagesPerPrompt === undefined
      ? undefined
      : Math.max(0, resolved.maxImagesPerPrompt - (currentTurnImages?.length ?? 0));
  // A text-only model keeps the [image:] marker. Putting image parts in
  // history makes the provider reject a follow-up that used to be text.
  const historyWithImages = modelSeesImages
    ? await withLatestStepScreenshot(
        deps,
        await withRecentTurnImages(deps, history, historyMessages, context, {
          skipMessageId: currentTurnMessage?.id,
          maxImages: modelImageBudget,
        }),
        context,
      )
    : history;
  const runtimeHistory = [...historicalContext, ...historyWithImages];
  // Without a roster a bot only knows the bots it spawned itself.
  const [teammates, groupDirectory] = await Promise.all([
    conversationThread.groupId
      ? []
      : deps.prisma.bot.findMany({
          where: {
            spaceId: run.spaceId,
            archivedAt: null,
            id: { not: bot.id },
            thread: { isNot: null },
          },
          select: { id: true, name: true, description: true },
          orderBy: { createdAt: "asc" },
          take: BOT_DIRECTORY_LIMIT,
        }),
    !conversationThread.groupId ? loadBotGroupDirectory(deps.prisma, run) : undefined,
  ]);
  const botDirectory =
    [renderBotDirectory(teammates), groupDirectory].filter(Boolean).join("\n\n") || undefined;
  return {
    operatorInstruction: await operatorInstruction(),
    spaceSystemPromptAppend: spacePromptRow?.systemPromptAppend?.trim() || undefined,
    pluginLine,
    taughtSkillsLine,
    agentSkillsLine,
    taskPrompt,
    prompt,
    requestText,
    historicalContext,
    runtimeHistory,
    botDirectory,
    turnCheckpoint,
  };
}

export type TurnPrompt = Awaited<ReturnType<typeof buildTurnPrompt>>;

/** Words in a request beyond which its own text is enough to match skills on. */
const SKILL_HINT_SHORT_PROMPT_WORDS = 12;
/** How much ticket and earlier-reply text a short request may borrow for skill matching. */
const SKILL_HINT_CONTEXT_MAX_CHARS = 1_200;

/** The request, and the borrowed context a short turn may match skills against. */
export interface SkillHintInput {
  prompt: string;
  contextText?: string;
}

/**
 * The request plus the context a short turn may borrow: the ticket and the replies already loaded
 * for the prompt, so a follow-up like "Done sending" still finds the skill it needs. A longer
 * request speaks for itself, so it borrows no context and cannot shift its matches.
 */
export function skillHintInput(
  rawTaskPrompt: string,
  context: { ticket?: string; previousMessages?: readonly string[] },
): SkillHintInput {
  const prompt = rawTaskPrompt.trim();
  if (prompt.split(/\s+/).filter(Boolean).length > SKILL_HINT_SHORT_PROMPT_WORDS) return { prompt };
  const contextText = [context.ticket, ...(context.previousMessages ?? [])]
    .map((part) => part?.trim())
    .filter((part): part is string => Boolean(part))
    .join("\n")
    .slice(0, SKILL_HINT_CONTEXT_MAX_CHARS);
  return contextText ? { prompt, contextText } : { prompt };
}

/** Plain text of the last replies before this turn, for skill matching on a short follow-up. */
export function previousPromptMessages(
  messages: ReadonlyArray<{ id: string; blocks: Parameters<typeof blocksToAgentHistoryText>[0] }>,
  currentId: string | undefined,
  limit = 2,
): string[] {
  return messages
    .filter((message) => message.id !== currentId)
    .slice(-limit)
    .map((message) => blocksToAgentHistoryText(message.blocks).trim())
    .filter(Boolean);
}

/** When the newest message other than this turn's was sent, read before compaction drops it. */
export function previousMessageAt(
  messages: ReadonlyArray<{ id: string; createdAt?: Date | null }>,
  currentId: string | undefined,
): Date | undefined {
  let latest: Date | undefined;
  for (const message of messages) {
    if (message.id === currentId || !message.createdAt) continue;
    if (!latest || message.createdAt > latest) latest = message.createdAt;
  }
  return latest;
}
