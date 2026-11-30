import type { AdapterContext } from "@rakazo/adapter-kit";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BotMessageCard, BotMessageGateInput } from "./bot-message-gate.js";
import {
  BOT_MESSAGE_GATE_MAX_IMAGE_BYTES,
  botMessageGateChecker,
  botMessageImageAssets,
  createBotMessageGate,
  DecisionBotMessageGate,
} from "./bot-message-gate.js";

const saved = vi.hoisted(() => ({
  keys: {} as Record<string, string>,
  approval: null as null | { provider: string; modelId: string },
}));
vi.mock("../approvals/decision-key.js", () => ({
  savedDecisionApiKey: async (_deps: unknown, _scope: unknown, provider: string) =>
    saved.keys[provider],
}));
vi.mock("../models/model-roles.js", () => ({
  effectiveModelRole: async () => ({ primary: saved.approval }),
}));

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
    sender: { name: string; description: string };
    recipient: { name: string; description: string };
    teammates: Array<{ id: string; name: string; description: string }>;
    message: { text: string; images?: string[] };
    sender_task?: string;
  };
  questions: Record<string, { criteria: Record<string, string> }>;
  assets?: Record<string, { type: string; format: string; data_base64: string }>;
};

type Scripted = { choice: string; p: number };

/**
 * A fake TypeSafe endpoint that answers with the given choices and records each request. `p` is the
 * probability on the chosen option; the rest is spread evenly over the other options.
 */
function fakeTypesafe(
  answers: Record<string, Scripted> | "unavailable" = { role_fit: { choice: "on_role", p: 0.9 } },
) {
  const endpoint = vi.fn<typeof fetch>(async (_url, init) => {
    if (answers === "unavailable") return new Response("", { status: 503 });
    // Every asked question needs an answer; one left unscripted answers "none" (or its first option).
    const questions = JSON.parse(String(init?.body)).questions as Record<
      string,
      { criteria: Record<string, string> }
    >;
    const out: Record<string, unknown> = {};
    for (const [id, question] of Object.entries(questions)) {
      const keys = Object.keys(question.criteria);
      const { choice, p } = answers[id] ?? {
        choice: keys.includes("none") ? "none" : keys[0]!,
        p: 0.9,
      };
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
    const api = fakeTypesafe({ role_fit: { choice: "on_role", p: 0.92 } });
    const result = await new DecisionBotMessageGate({ fetch: api.fetch }).check(input(), context);
    expect(result).toEqual({ refused: false, gate: { verdict: "on_role", confidence: 0.92 } });
  });

  it("refuses an off-role message and names the teammate whose role fits", async () => {
    const api = fakeTypesafe({
      role_fit: { choice: "off_role", p: 0.91 },
      owner: { choice: "t2", p: 0.85 },
    });
    const result = await new DecisionBotMessageGate({ fetch: api.fetch }).check(
      input({ message: "The Jev decision is final; record it." }),
      context,
    );
    expect(result).toEqual({ refused: true, confidence: 0.91, teammate: "Engineer" });
    const sent = api.sent();
    expect(sent.questions.role_fit!.criteria).toHaveProperty("off_role");
    expect(sent.questions.owner!.criteria).toEqual({
      t1: "Crumb",
      t2: "Engineer",
      none: "No listed teammate clearly covers this subject.",
    });
  });

  it("refuses without a teammate when no listed bot clearly covers the subject", async () => {
    const api = fakeTypesafe({
      role_fit: { choice: "off_role", p: 0.9 },
      owner: { choice: "none", p: 0.95 },
    });
    const result = await new DecisionBotMessageGate({ fetch: api.fetch }).check(input(), context);
    expect(result).toEqual({ refused: true, confidence: 0.9, teammate: undefined });
  });

  it("delivers an off-role answer below the refusal probability, as unsure", async () => {
    const api = fakeTypesafe({
      role_fit: { choice: "off_role", p: 0.8 },
      owner: { choice: "t1", p: 0.9 },
    });
    const result = await new DecisionBotMessageGate({ fetch: api.fetch }).check(input(), context);
    expect(result).toMatchObject({ refused: false, gate: { verdict: "unsure" } });
  });

  it("reads the off-role probability, not confidence, whatever the roster size", async () => {
    // 0.86 clears the 0.85 refusal bar; the owner question's option count has no bearing on it.
    const api = fakeTypesafe({ role_fit: { choice: "off_role", p: 0.86 } });
    const result = await new DecisionBotMessageGate({ fetch: api.fetch }).check(input(), context);
    expect(result).toEqual({ refused: true, confidence: 0.86, teammate: undefined });
  });

  it("drops a teammate pick the checker is unsure of but still refuses the message", async () => {
    const api = fakeTypesafe({
      role_fit: { choice: "off_role", p: 0.9 },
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

  describe("checker", () => {
    const deps = {} as Parameters<typeof botMessageGateChecker>[0];
    const scope = { userId: "user-1", spaceId: "space-1" };
    beforeEach(() => {
      saved.keys = {};
      saved.approval = null;
    });

    it("uses the member's approval decision model when its provider has a saved key", async () => {
      saved.approval = { provider: "openrouter", modelId: "typesafe/jev-1.14" };
      saved.keys = { openrouter: "or-key", typesafe: "ts-key" };
      await expect(botMessageGateChecker(deps, scope, {})).resolves.toEqual({
        provider: "openrouter",
        model: "typesafe/jev-1.14",
        apiKey: "or-key",
      });
    });

    it("falls back to the pinned Jev with a saved TypeSafe key, then the deployment's", async () => {
      saved.approval = { provider: "openai", modelId: "gpt-5" };
      saved.keys = { typesafe: "ts-key" };
      await expect(
        botMessageGateChecker(deps, scope, { TYPESAFE_API_KEY: "deployment-key" }),
      ).resolves.toEqual({ provider: "typesafe", model: "jev-1.14.0", apiKey: "ts-key" });
      saved.keys = {};
      await expect(
        botMessageGateChecker(deps, scope, { TYPESAFE_API_KEY: "deployment-key" }),
      ).resolves.toEqual({ provider: "typesafe", model: "jev-1.14.0", apiKey: "deployment-key" });
      await expect(botMessageGateChecker(deps, scope, {})).resolves.toBeUndefined();
    });
  });

  it("is built unless switched off; a check runs only when a key exists", () => {
    expect(createBotMessageGate({})).toBeInstanceOf(DecisionBotMessageGate);
    expect(createBotMessageGate({ RAKAZO_BOT_MESSAGE_GATE: "on" })).toBeInstanceOf(
      DecisionBotMessageGate,
    );
    expect(createBotMessageGate({ RAKAZO_BOT_MESSAGE_GATE: "off" })).toBeUndefined();
  });
});
