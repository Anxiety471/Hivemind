/**
 * Lane W: `computer.preview`, `computer.homeVersions` and `connections.catalog`.
 *
 * Go answers each only while there is nothing to consult, and declines to TypeScript otherwise
 * (`declines: true`, which the harness proves by the upstream bridge seeing exactly one request):
 *
 *   computer.preview       the bot's computer is missing, has no machine reference, or is not running
 *                          (`{image:null}`); a running computer with a machine needs the sandbox
 *   computer.homeVersions  the deployment has no object storage (`[]`); with it, the home store lists
 *                          versions (CONTRACT_W_VARIANT=objectStorage)
 *   connections.catalog    no integration provider is configured: no integration_provider_configs
 *                          row and no Composio / Pipedream credentials in the environment (`[]`);
 *                          with a row, or with credentials (CONTRACT_W_VARIANT=composio|pipedream), the
 *                          provider answers
 *
 * The variants cannot vary per case: TypeScript and the Go child read one environment, so each
 * variant is a run of its own (`CONTRACT_W_VARIANT`), selecting the cases flagged `wVariant`; an
 * unflagged case runs only without a variant. In a variant TypeScript's providers are stand-ins
 * (a stub S3 endpoint that lists stored revisions; connector stubs that report an app): the
 * declined request must come back with TypeScript's own non-empty answer, including the connection
 * it reconciles, so a decline that dropped a side effect, or an answer Go gave first, shows.
 *
 * Every case starts from the roster below and changes what it is about. Ids in inputs are
 * `__s-w<key>__`: the case's user id and `w<key>` (the harness reads a key as [a-z0-9]+, so a key
 * has no hyphen: an id that did not resolve is a NOT_FOUND, so every case states the status it
 * expects, as an explicit argument, and the harness pins it).
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { Case, Seeded } from "./contract.mts";

type System = any;

/** Route entries for the lane; contract.mts spreads them into the route table. */
export const W_ROUTES: Record<string, { mode: "go"; readOnly?: true }> = {
  "computer.preview": { mode: "go", readOnly: true },
  "computer.homeVersions": { mode: "go", readOnly: true },
  "connections.catalog": { mode: "go", readOnly: true },
};
/** The procedures whose rows laneWState adds to the compared database state. */
export const W_PROCEDURES = new Set(Object.keys(W_ROUTES));

export type WVariant = "" | "objectStorage" | "composio" | "pipedream";
// biome-ignore lint/suspicious/noUndeclaredEnvVars: manual harness, not a turbo task
const variant = (process.env.CONTRACT_W_VARIANT ?? "") as WVariant;
if (!["", "objectStorage", "composio", "pipedream"].includes(variant))
  throw new Error(`CONTRACT_W_VARIANT must be objectStorage, composio or pipedream, got ${variant}`);
export const W_VARIANT: WVariant = variant;

/** What a deployment's connector stands in for TypeScript's side: the app it reports is connected. */
const connector = (id: string) => ({
  describe: () => ({
    id,
    contractVersion: "1",
    adapterVersion: "0.0.0",
    capabilities: { discover: true, oauth: true, secretsBrokered: true },
  }),
  catalog: async () => [
    { connectorId: id, slug: `${id}-mail`, name: `${id} mail`, logo: null, connected: true, noAuth: false },
    { connectorId: id, slug: `${id}-docs`, name: `${id} docs`, logo: null, connected: false, noAuth: true },
  ],
  listReconnectRefs: async () => [] as string[],
  listConnectedExternalIds: async () => [`${id}-mail`],
  connectionReady: async () => true,
  begin: async () => {
    throw new Error("not used");
  },
  complete: async () => {
    throw new Error("not used");
  },
  revoke: async () => {},
  discoverTools: async () => [],
  warmDirectory: async () => {},
});

/** createApp overrides for the run: the TypeScript side's connector for the variant's provider. */
export const W_APP_OVERRIDES: Record<string, unknown> =
  variant === "composio"
    ? { composio: connector("composio") }
    : variant === "pipedream"
      ? { pipedream: connector("pipedream") }
      : {};

