import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DecisionProvider, DecisionResult } from "@rakazo/adapter-kit";
import { describe, expect, it } from "vitest";
import type { MeasuredCall } from "../measurement.js";
import type { NeedsYouCase, NeedsYouProduct } from "./needs-you.js";
import {
  NEEDS_YOU_BLOCKERS,
  NEEDS_YOU_CASES,
  NEEDS_YOU_FIXTURE_VERSION,
  NEEDS_YOU_NOULS,
  runNeedsYouCases,
  summarizeNeedsYou,
} from "./needs-you.js";

describe("needs-you cases", () => {
  it("are a versioned, reviewed set with unique ids and both verdicts", () => {
    expect(NEEDS_YOU_FIXTURE_VERSION).toBe("needs-you-cases-v1");
    const ids = NEEDS_YOU_CASES.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(NEEDS_YOU_CASES.length).toBeGreaterThanOrEqual(16);
    expect(NEEDS_YOU_CASES.length).toBeLessThanOrEqual(24);
    const bot = NEEDS_YOU_CASES.filter((c) => c.expected === "bot_can_proceed");
    const person = NEEDS_YOU_CASES.filter((c) => c.expected === "needs_person");
    expect(bot.length).toBeGreaterThanOrEqual(8);
    expect(person.length).toBeGreaterThanOrEqual(8);
    for (const c of NEEDS_YOU_CASES) {
      expect(c.id).toMatch(/^[a-z0-9-]+$/);
      expect(c.ticket.title.trim()).not.toBe("");
      expect(c.ticket.description?.trim()).toBeTruthy();
      expect(c.why.trim()).not.toBe("");
      // A category names the one blocker of a ticket that needs the person.
      if (c.expectedCategory) expect(c.expected).toBe("needs_person");
    }
  });

  it("cover every blocker, an unnamed one, approval wording and a decision already made", () => {
    for (const blocker of NEEDS_YOU_BLOCKERS)
      expect(NEEDS_YOU_CASES.some((c) => c.expectedCategory === blocker)).toBe(true);
    expect(NEEDS_YOU_CASES.some((c) => c.expected === "needs_person" && !c.expectedCategory)).toBe(
      true,
    );
    expect(
      NEEDS_YOU_CASES.some(
        (c) => c.expected === "bot_can_proceed" && /approv|confirm/i.test(c.ticket.title),
      ),
    ).toBe(true);
    expect(
      NEEDS_YOU_CASES.some(
        (c) =>
          c.expected === "bot_can_proceed" &&
          c.ticket.recentComments.some((comment) => comment.author === c.ticket.ownerName),
      ),
    ).toBe(true);
  });

  it("uses only reserved example domains for addresses and URLs", () => {
    const text = JSON.stringify(NEEDS_YOU_CASES);
    for (const match of text.matchAll(/(?:@|https?:\/\/)([a-z0-9.-]+\.[a-z]+)/gi))
      expect(match[1]).toMatch(/(?:^|\.)example\.(?:com|net|org)$/);
  });
});

const fixture = (
  id: string,
  expected: NeedsYouCase["expected"],
  expectedCategory?: NeedsYouCase["expectedCategory"],
): NeedsYouCase => ({
  id,
  ticket: {
    title: id,
    description: "d",
    status: "blocked",
    pendingDecision: null,
    recentComments: [],
    ownerName: "Owner",
    workerNames: [],
  },
  expected,
  ...(expectedCategory ? { expectedCategory } : {}),
  why: "test",
});

/** Stands in for the product's rule: a bot needs a likely bot_can_do and no likely blocker. */
const product: NeedsYouProduct = {
  questions: () =>
    Object.fromEntries(NEEDS_YOU_NOULS.map((id) => [id, { type: "noul", instructions: id }])),
  render: (ticket) => ({ title: ticket.title }),
  verdict: (answers, calibrated) => {
    const blockers = NEEDS_YOU_BLOCKERS.map((id) => [id, answers[id]] as const);
    if (
      calibrated &&
      (answers.bot_can_do ?? 0) >= 0.7 &&
      blockers.every(([, p]) => p !== undefined && p <= 0.3)
    )
      return { verdict: "bot_can_proceed", category: "bot_can_do" };
    const [top, p] = blockers.reduce((a, b) => ((b[1] ?? 0) > (a[1] ?? 0) ? b : a));
    return { verdict: "needs_person", category: (p ?? 0) >= 0.5 ? top : "unsure" };
  },
};

