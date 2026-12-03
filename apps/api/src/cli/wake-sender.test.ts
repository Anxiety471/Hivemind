import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { it } from "vitest";

// Run the actual CLI in a separate process against offline replacements for the database,
// secret store and key manager. The stub mirrors mintWakeSenderToken's rule: without rotate, a
// bot that already has a sender row keeps it (null); with rotate, it always mints. It also refuses
// a raw client: the CLI must hand it the withSecretPersistence wrapper, and the stub reports that.
function run(args: string[], scenario = "default") {
  const dir = mkdtempSync(path.join(tmpdir(), "wake-sender-test-"));
  try {
    const source = readFileSync(new URL("./wake-sender.ts", import.meta.url), "utf8")
      .replace('"@rakazo/adapters"', '"./stubs.mjs"')
      .replace('"@rakazo/db"', '"./stubs.mjs"')
      .replace('"../env.js"', '"./stubs.mjs"');
    writeFileSync(path.join(dir, "cli.mts"), source);
    writeFileSync(
      path.join(dir, "stubs.mjs"),
      `
const bots = [
  { id: "bot-a", name: "Alpha", spaceId: "space-1", userId: "user-1", archivedAt: null },
  { id: "bot-b", name: "Beta", spaceId: "space-1", userId: "user-2", archivedAt: null },
  { id: "bot-old", name: "Retired", spaceId: "space-1", userId: "user-3", archivedAt: new Date(0) },
];
const rowsFor = (scenario) =>
  scenario === "none" ? [] : [{ id: "sec-existing", kind: "sender:bot-b" }];
export const WAKE_SENDER_KIND_PREFIX = "sender:";
export const wakeSenderKind = (botId) => WAKE_SENDER_KIND_PREFIX + botId;
export const loadEnv = () => ({ databaseUrl: "offline", encryptionKey: "offline" });
export const unwrapEnvFromKeyManager = async () => {};
export const contentKeyProviderFromEnv = () => undefined;
export const createSecretStore = () => ({
  __stubStore: true,
  start: async () => {},
  close: async () => {},
  put: async () => ({ id: "unused", ciphertext: "unused" }),
});
export function withSecretPersistence(client, store) {
  if (store?.__stubStore !== true) throw new Error("withSecretPersistence needs the secret store");
  return { ...client, __secretPersistence: true };
}
export const runAsSystem = (_reason, fn) => fn();
export const createDb = () => {
  const scenario = process.env.SCENARIO;
  const rows = rowsFor(scenario);
  return {
    prisma: {
      bot: {
        findMany: async ({ where }) =>
          bots.filter(
            (bot) =>
              bot.archivedAt === where.archivedAt &&
              (!where.id ? true : where.id.in.includes(bot.id)),
          ),
      },
      secret: {
        findMany: async ({ where }) =>
          rows.filter((row) => row.kind.startsWith(where.kind.startsWith)),
      },
      $disconnect: async () => {},
    },
    pool: { end: async () => {} },
  };
};
export async function mintWakeSenderToken(deps, bot, _context, options) {
  if (deps.prisma.__secretPersistence !== true) throw new Error("raw client passed to mint");
  console.log("MINT " + bot.id + " rotate=" + options.rotate + " WRAPPED=true");
  if (process.env.SCENARIO === "throw-bot-a" && bot.id === "bot-a")
    throw new Error("store unavailable");
  const hasRow = bot.id === "bot-b" && process.env.SCENARIO !== "none";
  if (hasRow && !options.rotate) return null;
  return { token: "tok-" + bot.id, secretId: "sec-" + bot.id };
}
`,
    );
    return spawnSync(process.execPath, [path.join(dir, "cli.mts"), ...args], {
      encoding: "utf8",
      timeout: 10_000,
      env: { ...process.env, SCENARIO: scenario },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const sha8 = (token: string) => createHash("sha256").update(token).digest("hex").slice(0, 8);

it("prints usage and exits 2 without a mode", () => {
  const result = run([]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Usage: wake-sender\.js/);
});

it("prints usage and exits 2 for mint without bot ids", () => {
  const result = run(["mint"]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Usage: wake-sender\.js/);
});

it("prints usage and exits 2 for an unknown flag", () => {
  const result = run(["list", "--bogus"]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Usage: wake-sender\.js/);
});

it("lists active bots with their sender state and totals", () => {
  const result = run(["list"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^bot-a\|Alpha\|none$/m);
  assert.match(result.stdout, /^bot-b\|Beta\|sender$/m);
  assert.doesNotMatch(result.stdout, /bot-old/);
  assert.match(result.stdout, /bots=2 sender_rows=1/);
});

it("mints a missing token without rotate and prints only the sha prefix", () => {
  const result = run(["mint", "bot-a"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /MINT bot-a rotate=false/);
  assert.ok(
    result.stdout.includes(`bot-a|Alpha|minted sec-bot-a sha8 ${sha8("tok-bot-a")}`),
    result.stdout,
  );
  assert.doesNotMatch(result.stdout, /tok-bot-a/);
});

it("keeps an existing token when minting without rotate", () => {
  const result = run(["mint", "bot-b"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /MINT bot-b rotate=false/);
  assert.match(result.stdout, /^bot-b\|Beta\|kept$/m);
});

it("rotates every bot with rotate and reports which ones had a row", () => {
  const result = run(["mint-all", "--rotate"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /MINT bot-a rotate=true/);
  assert.match(result.stdout, /MINT bot-b rotate=true/);
  assert.match(result.stdout, /^bot-a\|Alpha\|minted sec-bot-a /m);
  assert.ok(
    result.stdout.includes(`bot-b|Beta|rotated sec-bot-b sha8 ${sha8("tok-bot-b")}`),
    result.stdout,
  );
  assert.doesNotMatch(result.stdout, /bot-old/);
});

it("mints every active bot on a fresh install", () => {
  const result = run(["mint-all"], "none");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^bot-a\|Alpha\|minted /m);
  assert.match(result.stdout, /^bot-b\|Beta\|minted /m);
});

it("reports an unknown bot id on stderr, exits 1, and mints nothing for it", () => {
  const result = run(["mint", "ghost", "bot-a", "bot-old"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /no active bot ghost/);
  assert.match(result.stderr, /no active bot bot-old/);
  assert.doesNotMatch(result.stdout, /MINT ghost/);
  assert.doesNotMatch(result.stdout, /MINT bot-old/);
  assert.match(result.stdout, /MINT bot-a rotate=false/);
  assert.match(result.stdout, /^bot-a\|Alpha\|minted /m);
});

it("mints a repeated bot id once", () => {
  const result = run(["mint", "bot-a", "bot-a"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.split("MINT bot-a").length - 1, 1, result.stdout);
});

it("hands the mint the withSecretPersistence wrapper, not the raw client", () => {
  const result = run(["mint", "bot-a"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /MINT bot-a rotate=false WRAPPED=true/);
  assert.doesNotMatch(result.stderr, /raw client/);
});

it("reports a failed mint on stderr, still mints the other bot, and exits 1 without the token", () => {
  const result = run(["mint-all", "--rotate"], "throw-bot-a");
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /^bot-a\|Alpha\|failed store unavailable$/m);
  assert.match(result.stdout, /^bot-b\|Beta\|rotated sec-bot-b sha8 /m);
  assert.doesNotMatch(result.stdout + result.stderr, /tok-/);
});
