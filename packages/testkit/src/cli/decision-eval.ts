import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { DecisionProviderOptions } from "@rakazo/adapter-kit";
import { ModelConnectInputSchema } from "@rakazo/contracts";
import { loadRootEnv } from "@rakazo/core/node/load-root-env";
import type { EvalPricing, MeasuredCall } from "../evals/measurement.js";
import { SpendBudget, validatePricing } from "../evals/measurement.js";
import { redact } from "../evals/report.js";

export type DecisionEvalValues = {
  live?: boolean;
  list?: boolean;
  case?: string[];
  trials?: string;
  connection?: string;
  provider?: string;
  model?: string;
  "api-key-env"?: string;
  pricing?: string;
  "spend-cap-usd"?: string;
  "timeout-ms"?: string;
  output?: string;
};

export type DecisionEvalMeta = {
  codeRevision: string | null;
  workingDiffHash: string | null;
  readConnection: (file: string) => unknown;
};

/** The decision model and key a live run asks. */
export type DecisionChecker = {
  provider: "typesafe" | "openrouter";
  model: string;
  apiKey: string;
};

/** Everything a suite's live run needs once the checker, pricing and spend guard are in place. */
export type DecisionEvalRun<C, R> = {
  cases: readonly C[];
  trials: number;
  timeoutMs: number;
  checker: DecisionChecker;
  pricing: EvalPricing;
  /** Reserves spend before each request, so the cap holds for providers that take no call observer. */
  fetch: typeof fetch;
  onUsage: NonNullable<DecisionProviderOptions["onUsage"]>;
  drainCalls: () => MeasuredCall[];
  shouldStop: () => boolean;
  onResult: (result: R) => void;
};

type EvalSummary = { results: number; agreed: number; costUsd: number | null };

/** Input tokens the decision client itself assumes beyond the request bytes. */
const PROTOCOL_ALLOWANCE_TOKENS = 4096;

/**
 * A fetch that reserves each request against the spend cap before sending, and settles it from
 * the usage the decision client reports. A busy answer that was asked again costs nothing; a
 * request that never reports usage stays charged at its estimate.
 */
function spendGuard(budget: SpendBudget) {
  const pending: string[] = [];
  const calls: MeasuredCall[] = [];
  const guarded: typeof fetch = (input, init) => {
    const bytes = typeof init?.body === "string" ? Buffer.byteLength(init.body, "utf8") : 0;
    pending.push(budget.reserve(bytes + PROTOCOL_ALLOWANCE_TOKENS, 0));
    return fetch(input, init);
  };
  const onUsage: DecisionEvalRun<unknown, unknown>["onUsage"] = async (usage) => {
    calls.push({ ...usage, id: usage.callId ?? randomUUID() });
    const answered = pending.pop();
    if (answered) budget.settleUsage(answered, usage);
    for (const refused of pending.splice(0)) budget.settle(refused, 0);
  };
  const drainCalls = () => {
    for (const unreported of pending.splice(0)) budget.settle(unreported, null);
    return calls.splice(0);
  };
  return { fetch: guarded, onUsage, drainCalls };
}

/**
 * Live calibration of a decision-model question set against reviewed cases, with the report,
 * checker selection, pricing and spend cap shared by the suites that ask the decisions API. The
 * checker is a decision model from the adapter catalog, chosen with --connection or --provider
 * --model --api-key-env; with neither it is the deployment default, Jev with TYPESAFE_API_KEY.
 */
export async function runDecisionEvalSuite<
  C extends { id: string },
  R extends { caseId: string; reason: string | null },
  S extends EvalSummary,
