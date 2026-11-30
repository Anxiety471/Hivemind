import type {
  AssistantMessage,
  ModelsSimpleStreamOptions,
  ModelThinkingLevel,
  ThinkingLevelMap,
  TranscriptContext,
} from "@earendil-works/pi-ai";
import type { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import type { AgentRunRequest } from "@rakazo/adapter-kit";
import type { ModelBackupOutcome } from "@rakazo/core";
import { getLogger } from "@rakazo/logging";
import type { RuntimeModelTarget } from "./pi-runtime-models.js";
import { modelTargetKey, sameModelTarget } from "./pi-runtime-models.js";

/** Why a reply ended before the model finished it. */
export type CutReplyReason = "connection" | "limit";

export interface FallbackStreamState {
  request: AgentRunRequest;
  getActive(): RuntimeModelTarget;
  signal: AbortSignal;
  attempted: Set<string>;
  nextIndex: number;
  primaryFailure?: string;
  backupOutcomes: Map<string, ModelBackupOutcome>;
  /**
   * The highest model in the chain the run left after a failure expected to clear (a timeout, an
   * outage), with its place in the chain (-1 for the main model). The next call goes back to it.
   */
  returnTo?: { target: RuntimeModelTarget; index: number };
  /** Models already gone back to once in this run; another such failure leaves them for good. */
  returned?: Set<string>;
  /** Calls repeated, given more room or continued after a cut; bounded per run. */
  selfRecoveries: number;
  /** More room for the next call, after a call ran out of it inside a tool call. */
  nextCallRecovery?: { maxTokens?: number; thinkingLevel?: ModelThinkingLevel };
  /**
   * Replies ended early by a dropped connection or the output limit; the runtime asks the model
   * to continue them. Absent where nothing asks (subagents), so a cut there is not continued.
   */
  cutReplies?: WeakMap<AssistantMessage["content"], CutReplyReason>;
  /** The next call continues a cut reply, so a dropped connection there is not continued again. */
  continuingCutReply?: boolean;
  /**
   * Whether an empty reply now would leave the user with nothing at all. Such a reply is repeated
   * and then tried on the backups. Once the run has shown text or run tools, the runtime handles
   * an empty reply itself, so it passes through. Absent where nothing repeats one (subagents).
   */
  retriesEmptyReply?(): boolean;
  onSwitch(target: RuntimeModelTarget): Promise<void>;
  onContextLimit(contextWindow: number): void;
  /**
   * The context a backup's own context policy would send on its first call. The policy shortens
   * older tool results and drops older turns to fit the backup's window, so a backup is judged on
   * that, not on a transcript sized for the primary. Throws ContextBudgetError when nothing fits.
   */
  prepareForTarget?(target: RuntimeModelTarget, context: TranscriptContext): TranscriptContext;
  isProviderFailure(message: AssistantMessage): boolean;
  /** Set once a provider rejected replayed thinking signatures; see thinking-signatures.ts. */
  dropThinkingBlocks?: boolean;
  /** Output reservations reduced by a rejected request, scoped to this run and model. */
  outputCaps?: Map<string, number>;
  /** Thinking levels narrowed to the reasoning efforts an endpoint accepts, scoped to this run and connection. */
  thinkingLevelMaps?: Map<string, ThinkingLevelMap>;
  /**
   * Messages written before the last switch to a backup model. Their thinking is bound to the
   * model and transcript it was written for, and the backup's policy starts with a rebuild that
   * can rewrite earlier messages, so requests leave that thinking out from the switch on.
   */
  messagesBeforeSwitch?: number;
  stream(
    target: RuntimeModelTarget,
    context: TranscriptContext,
    options: ModelsSimpleStreamOptions | undefined,
  ): AssistantMessageEventStream;
}

/**
 * Notes a model the run moved past after a failure expected to clear, so one timeout or outage on
 * a model high in the chain does not leave every later call of the run on a lower backup.
 */
export function rememberTransientFailure(
  state: FallbackStreamState,
  target: RuntimeModelTarget,
): void {
  const key = modelTargetKey(target.config);
  if (state.returned?.has(key)) return;
  const isMain = sameModelTarget(target.config, state.request.model);
  const index = isMain
    ? -1
    : (state.request.fallbackModels ?? []).findIndex((choice) => modelTargetKey(choice) === key);
  if (!isMain && index === -1) return;
  if (!state.returnTo || index < state.returnTo.index) state.returnTo = { target, index };
}

/**
 * Moves the run back to the model noted by rememberTransientFailure, once per model, and reopens
 * the backups below it so a second failure walks the chain again. True when the run moved.
 */
export async function returnToTransientModel(
  state: FallbackStreamState,
  messageCount: number,
): Promise<boolean> {
  const back = state.returnTo;
  if (!back || state.signal.aborted) return false;
  state.returnTo = undefined;
  state.returned ??= new Set();
  state.returned.add(modelTargetKey(back.target.config));
  const choices = state.request.fallbackModels ?? [];
  for (const choice of choices.slice(back.index + 1))
    state.attempted.delete(modelTargetKey(choice));
  state.nextIndex = back.index + 1;
  state.messagesBeforeSwitch = messageCount;
  const from = state.getActive().config;
  await state.onSwitch(back.target);
  getLogger().info("model.retry.action", {
    runId: state.request.runId,
    provider: from.provider,
    model: from.id,
    "retry.action": "return",
    "retry.to_provider": back.target.config.provider,
    "retry.to_model": back.target.config.id,
  });
  return true;
}
