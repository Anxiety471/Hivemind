import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CNY_PER_USD, SUPPLEMENTARY_PRICES } from "./model-price-table.js";
import {
  MODEL_PRICING_VERSION,
  modelPriceFor,
  priceCall,
  SUPPLEMENTARY_PRICING_VERSION,
} from "./model-pricing.js";

describe("model pricing by model id", () => {
  it("prices a listed model at its creator's listing, whichever provider lists it", () => {
    // Four catalog providers list this id; the DeepSeek listing is the creator's own.
    expect(modelPriceFor("deepseek-v4.1-flash")).toEqual({
      rates: { input: 0.3, output: 1.2, cacheRead: 0.006, cacheWrite: 0 },
      pricingVersion: MODEL_PRICING_VERSION,
    });
    expect(modelPriceFor("deepseek-flash")?.rates).toEqual(
      modelPriceFor("deepseek-v4.1-flash")?.rates,
    );
  });

  it("uses the creator's listing even when the creator lists the model under another id", () => {
    // Its name matches the listing under the call's id, so both are one model.
    expect(modelPriceFor("deepseek-v4-pro")?.rates).toEqual({
      input: 1.32,
      output: 3.96,
      cacheRead: 0.044,
      cacheWrite: 0,
    });
    expect(modelPriceFor("claude-opus-5-5")?.rates).toEqual({
      input: 4,
      output: 20,
      cacheRead: 0.2,
      cacheWrite: 5,
    });
    expect(modelPriceFor("glm-5.3")?.rates).toEqual({
      input: 1.4,
      output: 4.4,
      cacheRead: 0.26,
      cacheWrite: 0,
    });
  });

  it("leaves a different-case id, or an id nothing prices, unpriced", () => {
    expect(modelPriceFor("Claude-Opus-5-5")).toBeNull();
    expect(modelPriceFor("Longcat-2.5")).toBeNull();
    expect(modelPriceFor("no-such-model")).toBeNull();
  });

  it("fills a dated id the catalog leaves unpriced from the supplementary table", () => {
    // The catalog lists this id only with all-zero placeholder rates, so the table prices it.
    expect(modelPriceFor("deepseek-v4.1-flash-1017")).toEqual({
      rates: { input: 0.3, output: 1.2, cacheRead: 0.006, cacheWrite: 0 },
      pricingVersion: SUPPLEMENTARY_PRICING_VERSION,
    });
    expect(SUPPLEMENTARY_PRICING_VERSION).toMatch(
      /^pi-ai-\d+\.\d+\.\d+\+table-\d{4}-\d{2}-\d{2}-\d+$/,
    );
  });

  it("converts the CNY prices at the cited rate, with cache read at 20% and cache write at the input rate", () => {
    expect(modelPriceFor("qwen4-max")?.rates).toEqual({
      input: 10.938 / CNY_PER_USD,
      output: 32.813 / CNY_PER_USD,
      cacheRead: 2.1876 / CNY_PER_USD,
      cacheWrite: 10.938 / CNY_PER_USD,
    });
    expect(modelPriceFor("qwen4-max")?.rates.cacheRead).toBeCloseTo(
      0.2 * (modelPriceFor("qwen4-max")?.rates.input ?? 0),
    );
    expect(modelPriceFor("qwen3.7-max")?.rates.output).toBeCloseTo(56.207 / CNY_PER_USD);
    expect(modelPriceFor("LongCat-2.5")?.rates).toEqual({
      input: 0.3,
      output: 1.2,
      cacheRead: 0.006,
      cacheWrite: 0,
    });
    expect(modelPriceFor("jev-latest")?.rates).toEqual({
      input: 0.042,
      output: 0,
      cacheRead: 0.042,
      cacheWrite: 0,
    });
  });

  it("never lets the table shadow a catalog price", () => {
    // Every table id must be unpriced by the catalog, so the catalog-first order cannot be undone
    // by a stale table entry: a table id the catalog prices would show up here as catalog-labelled.
    for (const id of Object.keys(SUPPLEMENTARY_PRICES)) {
      expect(modelPriceFor(id)?.pricingVersion, id).toBe(SUPPLEMENTARY_PRICING_VERSION);
    }
    expect(modelPriceFor("claude-opus-5-5")?.pricingVersion).toBe(MODEL_PRICING_VERSION);
  });

  it("gives every table entry a creator source", () => {
    for (const [id, price] of Object.entries(SUPPLEMENTARY_PRICES)) {
      expect(price.source, id).toMatch(/^https:\/\//);
    }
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

  it("labels catalog prices with the pi-ai version this package pins", () => {
    const pinned = JSON.parse(
      readFileSync(new URL("../../../../package.json", import.meta.url), "utf8"),
    ).dependencies["@earendil-works/pi-ai"];
    expect(MODEL_PRICING_VERSION).toBe(`pi-ai-${pinned}`);
  });
});
