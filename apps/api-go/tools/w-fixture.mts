import { createRequire } from "node:module";
/**
 * Emits the fixtures behind Lane W (`computer.preview`, `computer.homeVersions` and
 * `connections.catalog`: Go answers each only while the deployment has no sandbox screen, object
 * storage, or integration provider to consult, and declines otherwise).
 *
 *   computer   -> internal/procedures/computer/testdata/w-computer.json
 *   catalog    -> internal/procedures/connections/testdata/w-catalog.json
 *
 * Every answer is what the SHIPPED route handler does, never typed in Go: the real `computerRoutes`
 * and `connectionsRoutes` (and, for the catalog, the real `createConnectorRuntime` registry) are
 * built over stubs that RECORD any contact with the sandbox, the home store, the database or the
 * secret store and then throw, so an answer that reaches no collaborator is proven to be the
 * handler's own constant, and one that does is recorded as consulting it. The input schemas come
 * from the app contract and run over a deterministic corpus with the exact zod issues.
 *
 * Usage, from the repository root:
 *   node_modules/.bin/tsx apps/api-go/tools/w-fixture.mts computer \
 *     > apps/api-go/internal/procedures/computer/testdata/w-computer.json
 *   node_modules/.bin/tsx apps/api-go/tools/w-fixture.mts catalog \
 *     > apps/api-go/internal/procedures/connections/testdata/w-catalog.json
 */
import {
  ABSENT,
  type CorpusEntry,
  inputSchema,
  lengthProbes,
  objectCorpus,
  ROOT_PROBES,
  SCALARS,
} from "../../../packages/adapters/src/contracts/q-corpus.js";

const mode = process.argv[2];
const ASTRAL = "\u{1f600}";

/** `authed.<group>.<name>.handler(fn)` is the handler itself: the contract's parsing is not under test here. */
const tree = (): any =>
  new Proxy({}, { get: (_target, key) => (key === "handler" ? (handler: unknown) => handler : tree()) });

class Touched extends Error {}

/** A collaborator that records every contact and refuses it. */
function guarded(label: string, touched: string[]): any {
  const refuse = (what: string): never => {
    touched.push(what);
    throw new Touched(what);
  };
  return new Proxy(function () {}, {
    get: (_target, key) => (key === "then" || typeof key === "symbol" ? undefined : refuse(`${label}.${key}`)),
    apply: () => refuse(`${label}()`),
  });
}

async function run(touched: string[], call: () => Promise<unknown>) {
  try {
    const output = await call();
    return { answer: "returned", output: JSON.parse(JSON.stringify(output ?? null)), touched: [...touched] };
  } catch (error: any) {
    if (error instanceof Touched) return { answer: "consulted", touched: [...touched] };
    if (typeof error?.code === "string" && typeof error?.status === "number")
      return { answer: "error", error: { code: error.code, status: error.status, message: error.message }, touched: [...touched] };
    throw error;
  }
}

function corpus(procedure: string, base: Record<string, unknown>, pools: Record<string, unknown[]>, seed: number, pairs: number, extra: string[] = []) {
  const entries: CorpusEntry[] = objectCorpus(procedure, base, pools, { seed, pairs, extra });
  inputSchema(procedure);
  for (const raw of ROOT_PROBES)
    if (!entries.some((entry) => entry.raw === raw)) throw new Error(`${procedure}: missing probe ${raw}`);
  return { procedure, entries };
}

const IDS = [ABSENT, ...SCALARS, "b1", "  ", "bot-2", ASTRAL, "\ud800", ...lengthProbes(1)];
const STRINGS = [ABSENT, ...SCALARS, "", " ", "x", "composio", "pipedream", "installed", "mcp", "default", ASTRAL, "\ud800", "a".repeat(300)];

