import type { AgentRuntimeEvent } from "@rakazo/adapter-kit";
import type { MessageBlock } from "@rakazo/contracts";
import { describe, expect, it, vi } from "vitest";
import type { RunContext } from "../assembly/run-context.js";
import { consumeRunEvents } from "../turn/run-turn.js";
import {
  createModeTurnState,
  recordCodeModeTurn,
  recordDataModeTurn,
  recordDocModeTurn,
} from "./mode-turn-end.js";
import { completeRun } from "./run-complete.js";
import { createReplyState } from "./run-progress.js";

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const SHEET_MIME = "text/csv";

async function context(
  options: { trigger?: string; groupReplyOptional?: boolean; secrets?: string[] } = {},
) {
  const append = vi.fn(async (_event: { type: string }) => ({}));
  const finalizeRun = vi.fn(async (_input: { blocks?: MessageBlock[] }) => ({}));
  const enqueue = vi.fn(async () => undefined);
  const updateMany = vi.fn(async (_args: { data?: object }) => ({ count: 1 }));
  const deps = {
    prisma: {
      attempt: { count: async () => 1 },
      message: { findMany: async () => [], findFirst: async () => null },
      run: { updateMany, findUnique: async () => ({ groupReplyOptional: true }) },
      steeringMessage: { findMany: async () => [] },
      thread: {
        findUniqueOrThrow: async () => ({ nextMessageSeq: 0, historyCompactedUpToSeq: null }),
      },
      $transaction: async (
        fn: (client: { usageRecord: { createMany: () => unknown } }) => unknown,
      ) => fn({ usageRecord: { createMany: vi.fn(async () => ({ count: 1 })) } }),
    },
    events: { append, finalizeRun },
    jobs: { enqueue },
  };
  const run = {
    id: "run-1",
    botId: "bot-1",
    spaceId: "space-1",
    userId: "user-1",
    threadId: "thread-1",
    taskId: "task-1",
    trigger: options.trigger ?? "user",
    sourceMessageId: "message-1",
    clientNonce: null,
  };
  const reply = await createReplyState(deps as never, run as never, []);
  const ctx = {
    deps,
    run,
    runId: run.id,
    workerId: "worker-1",
    fence: 1,
    bot: { id: run.botId },
    thread: { id: run.threadId, botId: run.botId, groupId: null },
    attempt: { id: "attempt-1" },
    state: {
      reply,
      approval: { pausePending: false },
      lease: { valid: true, lastCheckAt: Date.now() },
      computerUse: {},
      effects: { counts: new Map(), occurrences: [], pendingTurnCheckpoints: new Map() },
      modeTurns: createModeTurnState(),
    },
    abortController: new AbortController(),
    computer: { lazy: { throwIfFailed: () => {} }, checkpoint: { flush: vi.fn() } },
    tools: { approvedReplays: { assertDrained: () => {} } },
    source: {},
    secrets: options.secrets ?? [],
    trust: { receivedOutsideMessage: async () => false },
    memory: { semantic: { retainConversation: async () => undefined }, scope: "isolated" },
    allowSilentEmptyRun: false,
    groupReplyOptional: options.groupReplyOptional ?? false,
    settleRunningHelpers: async () => {},
    stopHeartbeatAfterCompletion: () => {},
  } as unknown as RunContext;
  const blocks = () => finalizeRun.mock.calls[0]?.[0].blocks ?? [];
  return { ctx, finalizeRun, blocks };
}

async function* events(...items: AgentRuntimeEvent[]) {
  yield* items;
}

function recordEveryMode(ctx: RunContext) {
  recordCodeModeTurn(ctx.state.modeTurns, {
    calls: ["demo_search"],
    writesCount: 0,
    durationMs: 40,
    output: "2 rows",
  });
  recordDocModeTurn(ctx.state.modeTurns, {
    title: "Quarterly report",
    documents: [
      {
        fileId: "file-doc",
        name: "Quarterly report.docx",
        mimeType: DOCX_MIME,
        version: 1,
        size: 4096,
        contentUrl: "/api/v1/files/file-doc/content",
        action: "created",
      },
    ],
    check: { ok: true, errors: [], warnings: [] },
  });
  recordDataModeTurn(ctx.state.modeTurns, {
    title: "Pipeline",
    sourceName: "pipeline.csv",
    columns: ["region", "amount"],
    rows: [{ region: "North", amount: 10 }],
    totalRows: 1,
    formulaCheck: { ok: true, errors: [] },
    files: [
      {
        fileId: "file-sheet",
        name: "pipeline.csv",
        mimeType: SHEET_MIME,
        size: 32,
        contentUrl: "/api/v1/files/file-sheet/content",
      },
    ],
  });
}

