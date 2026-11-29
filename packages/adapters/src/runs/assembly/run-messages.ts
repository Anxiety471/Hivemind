import type { HistoryToolStep, MessageBlock } from "@rakazo/contracts";
import {
  callIdFromClientNonce,
  isBackgroundRunTrigger,
  redactSecrets,
  splitToolHistory,
} from "@rakazo/core";
import type { Prisma, RunLease } from "@rakazo/db";
import {
  appendEventInTransaction,
  createThreadMessageInTransaction,
  THREAD_LOCK_TRANSACTION_OPTIONS,
  withTransactionRetry,
} from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import { redactConnectorPayload } from "../../integrations/connector-safety.js";
import type { ExecutorDeps } from "../executor/executor-deps.js";

/** Deps for one attempt: its run's history writes carry the lease, so a superseded attempt cannot write. */
export function withRunLease(
  deps: ExecutorDeps,
  runId: string,
  lease: RunLease,
  requestThreadId?: string,
): ExecutorDeps {
  return {
    ...deps,
    runLease: { runId, ...lease },
    events: {
      ...deps.events,
      append: (input) => deps.events.append(input.runId === runId ? { lease, ...input } : input),
      pauseRunForInput: (input) =>
        deps.events.pauseRunForInput(
          input.runId === runId && requestThreadId ? { ...input, requestThreadId } : input,
        ),
    },
  };
}

export function runLeaseFor(
  deps: Pick<ExecutorDeps, "runLease">,
  runId: string,
): RunLease | undefined {
  return deps.runLease?.runId === runId ? deps.runLease : undefined;
}

/** Stored call arguments with the run's secrets redacted inside their values, still valid JSON. */
function redactedArguments(json: string, secrets: string[]): string {
  try {
    return JSON.stringify(redactConnectorPayload(JSON.parse(json), secrets));
  } catch {
    return "{}";
  }
}

export function redactBlocks(blocks: MessageBlock[], secrets: string[]): MessageBlock[] {
  return blocks.map((block) => {
    if (block.kind === "text") {
      return {
        kind: "text" as const,
        text: redactSecrets(block.text, secrets),
      };
    }
    if (block.kind === "bot_message_sent" || block.kind === "bot_message_received") {
      return { ...block, text: redactSecrets(block.text, secrets) };
    }
    if (block.kind === "thinking") {
      return { ...block, lines: block.lines.map((line) => redactSecrets(line, secrets)) };
    }
    if (block.kind === "page") return { ...block, title: redactSecrets(block.title, secrets) };
    if (block.kind === "steps") {
      return {
        ...block,
        steps: (block.steps as HistoryToolStep[]).map((step) => ({
          ...step,
          label: redactSecrets(step.label, secrets),
          ...(step.detail === undefined ? {} : { detail: redactSecrets(step.detail, secrets) }),
          ...(step.note === undefined ? {} : { note: redactSecrets(step.note, secrets) }),
          // Secrets a later call revealed are redacted from earlier calls' arguments too.
          ...(step.calls
            ? {
                calls: step.calls.map((call) => ({
                  ...call,
                  ...(call.arguments === undefined
                    ? {}
                    : { arguments: redactedArguments(call.arguments, secrets) }),
                  ...(call.result === undefined
                    ? {}
                    : { result: redactSecrets(call.result, secrets) }),
                })),
              }
            : {}),
        })),
      };
    }
    if (block.kind === "mode_result") return redactModeResult(block, secrets);
    return block;
  });
}

