import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import { savedDecisionApiKey } from "./decision-key.js";

/** A saved connection for one provider, with its sealed secret read back through the store. */
function deps(plaintext: string | Error, provider = "typesafe") {
  const credential = {
    id: "credential-1",
    userId: "user-1",
    provider,
    secretId: "secret-1",
    label: "TypeSafe",
    modelId: null,
    defaultModel: null,
    updatedAt: new Date(),
    createdAt: new Date(),
    userPreferences: [],
  };
  const prisma = {
    userModelPreference: { findMany: vi.fn(async () => []), findFirst: vi.fn(async () => null) },
    userModelCredential: {
      findMany: vi.fn(async () => [credential]),
      findFirst: vi.fn(async () => credential),
    },
    secret: {
      findFirst: vi.fn(async () => ({ id: "secret-1", ciphertext: "sealed" })),
    },
  };
  const secretStore = {
    load: vi.fn(async () => {
      if (plaintext instanceof Error) throw plaintext;
      return plaintext;
    }),
  };
  return {
    prisma: prisma as unknown as PrismaClient,
    secretStore: secretStore as never,
  };
}

const scope = { userId: "user-1", spaceId: "space-1" };

describe("savedDecisionApiKey", () => {
  it("reads the member's saved key for the provider", async () => {
    await expect(
      savedDecisionApiKey(deps("  ts-saved-key-000000  "), scope, "typesafe"),
    ).resolves.toBe("ts-saved-key-000000");
  });

  it("is undefined when the member has no connection for the provider", async () => {
    const withNone = deps("unused");
    (withNone.prisma.userModelCredential.findMany as ReturnType<typeof vi.fn>).mockResolvedValue(
      [],
    );
    await expect(savedDecisionApiKey(withNone, scope, "typesafe")).resolves.toBeUndefined();
  });

  it("is undefined when the sealed secret cannot be read, rather than failing the check", async () => {
    await expect(
      savedDecisionApiKey(deps(new Error("store down")), scope, "typesafe"),
    ).resolves.toBeUndefined();
  });
});
