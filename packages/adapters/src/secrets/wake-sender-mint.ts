import { randomBytes } from "node:crypto";
import type { AdapterContext, SecretStore } from "@rakazo/adapter-kit";
import type { PrismaClient } from "@rakazo/db";
import { WAKE_SENDER_KIND_PREFIX } from "./wake-identity.js";

/**
 * Mints the one sender token a bot sends its wakes with, and rotates it in place.
 *
 * A second row of the same kind is no longer ambiguous to the readers, which take the newest
 * (TASK-455), but it is still a live credential: whichever row a reader did not pick stays valid
 * in the database and nobody will revoke it. So a mint here always leaves exactly one row, the one
 * it just wrote, and deletes every earlier row of that kind in the same transaction (TASK-482).
 * The migration that adds `secrets_wake_sender_key` turns a mint that skips that delete into a
 * loud constraint error instead of a silent duplicate.
 */
export type WakeSenderMint = { token: string; secretId: string };

/** `Secret.kind` of a bot's sender token; the bot id is what binds the row to that bot. */
export function wakeSenderKind(botId: string): string {
  return WAKE_SENDER_KIND_PREFIX + botId;
}

/**
 * A new token for `bot`, or null when it already has one and `rotate` is false, so a token a
 * running bot is using never changes under it. A bot has one owner and the kind carries the bot
 * id, so the kind alone is unique per bot; the space is stored for the readers that filter on it.
 *
 * Call it in a system scope (`runAsSystem`): the row belongs to the bot's Space and an operator
 * session is not in it, so `secrets` row-level security would refuse the write.
 */
export async function mintWakeSenderToken(
  deps: { prisma: PrismaClient; secretStore: Pick<SecretStore, "put"> },
  bot: { id: string; spaceId: string; userId: string },
  context: AdapterContext,
  options: { rotate: boolean },
): Promise<WakeSenderMint | null> {
  const kind = wakeSenderKind(bot.id);
  if (!options.rotate) {
    // Answered before a token is minted, so a refusal leaves nothing behind in the secret store.
    const current = await deps.prisma.secret.findFirst({
      where: { userId: bot.userId, kind },
      select: { id: true },
    });
    if (current) return null;
  }
  const token = randomBytes(32).toString("base64url");
  const stored = await deps.secretStore.put(token, context);
  const saved = await deps.prisma.$transaction(async (tx) => {
    // Serialises two mints of one bot: each would otherwise delete nothing and insert, and the
    // second would fail on the unique index where it meant to rotate the first.
    // `pg_advisory_xact_lock` returns void and the driver adapter cannot deserialise a void
    // column (P2010), so select a value from the call instead of the call itself (TASK-488).
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${`wake-sender:${bot.userId}:${kind}`})::bigint)`;
    const existing = await tx.secret.findMany({
      where: { userId: bot.userId, kind },
      select: { id: true },
    });
    if (existing.length > 0 && !options.rotate) return false;
    // Delete first: the index on (userId, kind) refuses the insert while an older row is there.
    await tx.secret.deleteMany({ where: { userId: bot.userId, kind } });
    await tx.secret.create({
      data: {
        id: stored.id,
        userId: bot.userId,
        spaceId: bot.spaceId,
        kind,
        ciphertext: stored.ciphertext,
      },
    });
    return true;
  });
  return saved ? { token, secretId: stored.id } : null;
}
