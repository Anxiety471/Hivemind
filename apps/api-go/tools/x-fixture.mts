/**
 * Emits the fixture behind Lane X (`autoReview.get`): what the SHIPPED route handler answers for
 * a member's stored state and the deployment's environment, and what the contract's input schema
 * refuses.
 *
 *   node_modules/.bin/tsx apps/api-go/tools/x-fixture.mts \
 *     > apps/api-go/internal/procedures/autoreview/testdata/x-autoreview.json
 *
 * The answers are never typed in Go. The real `accountRoutes` handler (loadAutoReviewSettings,
 * effectiveModelRole, findAutoReviewPreference, findModelCredential, hasHostedModelCredits) runs
 * over a stand-in database that models only the queries it makes, checks each query's shape, and
 * records every read; a query it does not model is refused and recorded, so an answer that needed
 * one is reported as `consulted` rather than invented. The environment is the process's own
 * (`process.env`), exactly as the handler reads it, set per scenario.
 *
 * Each scenario is a member's state (stored copies, overrides, connections, the organization's
 * credits), an input, and an environment; the Go test seeds the state into Postgres, builds the
 * deployment configuration this fixture records for that environment (the TypeScript functions'
 * own answers), serves the procedure and compares. How the environment variables themselves
 * become that configuration is proven by the environment fixture (x-env-fixture.mts).
 */
import {
  ABSENT,
  type CorpusEntry,
  inputSchema,
  objectCorpus,
  ROOT_PROBES,
  SCALARS,
} from "../../../packages/adapters/src/contracts/q-corpus.js";
import {
  isAutoReviewCheckerConfigured,
  resolveAutoReviewChecker,
} from "../../../packages/adapters/src/approvals/auto-review.ts";
import { ActionAutoReviewSettingsSchema } from "../../../packages/contracts/src/integrations/approvals.ts";
import { resolveDeploymentModel } from "../../../packages/adapters/src/models/deployment-model.ts";

const ACTOR = { userId: "user-1", spaceId: "space-1" };
const ASTRAL = "\u{1f600}";

/** `authed.<group>.<name>.handler(fn)` is the handler itself: the contract's parsing is not under test here. */
const tree = (): any =>
  new Proxy({}, { get: (_target, key) => (key === "handler" ? (handler: unknown) => handler : tree()) });

class Touched extends Error {}

// ------------------------------------------------------------------------------------------ state

type Choice = { position: number; provider: string; modelId: string; credentialId: string | null };
type Pref = { enabled: boolean; skipApprovals: boolean };
export type State = {
  /** Settings this Space overrides for the member ("models", "confirmations"). */
  overrides: string[];
  accountRole: Choice[];
  spaceRole: Choice[];
  accountPref: Pref | null;
  spacePref: Pref | null;
  /** The member's connections: id and stored provider. */
  credentials: Array<{ id: string; provider: string }>;
  /** Per-connection model preferences (userModelPreference rows). */
  preferences: Array<{ credentialId: string; modelId: string | null }>;
  /** The Space's organization's credit account; null when it has none. */
  credits: { mode: string | null; balance: number } | null;
  /** The member is a guest of the Space's organization (their credits are another organization's). */
  guest: boolean;
};

const empty = (): State => ({
  overrides: [],
  accountRole: [],
  spaceRole: [],
  accountPref: null,
  spacePref: null,
  credentials: [],
  preferences: [],
  credits: null,
  guest: false,
});

const T0 = new Date(Date.UTC(2024, 0, 1));
const T1 = new Date(Date.UTC(2024, 0, 2));

