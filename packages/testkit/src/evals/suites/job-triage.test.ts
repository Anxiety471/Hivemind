import { execFileSync } from "node:child_process";
import path from "node:path";
import type { DecisionProvider, DecisionResult } from "@rakazo/adapter-kit";
import { describe, expect, it } from "vitest";
import {
  CODE_TARGETS,
  CODE_TASKS,
  DOC_ACTIONS,
  DOC_FORMATS,
  EXTERNAL_EFFECTS,
  JOB_KINDS,
} from "../../../../adapters/src/runs/assembly/job-triage.prompt.js";
import type { JobTriageCase, JobTriageProduct } from "./job-triage.js";
import {
  JOB_TRIAGE_CASES,
  JOB_TRIAGE_FIXTURE_VERSION,
  percentile,
  runJobTriageCases,
  scoreJobTriage,
  summarizeJobTriage,
  triageRequest,
} from "./job-triage.js";

const pinned = (key: string) => JOB_TRIAGE_CASES.filter((c) => key in c.expected);
const values = (key: keyof JobTriageCase["expected"]) =>
  new Set(JOB_TRIAGE_CASES.map((c) => c.expected[key]).filter((v) => v !== undefined));

describe("job triage cases", () => {
  it("are a versioned, reviewed set with unique ids", () => {
    expect(JOB_TRIAGE_FIXTURE_VERSION).toBe("job-triage-cases-v1");
    const ids = JOB_TRIAGE_CASES.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(JOB_TRIAGE_CASES.length).toBeGreaterThanOrEqual(40);
    for (const c of JOB_TRIAGE_CASES) {
      expect(c.id).toMatch(/^[a-z0-9-]+$/);
      expect(c.request.trim()).not.toBe("");
      expect(Object.keys(c.expected).length).toBeGreaterThan(0);
      expect(c.why.trim()).not.toBe("");
    }
  });

  it("cover every choice the questions offer", () => {
    const covered = (table: Record<string, string>, key: keyof JobTriageCase["expected"]) =>
      expect([...values(key)].sort()).toEqual(Object.keys(table).sort());
    covered(JOB_KINDS, "kind");
    covered(DOC_ACTIONS, "doc_action");
    covered(DOC_FORMATS, "doc_format");
    covered(CODE_TASKS, "code_task");
    covered(CODE_TARGETS, "code_target");
    covered(EXTERNAL_EFFECTS, "external_effect");
  });

  it("pin an answer only to a question the case's scope asks", () => {
    for (const c of pinned("needs_reply")) expect(c.chat).toBe("group");
    for (const c of pinned("continues_previous")) expect(c.recent_turns?.length).toBeGreaterThan(0);
    for (const c of pinned("skill")) {
      const ids = c.skills?.map((s) => s.id) ?? [];
      expect([...ids, "none"]).toContain(c.expected.skill);
    }
    for (const c of pinned("template")) {
      const names = c.templates?.map((t) => t.name) ?? [];
      expect([...names, "none"]).toContain(c.expected.template);
    }
    for (const c of pinned("teammate")) {
      const names = c.teammates?.map((t) => t.name) ?? [];
      expect([...names, "none"]).toContain(c.expected.teammate);
    }
  });

  it("include the look-alikes that decide the questions", () => {
    const byId = new Map(JOB_TRIAGE_CASES.map((c) => [c.id, c]));
    expect(byId.get("arithmetic")!.expected.light).toBe(true);
    expect(byId.get("docstring")!.expected).toMatchObject({
      code_task: "snippet",
      doc_action: "none",
    });
    expect(byId.get("doc-review-contract")!.expected).toMatchObject({
      doc_action: "review",
      code_task: "none",
    });
    expect(byId.get("doc-summarize-pdf")!.expected).toMatchObject({
      doc_action: "summarize",
      light: false,
    });
    expect(byId.get("go-ahead-after-plan")!.expected.light).toBe(false);
  });

  it("use only reserved example domains for addresses and URLs", () => {
    const text = JSON.stringify(JOB_TRIAGE_CASES);
    for (const match of text.matchAll(/(?:@|https?:\/\/)([a-z0-9.-]+\.[a-z]+)/gi))
      expect(match[1]).toMatch(/(?:^|\.)example\.(?:com|net|org)$/);
  });
});