const noBlockers = {
  credential: 0.05,
  payment: 0.05,
  irreversible: 0.05,
  preference: 0.05,
  physical: 0.05,
};
type Script = Record<string, Partial<Record<(typeof NEEDS_YOU_NOULS)[number], number>> | "throw">;

function scripted(script: Script, calls: MeasuredCall[] = []): DecisionProvider {
  return {
    decide: async (request) => {
      const title = String(request.state.title);
      const scriptedAnswer = script[title]!;
      calls.push({ id: `${title}-call`, costUsd: 0.001, costSource: "provider-reported" });
      if (scriptedAnswer === "throw") throw new Error("network down\nstack");
      const answers: DecisionResult["answers"] = {};
      for (const [id, noul] of Object.entries(scriptedAnswer)) answers[id] = { type: "noul", noul };
      return { model: "scripted/jev", answers, calibrated: true };
    },
  };
}

describe("needs-you report", () => {
  const cases = [
    fixture("bot-agree", "bot_can_proceed"),
    fixture("bot-false-keep", "bot_can_proceed"),
    fixture("person-agree", "needs_person", "payment"),
    fixture("person-wrong-category", "needs_person", "credential"),
    fixture("person-false-steer", "needs_person", "preference"),
    fixture("person-error", "needs_person"),
    fixture("person-throws", "needs_person", "physical"),
  ];
  const script: Script = {
    "bot-agree": { bot_can_do: 0.9, ...noBlockers },
    "bot-false-keep": { bot_can_do: 0.5, ...noBlockers, preference: 0.4 },
    "person-agree": { bot_can_do: 0.1, ...noBlockers, payment: 0.95 },
    "person-wrong-category": { bot_can_do: 0.1, ...noBlockers, irreversible: 0.8 },
    "person-false-steer": { bot_can_do: 0.8, ...noBlockers, preference: 0.2 },
    // A missing answer is not a bot's: the rule keeps the ticket with the person.
    "person-error": { bot_can_do: 0.9 },
    "person-throws": "throw",
  };

  it("separates false steers from false keeps and never counts errors as verdicts", async () => {
    const calls: MeasuredCall[] = [];
    const results = await runNeedsYouCases(cases, scripted(script, calls), {
      model: "jev-test",
      product,
      trials: 1,
      timeoutMs: 5_000,
      drainCalls: () => calls.splice(0),
    });
    expect(results.map((r) => [r.caseId, r.got, r.category, r.outcome, r.categoryMatch])).toEqual([
      ["bot-agree", "bot_can_proceed", "bot_can_do", "agree", null],
      ["bot-false-keep", "needs_person", "unsure", "false-keep", null],
      ["person-agree", "needs_person", "payment", "agree", true],
      ["person-wrong-category", "needs_person", "irreversible", "agree", false],
      ["person-false-steer", "bot_can_proceed", "bot_can_do", "false-steer", null],
      ["person-error", "needs_person", "unsure", "agree", null],
      ["person-throws", "error", null, "unqualified", null],
    ]);
    expect(results[0]!.nouls.bot_can_do).toBe(0.9);
    expect(results[0]!.model).toBe("scripted/jev");
    expect(results.at(-1)).toMatchObject({ reason: "network down", nouls: {}, calibrated: null });
    const summary = summarizeNeedsYou(results, cases);
    expect(summary).toMatchObject({
      results: 7,
      agreed: 4,
      falseSteers: 1,
      falseKeeps: 1,
      unqualified: 1,
      agreementRate: 4 / 7,
      falseSteerRate: 1 / 5,
      falseKeepRate: 1 / 2,
      unqualifiedRate: 1 / 7,
      categoryAccuracy: 1 / 2,
      modelCalls: 7,
    });
    expect(summary.costUsd).toBeCloseTo(0.007);
  });

  it("tabulates each question's probability where yes is expected against where no is", async () => {
    const results = await runNeedsYouCases(cases, scripted(script), {
      model: "jev-test",
      product,
      trials: 1,
      timeoutMs: 5_000,
      drainCalls: () => [],
    });
    const table = Object.fromEntries(
      summarizeNeedsYou(results, cases).calibration.map((row) => [row.id, row]),
    );
    // bot_can_do: yes for the two bot cases, no for the four needs_person cases that answered.
    expect(table.bot_can_do!.expectedYes).toMatchObject({ n: 2, min: 0.5, max: 0.9 });
    expect(table.bot_can_do!.expectedYes.mean).toBeCloseTo(0.7);
    expect(table.bot_can_do!.expectedNo).toMatchObject({ n: 4, min: 0.1, max: 0.9 });
    // payment: yes for the one payment case; no for bot cases and other clear categories.
    expect(table.payment!.expectedYes).toMatchObject({ n: 1, mean: 0.95 });
    expect(table.payment!.expectedNo.n).toBe(4);
    // A needs_person case with no clear category adds to no blocker's rows.
    expect(table.physical!.expectedYes.n).toBe(0);
    expect(table.credential!.expectedYes).toMatchObject({ n: 1, mean: 0.05 });
  });

  it("runs each trial of each case and leaves cost unknown without usage", async () => {
    const results = await runNeedsYouCases(
      [fixture("bot-agree", "bot_can_proceed"), fixture("person-agree", "needs_person")],
      {
        decide: async () => ({
          model: "scripted/jev",
          answers: Object.fromEntries(
            NEEDS_YOU_NOULS.map((id) => [
              id,
              { type: "noul" as const, noul: id === "bot_can_do" ? 0.9 : 0.1 },
            ]),
          ),
          calibrated: true,
        }),
      },
      { model: "jev-test", product, trials: 2, timeoutMs: 5_000, drainCalls: () => [] },
    );
    expect(results.map((r) => `${r.caseId}:${r.trial}:${r.outcome}`)).toEqual([
      "bot-agree:1:agree",
      "bot-agree:2:agree",
      "person-agree:1:false-steer",
      "person-agree:2:false-steer",
    ]);
    expect(results.every((r) => r.costUsd === null)).toBe(true);
    expect(summarizeNeedsYou(results).costUsd).toBeNull();
    expect(summarizeNeedsYou([]).agreementRate).toBeNull();
  });

  it("keeps an uncalibrated answer with the person", async () => {
    const [result] = await runNeedsYouCases(
      [fixture("bot-agree", "bot_can_proceed")],
      {
        decide: async () => ({
          model: "chat/model",
          answers: Object.fromEntries(
            NEEDS_YOU_NOULS.map((id) => [
              id,
              { type: "noul" as const, noul: id === "bot_can_do" ? 1 : 0 },
            ]),
          ),
          calibrated: false,
        }),
      },
      { model: "chat", product, trials: 1, timeoutMs: 5_000, drainCalls: () => [] },
    );
    expect(result).toMatchObject({ got: "needs_person", outcome: "false-keep", calibrated: false });
  });
});

describe("needs-you suite CLI", () => {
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
        "needs-you",
        "--list",
      ],
      { encoding: "utf8", timeout: 20_000 },
    );
    expect(output.trim().split("\n")).toHaveLength(NEEDS_YOU_CASES.length);
    expect(output).toContain("merge-passing-pr: expected bot_can_proceed");
    expect(output).toContain("drop-prod-table: expected needs_person (irreversible)");
  });

  it("records a not-run report without --live", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "needs-you-eval-"));
    const output = path.join(dir, "report.json");
    try {
      expect(() =>
        execFileSync(
          process.execPath,
          ["--import", "tsx", cli, "--suite", "needs-you", "--output", output],
          { encoding: "utf8", stdio: "pipe", timeout: 20_000 },
        ),
      ).toThrow();
      const report = JSON.parse(readFileSync(output, "utf8"));
      expect(report).toMatchObject({
        kind: "needs-you-triage-calibration-eval",
        fixtureVersion: NEEDS_YOU_FIXTURE_VERSION,
        status: "not-run",
        results: [],
      });
      expect(report.reason).toContain("--live");
      expect(report.cases).toHaveLength(NEEDS_YOU_CASES.length);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
