import type { SecretStore } from "@rakazo/adapter-kit";
import type { PrismaClient } from "@rakazo/db";
import { parseModelSecret } from "../models/model-secret.js";
import { findConnectedModelCredential, loadStoredModelSecret } from "../models/model-selection.js";

/**
 * The API key a member saved for a decisions provider (its connection in Settings → Models), or
 * undefined when there is none. Read the way the approval checker reads its key: the member's own
 * connection, never a value a run or a model could name.
 */
export async function savedDecisionApiKey(
  deps: { prisma: PrismaClient; secretStore: Pick<SecretStore, "load"> },
  scope: { userId: string; spaceId: string },
  provider: string,
): Promise<string | undefined> {
  const credential = await findConnectedModelCredential(
    deps.prisma,
    deps.secretStore,
    scope,
    provider,
  );
  if (!credential) return undefined;
  const secret = await loadStoredModelSecret(
    deps.prisma,
    deps.secretStore,
    scope.userId,
    credential.secretId,
  );
  if (secret.status !== "loaded") return undefined;
  let parsed: ReturnType<typeof parseModelSecret>;
  try {
    parsed = parseModelSecret(secret.plaintext);
  } catch {
    return undefined;
  }
  return parsed.kind === "api_key" && parsed.key.trim() ? parsed.key.trim() : undefined;
}
