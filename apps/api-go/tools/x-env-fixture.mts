/**
 * Emits the environment fixture behind Lane X (`internal/config/testdata/x-env.json`): what the
 * TypeScript API derives from the environment for `autoReview.get`, by the shipped code that decides
 * it.
 *
 *   checker             resolveAutoReviewChecker(env): the provider and model the Auto Review
 *                       checker runs on (null only when no model id is named).
 *   checkerConfigured   isAutoReviewCheckerConfigured({ env }): whether the environment alone runs
 *                       that checker (no member credential lookup).
 *   deployment          resolveDeploymentModel(env): provider, model, configured, hostCredentials.
 *
 * resolveDeploymentModel ends in pi-ai's getEnvApiKey(provider), which reads the *process's*
 * environment, not the one it is handed, for a provider that is not local, has no deployment key,
 * is given an explicit PI_DEFAULT_MODEL and PI_DEFAULT_CREDENTIALS=host, and whose definition does
 * not resolve its credentials at request time. Three fields record that table:
 *
 *   reachedTable    that guard, written from the same shipped predicates (modelProviderDefinition,
 *                   localModelIds). It is checked against what the run does: process.env is
 *                   replaced by a recording object, and a read made from pi-ai's env-api-keys
 *                   module while the case runs must happen exactly when reachedTable is true and
 *                   the provider is one pi-ai reads the environment for (probed, not listed).
 *                   A provider pi-ai does not know never reads it, so for those the guard is the
 *                   only evidence.
 *   tableSensitive  whether the TypeScript answer changes with the process environment: the case
 *                   is evaluated in two worlds, one where process.env is empty and one where every
 *                   variable but Vertex's API key is set and an Application Default Credentials
 *                   file exists, and the two disagree on `configured` or `checkerConfigured`. The
 *                   recorded answers are the empty world's, so the fixture does not depend on the
 *                   machine it is generated on.
 *
 * Usage, from the repository root:
 *   node_modules/.bin/tsx apps/api-go/tools/x-env-fixture.mts \
 *     > apps/api-go/internal/config/testdata/x-env.json
 */
import { fileURLToPath } from "node:url";
import {
  isAutoReviewCheckerConfigured,
  resolveAutoReviewChecker,
} from "../../../packages/adapters/src/approvals/auto-review.ts";
import { resolveDeploymentModel } from "../../../packages/adapters/src/models/deployment-model.ts";
import { modelProviderDefinition } from "../../../packages/adapters/src/models/model-provider-registry.ts";
// The module deployment-model.ts reaches through "@earendil-works/pi-ai/compat", by path because
// the package is a dependency of packages/adapters, not of this directory.
import { getEnvApiKey } from "../../../packages/adapters/node_modules/@earendil-works/pi-ai/dist/env-api-keys.js";

type Env = Record<string, string | undefined>;

const cases: Array<{ name: string; env: Env }> = [];
const names = new Set<string>();
const add = (name: string, env: Env) => {
  if (names.has(name)) throw new Error(`duplicate case name ${name}`);
  names.add(name);
  cases.push({ name, env });
};
const label = (value: string | undefined) => (value === undefined ? "unset" : JSON.stringify(value));

// Blank-looking and near-blank values: U+00A0 and U+3000 are trimmed by String.prototype.trim,
// the zero-width space is not.
const NBSP = "\u00a0";
const ZWSP = "\u200b";

