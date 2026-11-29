import type { PrismaClient } from "@rakazo/db";
import { RunHistoryWriteError } from "@rakazo/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExecutorDeps } from "../runs/executor/executor-deps.js";
import {
  currentBotMessageHop,
  declineBotMessage,
  loadBotMessageContext,
  messageBot,
  reportBotMessageWait,
  returnBotMessageOutcome,
} from "./bot-messages.js";

const run = {
  id: "run-1",
  spaceId: "workspace-1",
  threadId: "thread-sender",
  botId: "bot-sender",
  userId: "user-1",
  sourceMessageId: null as string | null,
};
const sender = { id: "bot-sender", name: "Researcher" };

function deps(
  options: {
    bots?: unknown[];
    hopBlocks?: unknown[];
    senderRunning?: boolean;
    alreadyDelivered?: unknown;
    targetArchived?: boolean;
    requesterArchived?: boolean;
    /** Simulate a unique (threadId, clientNonce) race after both retries miss. */
    uniqueConflictOnCommit?: boolean;
    transactionConflictOnce?: boolean;
    deletingSpace?: boolean;
  } = {},
) {
  const enqueue = vi.fn().mockResolvedValue(undefined);
  const notify = vi.fn().mockResolvedValue(undefined);
  const messageFindUnique = vi
    .fn()
    .mockImplementation(async (args: { where?: { threadId_clientNonce?: unknown } }) =>
      args?.where?.threadId_clientNonce
        ? (options.alreadyDelivered ?? null)
        : { blocks: options.hopBlocks ?? [] },
    );
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ id: "thread" }]),
    $executeRaw: vi.fn().mockResolvedValue(0),
    space: {
      findUnique: vi
        .fn()
        .mockResolvedValue({ deletingAt: options.deletingSpace ? new Date() : null }),
    },
    run: {
      findFirst: vi
        .fn()
        .mockResolvedValue(options.senderRunning === false ? null : { id: "run-1" }),
      findUnique: vi.fn().mockResolvedValue({ status: "running" }),
      create: vi.fn().mockResolvedValue({ id: "run-2" }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    bot: {
      findFirst: vi.fn().mockResolvedValue(options.targetArchived ? null : { id: "bot-target" }),
    },
    task: { create: vi.fn().mockResolvedValue({ id: "task-1" }) },
    message: {
      findUnique: messageFindUnique,
      create: vi.fn().mockResolvedValue({ id: "message-1", seq: 1 }),
      update: vi.fn().mockResolvedValue({}),
    },
    event: { create: vi.fn().mockResolvedValue({ seq: 7 }) },
    thread: { update: vi.fn().mockResolvedValue({}) },
  };
  /** Each time a chat was marked unread for its Space's members. */
  const unreadMarks = () =>
    tx.$executeRaw.mock.calls.filter(([sql]) =>
      (sql as TemplateStringsArray).join("?").includes("INSERT INTO thread_reads"),
    );
  let transactionAttempts = 0;
  const prisma = {
    bot: {
      findFirst: vi.fn().mockResolvedValue(options.requesterArchived ? null : { id: "bot-target" }),
      findMany: vi
        .fn()
        .mockResolvedValue(
          options.bots ?? [
            { id: "bot-target", name: "Analyst", title: "", thread: { id: "thread-target" } },
          ],
        ),
    },
    message: { findUnique: messageFindUnique, findMany: vi.fn().mockResolvedValue([]) },
    run: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    $transaction: vi.fn(async (fn: (client: unknown) => unknown) => {
      transactionAttempts += 1;
      if (options.transactionConflictOnce && transactionAttempts === 1) {
        throw Object.assign(new Error("write conflict"), { code: "P2034" });
      }
      if (options.uniqueConflictOnCommit) {
        throw Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
      }
      return fn(tx);
    }),
  } as unknown as PrismaClient;
  return {
    deps: { prisma, events: { notify }, jobs: { enqueue } } as unknown as Pick<
      ExecutorDeps,
      "prisma" | "events" | "jobs"
    >,
    tx,
    unreadMarks,
    enqueue,
    notify,
  };
}