// The stored home's revisions the stub object storage lists, besides the current one.
const STORED = ["rev-a", "rev-b", "rev-cur"];
if (variant === "objectStorage") {
  // A stub S3 endpoint: ListObjectsV2 for any prefix answers the three stored revisions under it.
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://stub");
    // XML-escaped like a real S3 endpoint does for the keys it lists; the stub never reflects raw input.
    const prefix = (url.searchParams.get("prefix") ?? "").replace(
      /[&<>"']/g,
      (char) => `&#${char.charCodeAt(0)};`,
    );
    const contents = STORED.map(
      (revision) =>
        `<Contents><Key>${prefix}${revision}</Key><LastModified>2020-01-01T00:00:00.000Z</LastModified><ETag>"x"</ETag><Size>1</Size><StorageClass>STANDARD</StorageClass></Contents>`,
    ).join("");
    response.writeHead(200, { "content-type": "application/xml" });
    response.end(
      `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>contract</Name><Prefix>${prefix}</Prefix><KeyCount>${STORED.length}</KeyCount><MaxKeys>1000</MaxKeys><IsTruncated>false</IsTruncated>${contents}</ListBucketResult>`,
    );
  });
  server.unref();
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: manual harness, not a turbo task
  const port = Number(process.env.W_S3_PORT ?? Number(process.env.GO_PORT ?? "3201") + 5);
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  process.env.OBJECT_STORAGE_BUCKET = "contract";
  process.env.OBJECT_STORAGE_ENDPOINT = `http://127.0.0.1:${port}`;
  process.env.OBJECT_STORAGE_PATH_STYLE = "true";
  process.env.OBJECT_STORAGE_ACCESS_KEY_ID = "contract-access";
  process.env.OBJECT_STORAGE_SECRET_ACCESS_KEY = "contract-secret";
}
if (variant === "composio") process.env.COMPOSIO_API_KEY = "contract-composio-key";
if (variant === "pipedream") {
  process.env.PIPEDREAM_CLIENT_ID = "contract-pipedream-client";
  process.env.PIPEDREAM_CLIENT_SECRET = "contract-pipedream-secret";
  process.env.PIPEDREAM_PROJECT_ID = "contract-pipedream-project";
}

/** The rows the lane's cases change or may not change, compared in addition to the common state. */
export async function laneWState(system: System, seeded: Seeded) {
  const computers = await system.computer.findMany({
    where: { spaceId: { in: seeded.spaces } },
    select: { id: true, state: true, providerRef: true, screenUrl: true, homeStorageRevision: true, restorePending: true },
    orderBy: { id: "asc" },
  });
  const versions = await system.computerHomeVersion.findMany({
    where: { computerId: { startsWith: seeded.userId } },
    select: { computerId: true, storageId: true, revision: true },
    orderBy: [{ computerId: "asc" }, { revision: "asc" }],
  });
  const providers = await system.integrationProviderConfig.findMany({
    select: { id: true, ciphertext: true },
    orderBy: { id: "asc" },
  });
  return { laneWComputers: computers, laneWHomeVersions: versions, laneWProviderConfigs: providers };
}

const OLD = new Date(Date.UTC(2020, 0, 1));
const bot = (key: string) => `__s-w${key}__`;

const OK = 200;
const INVALID_INPUT = 400;
const UNAUTHORIZED = 401;
const NOT_FOUND = 404;