const PROVIDERS = [
  undefined, "", " ", "\t", NBSP, "openrouter", "OpenRouter", " openrouter ", "anthropic", "ANTHROPIC",
  " anthropic\n", "deepseek", "google", "openai", "local", " local ", "LOCAL", "amazon-bedrock",
  "Amazon-Bedrock", "claude-code", " claude-code ", "google-vertex", "typesafe", "azure", "groq", "xai",
  "foo", "constructor", "__proto__", "toString", "hasOwnProperty", `${ZWSP}openrouter`, "open router",
];
const MODELS = [undefined, "", " ", "\t", "m", " m ", "a", "claude-sonnet-5", "deepseek-flash", "a/b:c", `${ZWSP}m`, `${NBSP}m${NBSP}`, "gpt-5"];
const KEYS = [undefined, "", " ", "\t", NBSP, ZWSP, "k", " k "];
const CREDENTIALS = [undefined, "", "host", " host ", "HOST", "Host", "hosted", `${NBSP}host${NBSP}`, "true", "\thost\n"];
const LOCAL_MODELS = [
  undefined, "", " ", ",", " , ", "a", " a ", "a,b", "a, b", "a,,b", "a,a", ",a,", "\ta\t,\nb", "a b", "A,a",
  "local-1,local-2", `a,${ZWSP}`, `${NBSP}a${NBSP}`, "m", "m,a", "b,m", " m ", `${ZWSP}m`,
];
const REVIEW_PROVIDERS = [
  undefined, "", " ", "jev", "JEV", " jev ", "Jev", `${NBSP}jev`, "ｊｅｖ", `jev${ZWSP}`, "scripted", "SCRIPTED",
  " scripted ", "ſcripted", "anthropic", "Anthropic", "openrouter", "openrouter ", "local", "google", "foo",
];
const REVIEW_MODELS = [undefined, "", " ", "am", " am ", "jev-2", "scripted", `${ZWSP}am`];
const TYPESAFE = [undefined, "", " ", "\t", NBSP, "ts", " ts ", ZWSP];
const RUNTIMES = [undefined, "", "scripted", "pi", " scripted", "SCRIPTED"];

/** The three provider key variables modelProviderDefinition(...).deployment.keyEnv names. */
const KEY_ENV: Record<string, string> = {
  openrouter: "OPENROUTER_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
};
const keyEnvFor = (provider: string | undefined) => {
  const id = (provider ?? "").trim() || "openrouter";
  return Object.hasOwn(KEY_ENV, id) ? KEY_ENV[id] : undefined;
};

// 1. The deployment model: provider x model x credentials x the provider's own key.
for (const provider of PROVIDERS)
  for (const model of [undefined, "m"])
    for (const credentials of [undefined, "host"])
      for (const key of [undefined, " ", "k"]) {
        const keyEnv = keyEnvFor(provider);
        add(`deployment#${label(provider)}|${label(model)}|${label(credentials)}|${label(key)}`, {
          PI_DEFAULT_PROVIDER: provider,
          PI_DEFAULT_MODEL: model,
          PI_DEFAULT_CREDENTIALS: credentials,
          ...(keyEnv ? { [keyEnv]: key } : { OPENROUTER_API_KEY: key }),
        });
      }

// 2. Every key variable alone: unset, blank, set, raw (untrimmed) values, each provider.
for (const provider of ["openrouter", "anthropic", "deepseek", "google", "openai", undefined])
  for (const key of KEYS)
    for (const keyEnv of ["OPENROUTER_API_KEY", "ANTHROPIC_API_KEY", "DEEPSEEK_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY"])
      add(`key#${label(provider)}|${keyEnv}=${label(key)}`, { PI_DEFAULT_PROVIDER: provider, [keyEnv]: key });

// 3. Credentials spellings against the providers that decide differently.
for (const provider of ["openrouter", "local", "amazon-bedrock", "claude-code", "google-vertex", "foo"])
  for (const credentials of CREDENTIALS)
    for (const model of [undefined, "m"])
      add(`credentials#${label(provider)}|${label(credentials)}|${label(model)}`, {
        PI_DEFAULT_PROVIDER: provider,
        PI_DEFAULT_MODEL: model,
        PI_DEFAULT_CREDENTIALS: credentials,
        RAKAZO_LOCAL_MODELS: "m",
      });

