import type { DecisionQuestion } from "@rakazo/adapter-kit";

/** The keys a chat model may answer one question with: a choice's criteria, or yes/no. */
export function decisionOptions(question: DecisionQuestion): Record<string, string> {
  if (question.type === "choice") return question.criteria;
  return {
    yes: question.criteria?.true ?? "Yes.",
    no: question.criteria?.false ?? "No.",
  };
}

/**
 * Instructions for a chat model answering every decision question at once: each question's own
 * instructions and options, then one JSON object naming an option key per question id. The
 * option descriptions are the whole rubric.
 */
export function decisionAnswerInstructions(questions: Record<string, DecisionQuestion>): string {
  const blocks = Object.entries(questions).map(([id, question]) => {
    const options = Object.entries(decisionOptions(question))
      .map(([key, description]) => `  - ${key}: ${description}`)
      .join("\n");
    return `Question ${id}: ${question.instructions}\n${options}`;
  });
  return [
    "Answer each question below about the state with one of its option keys.",
    'Return JSON only, one key per question id: {"answers":{"<question id>":"<option key>"}}.',
    ...blocks,
  ].join("\n");
}
