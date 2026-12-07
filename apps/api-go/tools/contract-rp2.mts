/**
 * Lane R-P2: a reply to a bot's Markdown text, answered by Go.
 *
 * The preview of the message a reply answers runs visibleTextFromMarkdown (remark + GFM +
 * hast-util-to-text). Go used to decline every reply whose parent was not plain prose; it now runs
 * its own port (internal/mdvisible). Each case here is a person's reply to a bot message whose
 * Markdown begins with one construct, so the preview text (the first non-blank line of the
 * rendered text) depends on that construct: tables, raw HTML in cells, GFM extensions, links,
 * entities, code. The harness compares the whole body with TypeScript's and, because `declines` is
 * false, that Go answered every call (an exact served_by:go count).
 *
 * The same parents go through all five procedures that embed a message page: threads.get,
 * threads.messages, groups.get, threads.helperGet and bootstrap (contract-v.mts adds the last).
 */
import type { Case, Seeded } from "./contract.mts";

type System = any;

const years = new Date(Date.UTC(2020, 0, 1));

/** Markdown parents, each leading with the construct under test. */
export const MARKDOWN_PARENTS: Array<[string, string]> = [
  ["zz-br-space", "| a<br />b | c |\n|---|---|\n| 1 | 2 |"],
  ["zz-br-gt-space", "| a<br >b |\n|---|\n| 1 |"],
  ["zz-br-tab", "| a<br\t>b |\n|---|\n| 1 |"],
  ["zz-br-upper-space", "| a<BR />b | c |\n|---|---|\n| 1 | 2 |"],
  ["zz-img-surrogate", "| <img alt=\"&#xD83D;&#xDE00;\"> | y |\n|---|---|\n| 1 | 2 |"],
  ["bold", "**Bold** start, then _italic_ and `code`"],
  ["multiline", "line one\nline two"],
  ["heading", "# Release notes\n\nBody text follows."],
  ["setext", "Release notes\n=============\n\nBody."],
  ["table", "| name | value |\n|------|-------|\n| a | 1 |\n| b | 2 |\n\nSee above."],
  ["table-aligned", "| left | right | mid |\n|:-----|------:|:---:|\n| a | b | c |"],
  ["table-html-br", "| first<br>second | x |\n|---|---|\n| 1 | 2 |"],
  ["table-html-img", '| <img src="a.png" alt="A &amp; B"> | y |\n|---|---|\n| 1 | 2 |'],
  ["table-html-other", "| <span>kept?</span> | y |\n|---|---|\n| <b>1</b> | 2 |"],
  ["table-pipe-escape", "| a \\| b | c |\n|---|---|\n| 1 | 2 |"],
  ["html-block", "<div>Hello <b>world</b></div>\n\nafter"],
  ["html-comment", "<!-- hidden -->\nvisible after the comment"],
  ["html-inline", "Press <kbd>Ctrl</kbd>+<kbd>C</kbd> to copy"],
  ["strikethrough", "~~old~~ new and ~single~ tildes"],
  ["task-list", "- [x] done item\n- [ ] open item\n- plain item"],
  ["autolink-literal", "See www.example.com/path?a=1&b=2 and https://example.org/x_y_z, or mail me@example.com."],
  ["autolink-angle", "<https://example.com/docs> is the link"],
  ["link", "[the docs](https://example.com/docs \"Docs\") are here"],
  ["link-reference", "[docs] is defined below\n\n[docs]: https://example.com/docs"],
  ["definition-first", "[a]: https://example.com\n\nThen text [a]."],
  ["image", "![diagram of the flow](https://example.com/d.png) shows it"],
  ["footnote", "A claim[^1] with a note.\n\n[^1]: The note, with **bold**."],
  ["code-fence", "```js\nconst answer = 42;\n```\n\nDone."],
  ["code-indented", "    indented code line\n\nthen prose"],
  ["blockquote", "> quoted line\n> second quoted line\n\nreply"],
  ["list-nested", "- one\n  - two\n    - three\n- four"],
  ["list-ordered", "1. first\n2. second\n3. third"],
  ["thematic-break", "***\n\nafter the rule"],
  ["entities", "Fish &amp; chips &copy; 2026 &#x1F600; &notanentity;"],
  ["escapes", "\\*not bold\\* and \\# not a heading"],
  ["hard-break", "line one  \nline two\\\nline three"],
  ["emoji-crlf", "Great 😀 job\r\n\r\nSecond paragraph\r\n"],
  ["unicode", "Ünïcödé **bold** 日本語 한국어 — dash “quotes”"],
  ["blank-leading", "\n\n   \n**after blank lines**"],
  ["only-markup", "**"],
  ["empty-emphasis", "____"],
  ["long-line", `${"word ".repeat(120)}end`],
];