/** The queries loadAutoReviewSettings makes, over `state`, each one's shape checked. */
function standIn(state: State, reads: string[], touched: string[]): any {
  const refuse = (what: string): never => {
    touched.push(what);
    throw new Touched(what);
  };
  const exact = (value: unknown, shape: unknown, what: string) => {
    if (JSON.stringify(value) !== JSON.stringify(shape)) refuse(`${what}: unexpected query ${JSON.stringify(value)}`);
  };
  const providerMatches = (filter: unknown, provider: string): boolean =>
    typeof filter === "string"
      ? filter === provider
      : Array.isArray((filter as any)?.in)
        ? (filter as any).in.includes(provider)
        : (refuse(`provider filter ${JSON.stringify(filter)}`) as never);
  const credentialRow = (credential: { id: string; provider: string }) => ({
    id: credential.id,
    userId: ACTOR.userId,
    provider: credential.provider,
    label: credential.id,
    secretId: `${credential.id}-secret`,
    supportsImages: false,
    createdAt: T0,
    updatedAt: T1,
  });
  const choiceRows = (rows: Choice[]) => [...rows].sort((a, b) => a.position - b.position);
  const model = (name: string, methods: Record<string, (args: any) => Promise<unknown>>) =>
    new Proxy(methods, {
      get: (target, key) =>
        key === "then" || typeof key === "symbol"
          ? undefined
          : (target as any)[key] ?? ((): never => refuse(`${name}.${String(key)}`)),
    });
  const tables: Record<string, unknown> = {
    spaceSettingOverride: model("spaceSettingOverride", {
      findUnique: async (args) => {
        const key = args.where?.spaceId_userId_setting;
        exact(args.where, { spaceId_userId_setting: { spaceId: ACTOR.spaceId, userId: ACTOR.userId, setting: key?.setting } }, "spaceSettingOverride.findUnique");
        reads.push(`spaceSettingOverride:${key.setting}`);
        return state.overrides.includes(key.setting) ? { setting: key.setting } : null;
      },
    }),
    userModelRoleChoice: model("userModelRoleChoice", {
      findMany: async (args) => {
        exact(args.where, { userId: ACTOR.userId, role: "approval" }, "userModelRoleChoice.findMany");
        exact(args.orderBy, [{ position: "asc" }], "userModelRoleChoice.findMany orderBy");
        reads.push("userModelRoleChoice");
        return choiceRows(state.accountRole).map((row) => ({ ...row, thinkingLevel: null, role: "approval" }));
      },
    }),
    spaceModelRoleChoice: model("spaceModelRoleChoice", {
      findMany: async (args) => {
        exact(args.where, { userId: ACTOR.userId, spaceId: ACTOR.spaceId, role: "approval" }, "spaceModelRoleChoice.findMany");
        exact(args.orderBy, [{ position: "asc" }], "spaceModelRoleChoice.findMany orderBy");
        reads.push("spaceModelRoleChoice");
        return choiceRows(state.spaceRole).map((row) => ({ ...row, thinkingLevel: null, role: "approval" }));
      },
    }),
    userActionAutoReviewPreference: model("userActionAutoReviewPreference", {
      findUnique: async (args) => {
        exact(args.where, { userId: ACTOR.userId }, "userActionAutoReviewPreference.findUnique");
        reads.push("userActionAutoReviewPreference");
        return state.accountPref ? { ...state.accountPref } : null;
      },
    }),
    actionAutoReviewPreference: model("actionAutoReviewPreference", {
      findUnique: async (args) => {
        exact(args.where, { spaceId_userId: { spaceId: ACTOR.spaceId, userId: ACTOR.userId } }, "actionAutoReviewPreference.findUnique");
        reads.push("actionAutoReviewPreference");
        return state.spacePref ? { ...state.spacePref } : null;
      },
    }),
    userModelCredential: model("userModelCredential", {
      // A connection by provider (the user's key for the deployment's checker, or any connection the
      // hosted-credits rule rules out), or by id with the member's preference for it.
      findFirst: async (args) => {
        const where = args.where ?? {};
        if (where.id !== undefined) {
          reads.push(`userModelCredential.byId:${where.id}`);
          const row = state.credentials.find(
            (credential) =>
              credential.id === where.id &&
              where.userId === ACTOR.userId &&
              (where.provider === undefined || providerMatches(where.provider, credential.provider)),
          );
          if (!row) return null;
          const userPreferences = state.preferences
            .filter((preference) => preference.credentialId === row.id)
            .map((preference) => ({ userId: ACTOR.userId, credentialId: row.id, modelId: preference.modelId, thinkingLevel: null }));
          return { ...credentialRow(row), userPreferences };
        }
        reads.push(`userModelCredential.byProvider:${JSON.stringify(where.provider)}`);
        if (where.userId !== ACTOR.userId) refuse("userModelCredential.findFirst: another user");
        return state.credentials.some((credential) => providerMatches(where.provider, credential.provider)) ? { id: "found" } : null;
      },
      findMany: async (args) => {
        reads.push(`userModelCredential.findMany:${JSON.stringify(args.where?.provider)}`);
        if (args.where?.userId !== ACTOR.userId) refuse("userModelCredential.findMany: another user");
        return state.credentials.filter((credential) => providerMatches(args.where.provider, credential.provider)).map(credentialRow);
      },
    }),
    userModelPreference: model("userModelPreference", {
      findMany: async (args) => {
        reads.push(`userModelPreference.findMany:${JSON.stringify(args.where?.credential?.provider)}`);
        if (args.where?.userId !== ACTOR.userId) refuse("userModelPreference.findMany: another user");
        return state.preferences
          .map((preference) => ({ preference, credential: state.credentials.find((credential) => credential.id === preference.credentialId) }))
          .filter(({ credential }) => credential && providerMatches(args.where.credential.provider, credential.provider))
          .map(({ preference, credential }) => ({
            userId: ACTOR.userId,
            credentialId: preference.credentialId,
            modelId: preference.modelId,
            thinkingLevel: null,
            createdAt: T0,
            updatedAt: T1,
            credential: credentialRow(credential!),
          }));
      },
    }),
    space: model("space", {
      // hasHostedModelCredits: the Space, when the member belongs to its organization as a non-guest.
      findFirst: async (args) => {
        exact(
          args.where,
          { id: ACTOR.spaceId, organization: { members: { some: { userId: ACTOR.userId, role: { not: "guest" } } } } },
          "space.findFirst",
        );
        reads.push("space.findFirst");
        if (state.guest) return null;
        return { organization: { modelCredits: state.credits ? { mode: state.credits.mode, balanceMicros: BigInt(state.credits.balance) } : null } };
      },
      // organizationForMember: a guest's payer is another organization's, which Go leaves to TypeScript.
      findUnique: async () => refuse("organizationForMember"),
    }),
  };
  return new Proxy(tables, {
    get: (target, key) =>
      key === "then" || typeof key === "symbol" ? undefined : target[key as string] ?? refuse(`prisma.${String(key)}`),
  });
}

