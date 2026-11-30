import type { JobPublisher, JobTransaction } from "@rakazo/adapter-kit";
import { needsYouTriageJob, needsYouTriageJobKey } from "@rakazo/adapter-kit";
import { hasPendingTicketDecision } from "@rakazo/contracts";
import type { Prisma } from "@rakazo/db";
import { readTicketDecision } from "@rakazo/db";
import { isNeedsYouCandidate } from "./needs-you-rule.js";

/** How long the backup waits: the direct triage's budget plus a margin. */
const NEEDS_YOU_BACKUP_DELAY_MS = 30_000;

/**
 * Keeps the triage backup in step with the write: a ticket now waiting on the person gets its
 * backup job, any other ticket loses one. Runs in the write's transaction, so it commits with it.
 */
export async function syncNeedsYouBackup(
  jobs: JobPublisher | undefined,
  tx: JobTransaction,
  row: {
    id: string;
    spaceId: string;
    status: string;
    title: string;
    description: string | null;
    decision: Prisma.JsonValue | null;
  },
): Promise<void> {
  if (!jobs) return;
  const candidate = isNeedsYouCandidate({
    status: row.status,
    title: row.title,
    description: row.description,
    pendingDecision: hasPendingTicketDecision({ decision: readTicketDecision(row) }),
  });
  if (!candidate) {
    await jobs.cancelIn(tx, needsYouTriageJobKey(row.id));
    return;
  }
  await jobs.enqueueIn(
    tx,
    needsYouTriageJob(
      { spaceId: row.spaceId, ticketId: row.id },
      new Date(Date.now() + NEEDS_YOU_BACKUP_DELAY_MS),
    ),
  );
}