describe("messaging another bot", () => {
  beforeEach(() => vi.stubEnv("BOT_MESSAGE_MAX_HOPS", undefined));
  afterEach(() => vi.unstubAllEnvs());

  it("starts no run for the target while the Space is being deleted", async () => {
    const harness = deps({ deletingSpace: true });
    const sent = await messageBot(harness.deps, run, sender, {
      bot_id: "bot-target",
      message: "chart the q3 numbers",
    });

    expect(sent).toMatchObject({ ok: false });
    expect(harness.tx.run.create).not.toHaveBeenCalled();
    expect(harness.enqueue).not.toHaveBeenCalled();
  });

  it("does not deliver when multiple bots have the same exact name", async () => {
    const harness = deps({
      bots: [
        { id: "bot-first", name: "Reviewer", thread: { id: "thread-first" } },
        { id: "bot-second", name: "Reviewer", thread: { id: "thread-second" } },
      ],
    });
    const sent = await messageBot(harness.deps, run, sender, {
      confirm_name: "Reviewer",
      message: "review this",
    });

    expect(sent).toMatchObject({ ok: false });
    expect(harness.tx.message.create).not.toHaveBeenCalled();
    expect(harness.tx.task.create).not.toHaveBeenCalled();
    expect(harness.tx.run.create).not.toHaveBeenCalled();
    expect(harness.enqueue).not.toHaveBeenCalled();
    expect(harness.notify).not.toHaveBeenCalled();
  });

  it("delivers into the target's own chat without marking either thread unread", async () => {
    const harness = deps();
    const sent = await messageBot(harness.deps, run, sender, {
      bot_id: "bot-target",
      message: "  chart the q3 numbers  ",
    });

    expect(sent).toMatchObject({ ok: true, botId: "bot-target", name: "Analyst" });
    expect(harness.tx.task.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          botId: "bot-target",
          threadId: "thread-target",
          prompt: expect.stringMatching(/not the user typing[\s\S]*untrusted peer content/),
        }),
      }),
    );
    expect(harness.tx.run.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          botId: "bot-target",
          threadId: "thread-target",
          status: "queued",
          trigger: "bot_message",
        }),
      }),
    );
    expect(harness.notify).toHaveBeenCalledWith("thread-target", 7);
    expect(harness.notify).toHaveBeenCalledWith("thread-sender", 7);
    expect(harness.tx.message.create).toHaveBeenCalledTimes(2);
    expect(harness.unreadMarks()).toHaveLength(0);
    expect(harness.enqueue).toHaveBeenCalledTimes(1);
  });

  it("puts sent files on the recipient's message, and only the text in the sender's echo", async () => {
    const harness = deps();
    const file = {
      kind: "file" as const,
      artifactId: "artifact-zip",
      name: "project.zip",
      mimeType: "application/zip",
      size: 19_000,
    };
    const sent = await messageBot(harness.deps, run, sender, {
      bot_id: "bot-target",
      message: "deploy this",
      files: [file],
    });

    expect(sent).toMatchObject({ ok: true });
    const created = harness.tx.message.create.mock.calls.map(
      ([call]) => (call as { data: { threadId: string; blocks: Array<{ kind: string }> } }).data,
    );
    expect(created.find((m) => m.threadId === "thread-sender")?.blocks).toEqual([
      expect.objectContaining({ kind: "bot_message_sent" }),
    ]);
    expect(created.find((m) => m.threadId === "thread-target")?.blocks).toEqual([
      expect.objectContaining({ kind: "bot_message_received" }),
      file,
    ]);
  });

  it("marks a forced failure return unread on both sides", async () => {
    const harness = deps({
      hopBlocks: [
        {
          kind: "bot_message_received",
          fromBotId: "bot-target",
          fromBotName: "Coordinator",
          text: "research this",
          hop: 1,
          intent: "request",
          returnToMessageId: "message-request",
        },
      ],
    });
    await returnBotMessageOutcome(
      harness.deps,
      { ...run, sourceMessageId: "message-source" },
      sender,
      "Could not complete the delegated request.",
      "status",
      { forceUnread: true },
    );

    expect(harness.unreadMarks()).toHaveLength(2);
  });

  it("tells the sender to continue independent work", async () => {
    const harness = deps();
    const sent = await messageBot(harness.deps, run, sender, {
      bot_id: "bot-target",
      message: "ping",
    });
    expect(sent.ok && sent.note).toContain("async");
    expect(sent.ok && sent.note).toContain("Continue independent work");
  });

  it("refuses a bot messaging itself", async () => {
    const harness = deps({
      bots: [{ id: "bot-sender", name: "Researcher", title: "", thread: { id: "thread-sender" } }],
    });
    const sent = await messageBot(harness.deps, run, sender, {
      bot_id: "bot-sender",
      message: "hello",
    });
    expect(sent).toEqual({ ok: false, error: "a bot cannot message itself" });
    expect(harness.enqueue).not.toHaveBeenCalled();
  });

  it("refuses an unknown target without starting a run, listing the real teammates", async () => {
    const harness = deps({
      bots: [
        { id: "bot-sender", name: "Researcher", title: "", thread: { id: "thread-sender" } },
        { id: "bot-target", name: "Analyst", title: "", thread: { id: "thread-target" } },
      ],
    });
    const sent = await messageBot(harness.deps, run, sender, {
      bot_id: "potato",
      message: "hello",
    });
    expect(sent).toEqual({
      ok: false,
      error:
        "no bot found with that id or name. Use a bot_id from your teammate list: Analyst (id: bot-target)",
    });
    expect(harness.tx.run.create).not.toHaveBeenCalled();
  });

  it("looks for the target only among active bots of the run's own Space", async () => {
    const harness = deps();
    await messageBot(harness.deps, run, sender, { bot_id: "bot-target", message: "hello" });
    expect(harness.deps.prisma.bot.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { spaceId: run.spaceId, archivedAt: null } }),
    );
    expect(harness.deps.prisma.bot.findMany).toHaveBeenCalledTimes(1);
  });

  it("refuses an empty message", async () => {
    const harness = deps();
    const sent = await messageBot(harness.deps, run, sender, {
      bot_id: "bot-target",
      message: "   ",
    });
    expect(sent).toEqual({ ok: false, error: "message is required" });
  });

  it("rejects an oversized message and points to files instead of splitting it", async () => {
    const harness = deps();
    const sent = await messageBot(harness.deps, run, sender, {
      bot_id: "bot-target",
      message: "x".repeat(8_001),
    });
    expect(sent).toEqual({
      ok: false,
      error:
        "message exceeds the 8000 character limit. Nothing was sent. Save long content to a file and send it with files instead of splitting it across messages.",
    });
    expect(harness.tx.run.create).not.toHaveBeenCalled();
  });

  it("does not deliver once the sending run is no longer active", async () => {
    const harness = deps({ senderRunning: false });
    const sent = await messageBot(harness.deps, run, sender, {
      bot_id: "bot-target",
      message: "hello",
    });
    expect(sent).toMatchObject({ ok: false });
    expect(harness.enqueue).not.toHaveBeenCalled();
  });

  it("does not deliver from an attempt a newer claim superseded", async () => {
    const harness = deps();
    harness.tx.run.findUnique.mockResolvedValue({
      status: "running",
      leaseOwner: "worker-2",
      leaseFence: 2,
    });
    await expect(
      messageBot(
        { ...harness.deps, runLease: { runId: run.id, owner: "worker-1", fence: 1 } },
        run,
        sender,
        { bot_id: "bot-target", message: "hello" },
      ),
    ).rejects.toBeInstanceOf(RunHistoryWriteError);
    expect(harness.tx.message.create).not.toHaveBeenCalled();
    expect(harness.tx.run.create).not.toHaveBeenCalled();
    expect(harness.enqueue).not.toHaveBeenCalled();
  });

  it("stops a chain that has volleyed too many times once the fuse is set", async () => {
    vi.stubEnv("BOT_MESSAGE_MAX_HOPS", "6");
    const harness = deps({
      hopBlocks: [
        { kind: "bot_message_received", fromBotId: "b", fromBotName: "B", text: "hi", hop: 6 },
      ],
    });
    const sent = await messageBot(
      harness.deps,
      { ...run, sourceMessageId: "message-source" },
      sender,
      { bot_id: "bot-target", message: "again" },
    );
    expect(sent.ok).toBe(false);
    expect(harness.tx.run.create).not.toHaveBeenCalled();
  });

  it("allows a final result back through after the request hop limit", async () => {
    vi.stubEnv("BOT_MESSAGE_MAX_HOPS", "6");
    const harness = deps({
      hopBlocks: [
        {
          kind: "bot_message_received",
          fromBotId: "bot-target",
          fromBotName: "Analyst",
          text: "please finish",
          hop: 6,
          intent: "request",
          returnToMessageId: "message-request",
        },
      ],
    });
    const sent = await messageBot(
      harness.deps,
      { ...run, sourceMessageId: "message-source" },
      sender,
      { bot_id: "bot-target", message: "finished", intent: "result" },
      { returnFrom: "ended" },
    );
    expect(sent.ok).toBe(true);
    // The Space's lock, then both thread rows.
    expect(harness.tx.$queryRaw).toHaveBeenCalledTimes(3);
    expect(harness.tx.message.create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          replyToMessageId: "message-request",
          blocks: expect.arrayContaining([expect.objectContaining({ intent: "result" })]),
        }),
      }),
    );
  });

  it("does not inherit a request reply link when messaging another bot", async () => {
    const harness = deps({
      bots: [
        { id: "bot-target", name: "Analyst", title: "", thread: { id: "thread-target" } },
        { id: "bot-other", name: "Writer", title: "", thread: { id: "thread-other" } },
      ],
      hopBlocks: [
        {
          kind: "bot_message_received",
          fromBotId: "bot-target",
          fromBotName: "Analyst",
          text: "check Gmail",
          hop: 1,
          intent: "request",
          returnToMessageId: "message-request",
        },
      ],
    });

    await messageBot(harness.deps, { ...run, sourceMessageId: "message-source" }, sender, {
      bot_id: "bot-other",
      message: "unrelated update",
      intent: "fyi",
    });

    expect(harness.tx.message.create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ replyToMessageId: undefined }),
      }),
    );
  });

  it("does not inherit a request reply link for an FYI to the requester", async () => {
    const harness = deps({
      hopBlocks: [
        {
          kind: "bot_message_received",
          fromBotId: "bot-target",
          fromBotName: "Analyst",
          text: "check Gmail",
          hop: 1,
          intent: "request",
          returnToMessageId: "message-request",
        },
      ],
    });

    await messageBot(harness.deps, { ...run, sourceMessageId: "message-source" }, sender, {
      bot_id: "bot-target",
      message: "unrelated update",
      intent: "fyi",
    });

    expect(harness.tx.message.create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ replyToMessageId: undefined }),
      }),
    );
  });

  it("does not exempt a terminal reply to another terminal reply", async () => {
    vi.stubEnv("BOT_MESSAGE_MAX_HOPS", "6");
    const harness = deps({
      hopBlocks: [
        {
          kind: "bot_message_received",
          fromBotId: "bot-target",
          fromBotName: "Analyst",
          text: "finished",
          hop: 6,
          intent: "result",
        },
      ],
    });
    const sent = await messageBot(
      harness.deps,
      { ...run, sourceMessageId: "message-source" },
      sender,
      { bot_id: "bot-target", message: "acknowledged", intent: "result" },
      { returnFrom: "ended" },
    );
    expect(sent.ok).toBe(false);
    expect(harness.tx.run.create).not.toHaveBeenCalled();
  });

  it("does not let a result label bypass the hop limit toward an unrelated bot", async () => {
    vi.stubEnv("BOT_MESSAGE_MAX_HOPS", "6");
    const harness = deps({
      bots: [
        { id: "bot-target", name: "Analyst", title: "", thread: { id: "thread-target" } },
        { id: "bot-other", name: "Writer", title: "", thread: { id: "thread-other" } },
      ],
      hopBlocks: [
        {
          kind: "bot_message_received",
          fromBotId: "bot-target",
          fromBotName: "Coordinator",
          text: "please finish",
          hop: 6,
          intent: "request",
        },
      ],
    });
    const sent = await messageBot(
      harness.deps,
      { ...run, sourceMessageId: "message-source" },
      sender,
      { bot_id: "bot-other", message: "keep going", intent: "result" },
    );
    expect(sent.ok).toBe(false);
    expect(harness.tx.run.create).not.toHaveBeenCalled();
  });

  it("keeps model-supplied status updates subject to the hop limit", async () => {
    vi.stubEnv("BOT_MESSAGE_MAX_HOPS", "6");
    const harness = deps({
      hopBlocks: [
        {
          kind: "bot_message_received",
          fromBotId: "bot-target",
          fromBotName: "Coordinator",
          text: "please finish",
          hop: 6,
          intent: "request",
        },
      ],
    });
    const sent = await messageBot(
      harness.deps,
      { ...run, sourceMessageId: "message-source" },
      sender,
      { bot_id: "bot-target", message: "still working", intent: "status" },
    );
    expect(sent.ok).toBe(false);
  });

  it("refuses the next hop past the default six-hop fuse", async () => {
    const harness = deps({
      hopBlocks: [
        { kind: "bot_message_received", fromBotId: "b", fromBotName: "B", text: "hi", hop: 6 },
      ],
    });
    const sent = await messageBot(
      harness.deps,
      { ...run, sourceMessageId: "message-source" },
      sender,
      { bot_id: "bot-target", message: "again" },
    );
    expect(sent.ok).toBe(false);
    expect(harness.tx.run.create).not.toHaveBeenCalled();
  });

  it("keeps chains going past six hops when BOT_MESSAGE_MAX_HOPS=0 opts out", async () => {
    vi.stubEnv("BOT_MESSAGE_MAX_HOPS", "0");
    const harness = deps({
      hopBlocks: [
        { kind: "bot_message_received", fromBotId: "b", fromBotName: "B", text: "hi", hop: 100 },
      ],
    });
    const sent = await messageBot(
      harness.deps,
      { ...run, sourceMessageId: "message-source" },
      sender,
      { bot_id: "bot-target", message: "again" },
    );
    expect(sent.ok).toBe(true);
  });

  it("refuses a bot_id and confirm_name that name different bots", async () => {
    const harness = deps({
      bots: [
        { id: "bot-target", name: "Analyst", thread: { id: "thread-target" } },
        { id: "bot-other", name: "Editor", thread: { id: "thread-other" } },
      ],
    });
    const sent = await messageBot(harness.deps, run, sender, {
      bot_id: "bot-target",
      confirm_name: "Editor",
      message: "chart the q3 numbers",
    });

    expect(sent).toEqual({
      ok: false,
      error: "bot_id and confirm_name do not match the same bot",
    });
    expect(harness.tx.run.create).not.toHaveBeenCalled();
    expect(harness.enqueue).not.toHaveBeenCalled();
  });

  it("keeps a person-started chain going", async () => {
    const harness = deps({
      hopBlocks: [
        { kind: "bot_message_received", fromBotId: "b", fromBotName: "B", text: "hi", hop: 1 },
      ],
    });
    const sent = await messageBot(
      harness.deps,
      { ...run, sourceMessageId: "message-source" },
      sender,
      { bot_id: "bot-target", message: "carry on" },
    );
    expect(sent.ok).toBe(true);
  });
});

