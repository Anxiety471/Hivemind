import type { StepCategory, ToolUse } from "@rakazo/chat-ui/tool-category";
import { categoryUses, stepCategory, stepIconCategory } from "@rakazo/chat-ui/tool-category";
import type { MessageBlock } from "@rakazo/contracts";
import { createContext, useContext } from "react";
import type { StepVisualState } from "../../../lib/chat/checkpoint-graph";

/**
 * The calls the message's code receipt made, for the run pill's summary. The receipt covers the
 * whole turn, so only the collapsed summary and the receipt card read it. Empty without one.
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

const STATE_RANK: Record<StepVisualState, number> = {
  running: 4,
  waiting: 3,
  failed: 2,
  stopped: 1,
  done: 0,
};

/**
 * The most urgent state each category shows in the run pill. A code-mode step's state reaches each
 * category its script used, since the receipt is the only record of what the script called.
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
    note(stepIconCategory(node.step.label, node.step.detail), node.state);
    if (stepCategory(node.step.label, node.step.detail) === "code") {
      for (const use of categoryUses(receiptTools)) note(use.category, node.state);
    }
  }
  return states;
}
