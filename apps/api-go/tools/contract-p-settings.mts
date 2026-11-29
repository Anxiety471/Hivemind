/**
 * Lane P: the DB-only settings leftovers — memory.roamer/setRoamer (here), then
 * memory.systemPrompt/setSystemPrompt, approvalRules.remove, pages.get, threads.helperGet and
 * usage.breakdown.
 *
 * The roamer cases drive the two JSON columns through readJsonColumn's contract: a value the
 * schema accepts keeps only its declared keys, a value it refuses answers [] (never a 500), and a
 * row outside the schema's own bounds (an interval of 5 minutes) fails the whole call. The
 * database comparison reads the columns verbatim, so both sides must store identical JSON.
 */
import { rm, writeFile } from "node:fs/promises";
import { EncryptedSecretStore } from "../../../packages/adapters/src/secrets/secrets.js";
import type { Case, Seeded } from "./contract.mts";
import { CONTRACT_ENCRYPTION_KEY } from "./contract-key.mts";

type System = any;

const FIXED = new Date("2026-01-02T03:04:05.000Z");
const LATER = new Date("2026-03-01T00:00:00.000Z");

export function lanePSettingsCases(system: System): Case[] {
  const roamer =
    (data: Record<string, unknown>) =>
    async (seeded: Seeded) => {
      await system.memoryRoamerSettings.create({ data: { userId: seeded.userId, ...data } });
    };
  return [
    { name: "p-roamer-absent", procedure: "memory.roamer", input: {} },
    {
      name: "p-roamer-stored",
      procedure: "memory.roamer",
      input: {},
      seed: roamer({
        enabled: true,
        intervalMinutes: 90,
        lastRunAt: FIXED,
        lastError: "boom",
        lastChanges: 4,
        lastModel: "openai/gpt",
        lastFailures: [
          { kind: "bot", id: "f1", name: "Bot", error: "e", extra: "stripped" },
          { kind: "shared", id: "f2", name: "Shared", error: "e2" },
        ],
        lastReport: [
          {
            kind: "skills",
            id: "s1",
            name: "Skills",
            status: "ok",
            model: "openai/gpt",
            inputHash: "hash",
            changes: [
              {
                command: "memory.write",
                scope: "user",
                path: "A.md",
                action: "write",
                beforeBytes: 0,
                afterBytes: 9,
                created: true,
                extra: 1,
              },
              { scope: "bot", path: "MEMORY.md", action: "append", beforeBytes: 4, afterBytes: 12 },
            ],
            checkedAt: "2026-01-02T03:04:05.000Z",
            junk: true,
          },
          { kind: "bot", id: "b1", name: "Bot", status: "failed", error: "nope", changes: [], checkedAt: "2026-01-02T03:04:05.000Z" },
        ],
        retryAt: LATER,
        retryAttempt: 2,
      }),
    },
    {
      name: "p-roamer-json-fallback",
      procedure: "memory.roamer",
      input: {},
      seed: roamer({
        enabled: false,
        lastFailures: { not: "an array" },
        lastReport: [{ kind: "bogus" }, { kind: "bot", id: "b", name: "n", status: "ok", changes: [], checkedAt: "x" }],
      }),
    },
    {
      name: "p-roamer-output-invalid-interval",
      procedure: "memory.roamer",
      input: {},
      seed: roamer({ enabled: true, intervalMinutes: 5 }),
    },
    {
      name: "p-roamer-output-invalid-counter",
      procedure: "memory.roamer",
      input: {},
      seed: roamer({ enabled: true, retryAttempt: -1 }),
    },
    {
      name: "p-set-roamer-create-default-interval",
      procedure: "memory.setRoamer",
      input: { enabled: true },
    },
    {
      name: "p-set-roamer-create-min-interval",
      procedure: "memory.setRoamer",
      input: { enabled: false, intervalMinutes: 15 },
    },
    {
      name: "p-set-roamer-max-interval",
      procedure: "memory.setRoamer",
      input: { enabled: true, intervalMinutes: 10080 },
    },
    {
      name: "p-set-roamer-update-keeps-the-last-pass",
      procedure: "memory.setRoamer",
      input: { enabled: false, intervalMinutes: 15 },
      seed: roamer({
        enabled: true,
        intervalMinutes: 60,
        lastRunAt: FIXED,
        lastError: "kept",
        lastChanges: 3,
        lastModel: "openai/gpt",
        lastFailures: [{ kind: "bot", id: "f1", name: "Bot", error: "e" }],
        lastReport: [],
        retryAt: LATER,
        retryAttempt: 3,
      }),
    },
    {
      name: "p-set-roamer-unknown-keys-stripped",
      procedure: "memory.setRoamer",
      input: { enabled: true, extra: "x" },
    },
    { name: "p-set-roamer-invalid-missing-enabled", procedure: "memory.setRoamer", input: { intervalMinutes: 15 } },
    { name: "p-set-roamer-invalid-enabled-type", procedure: "memory.setRoamer", input: { enabled: "no" } },
    { name: "p-set-roamer-invalid-below-min", procedure: "memory.setRoamer", input: { enabled: true, intervalMinutes: 14 } },
    { name: "p-set-roamer-invalid-above-max", procedure: "memory.setRoamer", input: { enabled: true, intervalMinutes: 10081 } },
    { name: "p-set-roamer-invalid-fraction", procedure: "memory.setRoamer", input: { enabled: true, intervalMinutes: 15.5 } },
    { name: "p-set-roamer-invalid-null", procedure: "memory.setRoamer", input: null },
    { name: "p-set-roamer-invalid-no-input", procedure: "memory.setRoamer", input: undefined },
    ...systemPromptCases(system),
    ...approvalRemoveCases(system),
    ...pageGetCases(system),
    ...helperGetCases(system),
    ...breakdownCases(system),
    ...healthCases(),
    ...messagingStatusCases(system),
  ];
}

