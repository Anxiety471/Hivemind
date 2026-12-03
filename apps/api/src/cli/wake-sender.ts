// Operator wake sender token helper. `pnpm --filter @rakazo/api wake:sender <mode>` (or the built
// dist/cli/wake-sender.js in the container):
//   list                        each active bot and whether it has a sender token
//   mint <botId>... [--rotate]  mint those bots' sender tokens (--rotate replaces existing ones)
//   mint-all [--rotate]         the same for every active bot
// This script never prints the token: only the secret id and a sha256 prefix. A bot's runs receive
// the token as WAKE_SENDER_TOKEN. The database row holds only the ciphertext, or with a remote
// secret store a reference to its entry.
import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import {
  contentKeyProviderFromEnv,
  createSecretStore,
  mintWakeSenderToken,
  unwrapEnvFromKeyManager,
  WAKE_SENDER_KIND_PREFIX,
  wakeSenderKind,
  withSecretPersistence,
} from "@rakazo/adapters";
import { createDb, runAsSystem } from "@rakazo/db";
import { loadEnv } from "../env.js";

const USAGE = "Usage: wake-sender.js list | mint <botId>... [--rotate] | mint-all [--rotate]";

function fail(): never {
  process.stderr.write(`${USAGE}\n`);
  process.exit(2);
}

let parsed: { mode: string; ids: string[]; rotate: boolean };
try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { rotate: { type: "boolean" } },
  });
  const [mode, ...ids] = positionals;
  const rotate = values.rotate === true;
  if (mode === "list" && ids.length === 0 && !rotate) parsed = { mode, ids, rotate };
  else if (mode === "mint-all" && ids.length === 0) parsed = { mode, ids, rotate };
  else if (mode === "mint" && ids.length > 0) parsed = { mode, ids: [...new Set(ids)], rotate };
  else fail();
} catch {
  fail();
}

const sha8 = (token: string) => createHash("sha256").update(token).digest("hex").slice(0, 8);

await unwrapEnvFromKeyManager();
const env = loadEnv();
const { prisma, pool } = createDb(env.databaseUrl, { keyProvider: contentKeyProviderFromEnv() });
const secrets = createSecretStore(env.encryptionKey, process.env);
// Minting through the wrapper deletes the remote store entry of a replaced or failed row
// best-effort: a failure is logged, not retried, as in content-encryption. The raw client stays
// for the read-only queries.
const secretPrisma = withSecretPersistence(prisma, secrets);

const write = (line: string) => process.stdout.write(`${line}\n`);

try {
  const requested = parsed.mode === "mint" ? parsed.ids : undefined;
  const bots = await runAsSystem("load active bots for wake sender", () =>
    prisma.bot.findMany({
      where: { archivedAt: null, ...(requested ? { id: { in: requested } } : {}) },
      select: { id: true, name: true, spaceId: true, userId: true },
      orderBy: { createdAt: "asc" },
    }),
  );
  const rows = await runAsSystem("read wake sender rows", () =>
    prisma.secret.findMany({
      where: { kind: { startsWith: WAKE_SENDER_KIND_PREFIX } },
      select: { id: true, kind: true },
      orderBy: { createdAt: "asc" },
    }),
  );
  const hasRow = new Set(rows.map((row) => row.kind));

  if (parsed.mode === "list") {
    for (const bot of bots)
      write(`${bot.id}|${bot.name}|${hasRow.has(wakeSenderKind(bot.id)) ? "sender" : "none"}`);
    write(`bots=${bots.length} sender_rows=${rows.length}`);
  } else {
    const unknown = requested?.filter((id) => !bots.some((bot) => bot.id === id)) ?? [];
    for (const id of unknown) process.stderr.write(`no active bot ${id}\n`);
    if (unknown.length > 0) process.exitCode = 1;

    await secrets.start();
    for (const bot of bots) {
      const existed = hasRow.has(wakeSenderKind(bot.id));
      try {
        const minted = await runAsSystem(`mint wake sender token for ${bot.id}`, () =>
          mintWakeSenderToken(
            { prisma: secretPrisma, secretStore: secrets },
            bot,
            {
              operationId: "wake.sender.mint",
              traceId: `wake.sender.mint:${bot.id}`,
              spaceId: bot.spaceId,
              userId: bot.userId,
              signal: new AbortController().signal,
            },
            { rotate: parsed.rotate },
          ),
        );
        if (!minted) write(`${bot.id}|${bot.name}|kept`);
        else
          write(
            `${bot.id}|${bot.name}|${existed ? "rotated" : "minted"} ${minted.secretId} sha8 ${sha8(minted.token)}`,
          );
      } catch (error) {
        // Only the error message is printed; the token never reaches this path.
        process.stderr.write(
          `${bot.id}|${bot.name}|failed ${error instanceof Error ? error.message : String(error)}\n`,
        );
        process.exitCode = 1;
      }
    }
  }
} finally {
  await secrets.close();
  await prisma.$disconnect();
  await pool.end();
}