// 4. Local models: every list format as the checker's first choice and as the deployment's
// declared model.
for (const local of LOCAL_MODELS)
  for (const provider of [undefined, "local", "google-vertex"])
    for (const model of [undefined, "m", "a"])
      for (const credentials of [undefined, "host"])
        add(`local#${label(local)}|${label(provider)}|${label(model)}|${label(credentials)}`, {
          RAKAZO_LOCAL_MODELS: local,
          PI_DEFAULT_PROVIDER: provider,
          PI_DEFAULT_MODEL: model,
          PI_DEFAULT_CREDENTIALS: credentials,
        });

// 5. The Auto Review override: provider x model x TypeSafe key x agent runtime.
for (const provider of REVIEW_PROVIDERS)
  for (const model of REVIEW_MODELS)
    for (const typesafe of [undefined, "ts"])
      for (const runtime of [undefined, "scripted"])
        add(`review#${label(provider)}|${label(model)}|${label(typesafe)}|${label(runtime)}`, {
          RAKAZO_AUTO_REVIEW_PROVIDER: provider,
          RAKAZO_AUTO_REVIEW_MODEL: model,
          TYPESAFE_API_KEY: typesafe,
          AGENT_RUNTIME: runtime,
        });

// 6. TypeSafe key and agent runtime spellings against the two verifier kinds.
for (const provider of ["jev", " JEV ", "scripted", " Scripted "])
  for (const typesafe of TYPESAFE)
    for (const runtime of RUNTIMES)
      add(`verifier#${label(provider)}|${label(typesafe)}|${label(runtime)}`, {
        RAKAZO_AUTO_REVIEW_PROVIDER: provider,
        TYPESAFE_API_KEY: typesafe,
        AGENT_RUNTIME: runtime,
      });

// 7. The override against each deployment context: the deployment's own key, someone else's key,
// local models, host credentials.
const CONTEXTS: Array<[string, Env]> = [
  ["openrouter-key", { OPENROUTER_API_KEY: "k" }],
  ["anthropic-key", { PI_DEFAULT_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "k" }],
  ["anthropic-no-key", { PI_DEFAULT_PROVIDER: "anthropic" }],
  ["deepseek-key", { PI_DEFAULT_PROVIDER: "deepseek", DEEPSEEK_API_KEY: "k" }],
  ["stray-anthropic-key", { ANTHROPIC_API_KEY: "k" }],
  ["stray-openrouter-key", { PI_DEFAULT_PROVIDER: "anthropic", OPENROUTER_API_KEY: "k" }],
  ["spaces-key", { PI_DEFAULT_PROVIDER: "anthropic", ANTHROPIC_API_KEY: " " }],
  ["local-models", { RAKAZO_LOCAL_MODELS: "l1, l2" }],
  ["local-deployment", { PI_DEFAULT_PROVIDER: "local", PI_DEFAULT_MODEL: "l1", PI_DEFAULT_CREDENTIALS: "host", RAKAZO_LOCAL_MODELS: "l1" }],
  ["google-host", { PI_DEFAULT_PROVIDER: "google", PI_DEFAULT_MODEL: "g", PI_DEFAULT_CREDENTIALS: "host" }],
  ["bedrock-host", { PI_DEFAULT_PROVIDER: "amazon-bedrock", PI_DEFAULT_MODEL: "b", PI_DEFAULT_CREDENTIALS: "host" }],
  ["claude-code-host", { PI_DEFAULT_PROVIDER: "claude-code", PI_DEFAULT_MODEL: "c", PI_DEFAULT_CREDENTIALS: "host" }],
  ["vertex-host", { PI_DEFAULT_PROVIDER: "google-vertex", PI_DEFAULT_MODEL: "v", PI_DEFAULT_CREDENTIALS: "host" }],
];
for (const [context, base] of CONTEXTS)
  for (const provider of [undefined, "", "jev", " jev ", "JEV", "scripted", "anthropic", "openrouter", "local", "google", "foo"])
    for (const model of [undefined, "am"])
      for (const typesafe of [undefined, "ts"])
        add(`context#${context}|${label(provider)}|${label(model)}|${label(typesafe)}`, {
          ...base,
          RAKAZO_AUTO_REVIEW_PROVIDER: provider,
          RAKAZO_AUTO_REVIEW_MODEL: model,
          TYPESAFE_API_KEY: typesafe,
        });

