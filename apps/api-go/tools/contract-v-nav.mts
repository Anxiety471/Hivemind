/**
 * Lane V, commit 1: adversarial rows for the Space navigation and the lists beside it.
 *
 * `spaces.list`, `bots.list`, `groups.list`, `botSections.list`, `bots.listArchived` and
 * `groups.listArchived` are live on `go`. The TypeScript router parses each answer with its output
 * schema (SpaceNavigationSchema, BotSchema, GroupSchema, BotSectionSchema, ...), and a stored row
 * the schema refuses makes the whole call fail with "Output validation failed". Every case seeds
 * one ordinary roster and breaks exactly one thing in it, so the comparison isolates that row:
 * the Go answer (a body or the same failure) must equal TypeScript's, on every procedure that can
 * see the row.
 *
 * A bootstrap carries all of these pieces, so a row Go serves that TypeScript refuses would turn a
 * sidebar glitch into an app that does not load (design §68).
 */
import type { Case, Seeded } from "./contract.mts";

type System = any;

const OLD = new Date(Date.UTC(2020, 0, 1));

/** What one case changes: ids to replace, row fields to overwrite, rows to leave out, extra rows. */
export type RosterOverride = {
  /** Replaces a row's id (an empty string is a stored id zod's `Id` refuses). */
  id?: Record<string, string>;
  /** Fields to overwrite on a row, keyed by the row's name. */
  row?: Record<string, Record<string, unknown>>;
  /** Rows not to create. */
  skip?: string[];
  /** Anything else, run after the roster exists. */
  extra?: (context: RosterContext) => Promise<void>;
};

export type RosterContext = {
  seeded: Seeded;
  system: System;
  idOf: (key: string) => string;
};

/**
 * The roster every case starts from: three Spaces' worth of rows that all parse.
 *   bots   a1 (pinned), a2 in Space 1; ar (archived) in Space 1; b1, b2 in Space 2
 *   groups g0 (a1, a2) in Space 1; ag (archived, a1, a2) in Space 1; g1 (b1, b2) in Space 2
 *   sections sec0 in Space 1, sec1 in Space 2
 *   one external chat e1 (bot b1, Space 2) with one automated sender
 */
