/**
 * Lane V: the app `bootstrap` composite, and the Space navigation's output parse (contract-v-nav.mts).
 *
 * `bootstrap` is `me`, the Space navigation, the archived bots and groups, and the thread and
 * routines of the bot being opened, in one answer. Go assembles it from the pieces already served
 * (design §68), so these cases compare the assembly: which bot is opened, the two "other Space"
 * lookups, the empty shapes, the pieces' own failures reached through it, and the declines, which
 * must hand the whole call to TypeScript (`declines: true`).
 *
 * Every case starts from the roster of contract-v-nav.mts (bots a1 pinned, a2, ar archived in Space
 * 1, b1 and b2 in Space 2; groups g0, ag archived, g1; one external chat) and changes what it is
 * about. Ids in inputs are `__s-v<key>__`, the roster's naming.
 */
import type { Case, Seeded } from "./contract.mts";
import { MARKDOWN_PARENTS } from "./contract-rp2.mts";
import { navCases, roster, type RosterContext, type RosterOverride } from "./contract-v-nav.mts";

type System = any;

/** Route entries for the lane; contract.mts spreads them into the route table. */
export const V_ROUTES: Record<string, { mode: "go"; readOnly?: true }> = {
  bootstrap: { mode: "go", readOnly: true },
};

const OLD = new Date(Date.UTC(2020, 0, 1));
const FAR = new Date(Date.UTC(2090, 0, 1));
const bot = (key: string) => `__s-v${key}__`;