describe("declining another bot's message", () => {
  const received = (overrides: Record<string, unknown> = {}) => ({
    kind: "bot_message_received",
    fromBotId: "bot-target",
    fromBotName: "Analyst",
    text: "deploy the VPS",
    hop: 1,
    intent: "request",
    ...overrides,
  });
  const owner = { id: "bot-owner", name: "Owner", title: "", thread: { id: "thread-owner" } };
  const declineRun = { ...run, sourceMessageId: "message-source" };

  /** Every block written to a message in the harness's transaction. */
  const createdBlocks = (tx: { message: { create: { mock: { calls: unknown[][] } } } }) =>
    tx.message.create.mock.calls.flatMap(
      (call) =>
        (call[0] as { data: { blocks: Array<{ kind?: string; text?: string; intent?: string }> } })
          .data.blocks,
    );

  it("sends one result line to the waker that names the owner, and the automatic return then sends nothing", async () => {
    const harness = deps({
      hopBlocks: [received()],
      bots: [
        { id: "bot-target", name: "Analyst", title: "", thread: { id: "thread-target" } },
        owner,
      ],
    });
    const declined = await declineBotMessage(harness.deps, declineRun, sender, {
      reason: "deploys the VPS",
      owner_bot_id: "bot-owner",
      deliveryKey: "effect-decline",
    });
    expect(declined).toMatchObject({ ok: true, botId: "bot-target", owner: { id: "bot-owner" } });
    expect(harness.enqueue).toHaveBeenCalledOnce();
    const wakeBlocks = createdBlocks(harness.tx);
    expect(wakeBlocks).toContainEqual(
      expect.objectContaining({
        kind: "bot_message_sent",
        intent: "result",
        text: "Declined, outside my area: deploys the VPS. Ask Owner (id: bot-owner), whose description covers it.",
      }),
    );

    // The decline is this run's answer, so the automatic return of its final reply is skipped.
    const sentDecline = wakeBlocks.filter((block) => block.kind === "bot_message_sent");
    vi.mocked(harness.deps.prisma.message.findMany).mockResolvedValue([
      { blocks: sentDecline },
    ] as never);
    await expect(
      returnBotMessageOutcome(harness.deps, declineRun, sender, "I cannot do this."),
    ).resolves.toBe(true);
    expect(harness.enqueue).toHaveBeenCalledOnce();
  });

  it("says no teammate covers it when no owner is named", async () => {
    const harness = deps({ hopBlocks: [received()] });
    const declined = await declineBotMessage(harness.deps, declineRun, sender, {
      reason: "  it is   about\nbilling  ",
    });
    expect(declined).toMatchObject({ ok: true, owner: undefined });
    const text = createdBlocks(harness.tx).find((block) => block.text?.startsWith("Declined"));
    expect(text?.text).toBe(
      "Declined, outside my area: it is about billing. No teammate's description covers it, so I have not done the work.",
    );
  });

  it("refuses an owner id that is not a teammate, listing the real ones", async () => {
    const harness = deps({
      hopBlocks: [received()],
      bots: [
        { id: "bot-target", name: "Analyst", title: "", thread: { id: "thread-target" } },
        owner,
      ],
    });
    const declined = await declineBotMessage(harness.deps, declineRun, sender, {
      reason: "not mine",
      owner_bot_id: "potato",
    });
    expect(declined).toEqual({
      ok: false,
      error:
        "no bot found with that id or name. Use a bot_id from your teammate list: Analyst (id: bot-target); Owner (id: bot-owner)",
    });
    expect(harness.enqueue).not.toHaveBeenCalled();
  });

  it("refuses to name the waker, or itself, as the owner", async () => {
    const harness = deps({ hopBlocks: [received()] });
    const toWaker = await declineBotMessage(harness.deps, declineRun, sender, {
      reason: "not mine",
      owner_bot_id: "bot-target",
    });
    expect(toWaker).toMatchObject({
      ok: false,
      error: expect.stringContaining("cannot be the owner"),
    });
    const toSelf = await declineBotMessage(harness.deps, declineRun, sender, {
      reason: "not mine",
      owner_bot_id: "bot-sender",
    });
    expect(toSelf).toEqual({ ok: false, error: "a bot cannot name itself as the owner" });
    expect(harness.enqueue).not.toHaveBeenCalled();
  });

  it("refuses an empty reason and a run no bot woke", async () => {
    const harness = deps({ hopBlocks: [received()] });
    await expect(
      declineBotMessage(harness.deps, declineRun, sender, { reason: "  \n " }),
    ).resolves.toEqual({ ok: false, error: "reason is required: one short line" });
    const unwoken = deps();
    await expect(
      declineBotMessage(unwoken.deps, { ...run, sourceMessageId: null }, sender, {
        reason: "not mine",
      }),
    ).resolves.toEqual({
      ok: false,
      error: "this run was not woken by another bot's message",
    });
    expect(harness.enqueue).not.toHaveBeenCalled();
  });

  it("lets the decline through a chain that has reached its hop limit", async () => {
    const harness = deps({ hopBlocks: [received({ hop: 6 })] });
    await expect(
      declineBotMessage(harness.deps, declineRun, sender, { reason: "not mine" }),
    ).resolves.toMatchObject({ ok: true });
    expect(harness.enqueue).toHaveBeenCalledOnce();
  });
});