/** A parent deep enough that the Markdown port declines and TypeScript must answer. */
const DEEP_LIST = Array.from({ length: 220 }, (_, index) => `${"  ".repeat(index)}- x`).join("\n");

export function markdownReplyCases(system: System): Case[] {
  const id = (seeded: Seeded, key: string) => `${seeded.userId}-${key}`;

  const bot = async (seeded: Seeded, key: string) => {
    await system.bot.create({
      data: {
        id: id(seeded, key),
        spaceId: seeded.spaces[0],
        userId: seeded.userId,
        name: `Bot ${key}`,
        color: "blue",
        createdAt: years,
        updatedAt: years,
      },
    });
  };
  const thread = (seeded: Seeded, key: string, owner: Record<string, unknown>) =>
    system.thread.create({
      data: {
        id: id(seeded, key),
        spaceId: seeded.spaces[0],
        userId: seeded.userId,
        nextMessageSeq: 500,
        nextEventSeq: 500,
        ...owner,
      },
    });
  const message = (
    seeded: Seeded,
    threadKey: string,
    seq: number,
    blocks: unknown,
    extra: Record<string, unknown> = {},
  ) =>
    system.message.create({
      data: {
        id: id(seeded, `${threadKey}-m${seq}`),
        threadId: id(seeded, threadKey),
        seq,
        role: "bot",
        blocks,
        createdAt: new Date(Date.UTC(2020, 0, 1, 0, 0, seq)),
        ...extra,
      },
    });
  /** The bot's Markdown message and the person's reply to it, in one thread. */
  const conversation = async (seeded: Seeded, threadKey: string, markdown: string, parentRole = "bot") => {
    await message(seeded, threadKey, 0, [{ kind: "text", text: markdown }], { role: parentRole });
    await message(seeded, threadKey, 1, [{ kind: "text", text: "thanks" }], {
      role: "user",
      authorUserId: seeded.userId,
      replyToMessageId: id(seeded, `${threadKey}-m0`),
    });
  };
  const botThread = async (seeded: Seeded, markdown: string, parentRole = "bot") => {
    await bot(seeded, "b1");
    await thread(seeded, "th-b1", { botId: id(seeded, "b1") });
    await conversation(seeded, "th-b1", markdown, parentRole);
  };
  const groupThread = async (seeded: Seeded, markdown: string) => {
    await bot(seeded, "b1");
    await bot(seeded, "b2");
    await system.chatGroup.create({
      data: {
        id: id(seeded, "g1"),
        spaceId: seeded.spaces[0],
        userId: seeded.userId,
        name: "Group g1",
        createdAt: years,
        updatedAt: years,
      },
    });
    for (const [order, member] of ["b1", "b2"].entries()) {
      await system.chatGroupMember.create({
        data: {
          id: id(seeded, `gm-g1-${member}`),
          groupId: id(seeded, "g1"),
          botId: id(seeded, member),
          createdAt: new Date(Date.UTC(2020, 0, 1, 0, 0, order)),
        },
      });
    }
    await thread(seeded, "th-g1", { groupId: id(seeded, "g1") });
    await conversation(seeded, "th-g1", markdown);
  };
  /** The helper thread of a chat message: a helper bot answered, and the person replied. */
  const helperThread = async (seeded: Seeded, key: string, markdown: string) => {
    const spaceId = seeded.spaces[0];
    const chatBot = `${key}-chatbot`;
    const helperBot = `${key}-helperbot`;
    const chatThread = `${key}-chatthread`;
    const helperThreadKey = `${key}-helperthread`;
    await system.bot.create({ data: { id: chatBot, spaceId, userId: seeded.userId, name: "Chat bot", color: "blue" } });
    await system.bot.create({ data: { id: helperBot, spaceId, userId: seeded.userId, name: "Helper bot", color: "green" } });
    await system.thread.create({ data: { id: chatThread, spaceId, userId: seeded.userId, botId: chatBot } });
    await system.message.create({
      data: {
        id: `${key}-msg`,
        threadId: chatThread,
        seq: 0,
        role: "user",
        blocks: [{ kind: "text", text: "help me" }],
        authorUserId: seeded.userId,
      },
    });
    await system.thread.create({
      data: { id: id(seeded, helperThreadKey), spaceId, userId: seeded.userId, helperBotId: helperBot },
    });
    await message(seeded, helperThreadKey, 0, [{ kind: "text", text: markdown }]);
    await message(seeded, helperThreadKey, 1, [{ kind: "text", text: "thanks" }], {
      role: "user",
      authorUserId: seeded.userId,
      replyToMessageId: id(seeded, `${helperThreadKey}-m0`),
    });
    const taskId = `${key}-task`;
    await system.task.create({
      data: { id: taskId, spaceId, botId: helperBot, threadId: id(seeded, helperThreadKey), userId: seeded.userId, prompt: "help me", status: "completed" },
    });
    await system.run.create({
      data: {
        id: `${key}-run`,
        spaceId,
        botId: helperBot,
        threadId: id(seeded, helperThreadKey),
        taskId,
        userId: seeded.userId,
        status: "completed",
        trigger: "helper",
        sourceMessageId: `${key}-msg`,
      },
    });
  };

  const cases: Case[] = [];
  for (const [name, markdown] of MARKDOWN_PARENTS) {
    cases.push({
      name: `rp2-get-${name}`,
      procedure: "threads.get",
      input: { botId: "__s-b1__" },
      seed: (seeded) => botThread(seeded, markdown),
      declines: false,
    });
  }
  // The other four procedures take a representative subset: every construct family once.
  const subset = [
    "bold",
    "multiline",
    "table-html-br",
    "zz-br-space",
    "zz-img-surrogate",
    "table-html-img",
    "html-block",
    "autolink-literal",
    "footnote",
    "task-list",
    "entities",
    "emoji-crlf",
    "only-markup",
  ];
  for (const [name, markdown] of MARKDOWN_PARENTS.filter(([name]) => subset.includes(name))) {
    cases.push({
      name: `rp2-messages-${name}`,
      procedure: "threads.messages",
      input: { botId: "__s-b1__" },
      seed: (seeded) => botThread(seeded, markdown),
      declines: false,
    });
    cases.push({
      name: `rp2-group-${name}`,
      procedure: "groups.get",
      input: { groupId: "__s-g1__" },
      seed: (seeded) => groupThread(seeded, markdown),
      declines: false,
    });
    cases.push({
      name: `rp2-helper-${name}`,
      procedure: "threads.helperGet",
      input: { messageId: `rp2-helper-${name}-msg` },
      seed: (seeded) => helperThread(seeded, `rp2-helper-${name}`, markdown),
      declines: false,
    });
  }
  // A system parent is rendered too; a user parent never is (its text is quoted as written).
  cases.push({
    name: "rp2-get-system-parent",
    procedure: "threads.get",
    input: { botId: "__s-b1__" },
    seed: (seeded) => botThread(seeded, "**System** notice", "system"),
    declines: false,
  });
  cases.push({
    name: "rp2-get-user-parent-markdown-unrendered",
    procedure: "threads.get",
    input: { botId: "__s-b1__" },
    seed: (seeded) => botThread(seeded, "**user** wrote this", "user"),
    declines: false,
  });
  // Two replies to the same parent, and a reply whose parent has several text blocks.
  cases.push({
    name: "rp2-get-two-replies-one-parent",
    procedure: "threads.get",
    input: { botId: "__s-b1__" },
    seed: async (seeded) => {
      await botThread(seeded, "| a | b |\n|---|---|\n| 1 | 2 |");
      await message(seeded, "th-b1", 2, [{ kind: "text", text: "and again" }], {
        role: "user",
        authorUserId: seeded.userId,
        replyToMessageId: id(seeded, "th-b1-m0"),
      });
    },
    declines: false,
  });
  cases.push({
    name: "rp2-get-parent-text-after-card",
    procedure: "threads.get",
    input: { botId: "__s-b1__" },
    seed: async (seeded) => {
      await bot(seeded, "b1");
      await thread(seeded, "th-b1", { botId: id(seeded, "b1") });
      await message(seeded, "th-b1", 0, [
        { kind: "agent_message_received", agentName: "orchestrator", text: "Build finished" },
        { kind: "text", text: "Here is the **plan**:\n\n- one\n- two" },
      ]);
      await message(seeded, "th-b1", 1, [{ kind: "text", text: "ok" }], {
        role: "user",
        authorUserId: seeded.userId,
        replyToMessageId: id(seeded, "th-b1-m0"),
      });
    },
    declines: false,
  });
  // Past the Markdown port's work budget, Go declines and TypeScript answers: the request is
  // never answered half-way.
  cases.push({
    name: "rp2-get-deep-list-declined",
    procedure: "threads.get",
    input: { botId: "__s-b1__" },
    seed: (seeded) => botThread(seeded, DEEP_LIST),
    declines: true,
  });
  cases.push({
    name: "rp2-messages-deep-list-declined",
    procedure: "threads.messages",
    input: { botId: "__s-b1__" },
    seed: (seeded) => botThread(seeded, DEEP_LIST),
    declines: true,
  });
  return cases;
}
