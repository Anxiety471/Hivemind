import type { StepCategory, ToolUse } from "@rakazo/chat-ui/tool-category";
import { categoryUses, stepCategory } from "@rakazo/chat-ui/tool-category";
import type { MessageBlock } from "@rakazo/contracts";
import { createContext, useContext } from "react";
import type { StepVisualState } from "../../../lib/chat/checkpoint-graph";

/**
 * The calls the message's code receipt made, so a code-mode step can draw what its script ran
 * instead of a generic terminal. Empty when the message has no code receipt.
 */
export const ToolReceiptContext = createContext<readonly ToolUse[]>([]);

export function useReceiptTools(): readonly ToolUse[] {
  return useContext(ToolReceiptContext);
}

/** The code receipt's tool calls in the message, with the count each tool had. */
export function receiptToolUses(blocks: readonly MessageBlock[]): ToolUse[] {
  const receipt = blocks.find((block) => block.kind === "mode_result" && block.mode === "code");
  if (receipt?.kind !== "mode_result") return [];
  return (receipt.tools ?? []).map((name, index) => ({
    name,
    count: receipt.toolCounts?.[index] ?? 1,
  }));
}

/**
 * The category a step draws as. A code-mode step runs a script the receipt counts, so it draws the
 * category its script used most; without a receipt it stays a code step.
 */
export function stepIconCategory(
  step: { label: string; detail?: string },
  receiptTools: readonly ToolUse[],
): StepCategory {
  const category = stepCategory(step.label, step.detail);
  if (category !== "code" || receiptTools.length === 0) return category;
  return categoryUses(receiptTools)[0]?.category ?? category;
}

const STATE_RANK: Record<StepVisualState, number> = {
  running: 4,
  waiting: 3,
  failed: 2,
  stopped: 1,
  done: 0,
};

/**
 * The most urgent state each category shows: a category with a running call is running, and so on.
 * A code-mode step's state reaches each category its script used.
 */
export function categoryStates(
  nodes: readonly { step: { label: string; detail?: string }; state: StepVisualState }[],
  receiptTools: readonly ToolUse[],
): Map<StepCategory, StepVisualState> {
  const states = new Map<StepCategory, StepVisualState>();
  const note = (category: StepCategory, state: StepVisualState) => {
    const current = states.get(category);
    if (!current || STATE_RANK[state] > STATE_RANK[current]) states.set(category, state);
  };
  for (const node of nodes) {
    note(stepIconCategory(node.step, receiptTools), node.state);
    if (stepCategory(node.step.label, node.step.detail) === "code") {
      for (const use of categoryUses(receiptTools)) note(use.category, node.state);
    }
  }
  return states;
}
