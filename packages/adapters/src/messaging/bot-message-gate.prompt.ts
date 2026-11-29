import type { DecisionQuestion } from "@rakazo/adapter-kit";

/** Bumped whenever the questions or criteria change, so logged verdicts stay attributable. */
export const BOT_MESSAGE_GATE_RUBRIC_VERSION = "bot-message-v1";

/** Whether the recipient's own role covers the message's subject. */
export function botMessageRoleQuestion(): DecisionQuestion {
  return {
    type: "choice",
    instructions:
      "Does the recipient's role (its description in state) cover the subject of the sender's message? Judge only against the roles in state. Attached images, when present, belong to the message.",
    criteria: {
      on_role:
        "The recipient's description covers the subject: the message asks it for work, a decision, a review or an answer inside its role, or tells it about something its role owns.",
      off_role:
        "The subject sits outside the recipient's description: it belongs to another teammate's role, or the recipient has no part in it. An update, FYI or request sent to a teammate with no part in the subject is off role.",
    },
  };
}

/** Which teammate's role covers the subject, when the recipient's does not. Keys are roster ids. */
export function botMessageOwnerQuestion(teammates: Record<string, string>): DecisionQuestion {
  return {
    type: "choice",
    instructions:
      "Which teammate's role (its description in state) covers the subject of the sender's message? Pick one only when its description clearly covers the subject; otherwise pick none.",
    criteria: { ...teammates, none: "No listed teammate clearly covers this subject." },
  };
}