async function computerFixture() {
  const { computerRoutes } = await import("../../api/src/routes/computer.ts");
  // The classes come from the module the route imports them from (`@rakazo/adapters`, resolved as
  // apps/api resolves it): a second copy of the module would make the route's `instanceof` false.
  const adapters = await import(createRequire(new URL("../../api/src/routes/computer.ts", import.meta.url)).resolve("@rakazo/adapters"));
  const { ObjectAgentHomeStore, LocalAgentHomeStore } = adapters;
  const actor = { userId: "user-1", spaceId: "space-1" };

  /** The handlers over a bot whose computer is `computer`, every other collaborator guarded. */
  const handlers = (computer: unknown, touched: string[], home: unknown) => {
    const bot = { id: "bot-1", spaceId: actor.spaceId, computer };
    const deps: any = {
      prisma: guarded("prisma", touched),
      sandbox: guarded("sandbox", touched),
      jobs: guarded("jobs", touched),
      home,
    };
    const repos: any = { getBot: async () => bot };
    return computerRoutes({ deps, repos, taughtSkills: guarded("taughtSkills", touched), authed: tree() } as any).computer as any;
  };

  // computer.preview: the idle test over every state and machine reference, with and without a run.
  const states = ["running", "stopped", "booting", "error", "", "RUNNING", " running", "running ", "sleeping", "stopping"];
  const refs: Array<string | null> = [null, "", " ", "0", "ref-1", "false"];
  const preview: unknown[] = [];
  for (const withComputer of [false, true])
    for (const state of withComputer ? states : [""])
      for (const providerRef of withComputer ? refs : [null])
        for (const runId of [undefined, "run-1"]) {
          const touched: string[] = [];
          const computer = withComputer
            ? { id: "computer-1", kind: "fake", state, providerRef, scope: "team", homeKey: "home-1" }
            : null;
          const result = await run(touched, () =>
            handlers(computer, touched, {}).preview({ context: { actor }, input: { botId: "bot-1", ...(runId ? { runId } : {}) } }),
          );
          preview.push({ computer: withComputer, state: withComputer ? state : null, providerRef: withComputer ? providerRef : null, runId: runId ?? null, ...result });
        }

  // computer.homeVersions: a store that is not an ObjectAgentHomeStore, and one that is.
  const kinds = ["fake", "docker", "desktop", "e2b", "daytona", "boat", "createos", "boxd", "nope"];
  const homeVersions: unknown[] = [];
  for (const kind of kinds)
    for (const withComputer of [false, true]) {
      for (const store of ["local", "object"] as const) {
        const touched: string[] = [];
        const home: any = Object.create(store === "local" ? LocalAgentHomeStore.prototype : ObjectAgentHomeStore.prototype);
        home.earlierVersions = async () => {
          touched.push("home.earlierVersions");
          throw new Touched("home.earlierVersions");
        };
        const computer = withComputer ? { id: "computer-1", kind, state: "running", providerRef: "ref-1", homeKey: "home-1" } : null;
        let result: unknown;
        try {
          result = await run(touched, () => handlers(computer, touched, home).homeVersions({ context: { actor }, input: { botId: "bot-1" } }));
        } catch (error: any) {
          // A kind the capability table does not know throws before any store is consulted.
          result = { answer: "threw", message: String(error?.message ?? error), touched };
        }
        homeVersions.push({ kind, computer: withComputer, store, ...(result as object) });
      }
    }

  return {
    source: "apps/api-go/tools/w-fixture.mts",
    preview,
    homeVersions,
    cases: [
      corpus("computer.preview", { botId: "b1" }, { botId: IDS, runId: IDS }, 61, 160, [
        '{"botId":"b1","runId":null}',
        '{"botId":"b1","runId":""}',
        '{"runId":"r1"}',
        '{"botId":"b1","botId":""}',
        '{"botId":"b1","runId":"r1","extra":true}',
      ]),
      corpus("computer.homeVersions", { botId: "b1" }, { botId: IDS }, 63, 20, ['{"botId":"b1","extra":1}', '{"botId":"b1","botId":null}']),
    ],
  };
}