// -------------------------------------------------------------------------------------- environment

/** Every variable the checker and deployment model read: cleared before each scenario. */
const ENV_KEYS = [
  "OPENROUTER_API_KEY",
  "ANTHROPIC_API_KEY",
  "DEEPSEEK_API_KEY",
  "PI_DEFAULT_PROVIDER",
  "PI_DEFAULT_MODEL",
  "PI_DEFAULT_CREDENTIALS",
  "RAKAZO_AUTO_REVIEW_PROVIDER",
  "RAKAZO_AUTO_REVIEW_MODEL",
  "RAKAZO_LOCAL_MODELS",
  "TYPESAFE_API_KEY",
  "AGENT_RUNTIME",
];

const ENVS: Record<string, Record<string, string>> = {
  // No key anywhere: the checker is the deployment's model, unconfigured.
  bare: {},
  // The deployment's provider has a key: the checker runs on it, and hosted credits can apply.
  key: { OPENROUTER_API_KEY: "or-key" },
  scripted: { RAKAZO_AUTO_REVIEW_PROVIDER: "scripted", AGENT_RUNTIME: "scripted" },
  // An explicit checker on another provider than the deployment's.
  override: { RAKAZO_AUTO_REVIEW_PROVIDER: "anthropic", RAKAZO_AUTO_REVIEW_MODEL: "claude-checker" },
  // An explicit checker whose provider has two stored ids; the member's key is matched by the stored id exactly.
  overrideAzure: { RAKAZO_AUTO_REVIEW_PROVIDER: "azure", RAKAZO_AUTO_REVIEW_MODEL: "gpt-checker" },
  overrideKey: { RAKAZO_AUTO_REVIEW_PROVIDER: "anthropic", RAKAZO_AUTO_REVIEW_MODEL: "claude-checker", ANTHROPIC_API_KEY: "an-key" },
  local: { RAKAZO_LOCAL_MODELS: "llama3,qwen3" },
  // The deployment is on Anthropic with a key; the checker follows it.
  anthropic: { PI_DEFAULT_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "an-key" },
};


/** The deployment configuration the TypeScript functions derive from the process environment. */
function environmentConfig() {
  const checker = resolveAutoReviewChecker(process.env);
  const deployment = resolveDeploymentModel(process.env);
  return {
    checker: checker ? { provider: checker.provider, model: checker.model } : null,
    checkerConfigured: isAutoReviewCheckerConfigured({ env: process.env }),
    deployment: { provider: deployment.provider, configured: deployment.configured },
  };
}