function messagingStatusCases(system: System): Case[] {
  return [
    { name: "p-messaging-status-empty", procedure: "messaging.status", input: {} },
    {
      name: "p-messaging-status-identity-with-bot",
      procedure: "messaging.status",
      input: {},
      seed: async (seeded: Seeded) => {
        await system.bot.create({
          data: {
            id: "p-messaging-status-bot",
            spaceId: seeded.spaces[0],
            userId: seeded.userId,
            name: "Linked bot",
            color: "blue",
          },
        });
        await system.messagingIdentity.create({
          data: {
            id: "p-messaging-status-identity",
            userId: seeded.userId,
            spaceId: seeded.spaces[0],
            provider: "telegram",
            address: "424242",
            botId: "p-messaging-status-bot",
          },
        });
      },
    },
    {
      name: "p-messaging-status-identity-without-bot-row",
      procedure: "messaging.status",
      input: {},
      seed: async (seeded: Seeded) => {
        await system.messagingIdentity.create({
          data: {
            id: "p-messaging-status-dangling",
            userId: seeded.userId,
            spaceId: seeded.spaces[0],
            provider: "slack",
            address: "U123",
            botId: "p-messaging-status-gone-bot",
          },
        });
      },
    },
    {
      name: "p-messaging-status-ignores-another-users-identity",
      procedure: "messaging.status",
      input: {},
      seed: async (seeded: Seeded) => {
        await system.user.create({
          data: {
            id: `${seeded.userId}-other`,
            name: "Other",
            email: `${seeded.userId}-other@example.test`,
            emailVerified: true,
          },
        });
        await system.messagingIdentity.create({
          data: {
            id: "p-messaging-status-other",
            userId: `${seeded.userId}-other`,
            spaceId: seeded.spaces[0],
            provider: "slack",
            address: "UOTHER",
            botId: "p-messaging-status-other-bot",
          },
        });
      },
    },
  ];
}

function healthCases(): Case[] {
  return [
    { name: "p-health-anonymous", procedure: "health", input: {}, anonymous: true },
    { name: "p-health-signed-in", procedure: "health", input: {} },
    {
      // The TypeScript /rpc middleware resolves the session's membership for every request
      // before dispatch (app.ts:1119-1126); a space header with no membership makes
      // requireMembership throw IsolationError, which actorFromMembership turns into a null
      // actor (app.ts:1339-1347), so health still answers 200 with the actor ignored.
      name: "p-health-stale-space-header",
      procedure: "health",
      input: {},
      staleSpace: true,
    },
  ];
}

