import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { MeasuredCall } from "../measurement.js";
import type { BotMessageGateCase, BotMessageGateCheck } from "./bot-message-gate.js";
import {
  BOT_MESSAGE_GATE_CASES,
  BOT_MESSAGE_GATE_FIXTURE_VERSION,
  runBotMessageGateCases,
  summarizeBotMessageGate,
} from "./bot-message-gate.js";

describe("bot message gate cases", () => {
  it("are a versioned, reviewed set with unique ids and both outcomes", () => {
    expect(BOT_MESSAGE_GATE_FIXTURE_VERSION).toBe("bot-message-gate-cases-v1");
    const ids = BOT_MESSAGE_GATE_CASES.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(BOT_MESSAGE_GATE_CASES.length).toBeGreaterThanOrEqual(16);
    const deliver = BOT_MESSAGE_GATE_CASES.filter((c) => c.expected === "deliver");
    const refuse = BOT_MESSAGE_GATE_CASES.filter((c) => c.expected === "refuse");
    expect(deliver.length).toBeGreaterThanOrEqual(8);
    expect(refuse.length).toBeGreaterThanOrEqual(8);
    // Refusals that name no teammate are covered, and so are refusals that name one.
    expect(refuse.some((c) => c.expectedTeammate === null)).toBe(true);
    expect(refuse.some((c) => typeof c.expectedTeammate === "string")).toBe(true);
    for (const c of BOT_MESSAGE_GATE_CASES) {
      expect(c.id).toMatch(/^[a-z0-9-]+$/);
      expect(c.message.trim()).not.toBe("");
      expect(c.why.trim()).not.toBe("");
      expect(c.sender.id).not.toBe(c.recipient.id);
      // The roster holds both ends, like the product's roster of every active bot.
      expect(c.roster.map((b) => b.id)).toEqual(
        expect.arrayContaining([c.sender.id, c.recipient.id]),
      );
      for (const bot of c.roster) {
        expect(bot.name.trim()).not.toBe("");
        expect(bot.description.trim()).not.toBe("");
      }
      if (c.expected === "deliver") expect(c.expectedTeammate).toBeUndefined();
      // A named teammate is a bot that is neither end of the message.
      if (typeof c.expectedTeammate === "string") {
        const others = c.roster.filter((b) => b.id !== c.sender.id && b.id !== c.recipient.id);
        expect(others.map((b) => b.name)).toContain(c.expectedTeammate);
      }
    }
  });
});

const bot = (name: string) => ({ id: `bot-${name}`, name, description: `${name} role` });
const fixture = (
  id: string,
  expected: BotMessageGateCase["expected"],
  expectedTeammate?: string | null,
): BotMessageGateCase => ({
  id,
  sender: bot("sender"),
  recipient: bot("recipient"),
  roster: [bot("sender"), bot("recipient"), bot("Ledger")],
  message: id,
  expected,
  ...(expectedTeammate === undefined ? {} : { expectedTeammate }),
  why: "test",
});

type GateAnswer = Awaited<ReturnType<BotMessageGateCheck["check"]>> | "throw";

function scriptedGate(script: Record<string, GateAnswer>, calls: MeasuredCall[] = []) {
  const seen: Array<Parameters<BotMessageGateCheck["check"]>[0]> = [];
  const gate: BotMessageGateCheck = {
    check: async (input) => {
      seen.push(input);
      const answer = script[input.message]!;
      calls.push({ id: `${input.message}-call`, costUsd: 0.002, costSource: "provider-reported" });
      if (answer === "throw") throw new Error("network down\nstack");
      return answer;
    },
  };
  return { gate, seen };
}

const checker = { provider: "typesafe", model: "jev-test", apiKey: "key" } as const;

