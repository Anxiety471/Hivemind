import type { AdapterContext } from "@rakazo/adapter-kit";
import { deferred } from "@rakazo/core/test-async";
import { describe, expect, it, vi } from "vitest";
import type { JobTriage, JobTriageAnswers, JobTriageInput } from "./job-triage.js";
import { createJobTriager, DecisionJobTriager, jobTriagePlan } from "./job-triage.js";
import { jobTriageHintsPrompt } from "./job-triage.prompt.js";

const context: AdapterContext = {
  operationId: "triage",
  traceId: "trace",
  userId: "user-1",
  spaceId: "space-1",
  runId: "run-1",
  signal: new AbortController().signal,
};

function input(overrides: Partial<JobTriageInput> = {}): JobTriageInput {
  return {
    checker: { provider: "typesafe", model: "jev-1.14.0", apiKey: "fake" },
    scope: { group: false, hasHistory: false, skills: {}, templates: {}, teammates: {} },
    keys: { skills: {}, templates: {}, teammates: {} },
    state: { request: { text: "thanks!" }, recent_turns: [] },
    ...overrides,
  };
}

/** A noul's probability of yes, or a choice with the probability on the chosen option. */
type Scripted = number | { choice: string; p: number };

/** A fake decisions endpoint: unscripted nouls answer 0.1, unscripted choices their first option. */
function fakeDecisions(answers: Record<string, Scripted> | "unavailable" | "hang") {
  const endpoint = vi.fn<typeof fetch>(async (_url, init) => {
    if (answers === "unavailable") return new Response("", { status: 503 });
    if (answers === "hang") {
      const held = deferred<Response>();
      init?.signal?.addEventListener("abort", () => held.reject(init.signal?.reason));
      return held.promise;
    }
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
      const { choice, p } = typeof scripted === "object" ? scripted : { choice: keys[0]!, p: 0.9 };
      const rest = keys.length > 1 ? (1 - p) / (keys.length - 1) : 0;
      out[id] = {
        type: "choice",
        choice,
        probabilities: Object.fromEntries(keys.map((key) => [key, key === choice ? p : rest])),
      };
    }
    return Response.json({ id: "req-1", model: "jev-1.14.0", answers: out });
  });
  const sent = () =>
    JSON.parse(String(endpoint.mock.calls[0]?.[1]?.body)) as {
      state: Record<string, unknown>;
      questions: Record<string, unknown>;
    };
  return { fetch: endpoint, sent };
}

function triage(answers: JobTriageAnswers, keys: Partial<JobTriage["keys"]> = {}): JobTriage {
  return {
    rubric: "test",
    model: "jev-1.14.0",
    ms: 10,
    answers,
    keys: { skills: {}, templates: {}, teammates: {}, ...keys },
  };
}

const none = { choice: "none", p: 0.9 } as const;

describe("job triage request", () => {
  it("asks the group and roster questions only when the run has them", async () => {
    const direct = fakeDecisions({});
    await new DecisionJobTriager({ fetch: direct.fetch }).triage(input(), context);
    expect(direct.sent().questions).not.toHaveProperty("needs_reply");
    expect(direct.sent().questions).not.toHaveProperty("skill");

    const group = fakeDecisions({});
    await new DecisionJobTriager({ fetch: group.fetch }).triage(
      input({
        scope: {
          group: true,
          hasHistory: true,
          skills: { c1: "Weekly report" },
          templates: {},
          teammates: { c1: "Potato" },
        },
      }),
      context,
    );
    expect(group.sent().questions).toHaveProperty("needs_reply");
    expect(group.sent().questions).toHaveProperty("continues_previous");
    expect(group.sent().questions).toHaveProperty("skill");
    expect(group.sent().questions).toHaveProperty("teammate");
    expect(group.sent().questions).not.toHaveProperty("template");
  });

  it("maps answers back to probabilities the plan reads", async () => {
    const api = fakeDecisions({ quick_reply: 0.93, kind: { choice: "chat", p: 0.8 } });
    const result = await new DecisionJobTriager({ fetch: api.fetch }).triage(input(), context);
    expect(result?.answers.quick_reply).toBe(0.93);
    expect(result?.answers.kind).toEqual({ choice: "chat", p: 0.8 });
    expect(jobTriagePlan(result).light).toBe(true);
  });

  it("gives up on an unavailable or slow provider so the run starts untriaged", async () => {
    const down = fakeDecisions("unavailable");
    await expect(
      new DecisionJobTriager({ fetch: down.fetch }).triage(input(), context),
    ).resolves.toBeUndefined();
    const slow = fakeDecisions("hang");
    await expect(
      new DecisionJobTriager({ fetch: slow.fetch, timeoutMs: 5 }).triage(input(), context),
    ).resolves.toBeUndefined();
  });

  it("is off when the deployment switches it off", () => {
    expect(createJobTriager({})).toBeInstanceOf(DecisionJobTriager);
    expect(createJobTriager({ RAKAZO_JOB_TRIAGE: "off" })).toBeUndefined();
  });
});