function breakdownCases(system: System): Case[] {
  // One base for the run; each side seeds the same instants, so both read the same buckets.
  const base = Date.now();
  const at = (msAgo: number) => new Date(base - msAgo);
  const usageRow = async (
    seeded: Seeded,
    id: string,
    createdAt: Date,
    extra: Record<string, unknown> = {},
  ) => {
    await system.usageRecord.create({
      data: {
        id: `${seeded.userId}-${id}`,
        spaceId: seeded.spaces[0],
        userId: seeded.userId,
        provider: "openai",
        model: "gpt",
        createdAt,
        ...extra,
      },
    });
  };
  const liveBot = async (seeded: Seeded, id: string) => {
    await system.bot.create({
      data: { id, spaceId: seeded.spaces[0], userId: seeded.userId, name: "Spender", color: "blue" },
    });
  };
  return [
    { name: "p-usage-breakdown-empty", procedure: "usage.breakdown", input: { range: "7d" } },
    {
      name: "p-usage-breakdown-today",
      procedure: "usage.breakdown",
      input: { range: "today" },
      seed: async (seeded: Seeded) => {
        await liveBot(seeded, "p-usage-breakdown-today-bot");
        await usageRow(seeded, "u1", at(60_000), {
          inputTokens: 10,
          outputTokens: 5,
          totalTokens: 15,
          costUsd: 0.25,
          botId: "p-usage-breakdown-today-bot",
          runId: "p-usage-breakdown-today-run",
        });
        await usageRow(seeded, "u2", at(120_000), {
          inputTokens: 20,
          outputTokens: 10,
          totalTokens: 30,
          costUsd: 0.5,
          botId: "p-usage-breakdown-today-bot",
          runId: "p-usage-breakdown-today-run",
        });
      },
    },
    {
      name: "p-usage-breakdown-default-30d",
      procedure: "usage.breakdown",
      input: {},
      seed: async (seeded: Seeded) => {
        await usageRow(seeded, "u1", at(2 * 86_400_000), { inputTokens: 1, outputTokens: 1, totalTokens: 2, costUsd: 0.5 });
        await usageRow(seeded, "u2", at(8 * 86_400_000), { inputTokens: 2, outputTokens: 2, totalTokens: 4, costUsd: 0.5 });
        await usageRow(seeded, "u3", at(40 * 86_400_000), { inputTokens: 4, outputTokens: 4, totalTokens: 8, costUsd: 0.5 });
      },
    },
    {
      name: "p-usage-breakdown-7d-gaps",
      procedure: "usage.breakdown",
      input: { range: "7d" },
      seed: async (seeded: Seeded) => {
        await usageRow(seeded, "u1", at(1 * 86_400_000), { inputTokens: 1, outputTokens: 1, totalTokens: 2, costUsd: 0.5 });
        await usageRow(seeded, "u2", at(6 * 86_400_000), { inputTokens: 2, outputTokens: 2, totalTokens: 4, costUsd: 0.5 });
      },
    },
    {
      name: "p-usage-breakdown-all-months",
      procedure: "usage.breakdown",
      input: { range: "all" },
      seed: async (seeded: Seeded) => {
        await usageRow(seeded, "u1", new Date(Date.UTC(2022, 0, 5, 12)), { inputTokens: 1, outputTokens: 1, totalTokens: 2, costUsd: 0.5 });
        await usageRow(seeded, "u2", new Date(Date.UTC(2022, 1, 10, 12)), { inputTokens: 2, outputTokens: 2, totalTokens: 4, costUsd: 0.5 });
        await usageRow(seeded, "u3", new Date(Date.UTC(2022, 2, 20, 12)), { inputTokens: 4, outputTokens: 4, totalTokens: 8, costUsd: 0.5 });
      },
    },
    {
      name: "p-usage-breakdown-all-short",
      procedure: "usage.breakdown",
      input: { range: "all" },
      seed: async (seeded: Seeded) => {
        await usageRow(seeded, "u1", at(3_600_000), { inputTokens: 1, outputTokens: 1, totalTokens: 2, costUsd: 0.5 });
        await usageRow(seeded, "u2", at(86_400_000), { inputTokens: 2, outputTokens: 2, totalTokens: 4, costUsd: 0.5 });
      },
    },
    {
      name: "p-usage-breakdown-all-daily-gaps",
      procedure: "usage.breakdown",
      input: { range: "all" },
      seed: async (seeded: Seeded) => {
        await usageRow(seeded, "u1", at(20 * 86_400_000), { inputTokens: 1, outputTokens: 1, totalTokens: 2, costUsd: 0.5 });
        await usageRow(seeded, "u2", at(60_000), { inputTokens: 2, outputTokens: 2, totalTokens: 4, costUsd: 0.5 });
      },
    },
    {
      name: "p-usage-breakdown-filters-model",
      procedure: "usage.breakdown",
      input: { range: "7d", provider: "anthropic", model: "claude" },
      seed: async (seeded: Seeded) => {
        await usageRow(seeded, "u1", at(3_600_000), { inputTokens: 1, outputTokens: 1, totalTokens: 2, costUsd: 0.5 });
        await usageRow(seeded, "u2", at(7_200_000), {
          provider: "anthropic",
          model: "claude",
          inputTokens: 2,
          outputTokens: 2,
          totalTokens: 4,
          costUsd: 0.5,
        });
        await usageRow(seeded, "u3", at(10_800_000), {
          provider: "anthropic",
          model: "claude",
          inputTokens: 4,
          outputTokens: 4,
          totalTokens: 8,
          costUsd: 0.5,
        });
      },
    },
    {
      name: "p-usage-breakdown-filter-bot",
      procedure: "usage.breakdown",
      input: { range: "7d", botId: "p-usage-breakdown-filter-bot-a" },
      seed: async (seeded: Seeded) => {
        await liveBot(seeded, "p-usage-breakdown-filter-bot-a");
        await liveBot(seeded, "p-usage-breakdown-filter-bot-b");
        await usageRow(seeded, "u1", at(3_600_000), {
          inputTokens: 1,
          outputTokens: 1,
          totalTokens: 2,
          costUsd: 0.5,
          botId: "p-usage-breakdown-filter-bot-a",
        });
        await usageRow(seeded, "u2", at(7_200_000), {
          inputTokens: 2,
          outputTokens: 2,
          totalTokens: 4,
          costUsd: 0.5,
          botId: "p-usage-breakdown-filter-bot-b",
        });
      },
    },
    {
      name: "p-usage-breakdown-incomplete-figures",
      procedure: "usage.breakdown",
      input: { range: "7d" },
      seed: async (seeded: Seeded) => {
        await liveBot(seeded, "p-usage-breakdown-incomplete-bot");
        await usageRow(seeded, "u1", at(3_600_000), {
          inputTokens: 1,
          botId: "p-usage-breakdown-incomplete-bot",
          runId: "p-usage-breakdown-incomplete-run",
        });
        await usageRow(seeded, "u2", at(7_200_000), {
          inputTokens: 2,
          outputTokens: 2,
          totalTokens: 4,
          costUsd: 0.5,
          botId: "p-usage-breakdown-incomplete-bot",
          runId: "p-usage-breakdown-incomplete-run",
        });
      },
    },
    {
      name: "p-usage-breakdown-deleted-bot",
      procedure: "usage.breakdown",
      input: { range: "7d" },
      seed: async (seeded: Seeded) => {
        await system.botDeletion.create({
          data: {
            id: "p-usage-breakdown-gone-bot",
            spaceId: seeded.spaces[0],
            name: "Gone bot",
            deletedByUserId: seeded.userId,
            memoriesPreserved: false,
          },
        });
        await usageRow(seeded, "u1", at(3_600_000), {
          inputTokens: 1,
          outputTokens: 1,
          totalTokens: 2,
          costUsd: 0.5,
          botId: "p-usage-breakdown-gone-bot",
        });
      },
    },
    {
      name: "p-usage-breakdown-excludes-other-space-and-user",
      procedure: "usage.breakdown",
      input: { range: "7d" },
      seed: async (seeded: Seeded) => {
        await system.user.create({
          data: {
            id: `${seeded.userId}-other`,
            name: "Other",
            email: `${seeded.userId}-other@example.test`,
            emailVerified: true,
          },
        });
        await usageRow(seeded, "own", at(3_600_000), { inputTokens: 1, outputTokens: 1, totalTokens: 2, costUsd: 0.5 });
        await system.usageRecord.create({
          data: {
            id: `${seeded.userId}-other-space`,
            spaceId: seeded.spaces[1],
            userId: seeded.userId,
            provider: "openai",
            model: "gpt",
            inputTokens: 100,
            createdAt: at(3_600_000),
          },
        });
        await system.usageRecord.create({
          data: {
            id: `${seeded.userId}-other-user`,
            spaceId: seeded.spaces[0],
            userId: `${seeded.userId}-other`,
            provider: "openai",
            model: "gpt",
            inputTokens: 100,
            createdAt: at(3_600_000),
          },
        });
      },
    },
    {
      name: "p-usage-breakdown-timezone",
      procedure: "usage.breakdown",
      input: { range: "all" },
      seed: async (seeded: Seeded) => {
        await system.user.update({ where: { id: seeded.userId }, data: { timezone: "Asia/Tokyo" } });
        // 16:00 UTC three days ago: Tokyo already calls it the next day.
        const day = 86_400_000;
        const utcMidnight = base - (base % day);
        await usageRow(seeded, "u1", new Date(utcMidnight - 3 * day + 16 * 3_600_000), {
          inputTokens: 1,
          outputTokens: 1,
          totalTokens: 2,
          costUsd: 0.5,
        });
      },
    },
    // User.timezone is a plain nullable string with no check; a legacy or hand-written value that
    // Intl rejects reads as UTC in TypeScript (validTimezoneOrUtc), and its SQL sees "UTC" rather
    // than the raw name.
    {
      name: "p-usage-breakdown-timezone-empty",
      procedure: "usage.breakdown",
      input: { range: "all" },
      seed: async (seeded: Seeded) => {
        await system.user.update({ where: { id: seeded.userId }, data: { timezone: "" } });
        const day = 86_400_000;
        const utcMidnight = base - (base % day);
        await usageRow(seeded, "u1", new Date(utcMidnight + 16 * 3_600_000), {
          inputTokens: 1,
          outputTokens: 1,
          totalTokens: 2,
          costUsd: 0.5,
        });
      },
    },
    {
      name: "p-usage-breakdown-timezone-invalid",
      procedure: "usage.breakdown",
      input: { range: "all" },
      seed: async (seeded: Seeded) => {
        await system.user.update({ where: { id: seeded.userId }, data: { timezone: "Not/AZone" } });
        const day = 86_400_000;
        const utcMidnight = base - (base % day);
        await usageRow(seeded, "u1", new Date(utcMidnight + 16 * 3_600_000), {
          inputTokens: 1,
          outputTokens: 1,
          totalTokens: 2,
          costUsd: 0.5,
        });
      },
    },
    {
      name: "p-usage-breakdown-timezone-fixed-offset",
      procedure: "usage.breakdown",
      input: { range: "all" },
      seed: async (seeded: Seeded) => {
        await system.user.update({ where: { id: seeded.userId }, data: { timezone: "+05:30" } });
        await usageRow(seeded, "u1", at(3_600_000), {
          inputTokens: 1,
          outputTokens: 1,
          totalTokens: 2,
          costUsd: 0.5,
        });
      },
    },
    {
      // UsageBreakdownBotSchema.id is Id (z.string().min(1)); the column has no FK, so a row can
      // carry an empty id, and the router's output validation answers 500 for it.
      name: "p-usage-breakdown-empty-bot-id",
      procedure: "usage.breakdown",
      input: { range: "all" },
      seed: async (seeded: Seeded) => {
        await usageRow(seeded, "u1", at(3_600_000), {
          botId: "",
          inputTokens: 1,
          outputTokens: 1,
          totalTokens: 2,
          costUsd: 0.5,
        });
      },
    },
    { name: "p-usage-breakdown-invalid-range", procedure: "usage.breakdown", input: { range: "year" } },
    { name: "p-usage-breakdown-invalid-provider-empty", procedure: "usage.breakdown", input: { provider: "" } },
    { name: "p-usage-breakdown-invalid-model-empty", procedure: "usage.breakdown", input: { model: "" } },
    { name: "p-usage-breakdown-invalid-bot-id-empty", procedure: "usage.breakdown", input: { botId: "" } },
    { name: "p-usage-breakdown-invalid-null", procedure: "usage.breakdown", input: null },
    {
      name: "p-usage-breakdown-unknown-keys-stripped",
      procedure: "usage.breakdown",
      input: { range: "7d", extra: 1 },
    },
    { name: "p-usage-breakdown-anonymous", procedure: "usage.breakdown", input: {}, anonymous: true },
  ];
}

