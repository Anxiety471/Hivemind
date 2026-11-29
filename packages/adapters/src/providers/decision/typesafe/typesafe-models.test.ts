import { ConnectionSetupError } from "@rakazo/contracts";
import { describe, expect, it, vi } from "vitest";
import { listTypesafeModels } from "./typesafe-models.js";

const KEY = "ts-test-key-0000000000";

function answer(status: number, body?: unknown) {
  return vi.fn<typeof fetch>(async () =>
    body === undefined
      ? new Response("", { status })
      : new Response(JSON.stringify(body), {
          status,
          headers: { "Content-Type": "application/json" },
        }),
  );
}

async function failureOf(fetchImpl: typeof fetch) {
  try {
    await listTypesafeModels(KEY, fetchImpl);
  } catch (error) {
    return error;
  }
  throw new Error("expected a failure");
}

describe("TypeSafe connection test", () => {
  it("lists the model names the key can use, sent as a bearer request", async () => {
    const fetchImpl = answer(200, {
      models: [
        { name: "jev-latest", release_date: "2026-09-15", description: "General-purpose" },
        { name: "jev-preview", release_date: "2026-09-15", description: "Newest" },
      ],
    });
    await expect(listTypesafeModels(KEY, fetchImpl)).resolves.toEqual([
      "jev-latest",
      "jev-preview",
    ]);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("https://api.typesafe.ai/v1/models");
    expect(init?.redirect).toBe("error");
    expect(init?.headers).toEqual({ Authorization: `Bearer ${KEY}`, Accept: "application/json" });
  });

  it("names a rejected key as 401 or 403, without the key", async () => {
    for (const status of [401, 403]) {
      const error = await failureOf(answer(status));
      expect(error).toBeInstanceOf(ConnectionSetupError);
      expect((error as Error).message).toBe(`TypeSafe rejected this API key (HTTP ${status}).`);
      expect((error as Error).message).not.toContain(KEY);
    }
  });

  it("reports rate limiting as 429", async () => {
    const error = await failureOf(answer(429));
    expect((error as Error).message).toBe("TypeSafe is rate limiting this key (HTTP 429).");
  });

  it("reports any other status with its code", async () => {
    const error = await failureOf(answer(503));
    expect((error as Error).message).toBe("TypeSafe returned HTTP 503. Try again later.");
  });

  it("reports a network failure as unreachable, without the transport's message", async () => {
    const error = await failureOf(
      vi.fn<typeof fetch>(async () => {
        throw new TypeError(`fetch failed for ${KEY}`);
      }),
    );
    expect((error as Error).message).toBe(
      "Could not reach TypeSafe. Check the connection, then test again.",
    );
    expect((error as Error).message).not.toContain(KEY);
  });

  it("reports an answer that is not a model list as unreadable", async () => {
    expect(((await failureOf(answer(200, { nope: true }))) as Error).message).toBe(
      "TypeSafe returned an unreadable model list.",
    );
    expect(
      (
        (await failureOf(
          vi.fn<typeof fetch>(async () => new Response("<html>", { status: 200 })),
        )) as Error
      ).message,
    ).toBe("TypeSafe returned an unreadable model list.");
  });
});
