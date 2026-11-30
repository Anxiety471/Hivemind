import { randomUUID } from "node:crypto";
import type { Actor } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { asSystem, createDb, runAsTenant } from "@rakazo/db";
import { MarkdownMemoryStore } from "@rakazo/memory";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { authenticateApiKey, createApiKey, listApiKeys, revokeApiKey } from "./api-keys.js";
import { INSTALL_MCP_PATH, MEMORY_MCP_PATH, mountMemoryMcp } from "./memory-mcp-route.js";

const describePostgres =
  process.env.VERIFY_DATABASE && process.env.DATABASE_URL ? describe : describe.skip;

const webOrigin = "https://app.example.test";
const MCP_HEADERS = {
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
};
const INITIALIZE = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "t", version: "1" },
  },
};

describePostgres("memory API keys and the remote memory endpoint (PostgreSQL)", () => {
  let prisma: PrismaClient;
  let system: PrismaClient;
  let app: Hono;
  let memory: MarkdownMemoryStore;
  const made: string[] = [];

  type Person = { id: string; actor: Actor };

  async function person(name: string): Promise<Person> {
    const id = `mcp-${name}-${randomUUID()}`;
    made.push(id);
    const createdAt = new Date();
    await system.user.create({
      data: { id, name, email: `${id}@example.test`, emailVerified: true },
    });
    await system.organization.create({ data: { id, name: "Personal", slug: id, createdAt } });
    await system.member.create({
      data: { id: `m-${id}`, organizationId: id, userId: id, role: "owner", createdAt },
    });
    await system.space.create({
      data: { id, organizationId: id, name: "Personal", isDefault: true, createdByUserId: id },
    });
    await system.spaceMember.create({
      data: {
        id: `sm-${id}`,
        spaceId: id,
        organizationId: id,
        userId: id,
        role: "owner",
        createdAt,
      },
    });
    return {
      id,
      actor: { userId: id, spaceId: id, email: `${id}@example.test`, isDeploymentOwner: false },
    };
  }

  function tenant<T>(actor: Actor, fn: () => Promise<T>): Promise<T> {
    return runAsTenant({ spaceId: actor.spaceId, userId: actor.userId }, fn);
  }

  async function mintKey(actor: Actor, scope: "read" | "read_write") {
    return tenant(actor, () => createApiKey(prisma, actor, { name: "Laptop", scope }));
  }

  async function rpc(secret: string | null, body: unknown) {
    const headers: Record<string, string> = { ...MCP_HEADERS };
    if (secret !== null) headers.authorization = `Bearer ${secret}`;
    return app.request(MEMORY_MCP_PATH, { method: "POST", headers, body: JSON.stringify(body) });
  }

  async function listTools(secret: string): Promise<string[]> {
    const response = await rpc(secret, { jsonrpc: "2.0", id: 2, method: "tools/list" });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { result: { tools: Array<{ name: string }> } };
    return body.result.tools.map((tool) => tool.name);
  }

  async function callTool(secret: string, name: string, args: Record<string, unknown>) {
    const response = await rpc(secret, {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name, arguments: args },
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      result: { content: Array<{ text: string }>; isError: boolean };
    };
    return { text: body.result.content[0]?.text ?? "", isError: body.result.isError };
  }

  beforeAll(() => {
    const db = createDb(process.env.DATABASE_URL!);
    prisma = db.prisma;
    system = asSystem(prisma);
    memory = new MarkdownMemoryStore(prisma);
    app = new Hono();
    mountMemoryMcp(app, { prisma, memory, providers: { resolve: async () => null }, webOrigin });
  });

  afterAll(async () => {
    await system.user.deleteMany({ where: { id: { in: made } } });
    await system.organization.deleteMany({ where: { id: { in: made } } });
    await system.$disconnect();
  });

  it("shows a new key's secret once, stores only its digest, and lists it without the secret", async () => {
    const alice = await person("alice");
    const created = await mintKey(alice.actor, "read");
    expect(created.secret).toMatch(/^rkm_[A-Za-z0-9_-]{43}$/);
    expect(created.prefix).toBe(created.secret.slice(0, 12));
    const listed = await tenant(alice.actor, () => listApiKeys(prisma, alice.actor));
    expect(listed.map((key) => key.id)).toEqual([created.id]);
    expect(JSON.stringify(listed)).not.toContain(created.secret);
    const row = await system.apiKey.findUniqueOrThrow({ where: { id: created.id } });
    expect(row.secretHash).not.toBe(created.secret);
    expect(JSON.stringify(row)).not.toContain(created.secret);
  });

  it("answers no request without a live key, not even the handshake or the tool list", async () => {
    const alice = await person("noauth");
    const live = await mintKey(alice.actor, "read_write");
    const wrong = `rkm_${"x".repeat(43)}`;
    const cases: Array<string | null> = [null, wrong, "not-a-key", `${live.secret}extra`];
    for (const secret of cases) {
      for (const body of [INITIALIZE, { jsonrpc: "2.0", id: 2, method: "tools/list" }]) {
        const response = await rpc(secret, body);
        expect(response.status).toBe(401);
        expect(response.headers.get("www-authenticate")).toContain("Bearer");
        expect(await response.text()).not.toContain("list_shared_notes");
      }
    }
  });

  it("refuses a revoked key at once and drops it from the list", async () => {
    const alice = await person("revoke");
    const key = await mintKey(alice.actor, "read_write");
    expect((await rpc(key.secret, INITIALIZE)).status).toBe(200);
    await tenant(alice.actor, () => revokeApiKey(prisma, alice.actor, key.id));
    expect((await rpc(key.secret, INITIALIZE)).status).toBe(401);
    expect(await tenant(alice.actor, () => listApiKeys(prisma, alice.actor))).toEqual([]);
    await expect(
      tenant(alice.actor, () => revokeApiKey(prisma, alice.actor, key.id)),
    ).rejects.toMatchObject({ name: "IsolationError" });
  });

  it("refuses a key once its owner leaves the Space, and works again when they return", async () => {
    const alice = await person("member");
    const key = await mintKey(alice.actor, "read");
    expect((await rpc(key.secret, INITIALIZE)).status).toBe(200);
    const membership = await system.spaceMember.findFirstOrThrow({
      where: { spaceId: alice.actor.spaceId, userId: alice.id },
    });
    await system.spaceMember.delete({ where: { id: membership.id } });
    expect((await rpc(key.secret, INITIALIZE)).status).toBe(401);
    await system.spaceMember.create({
      data: {
        id: membership.id,
        spaceId: alice.actor.spaceId,
        organizationId: alice.actor.spaceId,
        userId: alice.id,
        role: "owner",
        createdAt: new Date(),
      },
    });
    expect((await rpc(key.secret, INITIALIZE)).status).toBe(200);
  });

  it("refuses a key whose owner account is deactivated", async () => {
    const alice = await person("deactivated");
    const key = await mintKey(alice.actor, "read");
    await system.user.update({ where: { id: alice.id }, data: { deactivatedAt: new Date() } });
    expect((await rpc(key.secret, INITIALIZE)).status).toBe(401);
    await system.user.update({ where: { id: alice.id }, data: { deactivatedAt: null } });
  });

  it("offers read keys only the read tools", async () => {
    const alice = await person("tools");
    const reader = await mintKey(alice.actor, "read");
    const writer = await mintKey(alice.actor, "read_write");
    const readTools = await listTools(reader.secret);
    expect(readTools).toEqual(["list_shared_notes", "list_bot_notes", "recall_memory"]);
    expect(await listTools(writer.secret)).toEqual([
      ...readTools,
      "save_shared_note",
      "forget_shared_note",
    ]);
  });

  it("refuses a write from a read key and changes nothing", async () => {
    const alice = await person("reader");
    const reader = await mintKey(alice.actor, "read");
    const refused = await callTool(reader.secret, "save_shared_note", {
      path: "facts.md",
      content: "Launch is Tuesday.",
    });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("read-only");
    const docs = await tenant(alice.actor, () => memory.read({ scope: "user" }, ctx(alice.actor)));
    expect(docs.documents).toEqual([]);
  });

  it("saves, reads, searches and forgets shared notes for a read and write key", async () => {
    const alice = await person("writer");
    const writer = await mintKey(alice.actor, "read_write");
    const saved = await callTool(writer.secret, "save_shared_note", {
      path: "team.md",
      content: "The release train leaves on Thursdays.",
    });
    expect(saved.isError).toBe(false);
    expect(JSON.parse(saved.text)).toMatchObject({ path: "team.md", revision: 1 });

    const listed = JSON.parse((await callTool(writer.secret, "list_shared_notes", {})).text);
    expect(listed.notes.map((note: { path: string }) => note.path)).toEqual(["team.md"]);

    const found = JSON.parse(
      (await callTool(writer.secret, "recall_memory", { query: "thursdays" })).text,
    );
    expect(found.notes[0]).toMatchObject({ path: "team.md" });
    expect(found.semantic).toEqual({ connected: false, memories: [] });

    const stale = await callTool(writer.secret, "save_shared_note", {
      path: "team.md",
      content: "Changed.",
      expectedRevision: 9,
    });
    expect(stale.isError).toBe(true);

    const updated = await callTool(writer.secret, "save_shared_note", {
      path: "team.md",
      content: "The release train leaves on Fridays.",
      expectedRevision: 1,
    });
    expect(JSON.parse(updated.text)).toMatchObject({ revision: 2 });

    expect((await callTool(writer.secret, "forget_shared_note", { path: "team.md" })).isError).toBe(
      false,
    );
    const after = JSON.parse((await callTool(writer.secret, "list_shared_notes", {})).text);
    expect(after.notes).toEqual([]);
  });

  it("keeps each Space's notes to its own keys", async () => {
    const alice = await person("isolated-a");
    const bob = await person("isolated-b");
    await tenant(bob.actor, () =>
      memory.commit(
        { scope: "user", path: "bob.md", content: "Bob's private plan." },
        ctx(bob.actor),
      ),
    );
    const aliceKey = await mintKey(alice.actor, "read");
    const listed = JSON.parse((await callTool(aliceKey.secret, "list_shared_notes", {})).text);
    expect(listed.notes).toEqual([]);
    const bobsBots = JSON.parse((await callTool(aliceKey.secret, "list_bot_notes", {})).text);
    expect(bobsBots.bots).toEqual([]);
  });

  it("records when a key was last used, and refuses a bot id from another Space", async () => {
    const alice = await person("used");
    const key = await mintKey(alice.actor, "read");
    expect(
      (await system.apiKey.findUniqueOrThrow({ where: { id: key.id } })).lastUsedAt,
    ).toBeNull();
    await callTool(key.secret, "list_shared_notes", {});
    const used = await system.apiKey.findUniqueOrThrow({ where: { id: key.id } });
    expect(used.lastUsedAt).not.toBeNull();
    const foreign = await callTool(key.secret, "recall_memory", {
      query: "x",
      botId: "not-my-bot",
    });
    expect(foreign.isError).toBe(true);
    expect(foreign.text).toBe("Not found.");
  });

  it("resolves only live keys to their Space", async () => {
    const alice = await person("resolve");
    const key = await mintKey(alice.actor, "read_write");
    const resolved = await authenticateApiKey(prisma, key.secret);
    expect(resolved).toMatchObject({
      scope: "read_write",
      actor: { spaceId: alice.actor.spaceId },
    });
    expect(await authenticateApiKey(prisma, `rkm_${"y".repeat(43)}`)).toBeNull();
  });

  it("serves the installer with this origin and no key", async () => {
    const response = await app.request(INSTALL_MCP_PATH);
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).toContain(`RAKAZO_ORIGIN="${webOrigin}"`);
    expect(text).not.toMatch(/rkm_[A-Za-z0-9_-]{20,}/);
  });
});

function ctx(actor: Actor) {
  return {
    operationId: randomUUID(),
    traceId: randomUUID(),
    spaceId: actor.spaceId,
    userId: actor.userId,
    signal: new AbortController().signal,
  };
}