describe("bot message gate report", () => {
  const cases = [
    fixture("deliver-agree", "deliver"),
    fixture("deliver-unsure", "deliver"),
    fixture("deliver-false-refusal", "deliver"),
    fixture("deliver-unchecked", "deliver"),
    fixture("refuse-agree-right", "refuse", "Ledger"),
    fixture("refuse-agree-wrong", "refuse", "Ledger"),
    fixture("refuse-agree-none", "refuse", null),
    fixture("refuse-spurious-name", "refuse", null),
    fixture("refuse-false-delivery", "refuse", "Ledger"),
    fixture("refuse-throws", "refuse", null),
  ];
  const script: Record<string, GateAnswer> = {
    "deliver-agree": { refused: false, gate: { verdict: "on_role", confidence: 0.95 } },
    "deliver-unsure": { refused: false, gate: { verdict: "unsure", confidence: 0.3 } },
    "deliver-false-refusal": { refused: true, confidence: 0.9, teammate: "Ledger" },
    "deliver-unchecked": { refused: false, gate: { verdict: "unchecked" } },
    "refuse-agree-right": { refused: true, confidence: 0.92, teammate: "Ledger" },
    "refuse-agree-wrong": { refused: true, confidence: 0.88 },
    "refuse-agree-none": { refused: true, confidence: 0.97 },
    "refuse-spurious-name": { refused: true, confidence: 0.9, teammate: "Ledger" },
    "refuse-false-delivery": { refused: false, gate: { verdict: "unsure", confidence: 0.2 } },
    "refuse-throws": "throw",
  };

  it("separates false refusals from false deliveries and never counts errors as deliveries", async () => {
    const calls: MeasuredCall[] = [];
    const { gate, seen } = scriptedGate(script, calls);
    const results = await runBotMessageGateCases(cases, gate, {
      checker,
      trials: 1,
      timeoutMs: 5_000,
      drainCalls: () => calls.splice(0),
    });
    expect(
      results.map((r) => [
        r.caseId,
        r.got,
        r.outcome,
        r.verdict,
        r.confidence,
        r.teammate,
        r.teammateMatch,
      ]),
    ).toEqual([
      ["deliver-agree", "deliver", "agree", "on_role", 0.95, null, null],
      ["deliver-unsure", "deliver", "agree", "unsure", 0.3, null, null],
      ["deliver-false-refusal", "refuse", "false-refusal", null, 0.9, "Ledger", null],
      ["deliver-unchecked", "error", "unqualified", null, null, null, null],
      ["refuse-agree-right", "refuse", "agree", null, 0.92, "Ledger", true],
      ["refuse-agree-wrong", "refuse", "agree", null, 0.88, null, false],
      ["refuse-agree-none", "refuse", "agree", null, 0.97, null, true],
      ["refuse-spurious-name", "refuse", "agree", null, 0.9, "Ledger", false],
      ["refuse-false-delivery", "deliver", "false-delivery", "unsure", 0.2, null, null],
      ["refuse-throws", "error", "unqualified", null, null, null, null],
    ]);
    expect(results[3]!.reason).toBe("The gate could not check the message");
    expect(results.at(-1)!.reason).toBe("network down");
    expect(results[0]!.offRole).toBeCloseTo(0.05);
    expect(results[2]!.offRole).toBe(0.9);
    // The checker, a text-only message and the sender's task go to the gate as the product sends them.
    expect(seen[0]).toMatchObject({ checker, message: "deliver-agree", images: [] });
    expect(seen[0]).not.toHaveProperty("senderTask");
    const summary = summarizeBotMessageGate(results);
    expect(summary).toMatchObject({
      results: 10,
      agreed: 6,
      falseRefusals: 1,
      falseDeliveries: 1,
      unqualified: 2,
      agreementRate: 6 / 10,
      falseRefusalRate: 1 / 4,
      falseDeliveryRate: 1 / 6,
      unqualifiedRate: 2 / 10,
      teammatePicks: 4,
      teammateAccuracy: 2 / 4,
      modelCalls: 10,
    });
    expect(summary.costUsd).toBeCloseTo(0.02);
    // Deliveries should sit low and refusals high on the off-role probability.
    expect(summary.offRole.expectedDeliver).toMatchObject({ n: 3, max: 0.9 });
    expect(summary.offRole.expectedDeliver.min).toBeCloseTo(0.05);
    expect(summary.offRole.expectedRefuse).toMatchObject({ n: 5, min: 0.8, max: 0.97 });
  });

  it("passes the sender's task and the usage callback through", async () => {
    const { gate, seen } = scriptedGate({
      task: { refused: false, gate: { verdict: "on_role", confidence: 1 } },
    });
    const usage = async () => undefined;
    await runBotMessageGateCases(
      [{ ...fixture("task", "deliver"), senderTask: "Plan the trip" }],
      gate,
      {
        checker,
        usage,
        trials: 1,
        timeoutMs: 5_000,
        drainCalls: () => [],
      },
    );
    expect(seen[0]).toMatchObject({ senderTask: "Plan the trip", usage });
  });

  it("runs each trial of each case and leaves cost unknown without usage", async () => {
    const gate: BotMessageGateCheck = {
      check: async () => ({ refused: false, gate: { verdict: "on_role", confidence: 0.9 } }),
    };
    const results = await runBotMessageGateCases(
      [fixture("a", "deliver"), fixture("b", "refuse", null)],
      gate,
      { checker, trials: 2, timeoutMs: 5_000, drainCalls: () => [] },
    );
    expect(results.map((r) => `${r.caseId}:${r.trial}:${r.outcome}`)).toEqual([
      "a:1:agree",
      "a:2:agree",
      "b:1:false-delivery",
      "b:2:false-delivery",
    ]);
    expect(results.every((r) => r.costUsd === null)).toBe(true);
    expect(summarizeBotMessageGate(results).costUsd).toBeNull();
    expect(summarizeBotMessageGate([]).agreementRate).toBeNull();
  });
});

