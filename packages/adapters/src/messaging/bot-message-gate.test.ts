import type { AdapterContext } from "@rakazo/adapter-kit";
import { describe, expect, it, vi } from "vitest";
import type { BotMessageCard, BotMessageGateInput } from "./bot-message-gate.js";
import {
  BOT_MESSAGE_GATE_MAX_IMAGE_BYTES,
  botMessageImageAssets,
  createBotMessageGate,
  DecisionBotMessageGate,
} from "./bot-message-gate.js";
import { BOT_MESSAGE_GATE_RUBRIC_VERSION } from "./bot-message-gate.prompt.js";

const context: AdapterContext = {
  operationId: "gate",
  traceId: "trace",
  userId: "user-1",
  spaceId: "space-1",
  runId: "run-1",
  signal: new AbortController().signal,
};
const potato: BotMessageCard = { id: "bot-potato", name: "Potato", description: "Dev Ops" };
const docs: BotMessageCard = {
  id: "bot-docs",
  name: "Documentation Writer",
  description: "Writes docs",
};
const crumb: BotMessageCard = { id: "bot-crumb", name: "Crumb", description: "Past decisions" };
const engineer: BotMessageCard = {
  id: "bot-engineer",
  name: "Engineer",
  description: "Code and deploys",
};
const chief: BotMessageCard = {
  id: "bot-chief",
  name: "Chief of Staff",
  description: "Plans requests and routes work to the right bot",
};
const expense: BotMessageCard = {
  id: "bot-expense",
  name: "Expense Analyst",
  description: "Tracks spending from statements and receipts",
};
const siteChecker: BotMessageCard = {
  id: "bot-site-checker",
  name: "Site Checker",
  description: "Checks a live site: uptime, role logins and main pages",
};

/**
 * Short forms of three messages production refused in the week of 4 Dec 2026. Each was work for
 * its recipient, and each is on role under the v3 cases: a bot's own run loop, a check only one
 * teammate can perform, and an answer to the recipient's own report.
 */
const ON_ROLE_AFTER_REFUSAL = [
  {
    name: "a bot's own run loop",
    sender: chief,
    recipient: expense,
    message:
      "Add the Schedule memory topic to your own run loop so you poll it every run, not only when a wake arrives.",
  },
  {
    name: "the only bot that can reach the live site",
    sender: docs,
    recipient: siteChecker,
    message:
      "Please verify on the live site that the night shift can still sign in and open the main pages after the deploy.",
  },
  {
    name: "an answer to the recipient's own report",
    sender: engineer,
    recipient: docs,
    message:
      "Your double 401 is not a route bug: the reply token is single-use and your first answer spent it. Use message_bot for a second message.",
  },
];

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]);

function input(overrides: Partial<BotMessageGateInput> = {}): BotMessageGateInput {
  return {
    checker: { provider: "typesafe", model: "jev-1.14.0", apiKey: "fake" },
    sender: potato,
    recipient: docs,
    roster: [potato, docs, crumb, engineer],
    message: "The deploy finished; please update the changelog.",
    images: [],
    ...overrides,
  };
}

type SentRequest = {
  state: {
    rubricVersion: string;
    sender: { name: string; description: string };
    recipient: { name: string; description: string };
    teammates: Array<{ id: string; name: string; description: string }>;
    message: { text: string; images?: string[] };
    sender_task?: string;
  };
  questions: Record<string, { instructions: string; criteria: Record<string, string> }>;
  assets?: Record<string, { type: string; format: string; data_base64: string }>;
};

/** A noul's probability of yes, or a choice with the probability on the chosen option. */
type Scripted = number | { choice: string; p: number };

/**
 * A fake TypeSafe endpoint that answers with the given answers and records each request. A choice's
 * remaining probability is spread evenly over the other options. A question left unscripted answers
 * no, or its first option at even odds.
 */