export function laneWCases(system: System): Case[] {
  const cases: Case[] = [];
  // Every case states the status it expects (the constants above), and the pin is checked on both
  // sides before the case's own check: a bot id that never resolved is a NOT_FOUND on both sides, and
  // must not pass as the idle answer a case is about.
  const push = (status: number, testCase: Case) =>
    cases.push({
      ...testCase,
      check: async (context) => {
        assert.equal(context.result.status, status, `${testCase.name}: status`);
        await testCase.check?.(context);
      },
    });

  /** The roster: computers and the bots that hold them, in Space 0 unless the key says otherwise. */
  const roster =
    (options: { storage?: boolean } = {}) =>
    async (seeded: Seeded) => {
      const user = seeded.userId;
      // Provider rows belong to no user, so no per-case reset removes them.
      await system.integrationProviderConfig.deleteMany({});
      const computer = (key: string, extra: Record<string, unknown>) =>
        system.computer.create({
          data: {
            id: `${user}-wc${key}`,
            spaceId: seeded.spaces[0],
            userId: user,
            kind: "fake",
            scope: "team",
            scopeKey: `${user}-wc${key}-sk`,
            homeKey: `${user}-wc${key}-hk`,
            createdAt: OLD,
            updatedAt: OLD,
            ...extra,
          },
        });
      const holder = (key: string, computerId: string | null, extra: Record<string, unknown> = {}) =>
        system.bot.create({
          data: {
            id: `${user}-w${key}`,
            spaceId: seeded.spaces[0],
            userId: user,
            name: `w${key}`,
            color: "blue",
            computerId: computerId ? `${user}-wc${computerId}` : null,
            updatedAt: OLD,
            ...extra,
          },
        });
      const machine = { providerRef: "ref-1" };
      await computer("run", { state: "running", ...machine });
      await computer("runempty", { state: "running", providerRef: "" });
      await computer("runspace", { state: "running", providerRef: " " });
      await computer("runnull", { state: "running", providerRef: null });
      await computer("stopped", { state: "stopped", ...machine });
      await computer("stoppednull", { state: "stopped", providerRef: null });
      await computer("booting", { state: "booting", ...machine });
      await computer("error", { state: "error", ...machine });
      await computer("sleeping", { state: "sleeping", ...machine });
      await computer("docker", { kind: "docker", state: "stopped", ...machine });
      await computer("arch", { state: "stopped", ...machine });
      await holder("run", "run");
      await holder("runempty", "runempty");
      await holder("runspace", "runspace");
      await holder("runnull", "runnull");
      await holder("stopped", "stopped");
      await holder("stoppednull", "stoppednull");
      await holder("booting", "booting");
      await holder("error", "error");
      await holder("sleeping", "sleeping");
      await holder("docker", "docker");
      await holder("none", null);
      await holder("arch", "arch", { archivedAt: OLD });
      // A bot of Space 2, with a stopped computer of its own.
      await system.computer.create({
        data: {
          id: `${user}-wcx`,
          spaceId: seeded.spaces[1],
          userId: user,
          kind: "fake",
          scope: "team",
          scopeKey: `${user}-wcx-sk`,
          homeKey: `${user}-wcx-hk`,
          state: "stopped",
          providerRef: "ref-x",
          createdAt: OLD,
          updatedAt: OLD,
        },
      });
      await system.bot.create({
        data: {
          id: `${user}-wx`,
          spaceId: seeded.spaces[1],
          userId: user,
          name: "wx",
          color: "blue",
          computerId: `${user}-wcx`,
          updatedAt: OLD,
        },
      });
      if (options.storage) {
        // A stopped computer whose home is stored: its current revision and the versions kept.
        const storageId = `${user}-sid`;
        await computer("store", {
          state: "stopped",
          ...machine,
          homeStorageId: storageId,
          homeStorageKey: "wrapped",
          homeStorageRevision: "rev-cur",
        });
        await holder("store", "store");
        for (const [revision, savedAt] of [
          ["rev-a", new Date(Date.UTC(2021, 0, 1))],
          ["rev-b", new Date(Date.UTC(2022, 0, 1))],
          ["rev-cur", new Date(Date.UTC(2023, 0, 1))],
          ["rev-gone", new Date(Date.UTC(2024, 0, 1))],
        ] as const)
          await system.computerHomeVersion.create({
            data: { computerId: `${user}-wcstore`, storageId, revision, savedAt },
          });
        // The same, on a computer kind whose home is a backup: no version is kept.
        await computer("storedocker", {
          kind: "docker",
          state: "stopped",
          ...machine,
          homeStorageId: `${user}-sid-docker`,
          homeStorageKey: "wrapped",
          homeStorageRevision: "rev-cur",
        });
        await holder("storedocker", "storedocker");
        await system.computerHomeVersion.create({
          data: { computerId: `${user}-wcstoredocker`, storageId: `${user}-sid-docker`, revision: "rev-a", savedAt: new Date(Date.UTC(2021, 0, 1)) },
        });
        // A computer with no stored home yet (nothing saved): no storage id.
        await computer("storenone", { state: "stopped", ...machine });
        await holder("storenone", "storenone");
      }
    };

  // ======================================== computer.preview ========================================
  const preview = (name: string, status: number, input: unknown, extra: Partial<Case> = {}) =>
    push(status, {
      name: `w-preview-${name}`,
      procedure: "computer.preview",
      input,
      seed: roster(),
      declines: false,
      ...extra,
    });
  const idle = { declines: false } as const;
  const live = { declines: true } as const;

  // The answer needs no sandbox: no computer, no machine, or a computer that is not running.
  preview("idle-no-computer", OK, { botId: bot("none") }, idle);
  preview("idle-stopped", OK, { botId: bot("stopped") }, idle);
  preview("idle-stopped-null-ref", OK, { botId: bot("stoppednull") }, idle);
  preview("idle-booting", OK, { botId: bot("booting") }, idle);
  preview("idle-error", OK, { botId: bot("error") }, idle);
  preview("idle-sleeping", OK, { botId: bot("sleeping") }, idle);
  preview("idle-running-null-ref", OK, { botId: bot("runnull") }, idle);
  preview("idle-running-empty-ref", OK, { botId: bot("runempty") }, idle);
  preview("idle-docker-stopped", OK, { botId: bot("docker") }, idle);
  // A needs-you card's run changes nothing about the idle answer.
  preview("idle-with-run-id", OK, { botId: bot("stopped"), runId: "run-1" }, idle);
  preview("idle-no-computer-with-run-id", OK, { botId: bot("none"), runId: "run-1" }, idle);
  preview("idle-running-empty-ref-with-run-id", OK, { botId: bot("runempty"), runId: "run-1" }, idle);
  preview("idle-extra-key", OK, { botId: bot("stopped"), extra: true }, idle);
  preview("idle-other-space", OK, { botId: bot("x") }, { ...idle, space: 1 });
  preview("idle-other-space-with-run-id", OK, { botId: bot("x"), runId: "r" }, { ...idle, space: 1 });

  // A running computer with a machine reference is captured through the sandbox: TypeScript's.
  preview("live-running", OK, { botId: bot("run") }, live);
  preview("live-running-with-run-id", OK, { botId: bot("run"), runId: "run-1" }, live);
  preview("live-running-space-ref", OK, { botId: bot("runspace") }, live);
  preview("live-running-space-ref-with-run-id", OK, { botId: bot("runspace"), runId: "run-1" }, live);

  // A bot outside the Space or archived is NOT_FOUND on both sides (IsolationError).
  preview("not-found-unknown", NOT_FOUND, { botId: "nope" }, idle);
  preview("not-found-archived", NOT_FOUND, { botId: bot("arch") }, idle);
  preview("not-found-other-space-bot", NOT_FOUND, { botId: bot("x") }, idle);
  preview("not-found-other-space-bot-with-run-id", NOT_FOUND, { botId: bot("x"), runId: "r" }, idle);
  preview("not-found-space-one-bot-from-space-two", NOT_FOUND, { botId: bot("stopped") }, { ...idle, space: 1 });
  preview("anonymous", UNAUTHORIZED, { botId: bot("stopped") }, { anonymous: true, declines: false });
  preview("anonymous-invalid", UNAUTHORIZED, {}, { anonymous: true, declines: false });

  // Input refusals are the contract's zod issues, answered by Go itself.
  preview("input-no-body", INVALID_INPUT, undefined, idle);
  preview("input-empty-object", INVALID_INPUT, {}, idle);
  preview("input-null", INVALID_INPUT, null, idle);
  preview("input-string", INVALID_INPUT, "x", idle);
  preview("input-array", INVALID_INPUT, [bot("stopped")], idle);
  preview("input-bot-id-empty", INVALID_INPUT, { botId: "" }, idle);
  preview("input-bot-id-null", INVALID_INPUT, { botId: null }, idle);
  preview("input-bot-id-number", INVALID_INPUT, { botId: 5 }, idle);
  preview("input-bot-id-array", INVALID_INPUT, { botId: [bot("stopped")] }, idle);
  preview("input-bot-id-object", INVALID_INPUT, { botId: { length: 1 } }, idle);
  preview("input-bot-id-boolean", INVALID_INPUT, { botId: true }, idle);
  preview("input-run-id-empty", INVALID_INPUT, { botId: bot("stopped"), runId: "" }, idle);
  preview("input-run-id-null", INVALID_INPUT, { botId: bot("stopped"), runId: null }, idle);
  preview("input-run-id-number", INVALID_INPUT, { botId: bot("stopped"), runId: 7 }, idle);
  preview("input-run-id-array", INVALID_INPUT, { botId: bot("stopped"), runId: ["r"] }, idle);
  preview("input-both-wrong", INVALID_INPUT, { botId: "", runId: "" }, idle);
  preview("input-both-wrong-types", INVALID_INPUT, { botId: 1, runId: 2 }, idle);
  preview("input-run-id-only", INVALID_INPUT, { runId: "r" }, idle);
  preview("idle-run-id-long", OK, { botId: bot("stopped"), runId: "r".repeat(5000) }, idle);
  preview("not-found-bot-id-long", NOT_FOUND, { botId: "b".repeat(5000) }, idle);
  preview("not-found-bot-id-astral", NOT_FOUND, { botId: "\u{1f600}" }, idle);
  preview("not-found-bot-id-whitespace", NOT_FOUND, { botId: " " }, idle);

  // ===================================== computer.homeVersions ======================================
  const versions = (name: string, status: number, input: unknown, extra: Partial<Case> = {}) =>
    push(status, {
      name: `w-homeversions-${name}`,
      procedure: "computer.homeVersions",
      input,
      seed: roster(),
      declines: false,
      ...extra,
    });
  // No object storage: every home store is the plain local one and the answer is `[]`.
  for (const key of ["none", "stopped", "stoppednull", "run", "runempty", "booting", "error", "docker", "sleeping"])
    versions(`empty-${key}`, OK, { botId: bot(key) });
  versions("empty-other-space", OK, { botId: bot("x") }, { space: 1 });
  versions("empty-extra-key", OK, { botId: bot("stopped"), extra: [1] });
  versions("not-found-unknown", NOT_FOUND, { botId: "nope" });
  versions("not-found-archived", NOT_FOUND, { botId: bot("arch") });
  versions("not-found-other-space-bot", NOT_FOUND, { botId: bot("x") });
  versions("not-found-space-one-bot-from-space-two", NOT_FOUND, { botId: bot("stopped") }, { space: 1 });
  versions("anonymous", UNAUTHORIZED, { botId: bot("stopped") }, { anonymous: true, declines: false });
  versions("input-no-body", INVALID_INPUT, undefined);
  versions("input-empty-object", INVALID_INPUT, {});
  versions("input-null", INVALID_INPUT, null);
  versions("input-string", INVALID_INPUT, "x");
  versions("input-array", INVALID_INPUT, []);
  versions("input-bot-id-empty", INVALID_INPUT, { botId: "" });
  versions("input-bot-id-null", INVALID_INPUT, { botId: null });
  versions("input-bot-id-number", INVALID_INPUT, { botId: 5 });
  versions("input-bot-id-array", INVALID_INPUT, { botId: [] });
  versions("input-bot-id-object", INVALID_INPUT, { botId: { length: 3 } });
  versions("not-found-bot-id-long", NOT_FOUND, { botId: "b".repeat(5000) });

  // CONTRACT_W_VARIANT=objectStorage: the same requests, handed to TypeScript, which lists stored versions.
  const stored = (name: string, status: number, input: unknown, extra: Partial<Case> = {}) =>
    push(status, {
      name: `w-homeversions-os-${name}`,
      procedure: "computer.homeVersions",
      input,
      seed: roster({ storage: true }),
      declines: true,
      wVariant: "objectStorage",
      ...extra,
    });
  const listed = (expected: string[]): Case["check"] => ({ result }) => {
    assert.equal(result.status, 200);
    assert.deepEqual(
      result.body.json.map((version: { id: string }) => version.id),
      expected,
    );
  };
  // rev-b and rev-a are stored and kept; rev-cur is current; rev-gone is no longer stored.
  stored("versions-listed", OK, { botId: bot("store") }, { check: listed(["rev-b", "rev-a"]) });
  stored("versions-listed-extra-key", OK, { botId: bot("store"), extra: 1 }, { check: listed(["rev-b", "rev-a"]) });
  stored("backup-kind-keeps-none", OK, { botId: bot("storedocker") }, { check: listed([]) });
  stored("no-stored-home", OK, { botId: bot("storenone") }, { check: listed([]) });
  stored("no-computer", OK, { botId: bot("none") }, { check: listed([]) });
  stored("plain-computer", OK, { botId: bot("stopped") }, { check: listed([]) });
  stored("not-found-unknown", NOT_FOUND, { botId: "nope" });
  stored("not-found-archived", NOT_FOUND, { botId: bot("arch") });
  stored("not-found-other-space-bot", NOT_FOUND, { botId: bot("x") });
  stored("input-no-body", INVALID_INPUT, undefined);
  stored("input-empty-object", INVALID_INPUT, {});
  stored("input-null", INVALID_INPUT, null);
  stored("input-bot-id-empty", INVALID_INPUT, { botId: "" });
  stored("input-bot-id-number", INVALID_INPUT, { botId: 5 });
  stored("anonymous", UNAUTHORIZED, { botId: bot("store") }, { anonymous: true, declines: false });

  // ===================================== connections.catalog ========================================
  /** A connection of the member's: the connected apps TypeScript's reconciliation reads. */
  const connection = (seeded: Seeded, key: string, connectorId: string, provider: string, status: string, extra: Record<string, unknown> = {}) =>
    system.connection.create({
      data: {
        id: `${seeded.userId}-wn${key}`,
        spaceId: seeded.spaces[0],
        userId: seeded.userId,
        connectorId,
        provider,
        displayName: provider,
        status,
        createdAt: OLD,
        updatedAt: OLD,
        ...extra,
      },
    });
  const connections =
    (...rows: Array<[string, string, string, string]>): Case["seed"] =>
    async (seeded) => {
      await roster()(seeded);
      for (const [key, connectorId, provider, status] of rows)
        await connection(seeded, key, connectorId, provider, status);
    };
  const providerRows =
    (...ids: string[]): Case["seed"] =>
    async (seeded) => {
      await roster()(seeded);
      // The sealed text is not a stored secret: TypeScript's secret store refuses it and the handler
      // swallows the failure, so the answer is `[]` either way; only Go's decline is under test.
      for (const id of ids) await system.integrationProviderConfig.create({ data: { id, ciphertext: `sealed-${id}` } });
    };
  const catalog = (name: string, status: number, input: unknown, extra: Partial<Case> = {}) =>
    push(status, {
      name: `w-catalog-${name}`,
      procedure: "connections.catalog",
      input,
      seed: roster(),
      declines: false,
      ...extra,
    });

  // No provider configured: the empty list, whatever the query, whatever the connector asked for.
  catalog("empty-object", OK, {});
  catalog("empty-query", OK, { query: "" });
  catalog("query", OK, { query: "mail" });
  catalog("query-long", OK, { query: "q".repeat(5000) });
  catalog("connector-composio", OK, { connectorId: "composio" });
  catalog("connector-pipedream", OK, { connectorId: "pipedream", query: "docs" });
  catalog("connector-installed", OK, { connectorId: "installed" });
  catalog("connector-mcp", OK, { connectorId: "mcp" });
  catalog("connector-unknown", OK, { connectorId: "no-such-connector", query: "x" });
  catalog("connector-empty", OK, { connectorId: "" });
  catalog("extra-key", OK, { query: "a", extra: true });
  // Connections the member already has are untouched: nothing is reconciled against an empty catalog.
  catalog("existing-connections", OK, {}, {
    seed: connections(["1", "composio", "composio-mail", "pending"], ["2", "pipedream", "pipedream-docs", "connected"], ["3", "composio", "composio-old", "error"]),
  });
  catalog("existing-connections-for-connector", OK, { connectorId: "composio" }, {
    seed: connections(["1", "composio", "composio-mail", "pending"], ["2", "composio", "composio-docs", "connected"]),
  });
  catalog("other-space", OK, {}, { space: 1 });
  catalog("anonymous", UNAUTHORIZED, {}, { anonymous: true, declines: false });

  // A stored provider row (any provider) hands the call to TypeScript, after Go has read the input.
  catalog("row-composio", OK, {}, { seed: providerRows("composio"), declines: true });
  catalog("row-pipedream", OK, {}, { seed: providerRows("pipedream"), declines: true });
  catalog("row-both", OK, { query: "x" }, { seed: providerRows("composio", "pipedream"), declines: true });
  catalog("row-composio-connector-pipedream", OK, { connectorId: "pipedream" }, { seed: providerRows("composio"), declines: true });
  catalog("row-existing-connections", OK, {}, {
    seed: async (seeded) => {
      await providerRows("composio")(seeded);
      await connection(seeded, "1", "composio", "composio-mail", "pending");
    },
    declines: true,
  });
  // Rows of an id that is not a provider are no configuration.
  catalog("row-unknown-id", OK, {}, { seed: providerRows("no-such-provider") });
  // Declined or not, an invalid request is TypeScript's zod refusal: Go reads the input first.
  catalog("row-invalid-input", INVALID_INPUT, { query: 1 }, { seed: providerRows("composio"), declines: false });

  // Input refusals are the contract's zod issues, answered by Go itself.
  catalog("input-no-body", INVALID_INPUT, undefined);
  catalog("input-null", INVALID_INPUT, null);
  catalog("input-string", INVALID_INPUT, "q");
  catalog("input-array", INVALID_INPUT, [{}]);
  catalog("input-query-null", INVALID_INPUT, { query: null });
  catalog("input-query-number", INVALID_INPUT, { query: 1 });
  catalog("input-query-array", INVALID_INPUT, { query: ["a"] });
  catalog("input-query-object", INVALID_INPUT, { query: { length: 1 } });
  catalog("input-connector-null", INVALID_INPUT, { connectorId: null });
  catalog("input-connector-number", INVALID_INPUT, { connectorId: 2 });
  catalog("input-connector-boolean", INVALID_INPUT, { connectorId: false });
  catalog("input-both-wrong", INVALID_INPUT, { query: 1, connectorId: 2 });
  catalog("input-both-null", INVALID_INPUT, { query: null, connectorId: null });
  catalog("input-valid-and-wrong", INVALID_INPUT, { query: "a", connectorId: 3 });

  // CONTRACT_W_VARIANT=composio|pipedream: the credentials are in the environment, TypeScript's
  // provider reports one connected app, and the call is handed over whole.
  for (const which of ["composio", "pipedream"] as const) {
    const other = which === "composio" ? "pipedream" : "composio";
    const variantCase = (name: string, status: number, input: unknown, extra: Partial<Case> = {}) =>
      push(status, {
        name: `w-catalog-${which}-${name}`,
        procedure: "connections.catalog",
        input,
        seed: connections([`${which}1`, which, `${which}-mail`, "pending"]),
        declines: true,
        wVariant: which,
        ...extra,
      });
    // The pending connection of the connected app becomes connected: TypeScript's write, once.
    const reconciled = (items: number): Case["check"] => async ({ seeded, result }) => {
      assert.equal(result.status, 200);
      assert.equal(result.body.json.length, items);
      const row = await system.connection.findUnique({ where: { id: `${seeded.userId}-wn${which}1` } });
      assert.equal(row.status, "connected");
    };
    variantCase("all", OK, {}, { check: reconciled(2) });
    variantCase("query", OK, { query: "mail" }, { check: reconciled(2) });
    variantCase("connector", OK, { connectorId: which }, { check: reconciled(2) });
    variantCase("connector-other", OK, { connectorId: other }, {
      check: async ({ seeded, result }) => {
        assert.equal(result.status, 200);
        assert.deepEqual(result.body.json, []);
        const row = await system.connection.findUnique({ where: { id: `${seeded.userId}-wn${which}1` } });
        assert.equal(row.status, "pending");
      },
    });
    variantCase("connector-unknown", OK, { connectorId: "no-such-connector" }, { check: async ({ result }) => assert.deepEqual(result.body.json, []) });
    variantCase("with-row", OK, {}, {
      seed: async (seeded) => {
        await connections([`${which}1`, which, `${which}-mail`, "pending"])(seeded);
        await system.integrationProviderConfig.create({ data: { id: which, ciphertext: "sealed" } });
      },
    });
    variantCase("other-space", OK, {}, { space: 1 });
    // The input is declined unread, so TypeScript's refusal is what comes back.
    variantCase("input-invalid", INVALID_INPUT, { query: 1 }, { check: async ({ result }) => assert.equal(result.status, 400) });
    variantCase("input-no-body", INVALID_INPUT, undefined, { check: async ({ result }) => assert.equal(result.status, 400) });
    variantCase("anonymous", UNAUTHORIZED, {}, { anonymous: true, declines: false });
  }
  return cases;
}