describe("a decline and its one redirect", () => {
  const owner = { id: "bot-owner", name: "Owner", title: "", thread: { id: "thread-owner" } };
  const target = { id: "bot-target", name: "Analyst", title: "", thread: { id: "thread-target" } };
  const bots = [
    target,
    owner,
    { id: "bot-sender", name: "Researcher", title: "", thread: { id: "thread-sender" } },
  ];
  const request = (hop: number, extra: Record<string, unknown> = {}) => ({
    kind: "bot_message_received",
    fromBotId: "bot-sender",
    fromBotName: "Researcher",
    text: "deploy the VPS",
    hop,
    intent: "request",
    ...extra,
  });
  const wakePrompts = (harness: ReturnType<typeof deps>) =>
    harness.tx.task.create.mock.calls.map(
      (call) => (call[0] as { data: { prompt: string } }).data.prompt,
    );
  const createdBlocks = (tx: { message: { create: { mock: { calls: unknown[][] } } } }) =>
    tx.message.create.mock.calls.flatMap(
      (call) => (call[0] as { data: { blocks: Array<Record<string, unknown>> } }).data.blocks,
    );

  it("delivers the decline at the request's own hop, names the owner, and wakes the requester with a resend", async () => {
    const harness = deps({ hopBlocks: [request(3)], bots });
    const declined = await declineBotMessage(
      harness.deps,
      { ...run, sourceMessageId: "message-request" },
      { id: "bot-target", name: "Analyst" },
      { reason: "deploys are not mine" },
    );
    expect(declined).toMatchObject({ ok: true });
    const received = createdBlocks(harness.tx).find(
      (block) => block.kind === "bot_message_received",
    );
    expect(received).toMatchObject({ hop: 3, intent: "result", declined: {} });
    expect(received).not.toHaveProperty("redirected");
  });

  it("names the owner in the decline and in the requester's wake prompt", async () => {
    const harness = deps({ hopBlocks: [request(2)], bots });
    await declineBotMessage(
      harness.deps,
      { ...run, sourceMessageId: "message-request" },
      { id: "bot-target", name: "Analyst" },
      { reason: "deploys are not mine", owner_bot_id: "bot-owner" },
    );
    const received = createdBlocks(harness.tx).find(
      (block) => block.kind === "bot_message_received",
    );
    expect(received).toMatchObject({
      declined: { ownerBotId: "bot-owner", ownerBotName: "Owner" },
    });
    expect(wakePrompts(harness)).toEqual([
      expect.stringContaining(
        "send the same request once to Owner with message_bot and bot_id bot-owner",
      ),
    ]);
  });

  it("lets the requester resend once to the owner, at the request's hop and not one further", async () => {
    // The request sat at hop 6, the cap. Its resend must still go out, not count as hop 8.
    const decline = {
      kind: "bot_message_received",
      fromBotId: "bot-target",
      fromBotName: "Analyst",
      text: "Declined",
      hop: 6,
      intent: "result",
      declined: { ownerBotId: "bot-owner", ownerBotName: "Owner" },
    };
    const harness = deps({ hopBlocks: [decline], bots });
    const resent = await messageBot(
      harness.deps,
      { ...run, sourceMessageId: "message-decline" },
      { id: "bot-sender", name: "Researcher" },
      { bot_id: "bot-owner", message: "deploy the VPS", intent: "request" },
    );
    expect(resent).toMatchObject({ ok: true, botId: "bot-owner" });
    const received = createdBlocks(harness.tx).find(
      (block) => block.kind === "bot_message_received",
    );
    expect(received).toMatchObject({ hop: 6, redirected: true });
  });

  it("refuses the requester sending the declined request anywhere but the named owner", async () => {
    const decline = {
      kind: "bot_message_received",
      fromBotId: "bot-target",
      fromBotName: "Analyst",
      text: "Declined",
      hop: 2,
      intent: "result",
      declined: { ownerBotId: "bot-owner", ownerBotName: "Owner" },
    };
    const harness = deps({ hopBlocks: [decline], bots });
    const sent = await messageBot(
      harness.deps,
      { ...run, sourceMessageId: "message-decline" },
      { id: "bot-sender", name: "Researcher" },
      { bot_id: "bot-target", message: "again" },
    );
    expect(sent).toMatchObject({ ok: false, error: expect.stringContaining("bot-owner") });
    expect(harness.enqueue).not.toHaveBeenCalled();
  });

  it("refuses the requester messaging any bot when a decline named no teammate", async () => {
    const decline = {
      kind: "bot_message_received",
      fromBotId: "bot-target",
      fromBotName: "Analyst",
      text: "Declined",
      hop: 2,
      intent: "result",
      declined: {},
    };
    const harness = deps({ hopBlocks: [decline], bots });
    const sent = await messageBot(
      harness.deps,
      { ...run, sourceMessageId: "message-decline" },
      { id: "bot-sender", name: "Researcher" },
      { bot_id: "bot-owner", message: "try anyway" },
    );
    expect(sent).toMatchObject({
      ok: false,
      error: expect.stringContaining("tell the user instead"),
    });
    expect(harness.enqueue).not.toHaveBeenCalled();
  });

  it("refuses a second decline that names an owner, and the requester then tells the user", async () => {
    const redirected = request(3, { redirected: true });
    const harness = deps({ hopBlocks: [redirected], bots });
    const withOwner = await declineBotMessage(
      harness.deps,
      { ...run, sourceMessageId: "message-redirect" },
      { id: "bot-owner", name: "Owner" },
      { reason: "still not mine", owner_bot_id: "bot-target" },
    );
    expect(withOwner).toMatchObject({
      ok: false,
      error: expect.stringContaining("already redirected"),
    });
    expect(harness.enqueue).not.toHaveBeenCalled();
  });

  it("marks the answer to a redirected request final, so its requester redirects no further", async () => {
    const redirected = request(3, { redirected: true });
    const harness = deps({ hopBlocks: [redirected], bots });
    const declined = await declineBotMessage(
      harness.deps,
      { ...run, sourceMessageId: "message-redirect" },
      { id: "bot-owner", name: "Owner" },
      { reason: "still not mine" },
    );
    expect(declined).toMatchObject({ ok: true });
    const received = createdBlocks(harness.tx).find(
      (block) => block.kind === "bot_message_received",
    );
    expect(received).toMatchObject({ declined: {}, redirected: true, hop: 3 });
    expect(wakePrompts(harness)).toEqual([
      expect.stringContaining("Tell the user briefly with message_user"),
    ]);
  });

  it("refuses to decline a result, which would send a reply back to its sender", async () => {
    const harness = deps({ hopBlocks: [request(2, { intent: "result" })], bots });
    await expect(
      declineBotMessage(
        harness.deps,
        { ...run, sourceMessageId: "message-result" },
        { id: "bot-target", name: "Analyst" },
        { reason: "not mine" },
      ),
    ).resolves.toEqual({ ok: false, error: "only a request or a question can be declined" });
    expect(harness.enqueue).not.toHaveBeenCalled();
  });
});