function helperGetCases(system: System): Case[] {
  // The ids are literal so the case input names its own card; ownership ids stay seeded.
  const helperSetup = async (
    seeded: Seeded,
    messageID: string,
    options: {
      spaceIndex?: 0 | 1 | 2;
      botArchived?: boolean;
      helperThread?: boolean;
      helperRun?: boolean;
      runTrigger?: string;
    } = {},
  ) => {
    const spaceId = seeded.spaces[options.spaceIndex ?? 0];
    const chatBotId = `${messageID}-chatbot`;
    const helperBotId = `${messageID}-helperbot`;
    const chatThreadId = `${seeded.userId}-${messageID}-chatthread`;
    const helperThreadId = `${seeded.userId}-${messageID}-helperthread`;
    await system.bot.create({
      data: { id: chatBotId, spaceId, userId: seeded.userId, name: "Chat bot", color: "blue" },
    });
    await system.bot.create({
      data: {
        id: helperBotId,
        spaceId,
        userId: seeded.userId,
        name: "Helper bot",
        color: "green",
        ...(options.botArchived ? { archivedAt: PAGE_OLD } : {}),
      },
    });
    await system.thread.create({
      data: { id: chatThreadId, spaceId, userId: seeded.userId, botId: chatBotId },
    });
    await system.message.create({
      data: {
        id: messageID,
        threadId: chatThreadId,
        seq: 0,
        role: "user",
        blocks: [{ kind: "text", text: "help me" }],
        authorUserId: seeded.userId,
      },
    });
    if (options.helperThread === false) return;
    await system.thread.create({
      data: { id: helperThreadId, spaceId, userId: seeded.userId, helperBotId },
    });
    if (options.helperRun === false) return;
    const taskId = `${messageID}-task`;
    await system.task.create({
      data: {
        id: taskId,
        spaceId,
        botId: helperBotId,
        threadId: helperThreadId,
        userId: seeded.userId,
        prompt: "help me",
        status: "completed",
      },
    });
    await system.run.create({
      data: {
        id: `${messageID}-run`,
        spaceId,
        botId: helperBotId,
        threadId: helperThreadId,
        taskId,
        userId: seeded.userId,
        status: "completed",
        trigger: options.runTrigger ?? "helper",
        sourceMessageId: messageID,
      },
    });
  };
  return [
    {
      name: "p-helper-get-from-message",
      procedure: "threads.helperGet",
      input: { messageId: "p-helper-get-from-message-msg" },
      seed: (seeded: Seeded) => helperSetup(seeded, "p-helper-get-from-message-msg"),
    },
    {
      name: "p-helper-get-unknown-keys-stripped",
      procedure: "threads.helperGet",
      input: { messageId: "p-helper-get-unknown-msg", extra: 1 },
      seed: (seeded: Seeded) => helperSetup(seeded, "p-helper-get-unknown-msg"),
    },
    {
      name: "p-helper-get-archived-helper-bot",
      procedure: "threads.helperGet",
      input: { messageId: "p-helper-get-archived-msg" },
      seed: (seeded: Seeded) =>
        helperSetup(seeded, "p-helper-get-archived-msg", { botArchived: true }),
    },
    {
      name: "p-helper-get-thread-without-helper-bot",
      procedure: "threads.helperGet",
      input: { messageId: "p-helper-get-nothread-msg" },
      seed: (seeded: Seeded) =>
        helperSetup(seeded, "p-helper-get-nothread-msg", { helperThread: false }),
    },
    {
      name: "p-helper-get-message-without-helper-run",
      procedure: "threads.helperGet",
      input: { messageId: "p-helper-get-norun-msg" },
      seed: (seeded: Seeded) => helperSetup(seeded, "p-helper-get-norun-msg", { helperRun: false }),
    },
    {
      name: "p-helper-get-other-space",
      procedure: "threads.helperGet",
      input: { messageId: "p-helper-get-otherspace-msg" },
      seed: (seeded: Seeded) =>
        helperSetup(seeded, "p-helper-get-otherspace-msg", { spaceIndex: 1 }),
    },
    {
      name: "p-helper-get-run-with-other-trigger",
      procedure: "threads.helperGet",
      input: { messageId: "p-helper-get-trigger-msg" },
      seed: (seeded: Seeded) =>
        helperSetup(seeded, "p-helper-get-trigger-msg", { runTrigger: "user" }),
    },
    {
      name: "p-helper-get-missing",
      procedure: "threads.helperGet",
      input: { messageId: "p-helper-get-missing-msg" },
    },
    { name: "p-helper-get-invalid-missing", procedure: "threads.helperGet", input: {} },
    { name: "p-helper-get-invalid-empty", procedure: "threads.helperGet", input: { messageId: "" } },
    { name: "p-helper-get-invalid-type", procedure: "threads.helperGet", input: { messageId: 5 } },
    { name: "p-helper-get-invalid-null", procedure: "threads.helperGet", input: null },
  ];
}

