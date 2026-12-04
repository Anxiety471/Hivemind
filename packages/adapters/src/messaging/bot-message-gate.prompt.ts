import type { DecisionChoiceQuestion, DecisionNoulQuestion } from "@rakazo/adapter-kit";

/** Bumped whenever the questions or criteria change, so logged verdicts stay attributable. */
export const BOT_MESSAGE_GATE_RUBRIC_VERSION = "bot-message-v3";

const IMAGES = "Images listed in `message.images`, when present, belong to the message.";

/**
 * The cases that make a message on role even when its subject reads as another teammate's. They
 * exist because the subject test alone refused real work: a bot's instruction about its own run
 * loop, a check only one teammate can perform, and an answer to the recipient's own question.
 */
const ON_ROLE_CASES = `The message is on role when any of these holds, even when its subject also reads as another teammate's:
1. It answers a question the recipient asked, or continues a thread the recipient started.
2. It concerns the recipient's own operation: the runs and routines it performs, the schedule it follows, the tools it works with, the settings that govern its own runs, or the memory topics it reads.
3. The recipient is the only teammate who can do the work, through unique access, tools or role.`;

/** Whether the recipient's own role covers the message's subject; yes is on role. */
export function botMessageRoleQuestion(): DecisionNoulQuestion {
  return {
    type: "noul",
    instructions: `Does \`recipient.description\` cover the subject of \`message.text\`? Judge only against the roles in the state. ${ON_ROLE_CASES} ${IMAGES}`,
    criteria: {
      true: "Any of the three on-role cases holds, or the message asks the recipient for work, a decision, a review or an answer inside its role, or tells it about something its role owns.",
      false:
        "None of the on-role cases holds, and the subject belongs to another teammate's role, or the recipient has no part in the work at all. An update, FYI or request sent to a teammate with no part in the subject is a no.",
    },
  };
}

/**
 * Whether any other teammate's role clearly covers the subject. Asked beside the owner question,
 * which always picks someone, so a pick counts only when this says one exists.
 */
export function botMessageOwnerExistsQuestion(): DecisionNoulQuestion {
  return {
    type: "noul",
    instructions: `Does the description of any teammate in \`teammates\` clearly cover the subject of \`message.text\`? ${IMAGES}`,
  };
}

/** Which teammate's role best covers the subject, when the recipient's does not. Keys are `teammates[].id`. */
export function botMessageOwnerQuestion(teammates: Record<string, string>): DecisionChoiceQuestion {
  return {
    type: "choice",
    instructions: `Which teammate in \`teammates\` has the description that best covers the subject of \`message.text\`? ${IMAGES}`,
    criteria: teammates,
  };
}