async function catalogFixture() {
  const { connectionsRoutes } = await import("../../api/src/routes/connections.ts");
  const { createConnectorRuntime } = await import("../../../packages/adapters/src/runs/assembly/run-runtime.ts");
  const { loadEnv } = await import("../../api/src/env.ts");
  const actor = { userId: "user-1", spaceId: "space-1" };
  const env = loadEnv({
    DATABASE_URL: "postgres://rakazo:rakazo@127.0.0.1:5/rakazo",
    BETTER_AUTH_SECRET: "a".repeat(40),
    ENCRYPTION_KEY: "contract-test-encryption-key-0123456789abcdef",
    WEB_ORIGIN: "http://127.0.0.1:5173",
    SANDBOX_SUPERVISOR_TOKEN: "s".repeat(40),
    SCREEN_PROXY_SECRET: "p".repeat(40),
    NODE_ENV: "test",
  } as NodeJS.ProcessEnv);

  /** The production registry over a database holding `rows` and nothing else the handler may touch. */
  const runCatalog = async (rows: Record<string, unknown>, input: Record<string, unknown>) => {
    const touched: string[] = [];
    const reads: string[] = [];
    const refuse = guarded("prisma", touched);
    const prisma: any = new Proxy(
      {},
      {
        get: (_target, key) =>
          key === "integrationProviderConfig"
            ? {
                findUnique: async (args: any) => {
                  reads.push(`integrationProviderConfig.findUnique:${args.where.id}`);
                  return rows[args.where.id] ?? null;
                },
              }
            : key === "then"
              ? undefined
              : refuse[key],
      },
    );
    const secrets: any = {
      onChange: () => () => {},
      load: async () => {
        touched.push("secrets.load");
        throw new Error("secret store unavailable");
      },
    };
    const runtime = createConnectorRuntime({ ...env, inboundEmailDomain: undefined } as any, {
      prisma,
      secrets,
      events: guarded("events", touched),
      jobs: guarded("jobs", touched),
    });
    // Warm-up reads run in the background at construction; let them finish, then count only the handler's.
    await new Promise((resolve) => setTimeout(resolve, 20));
    reads.length = 0;
    touched.length = 0;
    const handler = (connectionsRoutes({ deps: { prisma, connectors: runtime.stack.connector }, authed: tree() } as any) as any).connections.catalog;
    const result = await run(touched, () => handler({ context: { actor, signal: undefined }, input }));
    return { managed: runtime.stack.connector.managedProviders().map((provider: any) => provider.describe().id), reads, ...result };
  };

  const row = { id: "composio", ciphertext: "sealed" };
  const outcomes = {
    none: await runCatalog({}, {}),
    noneWithQuery: await runCatalog({}, { query: "mail" }),
    noneWithComposio: await runCatalog({}, { connectorId: "composio" }),
    nonePipedream: await runCatalog({}, { connectorId: "pipedream", query: "" }),
    noneUnknownConnector: await runCatalog({}, { connectorId: "no-such-connector" }),
    noneInstalled: await runCatalog({}, { connectorId: "installed" }),
    composioRow: await runCatalog({ composio: row }, {}),
    pipedreamRow: await runCatalog({ pipedream: { id: "pipedream", ciphertext: "sealed" } }, { connectorId: "pipedream" }),
  };
  return {
    source: "apps/api-go/tools/w-fixture.mts",
    outcomes,
    cases: [
      corpus("connections.catalog", {}, { query: STRINGS, connectorId: STRINGS }, 67, 160, [
        '{"query":null}',
        '{"connectorId":null}',
        '{"query":"q","connectorId":"composio","extra":true}',
        '{"query":1,"connectorId":2}',
        '{"query":["a"],"connectorId":{"length":1}}',
      ]),
    ],
  };
}

const result = mode === "computer" ? await computerFixture() : mode === "catalog" ? await catalogFixture() : undefined;
if (result === undefined) throw new Error("usage: w-fixture.mts computer|catalog");
// Exit only once stdout has drained: it is a pipe under the Go oracle, and the connector registry's
// background warm-up would otherwise keep the process alive.
await new Promise<void>((resolve) => process.stdout.write(`${JSON.stringify(result, null, 1)}\n`, () => resolve()));
process.exit(0);