// ------------------------------------------------------------------------------------- scenarios

type Scenario = { name: string; env: string; input: { scope?: string } | null; state: State };

// A model is stored once per connection, so each position names its own model.
const choice = (position: number, provider: string, modelId = `m${position}`, credentialId: string | null = null): Choice => ({
  position,
  provider,
  modelId,
  credentialId,
});
const credential = (id: string, provider: string) => ({ id, provider });

function states(): Array<[string, State]> {
  const out: Array<[string, State]> = [];
  const add = (name: string, change: Partial<State>) => out.push([name, { ...empty(), ...change }]);
  const prefs: Array<[string, Pref]> = [
    ["on", { enabled: true, skipApprovals: false }],
    ["off", { enabled: false, skipApprovals: false }],
    ["skip", { enabled: true, skipApprovals: true }],
    ["offskip", { enabled: false, skipApprovals: true }],
  ];

  add("none", {});
  // The stored preference's four forms, in the account copy, in a Space copy that applies (an override
  // of "confirmations") and in one that does not, and both at once where the copies differ.
  for (const [name, pref] of prefs) {
    add(`pref-account-${name}`, { accountPref: pref });
    add(`pref-space-override-${name}`, { spacePref: pref, overrides: ["confirmations"] });
    add(`pref-space-no-override-${name}`, { spacePref: pref });
  }
  add("pref-both-differ-override", {
    accountPref: prefs[0]![1],
    spacePref: prefs[3]![1],
    overrides: ["confirmations"],
  });
  add("pref-both-differ-no-override", { accountPref: prefs[1]![1], spacePref: prefs[2]![1] });
  // An override of another setting changes nothing here.
  add("pref-override-models-only", { accountPref: prefs[1]![1], spacePref: prefs[2]![1], overrides: ["models"] });

  // Connections alone (no role): the deployment's checker needs one on ITS provider, as stored.
  const providers = ["openrouter", "anthropic", "openai", "azure", "azure-openai-responses", "local", "scripted", "jev"];
  for (const provider of providers) add(`cred-${provider}`, { credentials: [credential("c1", provider)] });
  add("cred-two", { credentials: [credential("c1", "openai"), credential("c2", "openrouter")] });
  add("cred-with-preference", {
    credentials: [credential("c1", "openrouter")],
    preferences: [{ credentialId: "c1", modelId: "gpt-x" }],
  });

  // The approval role: the member's own models, in the account copy or the Space's.
  const roleProviders = ["openrouter", "anthropic", "azure", "azure-openai-responses", "openai", "local", "scripted"];
  for (const provider of roleProviders) {
    add(`role-${provider}-no-cred`, { accountRole: [choice(0, provider)] });
    add(`role-${provider}-cred`, { accountRole: [choice(0, provider)], credentials: [credential("c1", provider)] });
  }
  add("role-azure-alias-cred", { accountRole: [choice(0, "azure")], credentials: [credential("c1", "azure-openai-responses")] });
  add("role-azure-alias-reverse", { accountRole: [choice(0, "azure-openai-responses")], credentials: [credential("c1", "azure")] });
  add("role-pinned-cred-other-provider", {
    accountRole: [choice(0, "openrouter", "m0", "c1")],
    credentials: [credential("c1", "openai")],
  });
  add("role-pinned-cred-same-provider", {
    accountRole: [choice(0, "openrouter", "m0", "c1")],
    credentials: [credential("c1", "openrouter")],
  });
  add("role-pinned-cred-with-preference", {
    accountRole: [choice(0, "openrouter", "m0", "c1")],
    credentials: [credential("c1", "openai")],
    preferences: [{ credentialId: "c1", modelId: "gpt-x" }],
  });
  // Backups: with and without a primary of the member's own, only the last connected.
  add("role-backups-only-no-cred", { accountRole: [choice(1, "openrouter"), choice(2, "anthropic")] });
  add("role-backups-only-last-cred", {
    accountRole: [choice(1, "openrouter"), choice(2, "anthropic")],
    credentials: [credential("c1", "anthropic")],
  });
  add("role-primary-backups-last-cred", {
    accountRole: [choice(0, "openai"), choice(1, "openrouter"), choice(2, "anthropic")],
    credentials: [credential("c1", "anthropic")],
  });
  add("role-primary-backups-none", { accountRole: [choice(0, "openai"), choice(1, "openrouter")] });
  add("role-backup-pinned", {
    accountRole: [choice(0, "openai"), choice(1, "openrouter", "m1", "c1")],
    credentials: [credential("c1", "anthropic")],
  });
  add("role-gap-positions", { accountRole: [choice(0, "openai"), choice(5, "anthropic")], credentials: [credential("c1", "anthropic")] });
  // A row below the primary is neither a primary nor a backup.
  add("role-negative-position", {
    accountRole: [choice(-1, "anthropic"), choice(0, "openai")],
    credentials: [credential("c1", "anthropic")],
  });
  // With no row at position 0 there is no primary: a row below it is not one, and the deployment's
  // checker leads.
  add("role-negative-only", { accountRole: [choice(-1, "anthropic")], credentials: [credential("c1", "anthropic")] });
  add("role-negative-and-backup", {
    accountRole: [choice(-1, "anthropic"), choice(1, "openai")],
    credentials: [credential("c1", "anthropic")],
  });
  // The Space's copy of the role applies only with an override of "models".
  add("role-space-copy-override", {
    spaceRole: [choice(0, "anthropic")],
    accountRole: [choice(0, "openrouter")],
    credentials: [credential("c1", "anthropic")],
    overrides: ["models"],
  });
  add("role-space-copy-no-override", {
    spaceRole: [choice(0, "anthropic")],
    accountRole: [choice(0, "openrouter")],
    credentials: [credential("c1", "anthropic")],
  });
  add("role-space-copy-override-account-has-cred", {
    spaceRole: [choice(0, "anthropic")],
    accountRole: [choice(0, "openrouter")],
    credentials: [credential("c1", "openrouter")],
    overrides: ["models"],
  });
  add("role-space-copy-override-empty", {
    accountRole: [choice(0, "openrouter")],
    credentials: [credential("c1", "openrouter")],
    overrides: ["models"],
  });

  // Hosted credits (they apply only for the deployment's provider, and only without the member's own
  // connection for it): the organization's account in each shape, with roles on and off that provider.
  const accounts: Array<[string, State["credits"]]> = [
    ["credits-mode", { mode: "credits", balance: 0 }],
    ["credits-balance", { mode: null, balance: 5 }],
    ["credits-balance-other-mode", { mode: "byok", balance: 5 }],
    ["credits-empty", { mode: null, balance: 0 }],
    ["credits-negative", { mode: null, balance: -3 }],
    ["credits-other-mode-empty", { mode: "byok", balance: 0 }],
    ["credits-none", null],
  ];
  for (const [name, credits] of accounts) {
    add(`hosted-${name}-openrouter`, { accountRole: [choice(0, "openrouter")], credits });
    add(`hosted-${name}-anthropic`, { accountRole: [choice(0, "anthropic")], credits });
    add(`hosted-${name}-own-key`, {
      accountRole: [choice(0, "openrouter")],
      credits,
      credentials: [credential("c1", "openrouter")],
    });
  }
  add("hosted-duplicate-providers", {
    accountRole: [choice(0, "anthropic"), choice(1, "openrouter"), choice(2, "openrouter")],
    credits: { mode: "credits", balance: 0 },
  });
  add("hosted-other-provider-own-key", {
    accountRole: [choice(0, "openrouter"), choice(1, "openai")],
    credits: { mode: "credits", balance: 0 },
    credentials: [credential("c1", "openai")],
  });
  // The deployment's provider is matched exactly: another spelling of it is another provider.
  add("hosted-provider-case-title", { accountRole: [choice(0, "OpenRouter")], credits: { mode: "credits", balance: 0 } });
  add("hosted-provider-case-upper", { accountRole: [choice(0, "OPENROUTER")], credits: { mode: "credits", balance: 5 } });
  add("hosted-space-copy", {
    spaceRole: [choice(0, "openrouter")],
    accountRole: [choice(0, "anthropic")],
    overrides: ["models"],
    credits: { mode: "credits", balance: 0 },
  });
  // A guest of the Space's organization is paid for by another organization: TypeScript's.
  add("guest-openrouter", { accountRole: [choice(0, "openrouter")], guest: true, credits: { mode: "credits", balance: 0 } });
  add("guest-anthropic", { accountRole: [choice(0, "anthropic")], guest: true, credits: { mode: "credits", balance: 0 } });
  add("guest-own-key", {
    accountRole: [choice(0, "openrouter")],
    guest: true,
    credentials: [credential("c1", "openrouter")],
  });
  add("guest-no-role", { guest: true, credits: { mode: "credits", balance: 0 } });
  return out;
}

