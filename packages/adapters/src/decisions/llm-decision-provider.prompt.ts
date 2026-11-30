import type { DecisionQuestion } from "@rakazo/adapter-kit";

/**
 * Instructions for a chat model answering one decision question: the question's own instructions,
 * then one JSON object naming a criteria key. The criteria descriptions are the whole rubric.
 */
export function decisionChoiceInstructions(question: DecisionQuestion): string {
  const criteria = Object.entries(question.criteria)
    .map(([key, description]) => `- ${key}: ${description}`)
    .join("\n");
  return [
    question.instructions,
    'Answer with one key from the list below. Return JSON only: {"choice":"<key>"}.',
    criteria,
  ].join("\n");
}
