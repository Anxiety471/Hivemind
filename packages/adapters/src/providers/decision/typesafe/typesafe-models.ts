import { ConnectionSetupError } from "@rakazo/contracts";
import { deadlineSignal } from "@rakazo/core";
import { bestEffort } from "@rakazo/logging";
import { z } from "zod";
import { readBodyCapped } from "../../../web/web-ssrf.js";

/** GET /v1/models: the names the account can send as `model` in a decisions request. */
const MODELS_URL = "https://api.typesafe.ai/v1/models";
const PROBE_TIMEOUT_MS = 10_000;
const MAX_LIST_BYTES = 64_000;

const modelListSchema = z.object({
  models: z.array(z.object({ name: z.string().min(1) })),
});

/**
 * Lists the model names a TypeSafe key can use, to test a key before it is saved. Each failure
 * names what the provider answered so the settings page can say which one it was; the key is
 * never part of a message.
 */
export async function listTypesafeModels(
  apiKey: string,
  fetchImpl: typeof fetch = globalThis.fetch,
  signal?: AbortSignal,
): Promise<string[]> {
  let response: Response;
  try {
    response = await fetchImpl(MODELS_URL, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
      redirect: "error",
      signal: deadlineSignal(PROBE_TIMEOUT_MS, signal),
    });
  } catch {
    // Transport errors can carry the request's credential, so the reason is never forwarded.
    if (signal?.aborted) throw new ConnectionSetupError("Could not verify the API key. Try again.");
    throw new ConnectionSetupError(
      "Could not reach TypeSafe. Check the connection, then test again.",
    );
  }
  if (!response.ok) {
    void bestEffort("cancel TypeSafe models response", response.body?.cancel());
    if (response.status === 401 || response.status === 403)
      throw new ConnectionSetupError(`TypeSafe rejected this API key (HTTP ${response.status}).`);
    if (response.status === 429)
      throw new ConnectionSetupError("TypeSafe is rate limiting this key (HTTP 429).");
    throw new ConnectionSetupError(`TypeSafe returned HTTP ${response.status}. Try again later.`);
  }
  const unreadable = new ConnectionSetupError("TypeSafe returned an unreadable model list.");
  let body: unknown;
  try {
    body = JSON.parse(
      new TextDecoder().decode(await readBodyCapped(response, MAX_LIST_BYTES, signal)),
    );
  } catch {
    throw unreadable;
  }
  const parsed = modelListSchema.safeParse(body);
  if (!parsed.success) throw unreadable;
  return parsed.data.models.map((model) => model.name);
}
