import type { MessageBlock } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import { categoryStates, receiptToolUses, stepIconCategory } from "./tool-receipt";

const receipt = (fields: Record<string, unknown>): MessageBlock =>
  ({
    kind: "mode_result",
    mode: "code",
    status: "ok",
    tools: ["ticket_get", "memory_save", "shell"],
    toolCounts: [4, 2, 1],
    ...fields,
  }) as MessageBlock;

describe("receiptToolUses", () => {
  it("reads the code receipt's tools with their counts, in call order", () => {
    expect(receiptToolUses([receipt({})])).toEqual([
      { name: "ticket_get", count: 4 },
      { name: "memory_save", count: 2 },
      { name: "shell", count: 1 },
    ]);
  });

  it("counts each tool once for a receipt stored before counts existed", () => {
    expect(receiptToolUses([receipt({ toolCounts: undefined })])[0]).toEqual({
      name: "ticket_get",
      count: 1,
    });
  });

  it("is empty without a code receipt", () => {
    expect(receiptToolUses([{ kind: "text", text: "hi" } as MessageBlock])).toEqual([]);
    expect(receiptToolUses([receipt({ mode: "doc" })])).toEqual([]);
  });
});

describe("stepIconCategory", () => {
  const tools = receiptToolUses([receipt({})]);

  it("draws a code-mode step as the category its script used most", () => {
    expect(stepIconCategory({ label: "Code mode", detail: "cmd.weekly" }, tools)).toBe("ticket");
  });

  it("keeps a code-mode step as code without a receipt, and other steps as their own category", () => {
    expect(stepIconCategory({ label: "Code mode" }, [])).toBe("code");
    expect(stepIconCategory({ label: "Shell", detail: "pnpm build" }, tools)).toBe("terminal");
  });
});

describe("categoryStates", () => {
  it("keeps the most urgent state per category, and gives a code step's state to its receipt's categories", () => {
    const states = categoryStates(
      [
        { step: { label: "Code mode" }, state: "running" },
        { step: { label: "Shell" }, state: "failed" },
        { step: { label: "Shell" }, state: "done" },
        { step: { label: "Web fetch", detail: "https://example.com" }, state: "failed" },
      ],
      receiptToolUses([receipt({})]),
    );
    expect(states.get("ticket")).toBe("running");
    expect(states.get("memory")).toBe("running");
    expect(states.get("terminal")).toBe("running");
    expect(states.get("web")).toBe("failed");
  });
});