const INPUTS: Array<[string, { scope?: string } | null]> = [
  ["", null],
  ["scope-none", {}],
  ["scope-space", { scope: "space" }],
  ["scope-account", { scope: "account" }],
];

const WIDE = /^(none$|pref-|role-space-)/;

async function outcomes() {
  const { accountRoutes } = await import("../../api/src/routes/account.ts");
  const scenarios: Array<
    Scenario & {
      answer: string;
      output?: unknown;
      error?: unknown;
      touched: string[];
      reads: string[];
    }
  > = [];
  const configs: Record<string, ReturnType<typeof environmentConfig>> = {};
  for (const [envName, env] of Object.entries(ENVS)) configs[envName] = await withEnv(env, async () => environmentConfig());

  for (const [stateName, state] of states()) {
    for (const [envName, env] of Object.entries(ENVS)) {
      // The input only matters to the copy choice (preferences, Space overrides); elsewhere one form is enough.
      for (const [inputName, input] of WIDE.test(stateName) ? INPUTS : INPUTS.slice(0, 1)) {
        const touched: string[] = [];
        const reads: string[] = [];
        const prisma = standIn(state, reads, touched);
        const handler = (accountRoutes({ deps: { prisma }, os: tree(), authed: tree() } as any) as any).autoReview.get;
        const name = `${stateName}/${envName}/${inputName || "no-input"}`;
        let result: { answer: string; output?: unknown; error?: unknown };
        try {
          // The router answers the output schema's parse of the handler's value (key order included).
          const output = ActionAutoReviewSettingsSchema.parse(
            await withEnv(env, () => handler({ context: { actor: ACTOR }, input: input ?? undefined })),
          );
          result = { answer: "returned", output: JSON.parse(JSON.stringify(output ?? null)) };
        } catch (error: any) {
          if (error instanceof Touched) result = { answer: "consulted" };
          else if (typeof error?.code === "string" && typeof error?.status === "number")
            result = { answer: "error", error: { code: error.code, status: error.status, message: error.message } };
          else throw error;
        }
        scenarios.push({ name, env: envName, input, state, ...result, touched: [...touched], reads });
      }
    }
  }
  return { scenarios, configs };
}