function fakeTypesafe(answers: Record<string, Scripted> | "unavailable" = { role_fit: 0.9 }) {
  const endpoint = vi.fn<typeof fetch>(async (_url, init) => {
    if (answers === "unavailable") return new Response("", { status: 503 });
    const questions = JSON.parse(String(init?.body)).questions as Record<
      string,
      { type: string; criteria?: Record<string, string> }
    >;
    const out: Record<string, unknown> = {};
    for (const [id, question] of Object.entries(questions)) {
      const scripted = answers[id];
      if (question.type === "noul") {
        out[id] = { type: "noul", noul: typeof scripted === "number" ? scripted : 0.1 };
        continue;
      }
      const keys = Object.keys(question.criteria ?? {});
      const { choice, p } =
        typeof scripted === "object" ? scripted : { choice: keys[0]!, p: 1 / keys.length };
      const rest = keys.length > 1 ? (1 - p) / (keys.length - 1) : 0;
      out[id] = {
        type: "choice",
        choice,
        probabilities: Object.fromEntries(keys.map((key) => [key, key === choice ? p : rest])),
      };
    }
    return Response.json({ id: "req-1", model: "jev-1.14.0", answers: out });
  });
  const sent = () => JSON.parse(String(endpoint.mock.calls[0]?.[1]?.body)) as SentRequest;
  const headers = () => endpoint.mock.calls[0]?.[1]?.headers as Record<string, string>;
  return { fetch: endpoint, sent, headers };
}