const PAGE_OLD = new Date(Date.UTC(2022, 4, 1));
const pageStore = new EncryptedSecretStore(CONTRACT_ENCRYPTION_KEY);
const sealContext = {
  operationId: "seed",
  traceId: "seed",
  userId: "seed",
  spaceId: "seed",
  signal: new AbortController().signal,
} as never;

function pageGetCases(system: System): Case[] {
  const addPage = async (
    seeded: Seeded,
    id: string,
    extra: Record<string, unknown> = {},
  ) => {
    await system.page.create({
      data: {
        id,
        spaceId: seeded.spaces[0],
        userId: seeded.userId,
        title: "Contract page",
        visibility: "private",
        currentVersion: 1,
        createdAt: PAGE_OLD,
        updatedAt: PAGE_OLD,
        ...extra,
      },
    });
  };
  const addVersion = (pageId: string, version: number, code: string) => async () => {
    await system.pageVersion.create({
      data: { pageId, version, title: "Contract page", source: "<p>source</p>", code, createdAt: PAGE_OLD },
    });
  };
  const addShare = async (seeded: Seeded, id: string, plaintext: string) => {
    const ciphertext = (
      await pageStore.put(plaintext, sealContext, {
        recordId: id,
      })
    ).ciphertext;
    return system.secret.create({
      data: {
        id,
        userId: seeded.userId,
        spaceId: seeded.spaces[0],
        kind: "page_share",
        ciphertext,
      },
    });
  };
  // The page every versioned case reads; its ids are literal so the case input can name them.
  const pageID = "p-page-get-default-page";
  const versionedPage = async (seeded: Seeded) => {
    await addPage(seeded, pageID, { currentVersion: 2 });
    await addVersion(pageID, 1, "code-v1")();
    await addVersion(pageID, 2, "code-v2")();
  };
  return [
    {
      name: "p-page-get-default",
      procedure: "pages.get",
      input: { pageId: pageID },
      seed: versionedPage,
    },
    {
      name: "p-page-get-version-one",
      procedure: "pages.get",
      input: { pageId: pageID, version: 1 },
      seed: versionedPage,
    },
    {
      name: "p-page-get-version-missing",
      procedure: "pages.get",
      input: { pageId: pageID, version: 2 },
      seed: async (seeded: Seeded) => {
        await addPage(seeded, pageID);
        await addVersion(pageID, 1, "code-v1")();
      },
    },
    { name: "p-page-get-missing", procedure: "pages.get", input: { pageId: "no-such-page" } },
    {
      name: "p-page-get-other-space",
      procedure: "pages.get",
      input: { pageId: pageID },
      seed: async (seeded: Seeded) => {
        await addPage(seeded, pageID, { spaceId: seeded.spaces[1] });
        await addVersion(pageID, 1, "code-v1")();
      },
    },
    {
      name: "p-page-get-other-user",
      procedure: "pages.get",
      input: { pageId: pageID },
      seed: async (seeded: Seeded) => {
        await system.user.create({
          data: {
            id: `${seeded.userId}-other`,
            name: "Other",
            email: `${seeded.userId}-other@example.test`,
            emailVerified: true,
          },
        });
        await addPage(seeded, pageID, { userId: `${seeded.userId}-other` });
        await addVersion(pageID, 1, "code-v1")();
      },
    },
    {
      name: "p-page-get-pinned-and-private",
      procedure: "pages.get",
      input: { pageId: pageID },
      seed: async (seeded: Seeded) => {
        await addPage(seeded, pageID, { pinnedAt: PAGE_OLD });
        await addVersion(pageID, 1, "code-v1")();
      },
    },
    {
      name: "p-page-get-link-live",
      procedure: "pages.get",
      input: { pageId: pageID, link: true },
      seed: async (seeded: Seeded) => {
        const secret = await addShare(seeded, "p-page-get-link-live-share", "share-token");
        await addPage(seeded, pageID, {
          visibility: "link",
          shareSecretId: secret.id,
          shareTokenHash: "hash",
        });
        await addVersion(pageID, 1, "code-v1")();
      },
    },
    {
      name: "p-page-get-link-private-hides-it",
      procedure: "pages.get",
      input: { pageId: pageID, link: true },
      seed: async (seeded: Seeded) => {
        const secret = await addShare(seeded, "p-page-get-link-private-share", "share-token");
        await addPage(seeded, pageID, { visibility: "private", shareSecretId: secret.id });
        await addVersion(pageID, 1, "code-v1")();
      },
    },
    {
      name: "p-page-get-link-not-requested",
      procedure: "pages.get",
      input: { pageId: pageID },
      seed: async (seeded: Seeded) => {
        const secret = await addShare(seeded, "p-page-get-link-unused-share", "share-token");
        await addPage(seeded, pageID, {
          visibility: "link",
          shareSecretId: secret.id,
          shareTokenHash: "hash",
        });
        await addVersion(pageID, 1, "code-v1")();
      },
    },
    {
      name: "p-page-get-link-unreadable-hides-the-link",
      procedure: "pages.get",
      input: { pageId: pageID, link: true },
      seed: async (seeded: Seeded) => {
        const secret = await addShare(seeded, "p-page-get-link-broken-share", "share-token");
        await system.secret.update({ where: { id: secret.id }, data: { ciphertext: "not-a-sealed-value" } });
        await addPage(seeded, pageID, {
          visibility: "link",
          shareSecretId: secret.id,
          shareTokenHash: "hash",
        });
        await addVersion(pageID, 1, "code-v1")();
      },
    },
    {
      name: "p-page-get-owner-name-and-image",
      procedure: "pages.get",
      input: { pageId: pageID },
      seed: async (seeded: Seeded) => {
        await system.user.update({
          where: { id: seeded.userId },
          data: { name: "Renamed Owner", image: "https://example.test/avatar.png" },
        });
        await addPage(seeded, pageID);
        await addVersion(pageID, 1, "code-v1")();
      },
    },
    {
      name: "p-page-get-extra-key",
      procedure: "pages.get",
      input: { pageId: pageID, extra: 1 },
      seed: async (seeded: Seeded) => {
        await addPage(seeded, pageID);
        await addVersion(pageID, 1, "code-v1")();
      },
    },
    { name: "p-page-get-invalid-missing-page-id", procedure: "pages.get", input: {} },
    { name: "p-page-get-invalid-empty-page-id", procedure: "pages.get", input: { pageId: "" } },
    { name: "p-page-get-invalid-version-zero", procedure: "pages.get", input: { pageId: "x", version: 0 } },
    { name: "p-page-get-invalid-version-fraction", procedure: "pages.get", input: { pageId: "x", version: 1.5 } },
    { name: "p-page-get-invalid-link-type", procedure: "pages.get", input: { pageId: "x", link: "yes" } },
    { name: "p-page-get-invalid-null", procedure: "pages.get", input: null },
    // Stored values the output schema bounds: the router validates PageDetail, so TypeScript
    // answers 500 for a row its schema rejects even though the row is readable.
    {
      name: "p-page-get-title-over-200-units",
      procedure: "pages.get",
      input: { pageId: pageID },
      seed: async (seeded: Seeded) => {
        await addPage(seeded, pageID, { title: "x".repeat(201) });
        await addVersion(pageID, 1, "code-v1")();
      },
    },
    {
      name: "p-page-get-stored-version-zero",
      procedure: "pages.get",
      input: { pageId: pageID },
      seed: async (seeded: Seeded) => {
        await addPage(seeded, pageID, { currentVersion: 0 });
        await addVersion(pageID, 0, "code-v0")();
      },
    },
  ];
}

