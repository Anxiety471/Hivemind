import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MODEL_PRICING_VERSION, modelRatesFor, priceCall } from "./model-pricing.js";

describe("model pricing by model id", () => {
  it("prices a listed model at its creator's listing, whichever provider lists it", () => {
    // Four catalog providers list this id; the DeepSeek listing is the creator's own.
    expect(modelRatesFor("deepseek-v4.1-flash")).toEqual({
      input: 0.3,
      output: 1.2,
      cacheRead: 0.006,
      cacheWrite: 0,
    });
    expect(modelRatesFor("deepseek-flash")).toEqual(modelRatesFor("deepseek-v4.1-flash"));
  });

  it("uses the creator's listing even when the creator lists the model under another id", () => {
    // Its name matches the listing under the call's id, so both are one model.
    expect(modelRatesFor("deepseek-v4-pro")).toEqual({
      input: 1.32,
      output: 3.96,
      cacheRead: 0.044,
      cacheWrite: 0,
    });
    expect(modelRatesFor("claude-opus-5-5")).toEqual({
      input: 4,
      output: 20,
      cacheRead: 0.2,
      cacheWrite: 5,
    });
    expect(modelRatesFor("glm-5.3")).toEqual({
      input: 1.4,
      output: 4.4,
      cacheRead: 0.26,
      cacheWrite: 0,
    });
  });

  it("leaves a dated suffix, a different case, and an unlisted or placeholder id unpriced", () => {
    expect(modelRatesFor("deepseek-v4.1-flash-1017")).toBeNull();
    expect(modelRatesFor("Claude-Opus-5-5")).toBeNull();
    expect(modelRatesFor("LongCat-2.5")).toBeNull();
    expect(modelRatesFor("qwen3.7-max")).toBeNull();
    expect(modelRatesFor("no-such-model")).toBeNull();
  });

  it("prices one call from its measured buckets, with unreported cache at zero", () => {
    const rates = { input: 0.3, output: 1.2, cacheRead: 0.006, cacheWrite: 2 };
    expect(priceCall(rates, { inputTokens: 1_000_000, outputTokens: 1_000_000 })).toBeCloseTo(1.5);
    expect(
      priceCall(rates, {
        inputTokens: 1_000_000,
        outputTokens: 0,
        cacheReadTokens: 1_000_000,
        cacheWriteTokens: 500_000,
      }),
    ).toBeCloseTo(0.3 + 0.006 + 1);
    expect(priceCall(rates, { inputTokens: null, outputTokens: 5 })).toBeNull();
  });

  it("labels prices with the pi-ai version this package pins", () => {
    const pinned = JSON.parse(
      readFileSync(new URL("../../../../package.json", import.meta.url), "utf8"),
    ).dependencies["@earendil-works/pi-ai"];
    expect(MODEL_PRICING_VERSION).toBe(`pi-ai-${pinned}`);
  });
});