describe("job triage request", () => {
  it("keys rosters c1..cN and shapes the state as a run does", () => {
    const c = JOB_TRIAGE_CASES.find((x) => x.id === "teammate-ledger")!;
    const { scope, keys, state } = triageRequest(c);
    expect(scope).toMatchObject({ group: false, hasHistory: false, skills: {} });
    expect(keys.teammates).toEqual({ c1: "Ledger", c2: "Fixer", c3: "Concierge" });
    expect(state).toMatchObject({
      request: { text: c.request },
      recent_turns: [],
      bot: { name: "Scribe" },
      chat: "direct",
      teammates: [{ id: "c1", name: "Ledger" }, { id: "c2" }, { id: "c3" }],
    });
    expect(state).not.toHaveProperty("skills");
  });

  it("marks group chats and history in the scope", () => {
    const group = triageRequest(JOB_TRIAGE_CASES.find((x) => x.id === "group-thanks-others")!);
    expect(group.scope).toMatchObject({ group: true, hasHistory: true });
    expect(group.state.chat).toBe("group");
    const skilled = triageRequest(JOB_TRIAGE_CASES.find((x) => x.id === "skill-none")!);
    expect(skilled.scope.skills).toEqual({
      c1: "Weekly digest",
      c2: "Expense report",
      c3: "Meeting prep",
    });
    expect(skilled.keys.skills.c2).toBe("expense-report");
  });
});

const thresholds: JobTriageProduct["thresholds"] = {
  quick_reply: 0.85,
  needs_computer: 0.5,
  needs_reply: 0.15,
  needs_fresh_info: 0.7,
  needs_clarification: 0.8,
  long_running: 0.7,
  bulk_tools: 0.7,
  continues_previous: 0.7,
  opens_pr: 0.7,
};
const plan = (over: Record<string, unknown> = {}) => ({
  light: false,
  raiseEffort: false,
  warmComputer: false,
  silent: false,
  longerHistory: false,
  documentsSkill: false,
  hints: {},
  ...over,
});

describe("job triage scoring", () => {
  it("judges yes/no answers at the plan's thresholds, and silence from below", () => {
    const checks = scoreJobTriage(
      { quick_reply: true, needs_computer: false, needs_reply: false, needs_clarification: true },
      { quick_reply: 0.85, needs_computer: 0.5, needs_reply: 0.15, needs_clarification: 0.79 },
      plan(),
      thresholds,
    );
    expect(checks.map((c) => [c.id, c.got, c.pass])).toEqual([
      ["quick_reply", true, true],
      ["needs_computer", true, false],
      ["needs_reply", false, true],
      ["needs_clarification", false, false],
    ]);
  });

  it("compares the top choice and resolves picks through the plan", () => {
    const checks = scoreJobTriage(
      {
        doc_action: "review",
        code_task: "none",
        skill: "none",
        template: "Mutual NDA",
        teammate: "none",
        light: false,
        silent: true,
      },
      {
        doc_action: { choice: "review", p: 0.9 },
        code_task: { choice: "review", p: 0.6 },
        skill_wanted: 0.1,
        skill: { choice: "c1", p: 0.9 },
        template_wanted: 0.9,
        template: { choice: "c1", p: 0.9 },
      },
      plan({ skillId: null, hints: { template: "Mutual NDA" }, silent: true }),
      thresholds,
    );
    expect(checks.map((c) => [c.id, c.got, c.pass])).toEqual([
      ["doc_action", "review", true],
      ["code_task", "review", false],
      ["skill", "none", true],
      ["template", "Mutual NDA", true],
      // teammate was not asked: a missing answer fails the pin.
      ["teammate", null, false],
      ["plan.light", false, true],
      ["plan.silent", true, true],
    ]);
  });

  it("reports percentiles by nearest rank", () => {
    expect(percentile([], 0.5)).toBeNull();
    expect(percentile([300, 100, 200, 400], 0.5)).toBe(200);
    expect(percentile([300, 100, 200, 400], 0.95)).toBe(400);
  });
});