// 7b. Each key that can configure the checker, in every spelling that is blank or near blank, against
// an override checker of each kind and a deployment that is not the checker's provider: the key's
// trim is then the only thing that decides whether the checker is configured.
const KEY_SPELLINGS = [undefined, "", " ", "\t", NBSP, "\u200b", "k"];
for (const key of ["TYPESAFE_API_KEY", "OPENROUTER_API_KEY", "ANTHROPIC_API_KEY"])
  for (const spelling of KEY_SPELLINGS)
    for (const provider of ["jev", "openrouter", "anthropic", undefined])
      for (const [context, base] of [
        ["default", {}],
        ["anthropic-deployment", { PI_DEFAULT_PROVIDER: "anthropic" }],
        ["anthropic-deployment-with-key", { PI_DEFAULT_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "k" }],
        ["deepseek-deployment", { PI_DEFAULT_PROVIDER: "deepseek" }],
        // The checker is Jev only by being the deployment's own provider, with no key for the verifier.
        ["jev-deployment", { PI_DEFAULT_PROVIDER: "jev" }],
      ] as Array<[string, Env]>)
        add(`blank-key#${key}=${label(spelling)}|${label(provider)}|${context}`, {
          ...base,
          RAKAZO_AUTO_REVIEW_PROVIDER: provider,
          RAKAZO_AUTO_REVIEW_MODEL: provider === undefined ? undefined : "am",
          [key]: spelling,
        });

// 8. A seeded sample over every variable together, so interactions nobody listed still meet.
let seed = 0x2f6e2b1;
const next = () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 0x100000000;
};
const pick = <T,>(values: T[], unsetChance = 0.3): T | undefined =>
  next() < unsetChance ? undefined : values[Math.floor(next() * values.length)];
for (let index = 0; index < 500; index++) {
  const env: Env = {
    PI_DEFAULT_PROVIDER: pick(PROVIDERS),
    PI_DEFAULT_MODEL: pick(MODELS),
    PI_DEFAULT_CREDENTIALS: pick(CREDENTIALS),
    OPENROUTER_API_KEY: pick(KEYS, 0.6),
    ANTHROPIC_API_KEY: pick(KEYS, 0.6),
    DEEPSEEK_API_KEY: pick(KEYS, 0.6),
    RAKAZO_LOCAL_MODELS: pick(LOCAL_MODELS, 0.6),
    RAKAZO_AUTO_REVIEW_PROVIDER: pick(REVIEW_PROVIDERS, 0.4),
    RAKAZO_AUTO_REVIEW_MODEL: pick(REVIEW_MODELS, 0.4),
    TYPESAFE_API_KEY: pick(TYPESAFE, 0.5),
    AGENT_RUNTIME: pick(RUNTIMES, 0.5),
  };
  add(`random#${String(index).padStart(3, "0")}`, env);
}

// pi-ai reads its own process's environment. Two worlds replace process.env while a case runs.
// Both record the reads pi-ai's env-api-keys module makes (identified by the call stack).
type World = { env: NodeJS.ProcessEnv; tableReads: () => number };

function world(value: (name: string) => string | undefined): World {
  let reads = 0;
  const env = new Proxy({} as NodeJS.ProcessEnv, {
    get(_target, name) {
      if (typeof name !== "string") return undefined;
      if ((new Error().stack ?? "").includes("env-api-keys")) reads++;
      return value(name);
    },
    has: (_target, name) => typeof name === "string" && value(name) !== undefined,
    ownKeys: () => [],
  });
  return { env, tableReads: () => reads };
}

const ADC_FILE = fileURLToPath(import.meta.url);
/** Nothing is set: the answer the fixture records. */
const emptyWorld = () => world(() => undefined);
/**
 * Everything is set and Application Default Credentials exist: what a Google Vertex host looks
 * like. (An API key for Vertex would be returned as the key, not as host authentication.)
 */
