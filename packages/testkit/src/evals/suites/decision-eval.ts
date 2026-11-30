import type { AdapterContext } from "@rakazo/adapter-kit";
import type { EvalPricing, MeasuredCall } from "../measurement.js";
import { measureCalls } from "../measurement.js";

/** What every live decision-model result records beside its suite-specific fields. */
export type TrialMeasure = {
  caseId: string;
  trial: number;
  latencyMs: number;
  modelCalls: number;
  /** Unreported usage stays unknown rather than free. */
  costUsd: number | null;
};

export type TrialOptions<R> = {
  trials: number;
  timeoutMs: number;
  /** Returns and clears the model calls recorded since the last drain. */
  drainCalls: () => MeasuredCall[];
  pricing?: EvalPricing;
  onResult?: (result: R) => void;
  shouldStop?: () => boolean;
};

export const rate = (n: number, d: number) => (d ? n / d : null);

/** The first line of a failure, never its stack. */
export function firstLine(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message.split("\n")[0]! : fallback;
}

/** Decision-model cost only; null when any result's cost is unknown. */
export function summarizeCost(results: readonly TrialMeasure[]) {
  return {
    modelCalls: results.reduce((n, r) => n + r.modelCalls, 0),
    costUsd:
      results.length && results.every((r) => r.costUsd !== null)
        ? results.reduce((n, r) => n + r.costUsd!, 0)
        : null,
  };
}

export type ProbabilityStat = {
  n: number;
  mean: number | null;
  min: number | null;
  max: number | null;
};

export function probabilityStat(values: readonly number[]): ProbabilityStat {
  return values.length
    ? {
        n: values.length,
        mean: values.reduce((sum, v) => sum + v, 0) / values.length,
        min: Math.min(...values),
        max: Math.max(...values),
      }
    : { n: 0, mean: null, min: null, max: null };
}

/**
 * Runs each case and trial in turn, so the usage drained after a call belongs to that call alone.
 * `attempt` fills the suite's own fields and turns every failure into an error result.
 */
export async function runTrials<C extends { id: string }, R extends TrialMeasure>(
  label: string,
  cases: readonly C[],
  options: TrialOptions<R>,
  attempt: (c: C, context: AdapterContext) => Promise<Omit<R, keyof TrialMeasure>>,
): Promise<R[]> {
  const results: R[] = [];
  for (const c of cases) {
    for (let trial = 1; trial <= options.trials; trial++) {
      if (options.shouldStop?.()) return results;
      options.drainCalls();
      const id = `${label}:${c.id}:${trial}`;
      const started = performance.now();
      const fields = await attempt(c, {
        operationId: id,
        traceId: id,
        spaceId: `${label}-space`,
        userId: `${label}-user`,
        botId: `${label}-bot`,
        runId: `${label}-${c.id}-${trial}`,
        signal: AbortSignal.timeout(options.timeoutMs),
      });
      const latencyMs = Math.round(performance.now() - started);
      const measured = measureCalls(options.drainCalls(), options.pricing);
      const result = {
        caseId: c.id,
        trial,
        ...fields,
        latencyMs,
        modelCalls: measured.modelCalls,
        costUsd: measured.costUsd,
      } as unknown as R;
      results.push(result);
      options.onResult?.(result);
    }
  }
  return results;
}