>(
  values: DecisionEvalValues,
  meta: DecisionEvalMeta,
  config: {
    kind: string;
    cases: readonly C[];
    fixtureVersion: string;
    describeCase: (c: C) => string;
    /** One progress line per finished trial. */
    describeResult: (result: R) => string;
    /** The product's rubric version; read from its source only once a live run starts. */
    rubricVersion: () => Promise<string>;
    scoring: string;
    limitations: readonly string[];
    summarize: (results: readonly R[]) => S;
    headline: (summary: S) => string;
    run: (run: DecisionEvalRun<C, R>) => Promise<unknown>;
  },
) {
  if (values.list) {
    for (const c of config.cases) console.log(config.describeCase(c));
    return;
  }
  const selected = values.case?.length
    ? config.cases.filter((c) => values.case!.includes(c.id))
    : config.cases;
  if (!selected.length || values.case?.some((id) => !config.cases.some((c) => c.id === id)))
    throw new Error("Unknown eval case; use --list");
  const trials = Number(values.trials);
  const timeoutMs = Number(values["timeout-ms"]);
  if (!Number.isSafeInteger(trials) || trials < 1 || trials > 10)
    throw new Error("Trials must be an integer from 1 to 10");
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1_000)
    throw new Error("Timeout must be at least 1000ms");
  const output = path.resolve(values.output!);
  const results: R[] = [];
  const report = {
    version: 1,
    kind: config.kind,
    startedAt: new Date().toISOString(),
    fixtureVersion: config.fixtureVersion,
    rubricVersion: null as string | null,
    checker: null as null | { provider: string; model: string },
    codeRevision: meta.codeRevision,
    workingDiffHash: meta.workingDiffHash,
    controls: { trials, timeoutMs },
    pricing: null as EvalPricing | null,
    spendCapUsd: Number(values["spend-cap-usd"]),
    status: "not-run" as "not-run" | "complete" | "stopped",
    reason: null as string | null,
    costSource:
      "Decision model calls only. Provider reported charge when available, otherwise explicit pricing estimate; unknown stays null.",
    scoring: config.scoring,
    limitations: [
      ...config.limitations,
      "Spend reservations are a guard, not a billing guarantee.",
    ],
    cases: selected.map((c) => c.id),
    results,
    summary: config.summarize(results),
  };
  const save = () => {
    report.summary = config.summarize(results);
    mkdirSync(path.dirname(output), { recursive: true });
    writeFileSync(`${output}.tmp`, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
    renameSync(`${output}.tmp`, output);
  };
  const notRun = (reason: string): never => {
    report.reason = reason;
    save();
    throw new Error(reason);
  };
  save();
  if (!values.live) notRun("Live decision execution requires --live; no case was run");
  loadRootEnv();

  // Direct source imports keep the adapters barrel, and its database client, out of the suites.
  const { decisionModel } = await import("../../../adapters/src/decisions/decision-models.ts");
  const { DEFAULT_JEV_MODEL, typesafeApiKey } = await import(
    "../../../adapters/src/approvals/auto-review.ts"
  );
  report.rubricVersion = await config.rubricVersion();

  let connection: { provider: string; modelId: string; apiKey?: string };
  if (values.connection || values.provider) {
    const parsed = ModelConnectInputSchema.safeParse(
      values.connection
        ? meta.readConnection(values.connection)
        : {
            provider: values.provider,
            modelId: values.model,
            apiKey: values["api-key-env"] ? process.env[values["api-key-env"]] : undefined,
            label: "Decision eval",
          },
    );
    if (!parsed.success || !parsed.data.modelId?.trim())
      return notRun(
        "A valid decision connection is required: --connection with models/connect JSON, or --provider --model --api-key-env",
      );
    connection = {
      provider: parsed.data.provider,
      modelId: parsed.data.modelId,
      apiKey: parsed.data.apiKey,
    };
  } else {
    connection = {
      provider: "typesafe",
      modelId: DEFAULT_JEV_MODEL,
      apiKey: typesafeApiKey(process.env),
    };
  }
  const catalog = decisionModel(connection.provider, connection.modelId);
  if (!catalog)
    return notRun("The model is not a decision model in the adapter catalog; pick a Jev model");
  const apiKey = connection.apiKey?.trim();
  if (!apiKey)
    return notRun(
      "No decision model key: set TYPESAFE_API_KEY, or pass --connection or --provider --model --api-key-env",
    );
  const checker: DecisionChecker = { provider: catalog.provider, model: catalog.id, apiKey };
  report.checker = { provider: checker.provider, model: checker.model };

  let pricing: EvalPricing;
  try {
    pricing = validatePricing(
      values.pricing
        ? JSON.parse(readFileSync(values.pricing, "utf8"))
        : {
            source: "adapter decision model catalog",
            version: catalog.id,
            input: catalog.inputUsdPerMillion,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
          },
    );
  } catch {
    return notRun("Live execution requires --pricing with explicit USD per million rates");
  }
  report.pricing = pricing;
  const budget = new SpendBudget(report.spendCapUsd, pricing);
  const guard = spendGuard(budget);

  const secrets = [apiKey];
  let stopRequested = false;
  const requestStop = () => {
    stopRequested = true;
  };
  process.on("SIGINT", requestStop);
  process.on("SIGTERM", requestStop);
  try {
    await config.run({
      cases: selected,
      trials,
      timeoutMs,
      checker,
      pricing,
      fetch: guard.fetch,
      onUsage: guard.onUsage,
      drainCalls: guard.drainCalls,
      shouldStop: () => stopRequested || budget.usedUsd >= budget.capUsd,
      onResult: (result) => {
        result.reason = result.reason === null ? null : redact(result.reason, secrets);
        results.push(result);
        save();
        console.log(config.describeResult(result));
      },
    });
  } finally {
    process.off("SIGINT", requestStop);
    process.off("SIGTERM", requestStop);
  }
  const capReached = budget.usedUsd >= budget.capUsd;
  report.status = stopRequested || capReached ? "stopped" : "complete";
  if (capReached) report.reason = "Spend cap reached";
  save();
  console.log(config.headline(report.summary));
  if (report.status === "stopped" || report.summary.agreed !== report.summary.results)
    process.exitCode = 1;
}