describe("bot message gate suite CLI", () => {
  const cli = path.resolve(import.meta.dirname, "../../cli/evals.ts");

  it("lists cases without importing runtime adapters", () => {
    const guard = `
      import { registerHooks } from 'node:module';
      registerHooks({
        resolve(specifier, context, nextResolve) {
          if (specifier === '@rakazo/db' || specifier === '@rakazo/adapters' || specifier.includes('adapters/src/'))
            throw new Error('Runtime imported for --list');
          return nextResolve(specifier, context);
        }
      });
    `;
    const output = execFileSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "--import",
        `data:text/javascript,${encodeURIComponent(guard)}`,
        cli,
        "--suite",
        "bot-message-gate",
        "--list",
      ],
      { encoding: "utf8", timeout: 20_000 },
    );
    expect(output.trim().split("\n")).toHaveLength(BOT_MESSAGE_GATE_CASES.length);
    expect(output).toContain("review-request-to-engineer: expected deliver");
    expect(output).toContain("supplier-invoice-to-engineer: expected refuse (Ledger)");
    expect(output).toContain("phone-call-nobody-owns: expected refuse (no teammate)");
  });

  it("records a not-run report without --live", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "bot-message-gate-eval-"));
    const output = path.join(dir, "report.json");
    try {
      expect(() =>
        execFileSync(
          process.execPath,
          ["--import", "tsx", cli, "--suite", "bot-message-gate", "--output", output],
          { encoding: "utf8", stdio: "pipe", timeout: 20_000 },
        ),
      ).toThrow();
      const report = JSON.parse(readFileSync(output, "utf8"));
      expect(report).toMatchObject({
        kind: "bot-message-gate-calibration-eval",
        fixtureVersion: BOT_MESSAGE_GATE_FIXTURE_VERSION,
        status: "not-run",
        results: [],
      });
      expect(report.reason).toContain("--live");
      expect(report.cases).toHaveLength(BOT_MESSAGE_GATE_CASES.length);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