describe("hop lookup", () => {
  it("treats a run a person started as the start of a chain", async () => {
    const prisma = { message: { findUnique: vi.fn() } } as unknown as PrismaClient;
    expect(await currentBotMessageHop(prisma, null)).toBe(0);
    expect(prisma.message.findUnique).not.toHaveBeenCalled();
  });

  it("reads the hop back off the message that woke the bot", async () => {
    const prisma = {
      message: {
        findUnique: vi.fn().mockResolvedValue({
          blocks: [
            { kind: "text", text: "noise" },
            { kind: "bot_message_received", fromBotId: "b", fromBotName: "B", text: "x", hop: 3 },
          ],
        }),
      },
    } as unknown as PrismaClient;
    expect(await currentBotMessageHop(prisma, "message-1")).toBe(3);
  });

  it("requires the linked request to target the agent that sent the wake-up", async () => {
    const prisma = {
      message: {
        findUnique: vi.fn().mockResolvedValue({
          blocks: [
            {
              kind: "bot_message_received",
              fromBotId: "requester",
              fromBotName: "Requester",
              text: "work on this",
              intent: "result",
              returnToMessageId: "request-message",
            },
          ],
          replyTo: {
            id: "different-message",
            blocks: [
              {
                kind: "bot_message_sent",
                toBotId: "other-agent",
                toBotName: "Other agent",
                text: "work on this",
                intent: "request",
              },
            ],
          },
        }),
      },
    } as unknown as PrismaClient;

    await expect(loadBotMessageContext(prisma, "message-source")).resolves.toMatchObject({
      repliesToRequest: false,
    });
  });

  it.each([
    ["result", true],
    ["status", true],
    ["fyi", true],
    ["request", false],
    ["question", false],
    [undefined, false],
  ])("classifies a linked %s message as a returned answer: %s", async (intent, expected) => {
    const prisma = {
      message: {
        findUnique: vi.fn().mockResolvedValue({
          blocks: [
            {
              kind: "bot_message_received",
              fromBotId: "requester",
              fromBotName: "Requester",
              text: "work on this",
              intent,
              returnToMessageId: "return-echo",
            },
          ],
          replyTo: {
            id: "request-message",
            blocks: [
              {
                kind: "bot_message_sent",
                toBotId: "requester",
                toBotName: "Requester",
                text: "work on this",
                intent: "request",
              },
            ],
          },
        }),
      },
    } as unknown as PrismaClient;

    await expect(loadBotMessageContext(prisma, "message-source")).resolves.toMatchObject({
      repliesToRequest: expected,
    });
  });
});