/** A mode result previews what a run saw and wrote, so every string it carries is redacted. */
function redactModeResult(
  block: Extract<MessageBlock, { kind: "mode_result" }>,
  secrets: string[],
): MessageBlock {
  const redact = (value: string) => redactSecrets(value, secrets);
  const redactAll = (values: string[]) => values.map(redact);
  const check = block.check && {
    ok: block.check.ok,
    errors: redactAll(block.check.errors),
    warnings: redactAll(block.check.warnings),
  };
  const formulaCheck = block.formulaCheck && {
    ok: block.formulaCheck.ok,
    errors: redactAll(block.formulaCheck.errors),
  };
  return {
    ...block,
    ...(block.title === undefined ? {} : { title: redact(block.title) }),
    ...(block.error === undefined ? {} : { error: redact(block.error) }),
    ...(block.returnPreview === undefined ? {} : { returnPreview: redact(block.returnPreview) }),
    ...(block.outputPreview === undefined ? {} : { outputPreview: redact(block.outputPreview) }),
    ...(block.templateName === undefined ? {} : { templateName: redact(block.templateName) }),
    ...(block.sourceName === undefined ? {} : { sourceName: redact(block.sourceName) }),
    ...(block.tools === undefined ? {} : { tools: redactAll(block.tools) }),
    ...(block.failedTool === undefined ? {} : { failedTool: redact(block.failedTool) }),
    ...(block.savedCommands === undefined ? {} : { savedCommands: redactAll(block.savedCommands) }),
    ...(block.columns === undefined ? {} : { columns: redactAll(block.columns) }),
    ...(block.documents === undefined
      ? {}
      : {
          documents: block.documents.map((document) => ({
            ...document,
            name: redact(document.name),
            ...(document.mimeType === undefined ? {} : { mimeType: redact(document.mimeType) }),
            ...(document.contentUrl === undefined
              ? {}
              : { contentUrl: redact(document.contentUrl) }),
          })),
        }),
    ...(check ? { check } : {}),
    ...(block.rows === undefined
      ? {}
      : {
          rows: block.rows.map((row) =>
            Object.fromEntries(
              Object.entries(row).map(([column, cell]) => [
                column,
                typeof cell === "string" ? redact(cell) : cell,
              ]),
            ),
          ),
        }),
    ...(block.summary === undefined
      ? {}
      : {
          summary: Object.fromEntries(
            Object.entries(block.summary).map(([key, value]) => [
              key,
              typeof value === "string" ? redact(value) : value,
            ]),
          ),
        }),
    ...(formulaCheck ? { formulaCheck } : {}),
    ...(block.files === undefined
      ? {}
      : {
          files: block.files.map((file) => ({
            ...file,
            name: redact(file.name),
            ...(file.mimeType === undefined ? {} : { mimeType: redact(file.mimeType) }),
            ...(file.contentUrl === undefined ? {} : { contentUrl: redact(file.contentUrl) }),
          })),
        }),
  };
}

export async function publishMessage(
  deps: ExecutorDeps,
  run: { id: string; spaceId: string; threadId: string; botId: string; trigger: string },
  role: "user" | "bot" | "system",
  blocks: MessageBlock[],
  markUnread: boolean | undefined = run.trigger === "bot_message" ? false : undefined,
  clientNonce?: string,
  stoppedHelper?: Extract<MessageBlock, { kind: "subagent" }> & {
    status: "failed";
    result: "stopped";
  },
) {
  if (isBackgroundRunTrigger(run.trigger)) {
    blocks = blocks.filter((block) => block.kind === "ask" || block.kind === "computer");
    if (blocks.length === 0 && !stoppedHelper) return null;
  }
  const lease = runLeaseFor(deps, run.id);
  // Concurrent runs in one thread contend for its sequence counters; Postgres aborts a
  // deadlock victim, which commits nothing, so retry instead of failing the run.
  const committed = await withTransactionRetry(() =>
    deps.prisma.$transaction(async (tx) => {
      // Only synthetic terminal helper writes may bypass the cancellation guard.
      // Commit their event and durable message together so cleanup retries are safe.
      let helperEvent: { seq: number } | undefined;
      if (stoppedHelper) {
        const { kind: _kind, ...payload } = stoppedHelper;
        helperEvent = await appendEventInTransaction(tx, {
          spaceId: run.spaceId,
          threadId: run.threadId,
          botId: run.botId,
          runId: run.id,
          type: "thread.subagent",
          payload,
          allowCancelledRun: true,
          lease,
        });
      }
      if (blocks.length === 0 && helperEvent)
        return { message: null, eventSeq: helperEvent.seq, firstResponseRunId: undefined };
      return persistMessageInTransaction(
        tx,
        run,
        role,
        blocks,
        markUnread,
        clientNonce,
        Boolean(stoppedHelper),
        lease,
      );
    }, THREAD_LOCK_TRANSACTION_OPTIONS),
  );
  await deps.events
    .notify(run.threadId, committed.eventSeq, committed.firstResponseRunId)
    .catch((error) => {
      getLogger().error("thread message realtime notification", error);
    });
  return committed.message;
}

export async function persistMessageInTransaction(
  tx: Prisma.TransactionClient,
  run: { id: string; spaceId: string; threadId: string; botId: string },
  role: "user" | "bot" | "system",
  blocks: MessageBlock[],
  markUnread?: boolean,
  clientNonce?: string,
  allowCancelledRun = false,
  lease?: RunLease,
) {
  // Clients get the blocks without the kept calls, in the message and in its event alike.
  const { blocks: shown, toolHistory } = splitToolHistory(blocks);
  blocks = shown;
  const message = await createThreadMessageInTransaction(tx, {
    threadId: run.threadId,
    role,
    blocks,
    toolHistory,
    botId: run.botId,
    runId: run.id,
    markUnread,
    clientNonce,
    allowCancelledRun,
    lease,
  });
  const event = await appendEventInTransaction(tx, {
    spaceId: run.spaceId,
    threadId: run.threadId,
    botId: run.botId,
    type: "thread.message.created",
    runId: run.id,
    allowCancelledRun,
    lease,
    payload: {
      messageId: message.id,
      role,
      blocks,
      callId: callIdFromClientNonce(clientNonce),
    },
  });
  return {
    message,
    eventSeq: event.seq,
    firstResponseRunId: event.firstResponse ? run.id : undefined,
  };
}
