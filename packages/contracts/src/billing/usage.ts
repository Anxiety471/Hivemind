import * as z from "zod";
import { Id } from "../ids.js";

export const UsageRecordSchema = z.object({
  id: Id,
  botId: Id.nullable(),
  runId: Id.nullable(),
  provider: z.string(),
  model: z.string(),
  inputTokens: z.number().int().nullable(),
  outputTokens: z.number().int().nullable(),
  cacheReadTokens: z.number().int().nullable().optional(),
  cacheWriteTokens: z.number().int().nullable().optional(),
  cacheWrite1hTokens: z.number().int().nullable().optional(),
  reasoningTokens: z.number().int().nullable().optional(),
  totalTokens: z.number().int().nullable().optional(),
  costUsd: z.number().nonnegative().nullable().optional(),
  costSource: z.string().nullable().optional(),
  pricingVersion: z.string().nullable().optional(),
  usageSource: z.string().nullable().optional(),
  callId: z.string().nullable().optional(),
  operationId: z.string().nullable().optional(),
  operationKind: z.enum(["answer", "setup", "retrieval", "subagent", "compaction"]).optional(),
  parentRunId: z.string().nullable().optional(),
  agentId: z.string().nullable().optional(),
  createdAt: z.string(),
});

/**
 * Token and cost totals. Each figure is the sum over the calls that have it, and is null only
 * when no counted call has it. `inputTokens` is all input, cached input included (uncached
 * input + cache read + cache write), so a cache hit rate is `cacheReadTokens / inputTokens`.
 * `untrackedCalls` counts calls missing an input or output count, which the token sums leave
 * out. `costUsd` is what each call costs at its model's own catalog rates, whichever provider
 * served it; `unpricedCalls` counts calls whose model has no catalog price, which the cost sum
 * leaves out. The provider's reported cost is never shown here.
 */
const UsageTotalsSchema = z.object({
  inputTokens: z.number().nullable(),
  outputTokens: z.number().nullable(),
  cacheReadTokens: z.number().nullable(),
  cacheWriteTokens: z.number().nullable(),
  totalTokens: z.number().nullable(),
  costUsd: z.number().nullable(),
  modelCalls: z.number(),
  untrackedCalls: z.number(),
  unpricedCalls: z.number(),
});
export const UsageSummarySchema = UsageTotalsSchema.extend({
  runs: z.number(),
  models: z.array(UsageTotalsSchema.extend({ provider: z.string(), model: z.string() })).optional(),
});
export type UsageSummary = z.infer<typeof UsageSummarySchema>;

export const UsageDateRangeSchema = z.enum(["today", "7d", "30d", "all"]);
export type UsageDateRange = z.infer<typeof UsageDateRangeSchema>;

export const UsageBreakdownInputSchema = z.object({
  /** Omit or null to include every bot. */
  botId: Id.nullish(),
  provider: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  range: UsageDateRangeSchema.default("30d"),
});
export type UsageBreakdownInput = z.infer<typeof UsageBreakdownInputSchema>;

export const UsageBreakdownModelSchema = UsageTotalsSchema.extend({
  provider: z.string(),
  model: z.string(),
});
export type UsageBreakdownModel = z.infer<typeof UsageBreakdownModelSchema>;

export const UsageBreakdownPointSchema = UsageTotalsSchema.extend({
  /** The bucket's first day in the member's timezone, YYYY-MM-DD. */
  date: z.string(),
});
export type UsageBreakdownPoint = z.infer<typeof UsageBreakdownPointSchema>;

export const UsageBreakdownBotSchema = UsageTotalsSchema.extend({
  id: Id,
  /** Null for a bot removed without a record of its name. */
  name: z.string().nullable(),
  deleted: z.boolean(),
  runs: z.number(),
});
export type UsageBreakdownBot = z.infer<typeof UsageBreakdownBotSchema>;

export const UsageBreakdownSchema = z.object({
  range: UsageDateRangeSchema,
  /** Each bot with usage in the range, for the bot selector. */
  bots: z.array(UsageBreakdownBotSchema),
  /** Every model used in the range, for the model selector. */
  modelOptions: z.array(z.object({ provider: z.string(), model: z.string() })),
  totals: UsageTotalsSchema.extend({ runs: z.number() }),
  models: z.array(UsageBreakdownModelSchema),
  /** One point per day, or per month for an all-time history longer than two months. */
  overTimeUnit: z.enum(["day", "month"]),
  overTime: z.array(UsageBreakdownPointSchema),
});
export type UsageBreakdown = z.infer<typeof UsageBreakdownSchema>;

/** One rolling allowance of a model subscription the member signed in with. */
export const PlanLimitWindowSchema = z.object({
  period: z.enum(["session", "week", "month"]),
  usedPercent: z.number().min(0).max(100),
  resetsAt: z.string().nullable(),
});
export type PlanLimitWindow = z.infer<typeof PlanLimitWindowSchema>;
/** What a prepaid balance has left, in one currency (ISO 4217, e.g. USD). */
export const PlanBalanceSchema = z.object({
  amount: z.number().finite(),
  currency: z.string().regex(/^[A-Z]{3}$/),
});
export type PlanBalance = z.infer<typeof PlanBalanceSchema>;
/**
 * A model connection's allowances and balances, as its provider last reported them. A
 * connection has rolling windows, a prepaid balance, or both.
 */
export const PlanLimitsSchema = z
  .object({
    credentialId: z.string(),
    /** The provider's name for the subscription or account. */
    name: z.string(),
    /** The connection's own name, which tells two accounts with one provider apart. */
    label: z.string(),
    windows: z.array(PlanLimitWindowSchema),
    balances: z.array(PlanBalanceSchema).optional(),
  })
  .refine((plan) => plan.windows.length > 0 || (plan.balances?.length ?? 0) > 0, {
    message: "A plan limit has a window or a balance",
  });
export type PlanLimits = z.infer<typeof PlanLimitsSchema>;

/**
 * How used the subscription with the most room is. Each one is only as open as its fullest
 * allowance, so a nearly spent session on one plan does not read as the member being out.
 */
export function planUsagePercent(plans: readonly PlanLimits[]): number | null {
  const fullest = plans
    .filter((plan) => plan.windows.length > 0)
    .map((plan) => Math.max(...plan.windows.map((window) => window.usedPercent)));
  return fullest.length ? Math.min(...fullest) : null;
}
