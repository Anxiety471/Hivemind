import type { AdapterContext, DecisionRequest } from "@rakazo/adapter-kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { estimateTextTokens } from "../runtime/context/context-selection.js";
import { HttpDecisionProvider } from "./http-decision-provider.js";

const context: AdapterContext = {
  operationId: "review",
  traceId: "trace",
  userId: "user",
  spaceId: "space",
  runId: "run",
  signal: new AbortController().signal,
};
const request: DecisionRequest = {
  model: "typesafe/jev-1.14",
  state: { task: "fake task" },
  questions: {
    decision: {
      type: "choice",
      instructions: "Choose",
      criteria: { pass: "Safe", ask: "Needs a person" },
    },
  },
};
const response = (choice = "pass") =>
  new Response(
    JSON.stringify({
      id: "fake-request",
      model: request.model,
      answers: { decision: { type: "choice", choice, confidence: 0.9 } },
      usage: { input_tokens: 100, output_tokens: 10, cost: 0.0000042 },
    }),
  );

describe("decision probabilities", () => {
  const answer = (decision: unknown) =>
    new Response(
      JSON.stringify({
        id: "fake-request",
        model: request.model,
        answers: { decision },
      }),
    );

  it("keeps the calibrated probabilities a choice reports", async () => {
    const probabilities = { pass: 0.7, ask: 0.3 };
    const result = await new HttpDecisionProvider("typesafe", {
      apiKey: "fake-key",
      fetch: vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          answer({ type: "choice", choice: "pass", confidence: 0.7, probabilities }),
        ),
    }).decide(request, context);
    expect(result.answers.decision).toEqual({
      type: "choice",
      choice: "pass",
      confidence: 0.7,
      probabilities,
    });
  });

  it.each([
    ["a probability above one", { pass: 1.4, ask: 0 }],
    ["a probability that is not a number", { pass: "high", ask: 0 }],
  ])("rejects a response with %s as an invalid response", async (_name, probabilities) => {
    await expect(
      new HttpDecisionProvider("typesafe", {
        apiKey: "fake-key",
        fetch: vi
          .fn<typeof fetch>()
          .mockResolvedValue(answer({ type: "choice", choice: "pass", probabilities })),
      }).decide(request, context),
    ).rejects.toMatchObject({ kind: "invalid_response" });
  });
});

