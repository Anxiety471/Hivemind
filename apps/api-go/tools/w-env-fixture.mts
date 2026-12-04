/**
 * Emits the environment fixture behind Lane W (`internal/config/testdata/w-env.json`): which
 * optional outside services the TypeScript API sees for each environment, by the shipped code that
 * decides it.
 *
 *   objectStorage  createObjectStorage(env) !== undefined: the switch createAgentHomeStore reads to
 *                  keep homes in object storage, which is what computer.homeVersions needs.
 *   composio       isComposioEnabled(app.composioApiKey), the fallback IntegrationProviderSettings
 *                  serves when no integration_provider_configs row exists (run-runtime.ts:175-195).
 *   pipedream      isPipedreamEnabled(pipedreamConfigFromEnv(app)), likewise.
 *
 * `app` is loadEnv's answer, the object the API builds its connectors from, so the trimming
 * apps/api/src/env.ts does is TypeScript's own. A case TypeScript refuses to boot on, or whose
 * object storage settings throw, carries the error text: the Go side may answer anything there (the
 * API is not running with it).
 *
 * Usage, from the repository root:
 *   node_modules/.bin/tsx apps/api-go/tools/w-env-fixture.mts \
 *     > apps/api-go/internal/config/testdata/w-env.json
 */
import { isComposioEnabled } from "../../../packages/adapters/src/providers/integration/composio/composio-connector.ts";
import {
  isPipedreamEnabled,
  pipedreamConfigFromEnv,
} from "../../../packages/adapters/src/providers/integration/pipedream/pipedream-connector.ts";
import { createObjectStorage } from "../../../packages/adapters/src/storage/create-object-storage.ts";
import { loadEnv } from "../../api/src/env.ts";

type Env = Record<string, string | undefined>;

const BASE: Env = {
  DATABASE_URL: "postgres://rakazo:rakazo@127.0.0.1:5/rakazo",
  BETTER_AUTH_SECRET: "a".repeat(40),
  ENCRYPTION_KEY: "contract-test-encryption-key-0123456789abcdef",
  WEB_ORIGIN: "http://127.0.0.1:5173",
  SANDBOX_SUPERVISOR_TOKEN: "s".repeat(40),
  SCREEN_PROXY_SECRET: "p".repeat(40),
  NODE_ENV: "test",
};

const cases: Array<{ name: string; env: Env }> = [];
const add = (name: string, env: Env) => cases.push({ name, env });

// Blank-looking values: every whitespace and line terminator String.prototype.trim removes, and
// near misses (a zero-width space is not whitespace to trim).
const blanks = ["", " ", "\t", "\n", "\r\n", "\u00a0", "\u2028", "\u2029", "\ufeff", "\u3000", "\u200b", "\u0085", "\u180e"];
const SIDE = "AKIA-contract-access";
const SECRET = "contract-secret-access-key";
const keys: Env = { OBJECT_STORAGE_ACCESS_KEY_ID: SIDE, OBJECT_STORAGE_SECRET_ACCESS_KEY: SECRET };

add("base", {});
for (const value of [...blanks, "b", " b ", "\tb\n", "\u200bb", "\u00a0b", "my-bucket", "0", "false", "a b", "\u0000"]) {
  add(`bucket#${JSON.stringify(value)}`, { ...keys, OBJECT_STORAGE_BUCKET: value });
  add(`bucket-nokeys#${JSON.stringify(value)}`, { OBJECT_STORAGE_BUCKET: value });
}
for (const protocol of [undefined, "", " ", "s3", "S3", " s3 ", "azure-blob", "AZURE-BLOB", " Azure-Blob ", "gcs", "s3x", "\u00a0s3"]) {
  add(`protocol#${JSON.stringify(protocol)}-bucket`, { ...keys, OBJECT_STORAGE_BUCKET: "b", OBJECT_STORAGE_PROTOCOL: protocol });
  add(`protocol#${JSON.stringify(protocol)}-nobucket`, { ...keys, OBJECT_STORAGE_PROTOCOL: protocol });
}
for (const [id, secret] of [["", SECRET], [SIDE, ""], [" ", " "], [SIDE, "\u00a0"]] as const)
  add(`creds#${JSON.stringify([id, secret])}`, {
    OBJECT_STORAGE_BUCKET: "b",
    OBJECT_STORAGE_ACCESS_KEY_ID: id,
    OBJECT_STORAGE_SECRET_ACCESS_KEY: secret,
  });
