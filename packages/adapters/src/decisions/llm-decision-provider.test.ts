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
  it("reports the chosen criteria key with probability one and no confidence", async () => {
    const runtime = runtimeReplying('{"choice":"credential"}');
    const result = await new LlmDecisionProvider({ runtime: runtime as never, model }).decide(
      request,
      context,
    );
    expect(result).toEqual({
      model: "fixture-model",
      answers: {
        next_step: {
          type: "choice",
          choice: "credential",
          probabilities: { bot_can_do: 0, credential: 1 },
        },
      },
    });
    const sent = runtime.run.mock.calls[0]?.[0];
    expect(sent).toMatchObject({ history: [], tools: [], model });
    expect(sent?.prompt).toContain("untrusted");
  });

  it.each([
    ["a key that is not in the criteria", '{"choice":"payment"}'],
    ["prose with no JSON object", "I think the bot can do it."],
    ["no output at all", undefined],
  ])("rejects %s as an invalid response", async (_name, text) => {
    const provider = new LlmDecisionProvider({
      runtime: runtimeReplying(text) as never,
      model,
    });
    await expect(provider.decide(request, context)).rejects.toBeInstanceOf(DecisionProviderError);
  });
});
