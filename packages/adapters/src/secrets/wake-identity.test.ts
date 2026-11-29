import { SecretStoreUnavailableError } from "@rakazo/adapter-kit";
import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import { wakeSenderEnvironment, wakeSenderGateEnvironment } from "./wake-identity.js";

function harness(options: {
  botId?: string;
  userId?: string;
  secret?: { id: string; ciphertext: string; userId: string } | null;
  load?: (ciphertext: string) => Promise<string>;
}) {
  const findFirst = vi.fn(async (args?: { where?: { userId?: string } }) => {
    const secret = options.secret ?? null;
    if (!secret) return null;
    // The query filters on the owner, so a row of another owner must not come back.
    const asked = args?.where?.userId;
    return asked && asked !== secret.userId ? null : secret;
  });
  const load = vi.fn(options.load ?? (async () => "sender-token"));
  return {
    findFirst,
    load,
    input: {
      prisma: { secret: { findFirst } } as unknown as PrismaClient,
      secretStore: { load },
      scope: {
        botId: "botId" in options ? options.botId : "bot-1",
        spaceId: "ws-1",
        userId: options.userId ?? "user-1",
      },
    },
  };
}

describe("wakeSenderEnvironment", () => {
  it("exports the run's own bot id and the token minted for it", async () => {
    const { input, findFirst } = harness({
      secret: { id: "secret-sender-1", ciphertext: "cipher-1", userId: "user-1" },
    });
    await expect(wakeSenderEnvironment(input)).resolves.toEqual({
      env: { WAKE_SENDER_BOT_ID: "bot-1", WAKE_SENDER_TOKEN: "sender-token" },
      redactions: ["sender-token"],
    });
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { spaceId: "ws-1", userId: "user-1", kind: "sender:bot-1" },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      }),
    );
  });

  it("adds nothing when the run has no bot", async () => {
    const { input, findFirst } = harness({ botId: undefined });
    await expect(wakeSenderEnvironment(input)).resolves.toBeNull();
    expect(findFirst).not.toHaveBeenCalled();
  });

  it("ignores a sender secret that belongs to another owner", async () => {
    const { input } = harness({
      secret: { id: "secret-sender-1", ciphertext: "cipher-1", userId: "user-2" },
    });
    await expect(wakeSenderEnvironment(input)).resolves.toBeNull();
  });

  it("adds nothing before a token is minted for the bot", async () => {
    const { input } = harness({ secret: null });
    await expect(wakeSenderEnvironment(input)).resolves.toBeNull();
  });

  it("reads a rotated token, not the cached one", async () => {
    const load = vi.fn(async (ciphertext: string) => `token-${ciphertext}`);
    const secret = { id: "secret-rot-1", ciphertext: "one", userId: "user-1" };
    const input = {
      prisma: { secret: { findFirst: vi.fn(async () => secret) } } as unknown as PrismaClient,
      secretStore: { load },
      scope: { botId: "bot-rot", spaceId: "ws-1", userId: "user-1" },
    };
    expect((await wakeSenderEnvironment(input))?.env.WAKE_SENDER_TOKEN).toBe("token-one");
    secret.ciphertext = "two";
    expect((await wakeSenderEnvironment(input))?.env.WAKE_SENDER_TOKEN).toBe("token-two");
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("leaves the command without identity when the store is down and the run may continue", async () => {
    const { input } = harness({
      botId: "bot-outage",
      secret: { id: "secret-outage", ciphertext: "cipher", userId: "user-1" },
      load: async () => {
        throw new SecretStoreUnavailableError(503);
      },
    });
    await expect(wakeSenderEnvironment({ ...input, keyOutage: "unset" })).resolves.toBeNull();
    await expect(wakeSenderEnvironment({ ...input, keyOutage: "throw" })).rejects.toBeInstanceOf(
      SecretStoreUnavailableError,
    );
  });
});

describe("wakeSenderGateEnvironment", () => {
  // The CLI reads this to refuse a silent record that claims a bot, because a silent wake never
  // reaches the edge that could check the token (TASK-499).
  it("carries the switch the gate is on with", () => {
    expect(wakeSenderGateEnvironment({ WAKE_SENDER_REQUIRED: "1" })).toEqual({
      WAKE_SENDER_REQUIRED: "1",
    });
    expect(wakeSenderGateEnvironment({ WAKE_SENDER_REQUIRED: "TRUE" })).toEqual({
      WAKE_SENDER_REQUIRED: "1",
    });
  });

  it("adds nothing where a proven sender is not required", () => {
    expect(wakeSenderGateEnvironment({})).toEqual({});
    expect(wakeSenderGateEnvironment({ WAKE_SENDER_REQUIRED: "0" })).toEqual({});
    // Exported empty would count as set and shadow a site config file, so it stays unset.
    expect(wakeSenderGateEnvironment({ WAKE_SENDER_REQUIRED: "" })).toEqual({});
  });
});