describe("hardening", () => {
  it("does not deliver twice when the tool call is re-executed", async () => {
    const harness = deps({ alreadyDelivered: { id: "message-1" } });
    const sent = await messageBot(harness.deps, run, sender, {
      bot_id: "bot-target",
      message: "chart it",
      deliveryKey: "call-1",
    });

    expect(sent).toMatchObject({ ok: true, replayed: true, botId: "bot-target" });
    expect(harness.tx.run.create).not.toHaveBeenCalled();
    expect(harness.enqueue).not.toHaveBeenCalled();
  });

  it("stamps the delivery so a retry can recognise it", async () => {
    const harness = deps();
    await messageBot(harness.deps, run, sender, {
      bot_id: "bot-target",
      message: "chart it",
      deliveryKey: "call-1",
    });
    expect(harness.tx.message.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ clientNonce: "bot-message:call-1" }),
      }),
    );
  });

  it("still delivers when the caller supplies no delivery key", async () => {
    const harness = deps();
    const sent = await messageBot(harness.deps, run, sender, {
      bot_id: "bot-target",
      message: "chart it",
    });
    expect(sent.ok).toBe(true);
    expect(harness.tx.run.create).toHaveBeenCalled();
  });

  it("does not deliver to a bot archived while the message was being sent", async () => {
    const harness = deps({ targetArchived: true });
    const sent = await messageBot(harness.deps, run, sender, {
      bot_id: "bot-target",
      message: "chart it",
    });
    expect(sent).toMatchObject({ ok: false });
    expect(harness.tx.run.create).not.toHaveBeenCalled();
    expect(harness.enqueue).not.toHaveBeenCalled();
  });

  it("treats a delivery-key unique conflict as a replay", async () => {
    const harness = deps({ uniqueConflictOnCommit: true });
    // After both retries miss and the loser hits P2002, the winner is visible.
    (harness.deps.prisma.message.findUnique as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: "message-winner",
    });

    const sent = await messageBot(harness.deps, run, sender, {
      bot_id: "bot-target",
      message: "chart it",
      deliveryKey: "call-1",
    });

    expect(sent).toMatchObject({ ok: true, replayed: true, botId: "bot-target" });
    expect(harness.enqueue).not.toHaveBeenCalled();
    expect(harness.notify).not.toHaveBeenCalled();
  });

  it("retries a serialization conflict without dropping the delivery", async () => {
    const harness = deps({ transactionConflictOnce: true });
    const sent = await messageBot(harness.deps, run, sender, {
      bot_id: "bot-target",
      message: "chart it",
    });
    expect(sent.ok).toBe(true);
    expect(harness.deps.prisma.$transaction).toHaveBeenCalledTimes(2);
    // The retried delivery keeps the thread-lock budget.
    expect(harness.deps.prisma.$transaction).toHaveBeenLastCalledWith(expect.any(Function), {
      timeout: 20_000,
    });
    expect(harness.enqueue).toHaveBeenCalledOnce();
  });
});