export function roster(system: System, over: RosterOverride = {}) {
  return async (seeded: Seeded) => {
    const { userId, spaces } = seeded;
    // `__s-v<key>__` in an input expands to this (the placeholder pattern has no hyphen after `__s-`).
    const idOf = (key: string) => over.id?.[key] ?? `${userId}-v${key}`;
    const make = (key: string) => !over.skip?.includes(key);
    const row = (key: string, data: Record<string, unknown>) => ({ ...data, ...(over.row?.[key] ?? {}) });

    for (const [key, space, extra] of [
      ["sec0", 0, { position: 0 }],
      ["sec1", 1, { position: 1 }],
    ] as const) {
      if (make(key))
        await system.botSection.create({
          data: row(key, { id: idOf(key), spaceId: spaces[space], userId, name: `Section ${key}`, ...extra }),
        });
    }
    const bots: Array<[string, number, Record<string, unknown>]> = [
      ["a1", 0, { pinned: true }],
      ["a2", 0, {}],
      ["ar", 0, { archivedAt: OLD }],
      ["b1", 1, {}],
      ["b2", 1, {}],
    ];
    // Lists order by (pinned, position, createdAt), the archived lists and groups by updatedAt
    // (no tiebreak): distinct times keep a tie from being a coin flip between the two sides' plans.
    for (const [index, [key, space, extra]] of bots.entries()) {
      if (make(key))
        await system.bot.create({
          data: row(key, {
            id: idOf(key),
            spaceId: spaces[space],
            userId,
            name: `Bot ${key}`,
            color: "blue",
            createdAt: new Date(OLD.getTime() + index * 1000),
            updatedAt: new Date(OLD.getTime() + index * 1000),
            ...extra,
          }),
        });
    }
    for (const [key, space] of bots.map(([k, s]) => [k, s] as const)) {
      if (make(`t${key}`) && make(key))
        await system.thread.create({
          data: row(`t${key}`, {
            id: idOf(`t${key}`),
            spaceId: spaces[space],
            userId,
            botId: idOf(key),
            nextMessageSeq: 10,
            nextEventSeq: 10,
          }),
        });
    }
    for (const [index, [key, space, members, extra]] of (
      [
        ["g0", 0, ["a1", "a2"], {}],
        ["ag", 0, ["a1", "a2"], { archivedAt: OLD }],
        ["g1", 1, ["b1", "b2"], {}],
      ] as const
    ).entries()) {
      if (!make(key)) continue;
      await system.chatGroup.create({
        data: row(key, {
          id: idOf(key),
          spaceId: spaces[space],
          userId,
          name: `Group ${key}`,
          createdAt: new Date(OLD.getTime() + index * 1000),
          updatedAt: new Date(OLD.getTime() + index * 1000),
          ...extra,
        }),
      });
      for (const [index, member] of members.entries())
        if (make(member))
          await system.chatGroupMember.create({
            data: {
              id: `${userId}-v-gm-${key}-${member}`,
              groupId: idOf(key),
              botId: idOf(member),
              createdAt: new Date(OLD.getTime() + index),
            },
          });
      if (make(`t${key}`))
        await system.thread.create({
          data: row(`t${key}`, {
            id: idOf(`t${key}`),
            spaceId: spaces[space],
            userId,
            groupId: idOf(key),
            nextMessageSeq: 10,
            nextEventSeq: 10,
          }),
        });
    }
    // A preview and an unread mark, so the rows are not all defaults.
    if (make("ta1") && make("a1")) {
      await system.message.create({
        data: { id: `${userId}-v-m1`, threadId: idOf("ta1"), seq: 1, role: "user", blocks: [{ kind: "text", text: "Hello **there**" }] },
      });
      await system.threadRead.create({
        data: { threadId: idOf("ta1"), userId, spaceId: spaces[0], unread: true, lastReadSeq: 0 },
      });
    }
    if (make("e1") && make("b1")) {
      await system.externalConversation.create({
        data: row("e1", {
          id: idOf("e1"),
          provider: "slack",
          workspaceId: "workspace",
          externalKey: "key",
          conversationId: "conversation",
          spaceId: spaces[1],
          botId: idOf("b1"),
          userId,
          participantNames: ["Pat"],
          updatedAt: OLD,
        }),
      });
      if (make("te1"))
        await system.thread.create({
          data: row("te1", {
            id: idOf("te1"),
            spaceId: spaces[1],
            userId,
            externalConversationId: idOf("e1"),
            nextMessageSeq: 10,
            nextEventSeq: 10,
          }),
        });
      if (make("s1"))
        await system.externalMessage.create({
          data: row("s1", {
            id: `${userId}-v-em`,
            externalConversationId: idOf("e1"),
            providerEventId: "event-0",
            senderId: "sender-0",
            senderName: "Ada",
            senderIsBot: true,
            content: "x",
            createdAt: new Date(Date.UTC(2026, 0, 1)),
          }),
        });
    }
    await over.extra?.({ seeded, system, idOf });
  };
}

type Procedure = "spaces.list" | "bots.list" | "groups.list" | "botSections.list" | "bots.listArchived" | "groups.listArchived";

const SHORT: Record<Procedure, string> = {
  "spaces.list": "spaces",
  "bots.list": "bots",
  "groups.list": "groups",
  "botSections.list": "sections",
  "bots.listArchived": "archived-bots",
  "groups.listArchived": "archived-groups",
};