for (const endpoint of ["", " ", "http://127.0.0.1:9000", "https://s3.example.test", "ftp://x.test", "minio:9000", "HTTP://x"])
  add(`endpoint#${JSON.stringify(endpoint)}`, { ...keys, OBJECT_STORAGE_BUCKET: "b", OBJECT_STORAGE_ENDPOINT: endpoint });
for (const style of ["", "true", "TRUE", " false ", "yes"])
  add(`pathstyle#${JSON.stringify(style)}`, { ...keys, OBJECT_STORAGE_BUCKET: "b", OBJECT_STORAGE_PATH_STYLE: style });

// Composio: the raw value counts, so whitespace alone is a key. (isVitestRuntime reads the process's
// own VITEST, not the environment it is handed, so no case can vary it here; Go ignores it and
// declines, the safe side.)
for (const value of [undefined, ...blanks, "k", " k ", "0", "false", "ak_live", "\u200b"])
  add(`composio#${JSON.stringify(value)}`, { COMPOSIO_API_KEY: value });

// Pipedream: the three variables, each blank or set; the environment name never matters.
const states: Array<[string, string | undefined]> = [
  ["unset", undefined],
  ["empty", ""],
  ["space", " "],
  ["tab", "\t"],
  ["nbsp", "\u00a0"],
  ["zwsp", "\u200b"],
  ["set", "v"],
  ["padded", " v "],
];
for (const [idName, id] of states)
  for (const [secretName, secret] of states)
    for (const [projectName, project] of states.filter(([name]) => ["unset", "space", "set", "padded"].includes(name)))
      add(`pipedream#${idName}-${secretName}-${projectName}`, {
        PIPEDREAM_CLIENT_ID: id,
        PIPEDREAM_CLIENT_SECRET: secret,
        PIPEDREAM_PROJECT_ID: project,
      });
for (const environment of [undefined, "", "production", "development", " production ", "staging"])
  add(`pipedream-environment#${JSON.stringify(environment)}`, {
    PIPEDREAM_CLIENT_ID: "i",
    PIPEDREAM_CLIENT_SECRET: "s",
    PIPEDREAM_PROJECT_ID: "p",
    PIPEDREAM_ENVIRONMENT: environment,
  });
add("all-services", {
  ...keys,
  OBJECT_STORAGE_BUCKET: "b",
  COMPOSIO_API_KEY: "k",
  PIPEDREAM_CLIENT_ID: "i",
  PIPEDREAM_CLIENT_SECRET: "s",
  PIPEDREAM_PROJECT_ID: "p",
});

function jsonSafe<T>(value: T): T {
  return JSON.parse(JSON.stringify(value === undefined ? null : value));
}

function derive(env: Env) {
  const source: Env = { ...BASE, ...env };
  for (const key of Object.keys(source)) if (source[key] === undefined) delete source[key];
  let app: any;
  try {
    app = loadEnv(source as NodeJS.ProcessEnv);
  } catch (error) {
    return { boots: false, error: (error as Error).message };
  }
  let objectStorage: boolean | null = null;
  let objectStorageError: string | undefined;
  try {
    objectStorage = createObjectStorage(source as NodeJS.ProcessEnv) !== undefined;
  } catch (error) {
    objectStorageError = (error as Error).message;
  }
  return {
    boots: true,
    objectStorage,
    objectStorageError,
    composio: isComposioEnabled(app.composioApiKey),
    pipedream: isPipedreamEnabled(pipedreamConfigFromEnv(app)),
  };
}

const results = cases.map((entry) => ({ name: entry.name, env: jsonSafe(entry.env), ...derive(entry.env) }));
process.stdout.write(`${JSON.stringify({ base: BASE, cases: results }, null, 1)}\n`);