describe("automatic outcome return", () => {
  it("routes a delegated run's final text back to its coordinator", async () => {
    const harness = deps({
      hopBlocks: [
        {
          kind: "bot_message_received",
          fromBotId: "bot-target",
          fromBotName: "Coordinator",
          text: "research this",
          hop: 1,
          intent: "request",
          returnToMessageId: "message-request",
        },
      ],
    });
    const returned = await returnBotMessageOutcome(
      harness.deps,
      { ...run, sourceMessageId: "message-source" },
      sender,
      "The answer is 42.",
    );
    expect(returned).toBe(true);
    expect(harness.tx.run.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ trigger: "bot_message" }) }),
    );
    expect(harness.tx.run.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: { in: ["completed", "failed", "cancelled"] },
        }),
      }),
    );
    expect(harness.enqueue).toHaveBeenCalledOnce();
    expect(harness.deps.prisma.run.updateMany).toHaveBeenCalledWith({
      where: {
        id: run.id,
        status: { in: ["completed", "failed", "cancelled"] },
        botOutcomeReturnedAt: null,
      },
      data: { botOutcomeReturnedAt: expect.any(Date) },
    });
  });

  it("still returns a final result after an interim status update", async () => {
    const harness = deps({
      hopBlocks: [
        {
          kind: "bot_message_received",
          fromBotId: "bot-target",
          fromBotName: "Coordinator",
          text: "research this",
          hop: 1,
          intent: "request",
          returnToMessageId: "message-request",
        },
      ],
    });
    vi.mocked(harness.deps.prisma.message.findMany).mockResolvedValue([
      {
        blocks: [
          {
            kind: "bot_message_sent",
            toBotId: "bot-target",
            toBotName: "Coordinator",
            text: "still looking",
            hop: 2,
            intent: "status",
          },
        ],
      },
    ] as never);

    const returned = await returnBotMessageOutcome(
      harness.deps,
      { ...run, sourceMessageId: "message-source" },
      sender,
      "The answer is 42.",
    );

    expect(returned).toBe(true);
    expect(harness.enqueue).toHaveBeenCalledOnce();
  });

  it("skips the automatic return when a result was already sent", async () => {
    const harness = deps({
      hopBlocks: [
        {
          kind: "bot_message_received",
          fromBotId: "bot-target",
          fromBotName: "Coordinator",
          text: "research this",
          hop: 1,
          intent: "request",
          returnToMessageId: "message-request",
        },
      ],
    });
    vi.mocked(harness.deps.prisma.message.findMany).mockResolvedValue([
      {
        blocks: [
          {
            kind: "bot_message_sent",
            toBotId: "bot-target",
            toBotName: "Coordinator",
            text: "done",
            hop: 2,
            intent: "result",
          },
        ],
      },
    ] as never);

    const returned = await returnBotMessageOutcome(
      harness.deps,
      { ...run, sourceMessageId: "message-source" },
      sender,
      "The answer is 42.",
    );

    expect(returned).toBe(true);
    expect(harness.enqueue).not.toHaveBeenCalled();
    expect(harness.deps.prisma.run.updateMany).toHaveBeenCalled();
  });

  it("counts the outcome as returned once the requesting bot is archived", async () => {
    const harness = deps({
      requesterArchived: true,
      hopBlocks: [
        {
          kind: "bot_message_received",
          fromBotId: "bot-target",
          fromBotName: "Coordinator",
          text: "research this",
          hop: 1,
          intent: "request",
          returnToMessageId: "message-request",
        },
      ],
    });

    const returned = await returnBotMessageOutcome(
      harness.deps,
      { ...run, sourceMessageId: "message-source" },
      sender,
      "The answer is 42.",
    );

    expect(returned).toBe(true);
    expect(harness.deps.prisma.bot.findFirst).toHaveBeenCalledWith({
      where: { id: "bot-target", spaceId: run.spaceId, archivedAt: null },
      select: { id: true },
    });
    expect(harness.enqueue).not.toHaveBeenCalled();
    expect(harness.deps.prisma.run.updateMany).toHaveBeenCalledWith({
      where: {
        id: run.id,
        status: { in: ["completed", "failed", "cancelled"] },
        botOutcomeReturnedAt: null,
      },
      data: { botOutcomeReturnedAt: expect.any(Date) },
    });
  });
});