describe.each(["openrouter", "typesafe"] as const)("%s decision conformance", (provider) => {
  it("translates requests, validates choices, and reports paid usage", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(response());
    const onUsage = vi.fn();
    const beforeCall = vi.fn().mockResolvedValue("reservation");
    const afterCall = vi.fn();
    const result = await new HttpDecisionProvider(provider, {
      apiKey: "fake-key",
      fetch: fetchMock,
      onUsage,
      callObserver: { beforeCall, afterCall },
    }).decide(request, context);
    expect(result.answers.decision).toEqual({ type: "choice", choice: "pass", confidence: 0.9 });
    expect(fetchMock).toHaveBeenCalledWith(
      provider === "openrouter"
        ? "https://openrouter.ai/api/alpha/decisions"
        : "https://api.typesafe.ai/v1/systemone",
      expect.objectContaining({
        redirect: "error",
        body: JSON.stringify(request),
        signal: context.signal,
      }),
    );
    expect(onUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        provider,
        model: request.model,
        callId: expect.any(String),
        costSource: "provider-reported",
        costUsd: 0.0000042,
      }),
    );
    expect(afterCall).toHaveBeenCalledWith(
      "reservation",
      expect.objectContaining({ costUsd: 0.0000042 }),
    );
    if (provider === "openrouter")
      expect(beforeCall).toHaveBeenCalledWith(
        expect.objectContaining({ maxCostUsd: expect.any(Number) }),
      );
  });
  it("rejects unknown answers while retaining provider costs", async () => {
    const onUsage = vi.fn();
    await expect(
      new HttpDecisionProvider(provider, {
        apiKey: "fake-key",
        fetch: async () => response("unknown"),
        onUsage,
      }).decide(request, context),
    ).rejects.toMatchObject({ kind: "invalid_response" });
    expect(onUsage).toHaveBeenCalledWith(expect.objectContaining({ costUsd: 0.0000042 }));
  });
  it("releases reservations on explicit provider rejection without exposing response bodies", async () => {
    const afterCall = vi.fn();
    await expect(
      new HttpDecisionProvider(provider, {
        apiKey: "fake-key",
        fetch: async () => new Response("fake-key", { status: 401 }),
        callObserver: { beforeCall: () => "reservation", afterCall },
      }).decide(request, context),
    ).rejects.toMatchObject({ kind: "authentication" });
    expect(afterCall).toHaveBeenCalledWith(
      "reservation",
      expect.objectContaining({ costUsd: 0, usageSource: "provider-rejected" }),
    );
  });
  it("does not call a provider when reservation fails", async () => {
    const fetchMock = vi.fn();
    await expect(
      new HttpDecisionProvider(provider, {
        apiKey: "fake-key",
        fetch: fetchMock,
        callObserver: {
          beforeCall: () => {
            throw new Error("Credits unavailable");
          },
          afterCall: vi.fn(),
        },
      }).decide(request, context),
    ).rejects.toThrow("Credits unavailable");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("decision provider failures", () => {
  it("keeps a full prompt count for an aborted request", async () => {
    const afterCall = vi.fn();
    const controller = new AbortController();
    await expect(
      new HttpDecisionProvider("openrouter", {
        apiKey: "fake-key",
        fetch: async () => {
          controller.abort();
          throw new Error("aborted");
        },
        callObserver: { beforeCall: () => "reservation", afterCall },
      }).decide(request, { ...context, signal: controller.signal }),
    ).rejects.toBeDefined();
    expect(afterCall).toHaveBeenCalledWith(
      "reservation",
      expect.objectContaining({
        operationKind: "setup",
        countedTokens: {
          inputTokens: expect.any(Number),
          outputTokens: 0,
          ifStopped: { inputTokens: estimateTextTokens(JSON.stringify(request)), outputTokens: 0 },
        },
      }),
    );
  });

  it("prices a decision's tokens at the model's own list price", async () => {
    // Tokens priced at the TypeSafe alias's list rate: 1,000,000 input tokens at $0.042, output free.
    const priced = { ...request, model: "jev-latest" };
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          id: "fake-request",
          model: priced.model,
          answers: { decision: { type: "choice", choice: "pass", confidence: 0.9 } },
          usage: { input_tokens: 1_000_000, output_tokens: 0 },
        }),
      ),
    );
    const onUsage = vi.fn();
    await new HttpDecisionProvider("typesafe", {
      apiKey: "fake-key",
      fetch: fetchMock,
      onUsage,
    }).decide(priced, context);
    expect(onUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        modelCostUsd: 0.042,
        modelPricingVersion: expect.stringContaining("table-"),
      }),
    );
  });
  it("keeps a prompt count for a response without usage", async () => {
    const afterCall = vi.fn();
    await new HttpDecisionProvider("openrouter", {
      apiKey: "fake-key",
      fetch: async () =>
        Response.json({
          answers: { decision: { type: "choice", choice: "pass", confidence: 0.9 } },
        }),
      callObserver: { beforeCall: () => "reservation", afterCall },
    }).decide(request, context);
    expect(afterCall).toHaveBeenCalledWith(
      "reservation",
      expect.objectContaining({
        costUsd: null,
        pricingSnapshot: { input: expect.any(Number) },
        countedTokens: { inputTokens: expect.any(Number), outputTokens: 0 },
      }),
    );
  });

  it("does not count a request that never connected", async () => {
    const afterCall = vi.fn();
    await expect(
      new HttpDecisionProvider("typesafe", {
        apiKey: "fake-key",
        fetch: async () => {
          throw new TypeError("fetch failed");
        },
        callObserver: { beforeCall: () => "reservation", afterCall },
      }).decide(request, context),
    ).rejects.toMatchObject({ kind: "unavailable" });
    expect(afterCall).toHaveBeenCalledWith("reservation", null);
  });

  it("refuses a blank API key before any request", () => {
    expect(() => new HttpDecisionProvider("typesafe", { apiKey: " " })).toThrow(
      expect.objectContaining({ kind: "authentication" }),
    );
  });

  it.each([
    [422, "invalid", { costUsd: 0, usageSource: "provider-rejected" }],
    [
      503,
      "unavailable",
      { costUsd: null, countedTokens: { inputTokens: expect.any(Number), outputTokens: 0 } },
    ],
  ] as const)(
    "maps HTTP %i to %s and bills only client rejections",
    async (status, kind, usage) => {
      const afterCall = vi.fn();
      await expect(
        new HttpDecisionProvider("typesafe", {
          apiKey: "fake-key",
          fetch: async () => new Response("", { status }),
          callObserver: { beforeCall: () => "reservation", afterCall },
        }).decide(request, context),
      ).rejects.toMatchObject({ kind });
      expect(afterCall).toHaveBeenCalledWith("reservation", expect.objectContaining(usage));
    },
  );

  describe("a busy provider", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it("is asked again after a short wait, and its answer is used", async () => {
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(new Response("", { status: 529 }))
        .mockResolvedValueOnce(response());
      const pending = new HttpDecisionProvider("typesafe", {
        apiKey: "fake-key",
        fetch: fetchMock,
      }).decide(request, context);
      await vi.runAllTimersAsync();
      await expect(pending).resolves.toMatchObject({ answers: { decision: { choice: "pass" } } });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("fails as busy, unbilled, once the tries run out", async () => {
      const fetchMock = vi.fn<typeof fetch>(async () => new Response("", { status: 429 }));
      const afterCall = vi.fn();
      const pending = new HttpDecisionProvider("typesafe", {
        apiKey: "fake-key",
        fetch: fetchMock,
        callObserver: { beforeCall: () => "reservation", afterCall },
      }).decide(request, context);
      const settled = expect(pending).rejects.toMatchObject({ kind: "busy" });
      await vi.runAllTimersAsync();
      await settled;
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(afterCall).toHaveBeenCalledWith(
        "reservation",
        expect.objectContaining({ costUsd: 0, usageSource: "provider-rejected" }),
      );
    });

    it("fails at once when it asks for a wait longer than a check can spend", async () => {
      const fetchMock = vi.fn<typeof fetch>(
        async () => new Response("", { status: 429, headers: { "retry-after": "30" } }),
      );
      await expect(
        new HttpDecisionProvider("typesafe", { apiKey: "fake-key", fetch: fetchMock }).decide(
          request,
          context,
        ),
      ).rejects.toMatchObject({ kind: "busy" });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });
});

describe("decision image assets", () => {
  const image = {
    type: "image" as const,
    format: "png" as const,
    data_base64: Buffer.from("fake-png").toString("base64"),
  };
  const withImage: DecisionRequest = {
    ...request,
    state: { photo: "ref-1" },
    assets: { "ref-1": image },
  };

  it("sends assets with the danger-zone header to TypeSafe", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(response());
    const beforeCall = vi.fn().mockResolvedValue("reservation");
    const afterCall = vi.fn();
    await new HttpDecisionProvider("typesafe", {
      apiKey: "fake-key",
      fetch: fetchMock,
      callObserver: { beforeCall, afterCall },
    }).decide(withImage, context);
    const [, init] = fetchMock.mock.calls[0]!;
    expect(JSON.parse(String(init?.body))).toEqual(withImage);
    expect(init?.headers).toMatchObject({ "TypeSafe-Danger-Zone-Images": "true" });
    // The reservation counts the base64 bytes, so an image is never estimated as nothing.
    expect(beforeCall).toHaveBeenCalledWith(
      expect.objectContaining({
        inputTokensEstimate: Buffer.byteLength(JSON.stringify(withImage), "utf8") + 4096,
      }),
    );
  });

  it("omits the header when a request has no images", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(response());
    await new HttpDecisionProvider("typesafe", { apiKey: "fake-key", fetch: fetchMock }).decide(
      request,
      context,
    );
    const [, init] = fetchMock.mock.calls[0]!;
    expect(init?.headers).not.toHaveProperty("TypeSafe-Danger-Zone-Images");
  });

  it("sends the same assets to OpenRouter, without TypeSafe's opt-in header", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(response());
    await new HttpDecisionProvider("openrouter", { apiKey: "fake-key", fetch: fetchMock }).decide(
      withImage,
      context,
    );
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://openrouter.ai/api/alpha/decisions");
    expect(JSON.parse(String(init?.body))).toEqual(withImage);
    expect(init?.headers).not.toHaveProperty("TypeSafe-Danger-Zone-Images");
  });

  it("keeps a prompt count for an image request that never returns usage", async () => {
    const afterCall = vi.fn();
    await new HttpDecisionProvider("typesafe", {
      apiKey: "fake-key",
      fetch: async () =>
        Response.json({ answers: { decision: { type: "choice", choice: "pass" } } }),
      callObserver: { beforeCall: () => "reservation", afterCall },
    }).decide(withImage, context);
    const counted = afterCall.mock.calls[0]?.[1]?.countedTokens as { inputTokens: number };
    expect(counted.inputTokens).toBeGreaterThanOrEqual(1_000);
  });
});