export function laneVCases(system: System): Case[] {
  const cases: Case[] = [...navCases(system)];
  const bootstrapCases: Case[] = [];

  async function credential(seeded: Seeded, id: string, provider: string) {
    await system.secret.create({
      data: { id: `${seeded.userId}-${id}-secret`, userId: seeded.userId, spaceId: null, kind: "model", ciphertext: "sealed" },
    });
    const credentialId = `${seeded.userId}-${id}`;
    await system.userModelCredential.create({
      data: { id: credentialId, userId: seeded.userId, provider, label: id, secretId: `${seeded.userId}-${id}-secret` },
    });
    return credentialId;
  }
  const choice = (seeded: Seeded, provider: string, modelId: string, credentialId: string | null) =>
    system.userModelRoleChoice.create({
      data: { userId: seeded.userId, role: "main", position: 0, provider, modelId, thinkingLevel: null, credentialId },
    });

  type Boot = {
    over?: RosterOverride;
    input?: unknown;
    /** Runs after deployment settings are cleared and before the roster exists. */
    pre?: (seeded: Seeded) => Promise<void>;
    case?: Partial<Case>;
  };
  /** One bootstrap case; `declines` is false unless the case says otherwise. */
  const boot = (name: string, options: Boot = {}) => {
    const testCase: Case = {
      name: `v-boot-${name}`,
      procedure: "bootstrap",
      // The app always sends an object; no body at all is one of the input cases.
      input: "input" in options ? options.input : {},
      declines: false,
      seed: async (seeded) => {
        // Deployment settings belong to no user, so no per-case reset removes them.
        await system.deploymentSettings.deleteMany({});
        await options.pre?.(seeded);
        await roster(system, options.over ?? {})(seeded);
      },
      ...options.case,
    };
    bootstrapCases.push(testCase);
    cases.push(testCase);
  };
  const settings = (data: Record<string, unknown>) => async () => {
    await system.deploymentSettings.create({ data: { id: "default", ...data } });
  };
  const updateUser = (data: Record<string, unknown>) => (seeded: Seeded) =>
    system.user.update({ where: { id: seeded.userId }, data });
  /** Runs the given hooks after the roster exists. */
  const after = (...hooks: Array<(context: RosterContext) => Promise<void>>): RosterOverride => ({
    extra: async (context) => {
      for (const hook of hooks) await hook(context);
    },
  });
  const routine = (id: string, botKey: string, space: 0 | 1 | 2, data: Record<string, unknown> = {}) =>
    async ({ seeded, idOf }: RosterContext) => {
      await system.routine.create({
        data: {
          id: `${seeded.userId}-v-${id}`,
          spaceId: seeded.spaces[space],
          botId: idOf(botKey),
          userId: seeded.userId,
          name: id,
          prompt: `prompt ${id}`,
          // Once a year, never on a boundary the harness could cross.
          crons: ["17 3 1 1 *"],
          createdAt: OLD,
          updatedAt: OLD,
          ...data,
        },
      });
    };
  const otherUser = async ({ seeded }: RosterContext) => {
    const other = `${seeded.userId}-other`;
    await system.user.create({ data: { id: other, name: "Other", email: `${other}@example.test`, emailVerified: true } });
    return other;
  };

  // ---- inputs ----------------------------------------------------------------------------
  boot("no-body", { input: undefined });
  boot("empty-object", { input: {} });
  boot("null", { input: null });
  boot("string", { input: "x" });
  boot("array", { input: [1] });
  boot("unknown-key", { input: { extra: 1 } });
  boot("bot-id-empty", { input: { botId: "" } });
  boot("bot-id-number", { input: { botId: 5 } });
  boot("bot-id-null", { input: { botId: null } });
  boot("bot-id-array", { input: { botId: ["a"] } });
  boot("group-id-empty", { input: { groupId: "" } });
  boot("group-id-object", { input: { groupId: {} } });
  boot("both-ids-bad", { input: { botId: "", groupId: 1 } });
  boot("bad-input-anonymous", { input: { botId: "" }, case: { anonymous: true, declines: undefined } });

  // ---- which bot is opened ---------------------------------------------------------------
  boot("bot-first-is-pinned", { input: {} });
  boot("bot-requested-pinned", { input: { botId: bot("a1") } });
  boot("bot-requested-second", { input: { botId: bot("a2") } });
  boot("bot-requested-archived", { input: { botId: bot("ar") } });
  boot("bot-requested-unknown", { input: { botId: "nope" } });
  boot("bot-requested-other-space", { input: { botId: bot("b1") } });
  boot("bot-requested-other-space-archived", {
    input: { botId: bot("b1") },
    over: after(({ system: db, idOf }) => db.bot.update({ where: { id: idOf("b1") }, data: { archivedAt: OLD } })),
  });
  boot("bot-requested-other-space-deleting", {
    input: { botId: bot("b1") },
    over: after(({ seeded, system: db }) => db.space.update({ where: { id: seeded.spaces[1] }, data: { deletingAt: OLD } })),
  });
  boot("bot-requested-other-space-not-a-member", {
    input: { botId: bot("b1") },
    over: after(({ seeded, system: db }) =>
      db.spaceMember.deleteMany({ where: { spaceId: seeded.spaces[1], userId: seeded.userId } })),
  });
  boot("bot-requested-someone-elses", {
    input: { botId: bot("b1") },
    over: after(async (context) => {
      const other = await otherUser(context);
      await context.system.bot.update({ where: { id: context.idOf("b1") }, data: { userId: other } });
    }),
  });
  boot("bot-requested-in-space-two", { input: { botId: bot("b1") }, case: { space: 1 } });
  boot("bot-requested-of-space-one-from-space-two", { input: { botId: bot("a1") }, case: { space: 1 } });
  boot("bot-requested-of-space-one-from-empty-space", { input: { botId: bot("a1") }, case: { space: 2 } });
  boot("bot-requested-unpinned-order", {
    input: {},
    over: after(async ({ system: db, idOf }) => {
      await db.bot.update({ where: { id: idOf("a1") }, data: { pinned: false } });
      await db.bot.update({ where: { id: idOf("a2") }, data: { pinned: true } });
    }),
  });
  boot("bot-first-in-section", {
    input: {},
    over: after(async ({ system: db, idOf }) => {
      await db.bot.update({ where: { id: idOf("a1") }, data: { pinned: false } });
      await db.bot.update({ where: { id: idOf("a2") }, data: { sectionId: idOf("sec0") } });
    }),
  });
  boot("bot-first-in-space-two", { input: {}, case: { space: 1 } });

  // ---- which group is looked for ---------------------------------------------------------
  boot("group-current", { input: { groupId: bot("g0") } });
  boot("group-other-space", { input: { groupId: bot("g1") } });
  boot("group-archived-current", { input: { groupId: bot("ag") } });
  boot("group-unknown", { input: { groupId: "nope" } });
  boot("group-other-space-one-open-member", { input: { groupId: bot("g1") }, over: { skip: ["b2"] } });
  boot("group-other-space-archived-member", {
    input: { groupId: bot("g1") },
    over: after(({ system: db, idOf }) => db.bot.update({ where: { id: idOf("b2") }, data: { archivedAt: OLD } })),
  });
  boot("group-other-space-archived", {
    input: { groupId: bot("g1") },
    over: after(({ system: db, idOf }) => db.chatGroup.update({ where: { id: idOf("g1") }, data: { archivedAt: OLD } })),
  });
  boot("group-other-space-deleting", {
    input: { groupId: bot("g1") },
    over: after(({ seeded, system: db }) => db.space.update({ where: { id: seeded.spaces[1] }, data: { deletingAt: OLD } })),
  });
  boot("group-other-space-someone-elses", {
    input: { groupId: bot("g1") },
    over: after(async (context) => {
      const other = await otherUser(context);
      await context.system.chatGroup.update({ where: { id: context.idOf("g1") }, data: { userId: other } });
    }),
  });
  boot("group-in-space-two", { input: { groupId: bot("g1") }, case: { space: 1 } });
  boot("group-of-space-one-from-space-two", { input: { groupId: bot("g0") }, case: { space: 1 } });
  boot("bot-and-group-other-spaces", { input: { botId: bot("b1"), groupId: bot("g1") } });
  boot("bot-current-and-group-other", { input: { botId: bot("a2"), groupId: bot("g1") } });
  boot("bot-unknown-and-group-unknown", { input: { botId: "nope", groupId: "nope" } });

  // ---- empty shapes -----------------------------------------------------------------------
  boot("empty-space", { input: {}, case: { space: 2 } });
  boot("no-bots", { over: { skip: ["a1", "a2", "ar", "b1", "b2", "g0", "ag", "g1", "e1"] }, input: {} });
  boot("no-open-bots", {
    over: after(({ system: db, idOf }) =>
      db.bot.updateMany({ where: { id: { in: [idOf("a1"), idOf("a2")] } }, data: { archivedAt: OLD } })),
    input: {},
  });
  boot("no-open-bots-requested", {
    over: after(({ system: db, idOf }) =>
      db.bot.updateMany({ where: { id: { in: [idOf("a1"), idOf("a2")] } }, data: { archivedAt: OLD } })),
    input: { botId: bot("b1") },
  });
  boot("no-groups", { over: { skip: ["g0", "ag", "g1"] }, input: {} });
  boot("no-sections", { over: { skip: ["sec0", "sec1"] }, input: {} });

  // ---- the opened bot's thread and routines ------------------------------------------------
  // routines.list's query has no ORDER BY (listRoutinesDto), so two routines of one bot come back in
  // whatever order each side's plan reads them: every case here gives the opened bot at most one.
  boot("routines-first-bot", {
    input: {},
    over: after(routine("r1", "a1", 0), routine("r3", "a2", 0)),
  });
  boot("routines-inactive", { input: {}, over: after(routine("r2", "a1", 0, { active: false })) });
  boot("routines-second-bot", {
    input: { botId: bot("a2") },
    over: after(routine("r1", "a1", 0), routine("r3", "a2", 0)),
  });
  boot("routines-of-another-space-ignored", {
    input: {},
    over: after(routine("r1", "a1", 0), routine("r4", "a1", 1)),
  });
  boot("routines-requested-archived-bot", {
    input: { botId: bot("ar") },
    over: after(routine("r5", "ar", 0)),
  });
  boot("thread-unread-and-snoozed", {
    input: {},
    over: after(({ seeded, system: db, idOf }) =>
      db.threadRead.update({
        where: { threadId_userId: { threadId: idOf("ta1"), userId: seeded.userId } },
        data: { snoozedUntil: FAR },
      })),
  });
  boot("thread-many-messages", {
    input: {},
    over: after(async ({ seeded, system: db, idOf }) => {
      for (let seq = 2; seq <= 6; seq++)
        await db.message.create({
          data: {
            id: `${seeded.userId}-v-m${seq}`,
            threadId: idOf("ta1"),
            seq,
            role: seq % 2 ? "user" : "bot",
            blocks: [{ kind: "text", text: `Message ${seq} with <b>markup</b> & emoji 😀` }],
          },
        });
    }),
  });
  // A person's reply to a bot's Markdown text carries the rendered preview of that text. Go renders
  // it itself (R-P2), so these are answered, not handed over.
  for (const [name, markdown] of MARKDOWN_PARENTS.filter(([key]) =>
    ["bold", "multiline", "table-html-br", "table-html-img", "html-block", "autolink-literal", "footnote", "task-list", "entities"].includes(key),
  ))
    boot(`thread-reply-to-markdown-${name}`, {
      input: {},
      over: after(async ({ seeded, system: db, idOf }) => {
        await db.message.create({
          data: { id: `${seeded.userId}-v-md2`, threadId: idOf("ta1"), seq: 2, role: "bot", blocks: [{ kind: "text", text: markdown }] },
        });
        await db.message.create({
          data: {
            id: `${seeded.userId}-v-md3`,
            threadId: idOf("ta1"),
            seq: 3,
            role: "user",
            authorUserId: seeded.userId,
            blocks: [{ kind: "text", text: "thanks" }],
            replyToMessageId: `${seeded.userId}-v-md2`,
          },
        });
      }),
    });
  // A stored role the schema does not name fails the thread piece, and so the whole bootstrap.
  boot("thread-message-role-unknown", {
    input: {},
    over: after(({ seeded, system: db, idOf }) =>
      db.message.create({
        data: { id: `${seeded.userId}-v-m2`, threadId: idOf("ta1"), seq: 2, role: "assistant", blocks: [{ kind: "text", text: "x" }] },
      })),
  });
  boot("thread-failed-run", {
    input: {},
    over: after(async ({ seeded, system: db, idOf }) => {
      await db.task.create({
        data: { id: `${seeded.userId}-v-task`, spaceId: seeded.spaces[0], botId: idOf("a1"), threadId: idOf("ta1"), userId: seeded.userId, prompt: "x", status: "failed" },
      });
      await db.run.create({
        data: {
          id: `${seeded.userId}-v-run`,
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
    }),
  });
  boot("bot-with-parent", {
    input: { botId: bot("a2") },
    over: after(({ system: db, idOf }) => db.bot.update({ where: { id: idOf("a2") }, data: { parentBotId: idOf("a1") } })),
  });

  // ---- the member -------------------------------------------------------------------------
  boot("anonymous", { case: { anonymous: true, declines: undefined } });
  boot("stale-space", { case: { staleSpace: true, declines: undefined } });
  boot("admin", { case: { admin: true } });
  boot("guest-in-space-two", {
    input: {},
    case: { space: 1 },
    over: after(({ seeded, system: db }) =>
      db.spaceMember.updateMany({ where: { spaceId: seeded.spaces[1], userId: seeded.userId }, data: { role: "member" } })),
  });
  boot("profile", {
    pre: updateUser({ timezone: "Asia/Singapore", locale: "en-GB", botAvatarSet: "rakazo", name: "Jane Q" }),
  });
  boot("labs", { pre: updateUser({ labs: ["data", "doc", "codeFirst", "code", "board", "retired-lab"] }) });
  boot("model-connected-pinned", {
    pre: async (seeded) => choice(seeded, "anthropic", "claude-haiku-5-5", await credential(seeded, "anthropic", "anthropic")),
  });
  boot("model-unconnected", { pre: (seeded) => choice(seeded, "anthropic", "claude-haiku-5-5", null) });
  boot("model-stored-padded-id", {
    pre: async (seeded) => {
      await credential(seeded, "compat", "openai-compatible");
      await choice(seeded, "openai-compatible", " m2 ", null);
    },
  });
  boot("settings-default-model", { pre: settings({ defaultModelProvider: "anthropic", defaultModelId: "claude-sonnet-5" }) });
  boot("settings-computer-host-docker", { pre: settings({ computerHost: "docker" }), case: { admin: true } });
  boot("email-accepted-plus", { pre: updateUser({ email: "a+tag@example.test" }) });
  // A stored address zod's `.email()` refuses fails TypeScript's output parse of `me`: the whole
  // bootstrap is handed over, never answered without it.
  boot("email-refused", { pre: updateUser({ email: "a..b@example.test" }), case: { declines: true } });
  boot("email-refused-with-bad-nav-row", {
    pre: updateUser({ email: "a..b@example.test" }),
    over: { id: { sec0: "" } },
    case: { declines: true },
  });
  boot("email-refused-bad-input", {
    pre: updateUser({ email: "a..b@example.test" }),
    input: { botId: "" },
    case: { declines: false },
  });

  // ---- billing and Slack deployments --------------------------------------------------------
  // With billing on every `me` reads the funding state, so every bootstrap is handed over.
  boot("billing", { case: { billing: true, declines: true } });
  boot("billing-requested-bot", { input: { botId: bot("a2") }, case: { billing: true, declines: true } });
  boot("billing-bad-input", { input: { botId: "" }, case: { billing: true, declines: true } });
  boot("billing-model", {
    pre: async (seeded) => choice(seeded, "anthropic", "claude-haiku-5-5", await credential(seeded, "anthropic", "anthropic")),
    case: { billing: true, declines: true },
  });
  boot("billing-anonymous", { case: { billing: true, anonymous: true, declines: undefined } });
  boot("slack", { case: { slack: true } });
  boot("slack-other-space", { input: { botId: bot("b1") }, case: { slack: true } });

  // ---- rows the output schema refuses, reached through the composite -----------------------
  // Each piece's own failure is the whole answer's: the same 500 as the piece alone.
  for (const [label, over] of [
    ["section-empty-id", { id: { sec0: "" } }],
    ["section-empty-id-other-space", { id: { sec1: "" } }],
    ["section-negative-position", { row: { sec0: { position: -1 } } }],
    ["bot-empty-id", { id: { a2: "" } }],
    ["bot-avatar-unknown", { row: { a1: { avatarSet: "future-set" } } }],
    ["bot-missing-thread", { skip: ["ta1"] }],
    ["other-bot-empty-id", { id: { b2: "" } }],
    ["archived-bot-empty-id", { id: { ar: "" } }],
    ["group-missing-thread", { skip: ["tg0"] }],
    ["group-member-empty-bot-id", { id: { a2: "" } }],
    ["archived-group-empty-id", { id: { ag: "" } }],
    ["external-sender-long-id", { row: { s1: { senderId: "x".repeat(201) } } }],
    ["external-policies-mode-unknown", { row: { e1: { automatedSenderPolicies: { ada: { name: "Ada", mode: "bogus" } } } } }],
    ["instruction-history-empty-id", { row: { a1: { instructionHistory: [{ id: "", instructions: "x", reason: "r", createdAt: "2026-01-01T00:00:00.000Z" }] } } }],
  ] as Array<[string, RosterOverride]>)
    boot(`refused-${label}`, { over, input: {} });
  // ---- two faults at once: a throw beats a refusal ----------------------------------------------
  // TypeScript parses the answer only after the handler has returned, so an error a piece throws
  // (mapBot's IsolationError or ZodError, a group without its thread) beats a row the output schema
  // refuses (an empty id), whichever piece each sits in; Go reads every piece unparsed and keeps the
  // first refusal until all are read. Each pair is asked of bootstrap and of spaces.list, which
  // cannot see the archived pieces' faults and must answer the refusal alone.
  const history = [{ id: "", instructions: "x", reason: "r", createdAt: "2026-01-01T00:00:00.000Z" }];
  const refusals: Array<[string, RosterOverride]> = [
    ["section", { id: { sec0: "" } }],
    ["other-bot", { id: { b2: "" } }],
  ];
  const throws: Array<[string, RosterOverride]> = [
    ["archived-bot-no-thread", { skip: ["tar"] }],
    ["archived-bot-bad-history", { row: { ar: { instructionHistory: history } } }],
    ["archived-group-no-thread", { skip: ["tag"] }],
    ["current-bot-bad-history", { row: { a2: { instructionHistory: history } } }],
    ["active-bot-no-thread", { skip: ["ta1"] }],
  ];
  const merge = (a: RosterOverride, b: RosterOverride): RosterOverride => ({
    id: { ...a.id, ...b.id },
    row: { ...a.row, ...b.row },
    skip: [...(a.skip ?? []), ...(b.skip ?? [])],
  });
  const both = (name: string, over: RosterOverride, prefix = "prec", input: Boot["input"] = {}) => {
    boot(`${prefix}-${name}`, { over, input });
    const testCase: Case = {
      name: `v-${prefix}-${name}-spaces`,
      procedure: "spaces.list",
      input: {},
      seed: async (seeded) => {
        await system.deploymentSettings.deleteMany({});
        await roster(system, over)(seeded);
      },
    };
    cases.push(testCase);
  };
  for (const [refusal, refused] of refusals)
    for (const [thrown, throwing] of throws) both(`${refusal}-then-${thrown}`, merge(refused, throwing));
  for (const [thrown, throwing] of throws) both(`only-${thrown}`, throwing);
  // Two thrown errors in different pieces are NOT a case: TypeScript starts those reads together and
  // answers whichever rejects first ("Bot is missing its thread" or "Group is missing its thread"
  // under load), where Go answers the first in its own order (design §68.4).
  // The first open bot has the empty id: resolveThreadTarget takes `input.botId` as absent and throws
  // the isolation error, before the refusal for the id itself can be answered.
  both("first-bot-empty-id", { id: { a1: "" } });
  both("requested-bot-empty-id-elsewhere", { id: { a2: "" } });
  // An open bot with an empty id AND an open group with an empty id: the bot lookup takes the empty id
  // as absent, finds no group id either, and throws the isolation error; it must not find the group
  // whose stored id is "" (threads.GetOpenBot's guard).
  both("active-bot-empty-id-with-empty-id-group", { id: { a1: "", g0: "" } });
  both("active-bot-empty-id-with-empty-id-group-no-refusal", { id: { g0: "" } });

  // ---- no open bot: the refusal alone is still the answer ---------------------------------------
  // Every open bot is archived, so bootstrap has no thread or routines to read and must answer the
  // first refusal it kept (and a throw still beats it).
  const noOpen: RosterOverride = { row: { a1: { archivedAt: OLD }, a2: { archivedAt: OLD } } };
  const noOpenWith = (extra: RosterOverride) => merge(noOpen, extra);
  both("baseline", noOpen, "no-open");
  both("refused-section", noOpenWith({ id: { sec0: "" } }), "no-open");
  both("refused-archived-bot", noOpenWith({ id: { ar: "" } }), "no-open");
  both("refused-other-bot", noOpenWith({ id: { b2: "" } }), "no-open");
  both("refused-archived-group", noOpenWith({ id: { ag: "" } }), "no-open");
  both("archived-bot-no-thread-refused-section", noOpenWith(merge({ id: { sec0: "" } }, { skip: ["tar"] })), "no-open");
  both("requested-other-refused-section", noOpenWith({ id: { sec0: "" } }), "no-open", { botId: bot("b1") });

  boot("refused-requested-bot-section-empty-id", { over: { id: { sec0: "" } }, input: { botId: bot("b1") } });
  boot("refused-instruction-history-on-other-bot", {
    over: { row: { a2: { instructionHistory: { id: "i1" } } } },
    input: { botId: bot("a1") },
  });

  // CONTRACT_ME_ENV=1: the same cases on the pi runtime with docker computers, stdio MCP, a desktop
  // stack token and a deployment model key (contract.mts ME_ENV_ON), where `me`'s environment
  // fields take their other branches. Billing and Slack cases run only in their own passes.
  for (const testCase of bootstrapCases)
    if (!testCase.billing && !testCase.slack)
      cases.push({ ...testCase, name: `${testCase.name}-env`, meEnv: true });
  return cases;
}