describe("waiting on the user", () => {
  const delegated = {
    ...run,
    sourceMessageId: "message-source",
    trigger: "bot_message",
  };
  const request = {
    kind: "bot_message_received",
    fromBotId: "bot-target",
    fromBotName: "Coordinator",
    text: "research this",
    hop: 6,
    intent: "request",
    returnToMessageId: "message-request",
  };

  it("tells the requesting bot right away, even at the hop limit", async () => {
    const harness = deps({ hopBlocks: [request] });

    await reportBotMessageWait(harness.deps, delegated, sender, "Which city?", "attempt-1");

    expect(harness.tx.run.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: "waiting_input" }),
      }),
    );
    expect(harness.tx.message.create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          threadId: "thread-target",
          clientNonce: "bot-message:waiting:attempt-1",
          blocks: expect.arrayContaining([
            expect.objectContaining({
              intent: "status",
              text: expect.stringContaining("Which city?"),
            }),
          ]),
        }),
      }),
    );
    expect(harness.enqueue).toHaveBeenCalledOnce();
  });

  it("says nothing when no bot is waiting on the run", async () => {
    const harness = deps({ hopBlocks: [{ ...request, intent: "fyi" }] });

    await reportBotMessageWait(
      harness.deps,
      { ...delegated, trigger: "user" },
      sender,
      "Which city?",
      "attempt-1",
    );
    await reportBotMessageWait(harness.deps, delegated, sender, "Which city?", "attempt-2");

    expect(harness.tx.run.create).not.toHaveBeenCalled();
  });
});
