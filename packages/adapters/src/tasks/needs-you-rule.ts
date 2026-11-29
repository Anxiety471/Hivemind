import type { TicketAttentionCategory } from "@rakazo/contracts";
import { textMentionsUser } from "./user-mention.js";

/** A bot takes a ticket only when the decision model puts at least this on bot_can_do. */
export const NEEDS_YOU_BOT_CAN_DO_MIN_PROBABILITY = 0.8;

/**
 * How many times the triage hands one ticket to a bot. A bot that hands it back is the loop this
 * guards against, so after the cap the ticket stays with the person and the model is not called.
 */
export const NEEDS_YOU_MAX_STEERS = 1;

/** The categories that keep a ticket with the person, in the order a tie falls to. */
export const NEEDS_YOU_PERSON_CATEGORIES = [
  "credential",
  "payment",
  "irreversible",
  "preference",
  "physical",
] as const;

export type NeedsYouVerdict = "needs_person" | "bot_can_proceed";

/**
 * The verdict for one decision answer. A bot takes the ticket only when the choice is bot_can_do
 * and its probability clears the threshold; any other answer stays with the person, labeled by the
 * choice, or by the most likely person category when the model chose bot_can_do without enough
 * confidence.
 */
export function needsYouVerdict(answer: {
  choice: string;
  probabilities?: Record<string, number> | undefined;
}): { verdict: NeedsYouVerdict; category: TicketAttentionCategory } {
  const botProbability = answer.probabilities?.bot_can_do ?? 0;
  if (answer.choice === "bot_can_do" && botProbability >= NEEDS_YOU_BOT_CAN_DO_MIN_PROBABILITY) {
    return { verdict: "bot_can_proceed", category: "bot_can_do" };
  }
  if (answer.choice !== "bot_can_do") {
    return { verdict: "needs_person", category: answer.choice as TicketAttentionCategory };
  }
  return { verdict: "needs_person", category: topPersonCategory(answer.probabilities) };
}

function topPersonCategory(
  probabilities: Record<string, number> | undefined,
): TicketAttentionCategory {
  let best: TicketAttentionCategory = "unsure";
  let bestProbability = -1;
  for (const category of NEEDS_YOU_PERSON_CATEGORIES) {
    const probability = probabilities?.[category] ?? -1;
    if (probability > bestProbability) {
      best = category;
      bestProbability = probability;
    }
  }
  return best;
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