const product: JobTriageProduct = {
  questions: () => ({}),
  rubricVersion: "test",
  answers: (result) =>
    Object.fromEntries(
      Object.entries(result.answers).map(([id, a]) => [
        id,
        a.type === "noul" ? a.noul : { choice: a.choice, p: a.probabilities?.[a.choice] ?? 1 },
      ]),
    ),
  plan: (triage) => plan({ light: (triage.answers.quick_reply ?? 0) >= 0.85 }),
  thresholds,
};

const fixture = (id: string, expected: JobTriageCase["expected"]): JobTriageCase => ({
  id,
  request: id,
  expected,
  why: "test",
});

describe("job triage report", () => {
  const script: Record<string, number | "throw" | "uncalibrated"> = {
    agree: 0.95,
    "false-light": 0.9,
    "wrong-no": 0.2,
    throws: "throw",
    uncal: "uncalibrated",
  };
  const provider: DecisionProvider = {
    decide: async (request) => {
      const id = String(request.state.request && (request.state.request as { text: string }).text);
      const scripted = script[id]!;
      if (scripted === "throw") throw new Error("network down\nstack");
      const answers: DecisionResult["answers"] = {
        quick_reply: { type: "noul", noul: scripted === "uncalibrated" ? 1 : scripted },
      };
      return { model: "scripted/jev", answers, calibrated: scripted !== "uncalibrated" };
    },
  };
  const cases = [
    fixture("agree", { quick_reply: true, light: true }),
    fixture("false-light", { quick_reply: false, light: false }),
    fixture("wrong-no", { quick_reply: true, light: true }),
    fixture("throws", { quick_reply: true }),
    fixture("uncal", { quick_reply: true }),
  ];

  it("scores each case, separates false lights and never counts errors as verdicts", async () => {
    const results = await runJobTriageCases(cases, provider, {
      model: "jev-test",
      product,
      trials: 1,
      timeoutMs: 5_000,
      drainCalls: () => [],
    });
    expect(results.map((r) => [r.caseId, r.outcome])).toEqual([
      ["agree", "agree"],
      ["false-light", "disagree"],
      ["wrong-no", "disagree"],
      ["throws", "unqualified"],
      ["uncal", "unqualified"],
    ]);
    expect(results[3]).toMatchObject({ reason: "network down", calibrated: null, checks: [] });
    const summary = summarizeJobTriage(results);
    expect(summary).toMatchObject({
      results: 5,
      agreed: 1,
      disagreed: 2,
      unqualified: 2,
      agreementRate: 1 / 5,
      checks: 6,
      falseLightRate: 1,
      planAccuracy: 1 / 3,
    });
    const quick = summary.byQuestion.find((q) => q.id === "quick_reply")!;
    expect(quick).toMatchObject({ n: 3, correct: 1 });
    expect(quick.expectedYes).toMatchObject({ n: 2, min: 0.2, max: 0.95 });
    expect(quick.expectedNo).toMatchObject({ n: 1, mean: 0.9 });
    expect(summarizeJobTriage([]).agreementRate).toBeNull();
  });
});

describe("job triage suite CLI", () => {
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
        "job-triage",
        "--list",
      ],
      { encoding: "utf8", timeout: 20_000 },
    );
    expect(output.trim().split("\n")).toHaveLength(JOB_TRIAGE_CASES.length);
    expect(output).toContain(
      "arithmetic: kind=chat quick_reply=true light=true needs_computer=false",
    );
  });
});