/** Writes or removes the operator-instructions file both sides read per call. */
function operatorFile(text: string | null) {
  return async () => {
    const path = process.env.RAKAZO_RUN_INSTRUCTIONS_FILE;
    if (!path) throw new Error("RAKAZO_RUN_INSTRUCTIONS_FILE is not set");
    if (text === null) await rm(path, { force: true });
    else await writeFile(path, text);
  };
}

const OPERATOR = "Contract operator instructions.\n";

function systemPromptCases(system: System): Case[] {
  const setSpaceAppend = (append: string) => async (seeded: Seeded) => {
    await system.space.update({ where: { id: seeded.spaces[0] }, data: { systemPromptAppend: append } });
  };
  return [
    {
      name: "p-system-prompt-defaults",
      procedure: "memory.systemPrompt",
      input: {},
      seed: operatorFile(OPERATOR),
    },
    {
      name: "p-system-prompt-no-host-append",
      procedure: "memory.systemPrompt",
      input: {},
      seed: operatorFile(null),
    },
    {
      name: "p-system-prompt-stored-append",
      procedure: "memory.systemPrompt",
      input: {},
      seed: async (seeded: Seeded) => {
        await operatorFile(OPERATOR)();
        await setSpaceAppend("Be terse.")(seeded);
      },
    },
    {
      name: "p-set-system-prompt-trims",
      procedure: "memory.setSystemPrompt",
      input: { append: "  Keep it short.  " },
      seed: operatorFile(OPERATOR),
    },
    {
      name: "p-set-system-prompt-clears",
      procedure: "memory.setSystemPrompt",
      input: { append: " \n\t " },
      seed: async (seeded: Seeded) => {
        await operatorFile(OPERATOR)();
        await setSpaceAppend("old addition")(seeded);
      },
    },
    {
      name: "p-set-system-prompt-max",
      procedure: "memory.setSystemPrompt",
      input: { append: "a".repeat(8000) },
      seed: operatorFile(OPERATOR),
    },
    {
      name: "p-set-system-prompt-invalid-too-long",
      procedure: "memory.setSystemPrompt",
      input: { append: "a".repeat(8001) },
      seed: operatorFile(OPERATOR),
    },
    {
      name: "p-set-system-prompt-invalid-missing",
      procedure: "memory.setSystemPrompt",
      input: {},
      seed: operatorFile(OPERATOR),
    },
    {
      name: "p-set-system-prompt-invalid-type",
      procedure: "memory.setSystemPrompt",
      input: { append: 5 },
      seed: operatorFile(OPERATOR),
    },
    {
      name: "p-set-system-prompt-invalid-null",
      procedure: "memory.setSystemPrompt",
      input: { append: null },
      seed: operatorFile(OPERATOR),
    },
    {
      name: "p-set-system-prompt-unknown-keys-stripped",
      procedure: "memory.setSystemPrompt",
      input: { append: "kept", extra: 1 },
      seed: operatorFile(OPERATOR),
    },
    // Origin's Lab list carries doc and data (packages/contracts/src/labs.ts:4); the preview is a
    // function of every feature, so each axis needs a case that would answer the base prompt if
    // Go dropped it.
    {
      name: "p-system-prompt-labs-doc",
      procedure: "memory.systemPrompt",
      input: {},
      seed: async (seeded: Seeded) => {
        await operatorFile(OPERATOR)();
        await system.user.update({ where: { id: seeded.userId }, data: { labs: ["doc"] } });
      },
    },
    {
      name: "p-system-prompt-labs-data",
      procedure: "memory.systemPrompt",
      input: {},
      seed: async (seeded: Seeded) => {
        await operatorFile(OPERATOR)();
        await system.user.update({ where: { id: seeded.userId }, data: { labs: ["data"] } });
      },
    },
    {
      name: "p-system-prompt-labs-codefirst-without-code",
      procedure: "memory.systemPrompt",
      input: {},
      seed: async (seeded: Seeded) => {
        await operatorFile(OPERATOR)();
        await system.user.update({ where: { id: seeded.userId }, data: { labs: ["codeFirst"] } });
      },
    },
    {
      name: "p-system-prompt-labs-all",
      procedure: "memory.systemPrompt",
      input: {},
      seed: async (seeded: Seeded) => {
        await operatorFile(OPERATOR)();
        await system.user.update({
          where: { id: seeded.userId },
          data: { labs: ["board", "code", "codeFirst", "doc", "data"] },
        });
      },
    },
  ];
}