const credentialedWorld = () =>
  world((name) => {
    if (name === "GOOGLE_APPLICATION_CREDENTIALS") return ADC_FILE;
    return name === "GOOGLE_CLOUD_API_KEY" ? undefined : "x";
  });

function inWorld<T>(target: World, run: () => T): T {
  const saved = process.env;
  process.env = target.env;
  try {
    return run();
  } finally {
    process.env = saved;
  }
}

// pi-ai finds its fs helpers asynchronously and caches the first Application Default Credentials
// answer for the life of the process. Settle the helpers, then make that first answer "present" so
// no later answer depends on this machine's home directory.
await new Promise((resolve) => setTimeout(resolve, 200));
if (inWorld(credentialedWorld(), () => getEnvApiKey("google-vertex")) !== "<authenticated>")
  throw new Error("the credentialed world does not authenticate google-vertex: pi-ai changed");

/** Whether getEnvApiKey(provider) reads the process environment at all (a provider it knows). */
function tableReadsEnvironment(provider: string): boolean {
  const probe = emptyWorld();
  inWorld(probe, () => getEnvApiKey(provider));
  return probe.tableReads() > 0;
}

function evaluate(env: Env) {
  const source = env as NodeJS.ProcessEnv;
  const checker = resolveAutoReviewChecker(source);
  const deployment = resolveDeploymentModel(source);
  return {
    checker,
    checkerConfigured: isAutoReviewCheckerConfigured({ env: source }),
    deployment: {
      provider: deployment.provider,
      model: deployment.model,
      configured: deployment.configured,
      hostCredentials: deployment.hostCredentials,
    },
  };
}

/** The guard in front of getEnvApiKey in resolveDeploymentModel, from the shipped predicates. */
function reachesTable(env: Env, provider: string): boolean {
  const deployment = modelProviderDefinition(provider)?.deployment;
  const key = deployment ? env[deployment.keyEnv] : undefined;
  const explicitModel = env.PI_DEFAULT_MODEL?.trim();
  return (
    !key &&
    Boolean(explicitModel) &&
    env.PI_DEFAULT_CREDENTIALS?.trim() === "host" &&
    provider !== "local" &&
    !modelProviderDefinition(provider)?.hostCredentials?.resolvedAtRequest
  );
}

function derive(entry: { name: string; env: Env }) {
  const env: Env = { ...entry.env };
  for (const key of Object.keys(env)) if (env[key] === undefined) delete env[key];

  const empty = emptyWorld();
  const answer = inWorld(empty, () => evaluate(env));
  const credentialed = inWorld(credentialedWorld(), () => evaluate(env));

  const provider = answer.deployment.provider;
  const reachedTable = reachesTable(env, provider);
  const observed = empty.tableReads() > 0;
  if (observed && !reachedTable) throw new Error(`${entry.name}: pi-ai's table was read outside the guard`);
  if (reachedTable && tableReadsEnvironment(provider) && !observed)
    throw new Error(`${entry.name}: the guard says the table is reached, but it was not read`);
  if (answer.checker === null) throw new Error(`${entry.name}: no checker named`);

  const tableSensitive =
    answer.deployment.configured !== credentialed.deployment.configured ||
    answer.deployment.hostCredentials !== credentialed.deployment.hostCredentials ||
    answer.checkerConfigured !== credentialed.checkerConfigured;
  if (tableSensitive && !reachedTable) throw new Error(`${entry.name}: the answer depends on the process environment outside the guard`);
  // Same checker and deployment names in both worlds: only the verdicts can move.
  if (JSON.stringify([answer.checker, answer.deployment.provider, answer.deployment.model]) !==
    JSON.stringify([credentialed.checker, credentialed.deployment.provider, credentialed.deployment.model]))
    throw new Error(`${entry.name}: names depend on the process environment`);

  return { name: entry.name, env, ...answer, reachedTable, tableSensitive };
}

const results = cases.map(derive);
process.stdout.write(`{\n "cases": [\n${results.map((result) => `  ${JSON.stringify(result)}`).join(",\n")}\n ]\n}\n`);
