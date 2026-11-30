import type { TicketAttentionCategory } from "@rakazo/contracts";
import { textMentionsUser } from "./user-mention.js";

/** A bot takes a ticket only when the model puts at least this on "a bot can take the next step". */
export const NEEDS_YOU_BOT_CAN_DO_MIN = 0.7;
/** ...and puts no more than this on any step that needs the person. */
export const NEEDS_YOU_BLOCKER_MAX = 0.3;
/** A blocker at or above this names why a ticket stays with the person. */
const NEEDS_YOU_BLOCKER_NAMED = 0.5;

/**
 * How many times the triage hands one ticket to a bot. A bot that hands it back is the loop this
 * guards against, so after the cap the ticket stays with the person and the model is not called.
 */
export const NEEDS_YOU_MAX_STEERS = 1;

/** What a step may need the person for, each its own yes/no question, in the order a tie falls to. */
export const NEEDS_YOU_PERSON_CATEGORIES = [
  "credential",
  "payment",
  "irreversible",
  "preference",
  "physical",
] as const;

export type NeedsYouVerdict = "needs_person" | "bot_can_proceed";

/**
 * The verdict from the triage's yes/no answers (probability of yes per question). A bot takes the
 * ticket only when the answers are calibrated, "a bot can take the next step" clears its bar, and
 * every person blocker is answered and unlikely. Anything else stays with the person, labeled by
 * the most likely blocker when one is likely, else unsure.
 */
export function needsYouVerdict(
  answers: Readonly<Record<string, number | undefined>>,
  calibrated: boolean,
): { verdict: NeedsYouVerdict; category: TicketAttentionCategory } {
  const blockers = NEEDS_YOU_PERSON_CATEGORIES.map((category) => ({
    category,
    probability: answers[category],
  }));
  if (
    calibrated &&
    (answers.bot_can_do ?? 0) >= NEEDS_YOU_BOT_CAN_DO_MIN &&
    blockers.every(
      ({ probability }) => probability !== undefined && probability <= NEEDS_YOU_BLOCKER_MAX,
    )
  ) {
    return { verdict: "bot_can_proceed", category: "bot_can_do" };
  }
  // The first of equally likely blockers wins.
  const top = blockers.reduce((best, blocker) =>
    (blocker.probability ?? 0) > (best.probability ?? 0) ? blocker : best,
  );
  return {
    verdict: "needs_person",
    category: (top.probability ?? 0) >= NEEDS_YOU_BLOCKER_NAMED ? top.category : "unsure",
  };
}

/**
 * Whether a ticket is one the triage looks at: open in blocked or review, with a decision still
 * waiting on the person or a mention of the user. The same test the board uses before triage.
 */
export function isNeedsYouCandidate(ticket: {
  status: string;
  title: string;
  description: string | null;
  pendingDecision: boolean;
}): boolean {
  if (ticket.status !== "blocked" && ticket.status !== "review") return false;
  return (
    ticket.pendingDecision || textMentionsUser(ticket.title) || textMentionsUser(ticket.description)
  );
}
