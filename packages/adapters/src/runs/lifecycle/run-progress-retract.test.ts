import { createStreamingRedactor } from "@rakazo/core";
import { describe, expect, it } from "vitest";
import type { ReplyState } from "../assembly/run-context.js";
import { retractStreamedText } from "./run-progress.js";

/** The reply fields a streamed draft touches, empty except where a case sets them. */
function reply(fields: Partial<ReplyState>): ReplyState {
  return {
    assembled: "",
    currentTextSegment: "",
    messageSegments: [],
    textSinceLastStep: "",
    assistantTurnText: "",
    pendingProgress: "",
    redactor: createStreamingRedactor([]),
    ...fields,
  } as ReplyState;
}

const draft = "已核实，v22 现在是最终版本。";

describe("retractStreamedText", () => {
  it("drops the draft from every field that holds it, keeping earlier text", () => {
    const state = reply({
      assembled: `Let me check the files.\n\n${draft}`,
      currentTextSegment: `Let me check the files.\n\n${draft}`,
      textSinceLastStep: draft,
      assistantTurnText: draft,
      pendingProgress: draft,
    });

    retractStreamedText(state, draft);

    expect(state.assembled).toBe("Let me check the files.");
    expect(state.currentTextSegment).toBe("Let me check the files.");
    expect(state.textSinceLastStep).toBe("");
    expect(state.assistantTurnText).toBe("");
    expect(state.pendingProgress).toBe("");
  });

  it("drops the draft from the last text step when a tool step already took it", () => {
    const state = reply({
      messageSegments: [
        { kind: "text", text: "Earlier narration." },
        { kind: "text", text: draft },
      ],
    });

    retractStreamedText(state, draft);

    expect(state.messageSegments).toEqual([{ kind: "text", text: "Earlier narration." }]);
  });

  it("leaves text alone that does not end with the draft", () => {
    const state = reply({ assembled: `${draft}\n\nNow in English.` });

    retractStreamedText(state, draft);

    expect(state.assembled).toBe(`${draft}\n\nNow in English.`);
  });
});
