import type { AdapterContext } from "@rakazo/adapter-kit";
import { asSystem, createDb, runAsSystem } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSecretStore } from "./secret-store-factory.js";
import { mintWakeSenderToken, wakeSenderKind } from "./wake-sender-mint.js";

// Needs DATABASE_URL as the runtime login and DATABASE_MIGRATION_URL as the owner,
// as `pnpm test:integration` provides.
const runtimeUrl = process.env.DATABASE_URL;
const migrationUrl = process.env.DATABASE_MIGRATION_URL;
const describePostgres =
  process.env.VERIFY_DATABASE && runtimeUrl && migrationUrl && runtimeUrl !== migrationUrl
    ? describe
    : describe.skip;

/**
 * Runs the mint against a real `secrets` table. Its fake-Prisma unit test cannot catch a raw
 * query the driver adapter refuses to deserialise, which is how the advisory lock shipped
 * unproven (TASK-488): the lock returns Postgres `void` and adapter-pg answers P2010.
 */
describePostgres("wake sender mint (PostgreSQL)", () => {
  const suffix = `${process.pid}-${Date.now()}`;
  const holder = `wake-sender-mint-${suffix}`;
  const bot = { id: `bot-${suffix}`, spaceId: holder, userId: holder };
  const kind = wakeSenderKind(bot.id);
  const context: AdapterContext = {
    operationId: `wake-sender-mint-${suffix}`,
    traceId: `wake-sender-mint-${suffix}`,
    spaceId: bot.spaceId,
    userId: bot.userId,
    signal: new AbortController().signal,
  };
  const store = createSecretStore(`wake-sender-mint-${suffix}`, {});
  let owner: ReturnType<typeof createDb>;
  let db: ReturnType<typeof createDb>;

  const mint = (rotate: boolean) =>
    runAsSystem("wake sender mint test", () =>
      mintWakeSenderToken({ prisma: db.prisma, secretStore: store }, bot, context, { rotate }),
    );
  const rows = () =>
    asSystem(owner.prisma).secret.findMany({
      where: { userId: bot.userId, kind },
      select: { id: true },
    });

  beforeAll(async () => {
    owner = createDb(migrationUrl!);
    db = createDb(runtimeUrl!);
    const fixture = asSystem(owner.prisma);
    await fixture.user.create({
      data: {
        id: holder,
        name: "Wake sender",
        email: `${holder}@rakazo.test`,
        emailVerified: true,
      },
    });
    await fixture.organization.create({
      data: { id: holder, name: "Wake sender", slug: holder, createdAt: new Date() },
    });
    await fixture.space.create({
      data: { id: holder, organizationId: holder, name: "Wake sender" },
    });
  });

  afterAll(async () => {
    if (!owner) return;
    const fixture = asSystem(owner.prisma);
    await fixture.secret.deleteMany({ where: { userId: bot.userId } });
    await fixture.space.deleteMany({ where: { id: holder } });
    await fixture.organization.deleteMany({ where: { id: holder } });
    await fixture.user.deleteMany({ where: { id: holder } });
    for (const handle of [owner, db]) {
      await handle.prisma.$disconnect();
      await handle.pool.end();
    }
  });

  it("commits the row through the live table, so the advisory lock deserialises", async () => {
    const minted = await mint(false);
    expect(minted).not.toBeNull();
    expect(await rows()).toEqual([{ id: minted!.secretId }]);
  });

  it("refuses to replace a token the bot is already using", async () => {
    expect(await mint(false)).toBeNull();
    expect(await rows()).toHaveLength(1);
  });

  it("rotates in place, leaving exactly one row", async () => {
    const minted = await mint(true);
    expect(minted).not.toBeNull();
    expect((await rows()).map((row) => row.id)).toEqual([minted!.secretId]);
  });
});