function approvalRemoveCases(system: System): Case[] {
  // Rule ids are literal, so the case input can name the row it deletes; the owning ids stay the
  // case's seeded ones, and reset() clears them per case.
  const accountRule = (id: string) => async (seeded: Seeded) => {
    await system.userActionApprovalRule.create({
      data: { id, userId: seeded.userId, effect: "always_allow", matchKind: "tool", matchValue: "bash" },
    });
  };
  const spaceRule = (id: string) => async (seeded: Seeded) => {
    await system.spaceSettingOverride.create({
      data: { spaceId: seeded.spaces[0], userId: seeded.userId, setting: "confirmations" },
    });
    await system.actionApprovalRule.create({
      data: {
        id,
        spaceId: seeded.spaces[0],
        createdByUserId: seeded.userId,
        effect: "deny",
        matchKind: "tool",
        matchValue: "rm",
      },
    });
  };
  return [
    {
      name: "p-approval-remove-account",
      procedure: "approvalRules.remove",
      input: { id: "p-approval-remove-account-rule" },
      seed: accountRule("p-approval-remove-account-rule"),
    },
    {
      name: "p-approval-remove-space",
      procedure: "approvalRules.remove",
      input: { id: "p-approval-remove-space-rule", scope: "space" },
      seed: spaceRule("p-approval-remove-space-rule"),
    },
    {
      name: "p-approval-remove-account-scope-cannot-delete-a-space-rule",
      procedure: "approvalRules.remove",
      input: { id: "p-approval-remove-space-rule-cross", scope: "account" },
      seed: spaceRule("p-approval-remove-space-rule-cross"),
    },
    {
      name: "p-approval-remove-space-scope-cannot-delete-an-account-rule",
      procedure: "approvalRules.remove",
      input: { id: "p-approval-remove-account-rule-cross", scope: "space" },
      seed: accountRule("p-approval-remove-account-rule-cross"),
    },
    {
      name: "p-approval-remove-another-users-rule",
      procedure: "approvalRules.remove",
      input: { id: "p-approval-remove-other-rule" },
      seed: async (seeded: Seeded) => {
        await system.user.create({
          data: {
            id: `${seeded.userId}-other`,
            name: "Other User",
            email: `${seeded.userId}-other@example.test`,
            emailVerified: true,
          },
        });
        await system.userActionApprovalRule.create({
          data: {
            id: "p-approval-remove-other-rule",
            userId: `${seeded.userId}-other`,
            effect: "deny",
            matchKind: "tool",
            matchValue: "rm",
          },
        });
      },
    },
    {
      name: "p-approval-remove-missing",
      procedure: "approvalRules.remove",
      input: { id: "missing-rule" },
    },
    {
      name: "p-approval-remove-unknown-keys-stripped",
      procedure: "approvalRules.remove",
      input: { id: "p-approval-remove-unknown-rule", extra: 1 },
      seed: accountRule("p-approval-remove-unknown-rule"),
    },
    {
      name: "p-approval-remove-declines-an-unredactable-id",
      procedure: "approvalRules.remove",
      input: { id: "a caller typed secret sk-live-123" },
      declines: true,
      seed: accountRule("p-approval-remove-account-rule-decline"),
    },
    { name: "p-approval-remove-invalid-missing-id", procedure: "approvalRules.remove", input: {} },
    { name: "p-approval-remove-invalid-empty-id", procedure: "approvalRules.remove", input: { id: "" } },
    { name: "p-approval-remove-invalid-id-type", procedure: "approvalRules.remove", input: { id: 5 } },
    { name: "p-approval-remove-invalid-scope", procedure: "approvalRules.remove", input: { id: "x", scope: "bogus" } },
    { name: "p-approval-remove-invalid-null", procedure: "approvalRules.remove", input: null },
  ];
}