export function navCases(system: System): Case[] {
  const cases: Case[] = [];
  /** One broken row, asked of every procedure that can see it. */
  const broken = (name: string, over: RosterOverride, procedures: Procedure[], extra: Partial<Case> = {}) => {
    for (const procedure of procedures)
      cases.push({
        name: `v-nav-${name}-${SHORT[procedure]}`,
        procedure,
        input: procedure === "spaces.list" ? {} : undefined,
        seed: roster(system, over),
        ...extra,
      });
  };
  const botsView: Procedure[] = ["spaces.list", "bots.list"];
  const groupsView: Procedure[] = ["spaces.list", "groups.list"];

  // ---- the baseline -----------------------------------------------------------------------
  broken("baseline", {}, [
    "spaces.list",
    "bots.list",
    "groups.list",
    "botSections.list",
    "bots.listArchived",
    "groups.listArchived",
  ]);
  broken("baseline-in-space-two", {}, ["spaces.list"], { space: 1 });

  // ---- sections ---------------------------------------------------------------------------
  broken("section-empty-id", { id: { sec0: "" } }, ["spaces.list", "botSections.list"]);
  broken("section-empty-id-other-space", { id: { sec1: "" } }, ["spaces.list"]);
  broken("section-empty-id-as-current", { id: { sec1: "" } }, ["spaces.list", "botSections.list"], { space: 1 });
  broken("section-negative-position", { row: { sec0: { position: -1 } } }, ["spaces.list", "botSections.list"]);
  broken("section-negative-position-other-space", { row: { sec1: { position: -3 } } }, ["spaces.list"]);
  broken("section-empty-name", { row: { sec0: { name: "" } } }, ["spaces.list", "botSections.list"]);

  // ---- bots in the current Space ---------------------------------------------------------
  broken("bot-empty-id", { id: { a2: "" } }, botsView);
  broken("bot-empty-thread-id", { id: { ta2: "" } }, botsView);
  broken("bot-missing-thread", { skip: ["ta2"] }, botsView);
  broken("bot-section-empty", { id: { sec0: "" }, row: { a1: { sectionId: "" } } }, botsView);
  // The parent must exist, so it is an archived bot whose id is empty (the lists show open bots only).
  broken("bot-parent-empty", {
    id: { ar: "" },
    extra: async ({ system: db, idOf }) => {
      await db.bot.update({ where: { id: idOf("a1") }, data: { parentBotId: "" } });
    },
  }, botsView);
  // bots.memoryScope has a CHECK constraint (isolated, shared), so an unknown scope cannot be stored.
  broken("bot-avatar-unknown", { row: { a1: { avatarSet: "future-set" } } }, botsView);
  broken("bot-thinking-level-unknown", { row: { a1: { thinkingLevel: "extreme" } } }, botsView);
  broken("bot-reply-mode-unknown", { row: { a1: { replyMode: "shout" } } }, botsView);
  // instructionHistory is parsed by InstructionVersionSchema.array() inside the mapper, so a stored
  // value it refuses is an unhandled throw (the opaque 500), not the router's output failure.
  for (const [label, history] of [
    ["entry-empty-id", [{ id: "", instructions: "x", reason: "r", createdAt: "2026-01-01T00:00:00.000Z" }]],
    ["entry-missing-reason", [{ id: "i1", instructions: "x", createdAt: "2026-01-01T00:00:00.000Z" }]],
    ["not-an-array", { id: "i1" }],
    ["entry-number", [1]],
    ["valid-entry", [{ id: "i1", instructions: "x", reason: "r", createdAt: "2026-01-01T00:00:00.000Z" }]],
  ] as const)
    broken(`bot-instruction-history-${label}`, { row: { a1: { instructionHistory: history as never } } }, botsView);
  broken("bot-name-empty", { row: { a1: { name: "" } } }, botsView);
  broken("bot-run-error-empty-id", {
    extra: async ({ seeded, system: db, idOf }) => {
      await db.task.create({
        data: { id: `${seeded.userId}-v-task`, spaceId: seeded.spaces[0], botId: idOf("a1"), threadId: idOf("ta1"), userId: seeded.userId, prompt: "x", status: "failed" },
      });
      await db.run.create({
        data: {
          id: "",
          spaceId: seeded.spaces[0],
          botId: idOf("a1"),
          threadId: idOf("ta1"),
          userId: seeded.userId,
          taskId: `${seeded.userId}-v-task`,
          status: "failed",
          trigger: "user",
          createdAt: new Date(Date.UTC(2026, 0, 1)),
          updatedAt: new Date(Date.UTC(2026, 0, 1)),
        },
      });
    },
  }, botsView);

  // ---- bots in another Space (SpaceBotSchema) --------------------------------------------
  broken("other-bot-empty-id", { id: { b2: "" } }, ["spaces.list"]);
  broken("other-bot-missing-thread", { skip: ["tb2"] }, ["spaces.list"]);
  broken("other-bot-empty-thread-id", { id: { tb2: "" } }, ["spaces.list"]);
  broken("other-bot-section-empty", { id: { sec1: "" }, row: { b1: { sectionId: "" } } }, ["spaces.list"]);
  broken("other-bot-parent-empty", {
    extra: async ({ seeded, system: db, idOf }) => {
      await db.bot.create({
        data: { id: "", spaceId: seeded.spaces[1], userId: seeded.userId, name: "Archived parent", color: "blue", archivedAt: OLD },
      });
      await db.bot.update({ where: { id: idOf("b1") }, data: { parentBotId: "" } });
    },
  }, ["spaces.list"]);
  broken("other-bot-avatar-unknown", { row: { b1: { avatarSet: "future-set" } } }, ["spaces.list"]);
  broken("other-bot-reply-mode-unknown", { row: { b1: { replyMode: "shout" } } }, ["spaces.list"]);
  broken("other-bot-as-current-empty-id", { id: { b2: "" } }, ["spaces.list", "bots.list"], { space: 1 });

  // ---- archived bots ---------------------------------------------------------------------
  broken("archived-bot-empty-id", { id: { ar: "" } }, ["bots.listArchived", "spaces.list"]);
  broken("archived-bot-missing-thread", { skip: ["tar"] }, ["bots.listArchived", "spaces.list"]);
  broken("archived-bot-avatar-unknown", { row: { ar: { avatarSet: "future-set" } } }, ["bots.listArchived"]);
  broken("archived-bot-reply-mode-unknown", { row: { ar: { replyMode: "shout" } } }, ["bots.listArchived"]);

  // ---- groups ----------------------------------------------------------------------------
  broken("group-empty-id", { id: { g0: "" } }, groupsView);
  broken("group-empty-thread-id", { id: { tg0: "" } }, groupsView);
  broken("group-missing-thread", { skip: ["tg0"] }, groupsView);
  broken("group-section-empty", { id: { sec0: "" }, row: { g0: { sectionId: "" } } }, groupsView);
  broken("group-member-empty-bot-id", { id: { a2: "" } }, groupsView);
  broken("group-member-avatar-unknown", { row: { a2: { avatarSet: "future-set" } } }, groupsView);
  broken("group-too-few-members", { skip: ["a2"] }, [...groupsView, "groups.listArchived"]);
  broken("other-group-empty-id", { id: { g1: "" } }, ["spaces.list"]);
  // SpaceGroupSchema has no thread: an entry's group needs a thread row but not a nonempty thread id.
  broken("other-group-empty-thread-id", { id: { tg1: "" } }, ["spaces.list"]);
  broken("other-group-missing-thread", { skip: ["tg1"] }, ["spaces.list"]);
  broken("other-group-section-empty", { id: { sec1: "" }, row: { g1: { sectionId: "" } } }, ["spaces.list"]);
  broken("other-group-member-empty-bot-id", { id: { b2: "" } }, ["spaces.list"]);
  broken("archived-group-empty-id", { id: { ag: "" } }, ["groups.listArchived", "spaces.list"]);
  broken("archived-group-missing-thread", { skip: ["tag"] }, ["groups.listArchived"]);

  // ---- external conversations ------------------------------------------------------------
  broken("external-empty-id", { id: { e1: "" } }, ["spaces.list"]);
  broken("external-empty-thread-id", { id: { te1: "" } }, ["spaces.list"]);
  broken("external-missing-thread", { skip: ["te1"] }, ["spaces.list"]);
  broken("external-empty-provider", { row: { e1: { provider: "" } } }, ["spaces.list"]);
  // participantNames is a text[] column, so a non-array value cannot be stored.
  broken("external-sender-empty-id", { row: { s1: { senderId: "" } } }, ["spaces.list"]);
  broken("external-sender-long-id", { row: { s1: { senderId: "x".repeat(201) } } }, ["spaces.list"]);
  broken("external-sender-max-id", { row: { s1: { senderId: "x".repeat(200) } } }, ["spaces.list"]);
  broken("external-sender-astral-id", { row: { s1: { senderId: "😀".repeat(200) } } }, ["spaces.list"]);
  broken("external-sender-astral-long-id", { row: { s1: { senderId: "😀".repeat(201) } } }, ["spaces.list"]);
  broken("external-sender-empty-name", { row: { s1: { senderName: "" } } }, ["spaces.list"]);
  broken("external-sender-long-name", { row: { s1: { senderName: "n".repeat(121) } } }, ["spaces.list"]);
  broken("external-sender-max-name", { row: { s1: { senderName: "n".repeat(120) } } }, ["spaces.list"]);
  for (const [label, policies] of [
    ["mode-unknown", { ada: { name: "Ada", mode: "bogus" } }],
    ["rollup-without-hours", { ada: { name: "Ada", mode: "rollup" } }],
    ["rollup-hours-zero", { ada: { name: "Ada", mode: "rollup", rollupHours: 0 } }],
    ["rollup-hours-over", { ada: { name: "Ada", mode: "rollup", rollupHours: 721 } }],
    ["rollup-hours-fraction", { ada: { name: "Ada", mode: "rollup", rollupHours: 1.5 } }],
    ["rollup-valid", { ada: { name: "Ada", mode: "rollup", rollupHours: 24 } }],
    ["name-empty", { ada: { name: "", mode: "ignore" } }],
    ["name-padded", { ada: { name: "  Ada  ", mode: "ignore" } }],
    ["name-blank", { ada: { name: "   ", mode: "ignore" } }],
    ["key-empty", { "": { name: "Ada", mode: "ignore" } }],
    ["key-blank", { "  ": { name: "Ada", mode: "ignore" } }],
    ["key-padded", { " ada ": { name: "Ada", mode: "ignore" } }],
    ["key-long", { ["k".repeat(201)]: { name: "Ada", mode: "ignore" } }],
    ["extra-field", { ada: { name: "Ada", mode: "ignore", note: "x" } }],
    ["array", [{ name: "Ada", mode: "ignore" }]],
    ["null", null],
    ["string", "nope"],
  ] as const)
    broken(`external-policies-${label}`, { row: { e1: { automatedSenderPolicies: policies as never } } }, ["spaces.list"]);
  broken(
    "external-policies-too-many",
    {
      row: {
        e1: {
          automatedSenderPolicies: Object.fromEntries(
            Array.from({ length: 51 }, (_, index) => [`sender-${index}`, { name: `S${index}`, mode: "ignore" }]),
          ) as never,
        },
      },
    },
    ["spaces.list"],
  );

  // ---- Spaces ----------------------------------------------------------------------------
  broken("space-empty-id", {
    extra: async ({ seeded, system: db }) => {
      await db.space.create({ data: { id: "", organizationId: seeded.orgId, name: "Blank id", isDefault: false } });
      await db.spaceMember.create({
        data: { id: `${seeded.userId}-v-sm`, spaceId: "", organizationId: seeded.orgId, userId: seeded.userId, role: "owner", createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, 0, 9)) },
      });
    },
  }, ["spaces.list"]);
  return cases;
}