describe("mode receipts at the end of a turn", () => {
  it("closes the reply with one receipt per mode and a card for each file it wrote", async () => {
    const { ctx, finalizeRun, blocks } = await context();
    recordEveryMode(ctx);
    await consumeRunEvents(ctx, events({ type: "done", text: "Here it is." }));
    await completeRun(ctx);

    expect(finalizeRun).toHaveBeenCalledTimes(1);
    expect(blocks().map((block) => block.kind)).toEqual([
      "text",
      "mode_result",
      "mode_result",
      "file",
      "mode_result",
      "file",
    ]);
    expect(blocks()[1]).toMatchObject({ mode: "code", callsCount: 1, durationMs: 40 });
    expect(blocks()[2]).toMatchObject({
      mode: "doc",
      status: "ok",
      title: "Quarterly report",
      documents: [expect.objectContaining({ fileId: "file-doc" })],
    });
    expect(blocks()[3]).toMatchObject({
      kind: "file",
      artifactId: "file-doc",
      mimeType: DOCX_MIME,
    });
    expect(blocks()[5]).toMatchObject({ kind: "file", artifactId: "file-sheet" });
  });

  it("redacts the run's secrets from what a receipt reports", async () => {
    const secret = "sk-live-123456";
    const { ctx, blocks } = await context({ secrets: [secret] });
    recordCodeModeTurn(ctx.state.modeTurns, {
      calls: ["demo_search"],
      writesCount: 0,
      output: `token ${secret}`,
    });
    recordDocModeTurn(ctx.state.modeTurns, {
      title: `Report ${secret}`,
      documents: [{ name: `Report ${secret}.pdf`, action: "created" }],
    });
    await consumeRunEvents(ctx, events({ type: "done", text: "Done." }));
    await completeRun(ctx);

    const serialized = JSON.stringify(blocks());
    expect(serialized).not.toContain(secret);
    expect(serialized).toContain("[redacted]");
  });

  it("leaves a background run without receipts", async () => {
    const { ctx, finalizeRun, blocks } = await context({ trigger: "tickets" });
    recordEveryMode(ctx);
    await consumeRunEvents(ctx, events({ type: "done", text: "NO_RESPONSE" }));
    await completeRun(ctx);

    expect(finalizeRun).toHaveBeenCalledTimes(1);
    expect(blocks().some((block) => block.kind === "mode_result")).toBe(false);
  });

  it("leaves a group member that ended silently without receipts", async () => {
    const { ctx, finalizeRun, blocks } = await context({ groupReplyOptional: true });
    ctx.allowSilentEmptyRun = false;
    recordEveryMode(ctx);
    await consumeRunEvents(ctx, events({ type: "done", text: "NO_RESPONSE" }));
    await completeRun(ctx);

    expect(finalizeRun).toHaveBeenCalledTimes(1);
    expect(finalizeRun).toHaveBeenCalledWith(expect.objectContaining({ blocks: [] }));
    expect(blocks().some((block) => block.kind === "mode_result")).toBe(false);
  });

  it("does not add a card for a file the reply already shows", async () => {
    const { ctx, blocks } = await context();
    recordDocModeTurn(ctx.state.modeTurns, {
      documents: [
        {
          fileId: "file-doc",
          name: "Quarterly report.docx",
          mimeType: DOCX_MIME,
          size: 4096,
          action: "created",
        },
      ],
    });
    ctx.state.reply.messageSegments = [
      { kind: "text", text: "Draft attached." },
      {
        kind: "file",
        artifactId: "file-doc",
        mimeType: DOCX_MIME,
        name: "report.docx",
        size: 4096,
      },
    ];
    await consumeRunEvents(ctx, events({ type: "done", text: "Draft attached." }));
    await completeRun(ctx);

    expect(blocks().filter((block) => block.kind === "file")).toHaveLength(1);
    expect(blocks().filter((block) => block.kind === "mode_result")).toHaveLength(1);
  });
});