describe("bot message gate", () => {
  it("delivers a message the recipient's role covers", async () => {
    const api = fakeTypesafe({ role_fit: 0.92 });
    const result = await new DecisionBotMessageGate({ fetch: api.fetch }).check(input(), context);
    expect(result).toEqual({ refused: false, gate: { verdict: "on_role", confidence: 0.92 } });
  });

  it("sends the v3 rubric, with the three on-role cases", async () => {
    const api = fakeTypesafe();
    await new DecisionBotMessageGate({ fetch: api.fetch }).check(input(), context);
    expect(BOT_MESSAGE_GATE_RUBRIC_VERSION).toBe("bot-message-v3");
    expect(api.sent().state.rubricVersion).toBe("bot-message-v3");
    const role = api.sent().questions.role_fit!;
    expect(role.instructions).toContain("answers a question the recipient asked");
    expect(role.instructions).toContain("the runs and routines it performs");
    expect(role.instructions).toContain("the only teammate who can do the work");
    expect(role.criteria.true).toContain("Any of the three on-role cases holds");
    expect(role.criteria.false).toContain("no part in the work at all");
    // The wider rubric keeps the owner questions the refusal path needs.
    expect(Object.keys(api.sent().questions)).toEqual(["role_fit", "owner_exists", "owner"]);
  });

  it.each(ON_ROLE_AFTER_REFUSAL)(
    "delivers $name, which the old rubric refused",
    async ({ sender, recipient, message }) => {
      const api = fakeTypesafe({ role_fit: 0.9 });
      const result = await new DecisionBotMessageGate({ fetch: api.fetch }).check(
        input({
          sender,
          recipient,
          roster: [sender, recipient, potato, docs, crumb, engineer],
          message,
        }),
        context,
      );
      expect(result).toEqual({ refused: false, gate: { verdict: "on_role", confidence: 0.9 } });
      expect(api.sent().state.message.text).toBe(message);
      expect(api.sent().state.recipient.name).toBe(recipient.name);
    },
  );

  it("refuses an off-role message and names the teammate whose role fits", async () => {
    const api = fakeTypesafe({
      role_fit: 0.09,
      owner_exists: 0.88,
      owner: { choice: "t2", p: 0.85 },
    });
    const result = await new DecisionBotMessageGate({ fetch: api.fetch }).check(
      input({ message: "The Jev decision is final; record it." }),
      context,
    );
    expect(result).toEqual({ refused: true, confidence: 0.91, teammate: "Engineer" });
    // The owner question offers only teammates: whether any fits is its own question.
    expect(api.sent().questions.owner!.criteria).toEqual({ t1: "Crumb", t2: "Engineer" });
  });

  it("refuses without a teammate when no listed bot clearly covers the subject", async () => {
    const api = fakeTypesafe({
      role_fit: 0.1,
      owner_exists: 0.2,
      owner: { choice: "t1", p: 0.95 },
    });
    const result = await new DecisionBotMessageGate({ fetch: api.fetch }).check(input(), context);
    expect(result).toEqual({ refused: true, confidence: 0.9, teammate: undefined });
  });

  it("delivers a message whose role fit is unlikely but above the refusal bar, as unsure", async () => {
    const api = fakeTypesafe({ role_fit: 0.2, owner_exists: 0.9, owner: { choice: "t1", p: 0.9 } });
    const result = await new DecisionBotMessageGate({ fetch: api.fetch }).check(input(), context);
    expect(result).toEqual({ refused: false, gate: { verdict: "unsure", confidence: 0.2 } });
  });

  it("drops a teammate pick the checker is unsure of but still refuses the message", async () => {
    const api = fakeTypesafe({
      role_fit: 0.1,
      owner_exists: 0.9,
      owner: { choice: "t1", p: 0.5 },
    });
    const result = await new DecisionBotMessageGate({ fetch: api.fetch }).check(input(), context);
    expect(result).toEqual({ refused: true, confidence: 0.9, teammate: undefined });
  });

  it("delivers unchecked when the provider fails, without throwing", async () => {
    const api = fakeTypesafe("unavailable");
    const result = await new DecisionBotMessageGate({ fetch: api.fetch }).check(input(), context);
    expect(result).toEqual({ refused: false, gate: { verdict: "unchecked" } });
  });

  it("delivers unchecked when the check times out", async () => {
    const fetchMock = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );
    const result = await new DecisionBotMessageGate({
      fetch: fetchMock,
      timeoutMs: 1,
    }).check(input(), context);
    expect(result).toEqual({ refused: false, gate: { verdict: "unchecked" } });
  });

  it("asks only the recipient's role question when no other teammate exists", async () => {
    const api = fakeTypesafe();
    await new DecisionBotMessageGate({ fetch: api.fetch }).check(
      input({ roster: [potato, docs] }),
      context,
    );
    expect(Object.keys(api.sent().questions)).toEqual(["role_fit"]);
  });

  it("sends the roster without the sender and recipient, the message and the sender's task", async () => {
    const api = fakeTypesafe();
    await new DecisionBotMessageGate({ fetch: api.fetch }).check(
      input({ senderTask: "Ship the release notes" }),
      context,
    );
    const state = api.sent().state;
    expect(state.sender).toEqual({ name: "Potato", description: "Dev Ops" });
    expect(state.recipient).toEqual({ name: "Documentation Writer", description: "Writes docs" });
    expect(state.teammates).toEqual([
      { id: "t1", name: "Crumb", description: "Past decisions" },
      { id: "t2", name: "Engineer", description: "Code and deploys" },
    ]);
    expect(state.sender_task).toBe("Ship the release notes");
    expect(state.message.text).toBe("The deploy finished; please update the changelog.");
    expect(api.sent().assets).toBeUndefined();
    expect(api.headers()["TypeSafe-Danger-Zone-Images"]).toBeUndefined();
  });

  it("sends a PNG attachment as an asset referenced from the message, with the images header", async () => {
    const api = fakeTypesafe();
    await new DecisionBotMessageGate({ fetch: api.fetch }).check(input({ images: [PNG] }), context);
    const sent = api.sent();
    const [reference] = Object.keys(sent.assets ?? {});
    expect(Object.keys(sent.assets ?? {})).toHaveLength(1);
    expect(sent.assets![reference!]).toEqual({
      type: "image",
      format: "png",
      data_base64: Buffer.from(PNG).toString("base64"),
    });
    expect(sent.state.message.images).toEqual([reference]);
    expect(api.headers()["TypeSafe-Danger-Zone-Images"]).toBe("true");
  });

  it("skips files that are not PNG or JPEG, and images over the size cap", () => {
    const text = new TextEncoder().encode("hello");
    const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
    const huge = new Uint8Array(BOT_MESSAGE_GATE_MAX_IMAGE_BYTES + 1);
    huge.set(JPEG);
    const { assets, references } = botMessageImageAssets([text, gif, huge, JPEG]);
    expect(references).toHaveLength(1);
    expect(Object.values(assets)).toEqual([
      { type: "image", format: "jpg", data_base64: Buffer.from(JPEG).toString("base64") },
    ]);
  });

  it("caps attached images at three per request", () => {
    const { references } = botMessageImageAssets([PNG, JPEG, PNG, JPEG]);
    expect(references).toHaveLength(3);
  });

  it("sends the key the check was given as the bearer, and no other", async () => {
    const api = fakeTypesafe();
    await new DecisionBotMessageGate({ fetch: api.fetch }).check(
      input({ checker: { provider: "typesafe", model: "jev-1.14.0", apiKey: "saved-member-key" } }),
      context,
    );
    expect(api.headers().Authorization).toBe("Bearer saved-member-key");
  });

  it("is built unless switched off; a check runs only when a key exists", () => {
    expect(createBotMessageGate({})).toBeInstanceOf(DecisionBotMessageGate);
    expect(createBotMessageGate({ RAKAZO_BOT_MESSAGE_GATE: "on" })).toBeInstanceOf(
      DecisionBotMessageGate,
    );
    expect(createBotMessageGate({ RAKAZO_BOT_MESSAGE_GATE: "off" })).toBeUndefined();
  });
});