describe("job triage plan", () => {
  it("changes nothing without an answer", () => {
    expect(jobTriagePlan(undefined)).toEqual({
      light: false,
      raiseEffort: false,
      warmComputer: false,
      silent: false,
      longerHistory: false,
      documentsSkill: false,
      hints: {},
    });
  });

  it("takes the light model only for a likely quick reply with no real work in it", () => {
    expect(jobTriagePlan(triage({ quick_reply: 0.9 })).light).toBe(true);
    expect(jobTriagePlan(triage({ quick_reply: 0.8 })).light).toBe(false);
    // A short "send it" still contacts someone, and "go ahead" continues heavier work.
    expect(
      jobTriagePlan(triage({ quick_reply: 0.95, external_effect: { choice: "contacts", p: 0.6 } }))
        .light,
    ).toBe(false);
    expect(jobTriagePlan(triage({ quick_reply: 0.95, continues_previous: 0.8 })).light).toBe(false);
    expect(
      jobTriagePlan(triage({ quick_reply: 0.95, code_task: { choice: "debug", p: 0.6 } })).light,
    ).toBe(false);
    expect(
      jobTriagePlan(
        triage({
          quick_reply: 0.95,
          external_effect: none,
          code_task: { choice: "explain", p: 0.9 },
          doc_action: { choice: "summarize", p: 0.9 },
        }),
      ).light,
    ).toBe(true);
  });

  it("warms the computer for office files and computer work, unless the request is unclear", () => {
    expect(jobTriagePlan(triage({ needs_computer: 0.6 })).warmComputer).toBe(true);
    const docx = jobTriagePlan(triage({ doc_format: { choice: "docx", p: 0.7 } }));
    expect(docx).toMatchObject({ warmComputer: true, documentsSkill: true, light: false });
    expect(
      jobTriagePlan(triage({ doc_format: { choice: "markdown", p: 0.9 } })).documentsSkill,
    ).toBe(false);
    expect(
      jobTriagePlan(triage({ needs_computer: 0.9, needs_clarification: 0.85 })).warmComputer,
    ).toBe(false);
  });

  it("stays silent in a group only when an answer is very unlikely to be wanted", () => {
    expect(jobTriagePlan(triage({ needs_reply: 0.1 })).silent).toBe(true);
    expect(jobTriagePlan(triage({ needs_reply: 0.3 })).silent).toBe(false);
    expect(jobTriagePlan(triage({})).silent).toBe(false);
  });

  it("names the skill, template and teammate behind a likely pick, and none behind a doubtful one", () => {
    const keys = {
      skills: { c1: "skill-id-1" },
      templates: { c1: "nda" },
      teammates: { c1: "Potato" },
    };
    const sure = jobTriagePlan(
      triage(
        {
          skill_wanted: 0.85,
          skill: { choice: "c1", p: 0.8 },
          template_wanted: 0.8,
          template: { choice: "c1", p: 0.9 },
          teammate_fits: 0.9,
          teammate: { choice: "c1", p: 0.9 },
        },
        keys,
      ),
    );
    expect(sure.skillId).toBe("skill-id-1");
    expect(sure.hints).toMatchObject({ template: "nda", teammate: "Potato" });
    const doubtful = jobTriagePlan(
      triage(
        {
          skill_wanted: 0.4,
          skill: { choice: "c1", p: 0.9 },
          teammate_fits: 0.6,
          teammate: { choice: "c1", p: 0.9 },
        },
        keys,
      ),
    );
    expect(doubtful.skillId).toBeNull();
    expect(doubtful.hints.teammate).toBeUndefined();
    expect(jobTriagePlan(triage({})).skillId).toBeUndefined();
  });
});

describe("job triage hints", () => {
  it("names only tools the run offers", () => {
    const hints = { docMode: "doc" as const, bulk: true, clarify: true };
    const offered = jobTriageHintsPrompt(hints, new Set(["doc_mode", "code_mode"]));
    expect(offered).toContain("doc_mode");
    expect(offered).toContain("code_mode");
    const bare = jobTriageHintsPrompt(hints, new Set());
    expect(bare).not.toContain("doc_mode");
    expect(bare).not.toContain("code_mode");
    expect(bare).toContain("ask one short question");
    expect(jobTriageHintsPrompt({}, new Set(["doc_mode"]))).toBeUndefined();
  });
});