/** Runs `run` with the process environment holding only `env` among the variables the checker reads. */
async function withEnv<T>(env: Record<string, string>, run: () => Promise<T>): Promise<T> {
  const saved = ENV_KEYS.map((key) => [key, process.env[key]] as const);
  for (const key of ENV_KEYS) delete process.env[key];
  Object.assign(process.env, env);
  try {
    return await run();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function corpus() {
  const procedure = "autoReview.get";
  const pools = { scope: [ABSENT, ...SCALARS, "space", "account", "", " ", "ACCOUNT", "Space", ASTRAL, "\ud800", "a".repeat(300)] };
  const entries: CorpusEntry[] = objectCorpus(procedure, {}, pools, {
    seed: 71,
    pairs: 40,
    extra: ['{"scope":null}', '{"scope":"space","extra":true}', '{"scope":"space","scope":"nope"}', "[]", '"space"', "0", "true"],
  });
  inputSchema(procedure);
  for (const raw of ROOT_PROBES)
    if (!entries.some((entry) => entry.raw === raw)) throw new Error(`${procedure}: missing probe ${raw}`);
  return { procedure, entries };
}

const { scenarios, configs } = await outcomes();
// One scenario per line, so a change to the handler's answers reads as a diff of the cases it touches.
const body = [
  "{",
  `"source": "apps/api-go/tools/x-fixture.mts",`,
  `"configs": ${JSON.stringify(configs)},`,
  `"scenarios": [\n${scenarios.map((scenario) => JSON.stringify(scenario)).join(",\n")}\n],`,
  `"cases": ${JSON.stringify([corpus()], null, 1)}`,
  "}",
].join("\n");
// Exit only once stdout has drained: it is a pipe under the Go oracle.
await new Promise<void>((resolve) => process.stdout.write(`${body}\n`, () => resolve()));
process.exit(0);
