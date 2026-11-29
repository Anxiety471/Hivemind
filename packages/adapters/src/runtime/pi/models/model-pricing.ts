import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import { MODEL_PRICE_TABLE_REVISION, supplementaryRatesFor } from "./model-price-table.js";

/** Dollars per million tokens, as the model catalog lists them. */
export interface ModelRates {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/** The catalog revision these rates come from: the pi-ai version this package pins. */
export const MODEL_PRICING_VERSION = "pi-ai-1.5.0";
/** A price from the supplementary table: the pinned catalog plus the table's revision. */
export const SUPPLEMENTARY_PRICING_VERSION = `${MODEL_PRICING_VERSION}+table-${MODEL_PRICE_TABLE_REVISION}`;

/** A model's price and the revision that supplied it. */
export interface ModelPrice {
  rates: ModelRates;
  pricingVersion: string;
}

/**
 * The provider that makes each model family. Its own listing is the list price; other providers
 * resell the same model at their own rates. A family not listed here takes the lowest listing.
 */
const CREATOR_PROVIDER_BY_PREFIX: ReadonlyArray<readonly [prefix: string, provider: string]> = [
  ["deepseek", "deepseek"],
  ["claude", "anthropic"],
  ["grok", "xai"],
  ["glm", "zai"],
];

interface Listing {
  provider: string;
  name: string;
  rates: ModelRates;
}

let listings: { byId: Map<string, Listing[]>; byName: Map<string, Listing[]> } | undefined;

function catalogListings() {
  if (listings) return listings;
  const byId = new Map<string, Listing[]>();
  const byName = new Map<string, Listing[]>();
  for (const provider of builtinModels().getProviders()) {
    for (const model of provider.getModels()) {
      const { input, output, cacheRead, cacheWrite } = model.cost;
      // All-zero rates are the catalog's placeholder for an unlisted price, not a free model.
      if (![input, output, cacheRead, cacheWrite].some((rate) => rate > 0)) continue;
      const listing: Listing = {
        provider: provider.id,
        name: model.name,
        rates: { input, output, cacheRead, cacheWrite },
      };
      byId.set(model.id, [...(byId.get(model.id) ?? []), listing]);
      byName.set(model.name, [...(byName.get(model.name) ?? []), listing]);
    }
  }
  listings = { byId, byName };
  return listings;
}

/**
 * The rates that price a model id, whichever provider serves it. Only a listing that carries the
 * exact id counts, plus every listing with that same catalog name (a model's display name is the
 * catalog's own statement that two ids are one model). A dated or differently cased id with no
 * such listing has no price. When several listings remain, the model family's creator wins; with
 * no creator listing, the lowest input-plus-output price wins, ties broken by provider id.
 */
function catalogRatesFor(modelId: string): ModelRates | null {
  const { byId, byName } = catalogListings();
  const exact = byId.get(modelId);
  if (!exact) return null;
  const same = new Set<Listing>();
  for (const { name } of exact) for (const listing of byName.get(name) ?? []) same.add(listing);
  const lowerId = modelId.toLowerCase();
  const creator = CREATOR_PROVIDER_BY_PREFIX.find(([prefix]) => lowerId.startsWith(prefix))?.[1];
  const own = creator ? [...same].find((listing) => listing.provider === creator) : undefined;
  if (own) return own.rates;
  const [lowest] = [...same].sort(
    (a, b) =>
      a.rates.input + a.rates.output - (b.rates.input + b.rates.output) ||
      a.provider.localeCompare(b.provider),
  );
  return lowest?.rates ?? null;
}

/**
 * The price for a model id: the catalog when it lists one, else the supplementary table, else
 * null (unpriced). The catalog always wins when it has a real price.
 */
export function modelPriceFor(modelId: string): ModelPrice | null {
  const catalog = catalogRatesFor(modelId);
  if (catalog) return { rates: catalog, pricingVersion: MODEL_PRICING_VERSION };
  const table = supplementaryRatesFor(modelId);
  return table ? { rates: table, pricingVersion: SUPPLEMENTARY_PRICING_VERSION } : null;
}

/** Dollars for one call's measured tokens, or null when input or output was never counted. */
export function priceCall(
  rates: ModelRates,
  usage: {
    inputTokens: number | null;
    outputTokens: number | null;
    cacheReadTokens?: number | null;
    cacheWriteTokens?: number | null;
  },
): number | null {
  if (usage.inputTokens == null || usage.outputTokens == null) return null;
  // A cache bucket the provider never reported is treated as none: its input bills at the input rate.
  return (
    (usage.inputTokens * rates.input +
      usage.outputTokens * rates.output +
      (usage.cacheReadTokens ?? 0) * rates.cacheRead +
      (usage.cacheWriteTokens ?? 0) * rates.cacheWrite) /
    1_000_000
  );
}
