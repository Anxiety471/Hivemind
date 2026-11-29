import type { MessageBlock } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import { categoryStates, receiptToolUses } from "./tool-receipt";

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

describe("categoryStates", () => {
  it("names a code step by its command, and gives a code step's state to the receipt's categories", () => {
    const states = categoryStates(
      [
        { step: { label: "Code mode", detail: "cmd.ticket_sweep" }, state: "running" },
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
