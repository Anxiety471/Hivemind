import type { AdapterContext, SecretRecord, SecretStore } from "@rakazo/adapter-kit";
import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import { mintWakeSenderToken, wakeSenderKind } from "./wake-sender-mint.js";

type Row = { id: string; userId: string; spaceId: string | null; kind: string; ciphertext: string };

const BOT = { id: "bot-1", spaceId: "ws-1", userId: "user-1" };
const CONTEXT: AdapterContext = {
  operationId: "wake-sender-mint-test",
  traceId: "wake-sender-mint-test",
  spaceId: BOT.spaceId,
  userId: BOT.userId,
  signal: new AbortController().signal,
};

/**
 * A `secrets` table that enforces the partial unique index, so an insert that arrives before the
 * delete of an older sender row fails here exactly as it would in Postgres.
 */
function fakeDatabase(seed: Row[] = []) {
  const rows: Row[] = seed.map((row) => ({ ...row }));
  const calls: string[] = [];
  const locks: unknown[] = [];
  const senderRows = (userId: string, kind: string) =>
    rows.filter((row) => row.userId === userId && row.kind === kind);
  const tx = {
    $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      calls.push("lock");
      locks.push({ sql: strings.join("?"), values });
      return [];
    }),
    secret: {
      findFirst: vi.fn(async (args: { where: { userId: string; kind: string } }) => {
        calls.push("findFirst");
        return senderRows(args.where.userId, args.where.kind)[0] ?? null;
      }),
      findMany: vi.fn(async (args: { where: { userId: string; kind: string } }) =>
        senderRows(args.where.userId, args.where.kind).map((row) => ({ id: row.id })),
      ),
      deleteMany: vi.fn(async (args: { where: { userId: string; kind: string } }) => {
        calls.push("deleteMany");
        const doomed = senderRows(args.where.userId, args.where.kind).length;
        const keep = rows.filter(
          (row) => row.userId !== args.where.userId || row.kind !== args.where.kind,
        );
        rows.splice(0, rows.length, ...keep);
        return { count: doomed };
      }),
      create: vi.fn(async (args: { data: Row }) => {
        calls.push("create");
        if (senderRows(args.data.userId, args.data.kind).length > 0)
          throw new Error("Unique constraint failed on the fields: (`userId`,`kind`)");
        rows.push({ ...args.data });
        return args.data;
      }),
    },
  };
  const prisma = {
    secret: { findFirst: tx.secret.findFirst },
    $transaction: vi.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)),
  } as unknown as PrismaClient;
  return { rows, calls, locks, prisma };
}

function fakeStore() {
  let minted = 0;
  const put = vi.fn(async (plaintext: string): Promise<SecretRecord> => {
    minted += 1;
    return { id: `secret-${minted}`, ref: `ref-${minted}`, ciphertext: plaintext };
  });
  return { put, secretStore: { put } as unknown as Pick<SecretStore, "put"> };
}

const row = (id: string, overrides: Partial<Row> = {}): Row => ({
  id,
  userId: BOT.userId,
  spaceId: BOT.spaceId,
  kind: wakeSenderKind(BOT.id),
  ciphertext: `cipher-${id}`,
  ...overrides,
});

describe("minting a bot's wake sender token", () => {
  it("writes one row and returns the token it wrote", async () => {
    const db = fakeDatabase();
    const store = fakeStore();
    const minted = await mintWakeSenderToken(
      { prisma: db.prisma, secretStore: store.secretStore },
      BOT,
      CONTEXT,
      { rotate: false },
    );
    expect(minted).toEqual({ token: expect.any(String), secretId: "secret-1" });
    expect(minted?.token).toBe(store.put.mock.calls[0]?.[0]);
    expect(db.rows).toEqual([
      {
        id: "secret-1",
        userId: BOT.userId,
        spaceId: BOT.spaceId,
        kind: "sender:bot-1",
        ciphertext: minted?.token,
      },
    ]);
  });

  it("deletes an older row before it inserts, which the unique index requires", async () => {
    const db = fakeDatabase([row("secret-old")]);
    const store = fakeStore();
    await mintWakeSenderToken({ prisma: db.prisma, secretStore: store.secretStore }, BOT, CONTEXT, {
      rotate: true,
    });
    expect(db.calls).toEqual(["lock", "deleteMany", "create"]);
    expect(db.rows.map((entry) => entry.id)).toEqual(["secret-1"]);
  });

  it("leaves a token alone, and mints nothing, when one exists and no rotation was asked for", async () => {
    const db = fakeDatabase([row("secret-old")]);
    const store = fakeStore();
    const minted = await mintWakeSenderToken(
      { prisma: db.prisma, secretStore: store.secretStore },
      BOT,
      CONTEXT,
      { rotate: false },
    );
    expect(minted).toBeNull();
    expect(store.put).not.toHaveBeenCalled();
    expect(db.rows.map((entry) => entry.id)).toEqual(["secret-old"]);
  });

  it("heals a duplicate an earlier mint left behind", async () => {
    const db = fakeDatabase([row("secret-a"), row("secret-b")]);
    const store = fakeStore();
    const minted = await mintWakeSenderToken(
      { prisma: db.prisma, secretStore: store.secretStore },
      BOT,
      CONTEXT,
      { rotate: true },
    );
    expect(minted?.secretId).toBe("secret-1");
    expect(db.rows.map((entry) => entry.id)).toEqual(["secret-1"]);
  });

  it("takes the bot's own lock, so two mints of one bot cannot both insert", async () => {
    const db = fakeDatabase();
    const store = fakeStore();
    await mintWakeSenderToken({ prisma: db.prisma, secretStore: store.secretStore }, BOT, CONTEXT, {
      rotate: true,
    });
    expect(db.locks.map((lock) => (lock as { values: unknown[] }).values)).toEqual([
      ["wake-sender:user-1:sender:bot-1"],
    ]);
  });

  it("keeps another bot's token", async () => {
    const other = row("secret-other", { kind: wakeSenderKind("bot-2") });
    const db = fakeDatabase([row("secret-mine"), other]);
    const store = fakeStore();
    await mintWakeSenderToken({ prisma: db.prisma, secretStore: store.secretStore }, BOT, CONTEXT, {
      rotate: true,
    });
    expect(db.rows.map((entry) => entry.id)).toEqual(["secret-other", "secret-1"]);
  });
});
