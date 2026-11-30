/**
 * List prices for model ids that the pi-ai catalog does not price (an id it does not list, or
 * a placeholder listing with all-zero rates). Each price comes from the model creator's own
 * pricing page; the catalog always wins when it has a real price. Checked 2026-11-30.
 *
 * Rates are dollars per million tokens. A cache-read or cache-write rate the creator does not
 * publish is set to the input rate (cache read) or zero (cache write), so an unpublished
 * discount is never assumed; the cache-read input rate is an upper bound.
 */

/** Revision of this table, carried into each price's pricingVersion so a backfill can name it. */
export const MODEL_PRICE_TABLE_REVISION = "2026-11-30-2";

/**
 * Chinese yuan per US dollar, the Federal Reserve's H.10 daily rate on Nov. 20, 2026 (release of
 * Nov. 23, 2026), https://www.federalreserve.gov/releases/h10/current/ . Used only for prices the
 * creator publishes in CNY; a fixed rate avoids a live FX lookup on the billing path.
 */
export const CNY_PER_USD = 6.677;

interface TablePrice {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
  currency?: "USD" | "CNY";
  source: string;
}

export const SUPPLEMENTARY_PRICES: Readonly<Record<string, TablePrice>> = {
  // DeepSeek API pricing, https://api-docs.deepseek.com/quick_start/pricing (checked 2026-11-30).
  // The page says `deepseek-flash` is DeepSeek-V4.1-Flash-1017, so this dated id is the same model.
  // Peak rates, the list price: the page's off-peak rate is half of these. Cache hits are $0.006,
  // and DeepSeek publishes no separate cache-write price.
  "deepseek-v4.1-flash-1017": {
    input: 0.3,
    output: 1.2,
    cacheRead: 0.006,
    cacheWrite: 0,
    currency: "USD",
    source: "https://api-docs.deepseek.com/quick_start/pricing",
  },
  // Alibaba Cloud Model Studio, International (Singapore) deployment, lowest input-length tier
  // (0 < tokens <= 1M), CNY only, https://help.aliyun.com/en/model-studio/model-pricing (checked
  // 2026-11-30). Context cache, https://www.alibabacloud.com/help/en/model-studio/context-cache:
  // implicit-cache hits bill at 20% of the input price, and implicit cache creation bills at 100%
  // of the input price (no surcharge), so the creation rate here is the input rate.
  "qwen4-max": {
    input: 10.938,
    output: 32.813,
    cacheRead: 2.1876,
    cacheWrite: 10.938,
    currency: "CNY",
    source: "https://help.aliyun.com/en/model-studio/model-pricing",
  },
  // Same page and cache rules as qwen4-max; the International deployment's qwen3.7-max rates.
  "qwen3.7-max": {
    input: 18.736,
    output: 56.207,
    cacheRead: 3.7472,
    cacheWrite: 18.736,
    currency: "CNY",
    source: "https://help.aliyun.com/en/model-studio/model-pricing",
  },
  // LongCat API pricing, https://longcat.chat/platform/docs/pricing/longcat-2.5 (checked
  // 2026-11-30). The page labels these limited-time discounted prices; cached input is $0.006.
  "LongCat-2.5": {
    input: 0.3,
    output: 1.2,
    cacheRead: 0.006,
    cacheWrite: 0,
    currency: "USD",
    source: "https://longcat.chat/platform/docs/pricing/longcat-2.5",
  },
  // TypeSafe pricing, https://typesafe.ai/pricing (checked 2026-11-30).
  // jev-latest is an alias of jev-1.14.0, priced per input token at $42 per billion tokens; output
  // is free and no cache rates are published, so every input token bills at the input rate.
  "jev-latest": {
    input: 0.042,
    output: 0,
    cacheRead: 0.042,
    cacheWrite: 0,
    currency: "USD",
    source: "https://typesafe.ai/pricing",
  },
};

/** The table's rates in dollars per million tokens, converting CNY prices at CNY_PER_USD. */
export function supplementaryRatesFor(modelId: string): {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
} | null {
  const price = Object.hasOwn(SUPPLEMENTARY_PRICES, modelId)
    ? SUPPLEMENTARY_PRICES[modelId]
    : undefined;
  if (!price) return null;
  const toUsd = (value: number) => (price.currency === "CNY" ? value / CNY_PER_USD : value);
  return {
    input: toUsd(price.input),
    output: toUsd(price.output),
    cacheRead: toUsd(price.cacheRead ?? price.input),
    cacheWrite: toUsd(price.cacheWrite ?? 0),
  };
}
