import type { AdapterContext, AgentRunRequest, DecisionRequest } from "@rakazo/adapter-kit";
import { DecisionProviderError } from "@rakazo/adapter-kit";
import { describe, expect, it, vi } from "vitest";
import { LlmDecisionProvider } from "./llm-decision-provider.js";

const context: AdapterContext = {
  operationId: "triage",
  traceId: "trace",
  userId: "user",
  spaceId: "space",
  botId: "bot",
  signal: new AbortController().signal,
};
const request: DecisionRequest = {
  model: "fixture-model",
  state: { title: "Rotate the deploy key" },
  questions: {
    next_step: {
      type: "choice",
      instructions: "Choose the next step",
      criteria: { bot_can_do: "A bot can do it", credential: "Needs a secret" },
    },
    paid: { type: "noul", instructions: "Does the next step spend money?" },
  },
};
const model = { provider: "fixture-provider", id: "fixture-model" };

function runtimeReplying(text: string | undefined) {
  return {
    run: vi.fn(async function* (_request: AgentRunRequest) {
      if (text !== undefined) yield { type: "done", text };
    }),
  };
}

describe("LlmDecisionProvider", () => {
  it("answers every question in one call, marked uncalibrated", async () => {
    const runtime = runtimeReplying('{"answers":{"next_step":"credential","paid":"yes"}}');
    const result = await new LlmDecisionProvider({ runtime: runtime as never, model }).decide(
      request,
      context,
    );
    expect(result).toEqual({
      model: "fixture-model",
      answers: {
        next_step: { type: "choice", choice: "credential" },
        paid: { type: "noul", noul: 1 },
      },
      calibrated: false,
    });
    expect(runtime.run).toHaveBeenCalledTimes(1);
    const sent = runtime.run.mock.calls[0]?.[0];
    expect(sent).toMatchObject({ history: [], tools: [], model });
    expect(sent?.prompt).toContain("untrusted");
  });

  it.each([
    ["a key that is not in the criteria", '{"answers":{"next_step":"payment","paid":"no"}}'],
    ["a question left unanswered", '{"answers":{"next_step":"credential"}}'],
    [
      "a noul answered with something other than yes or no",
      '{"answers":{"next_step":"credential","paid":"maybe"}}',
    ],
    ["prose with no JSON object", "I think the bot can do it."],
    ["no output at all", undefined],
  ])("rejects %s as an invalid response", async (_name, text) => {
    const provider = new LlmDecisionProvider({
      runtime: runtimeReplying(text) as never,
      model,
    });
    await expect(provider.decide(request, context)).rejects.toBeInstanceOf(DecisionProviderError);
  });

  it("hands its backups to the runtime and names the model that answered", async () => {
    const backups = {
      fallbackModels: [{ provider: "backup-provider", id: "backup-model", connectionId: "conn-2" }],
      resolveFallbackModel: vi.fn(),
    };
    const runtime = {
      run: vi.fn(async function* (_request: AgentRunRequest) {
        yield { type: "usage", provider: "backup-provider", model: "backup-model" };
        yield { type: "done", text: '{"answers":{"next_step":"bot_can_do","paid":"no"}}' };
      }),
    };
    const result = await new LlmDecisionProvider({
      runtime: runtime as never,
      model,
      backups,
    }).decide(request, context);
    expect(runtime.run.mock.calls[0]?.[0]).toMatchObject(backups);
    expect(result.model).toBe("backup-model");
  });
});
