import type { JobPublisher, RealtimeFanout } from "@rakazo/adapter-kit";
import type { LabFeature } from "@rakazo/contracts";
import type { BoardEvents, PrismaClient } from "@rakazo/db";
import { retireWaitingQuestionsForTicket } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import type { NeedsYouTriage } from "./needs-you-triage.js";
import { dispatchTicketWakeViaGo } from "./ticket-queue.js";
import { wakeTicketAssignee } from "./ticket-wake.js";

export type TicketChange = {
  spaceId: string;
  boardId: string;
  ticketId: string;
  assigneeBotId: string | null;
  wakeAssignee: boolean;
  wakeBotIds?: string[];
  /** What changed, appended to the wake prompt so the bot sees it before it reads the ticket. */
  wakeNote?: string;
  /**
   * The ticket was decided, closed or cleared: a chat question still waiting on it is answered
   * with `answer` and its run retired, so the chat card does not stay open.
   */
  settledChatQuestion?: { ticketRef: string; answer: string };
};
export type TicketChangeNotifier = (change: TicketChange) => Promise<void>;

export function createTicketChangeNotifier(deps: {
  boardEvents: BoardEvents;
  prisma: PrismaClient;
  jobs: JobPublisher;
  realtime?: RealtimeFanout;
  deploymentLabs?: readonly LabFeature[];
  /** Triages the ticket after its write commits, when it is now waiting on the person. */
  needsYou?: NeedsYouTriage;
}): TicketChangeNotifier {
  return async (change) => {
    await deps.boardEvents
      .notify(change.spaceId, {
        boardId: change.boardId,
        ticketId: change.ticketId,
      })
      .catch(() => undefined);
    if (change.settledChatQuestion)
      await bestEffort(
        "retire the chat questions about a settled ticket",
        retireWaitingQuestionsForTicket(
          deps.prisma,
          { spaceId: change.spaceId, ...change.settledChatQuestion },
          deps.realtime,
        ),
      );
    const botIds =
      change.wakeBotIds !== undefined
        ? [...new Set(change.wakeBotIds.filter(Boolean))]
        : change.wakeAssignee && change.assigneeBotId
          ? [change.assigneeBotId]
          : [];
    for (const botId of botIds) {
      const dispatched = await dispatchTicketWakeViaGo({
        spaceId: change.spaceId,
        ticketId: change.ticketId,
        botId,
        note: change.wakeNote,
      });
      if (!dispatched) {
        await wakeTicketAssignee(deps, {
          spaceId: change.spaceId,
          ticketId: change.ticketId,
          botId,
          note: change.wakeNote,
        });
      }
    }
    // Not awaited: the model call can take seconds, and the write has already committed.
    if (deps.needsYou)
      void bestEffort(
        "triage the ticket's needs-you state",
        deps.needsYou.triageTicket(change.spaceId, change.ticketId),
      );
  };
}
