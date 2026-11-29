import { createStreamingRedactor } from "@rakazo/core";
import { describe, expect, it, vi } from "vitest";
import type { ReplyState, RunContext } from "../assembly/run-context.js";
import { retractStreamedText, showRetractedText } from "./run-progress.js";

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

  it("keeps the earlier text and drops the draft from the reply, including the redactor's tail", () => {
    const state = reply({ currentTextSegment: `Checked the folder.\n\n${draft}` });
    state.redactor.push(draft.slice(-2));

    retractStreamedText(state, draft);

    expect(state.currentTextSegment).toBe("Checked the folder.");
    expect(state.redactor.finish()).toBe("");
  });
});

/** Run context for the live preview: a chat run that has already streamed some text. */
function liveContext(state: ReplyState, overrides: Partial<RunContext> = {}) {
  const append = vi.fn(async (_event: unknown) => ({}));
  const ctx = {
    deps: { events: { append } },
    run: { id: "run-1", spaceId: "space-1", trigger: "user" },
    runId: "run-1",
    bot: { id: "bot-1" },
    thread: { id: "thread-1" },
    scripted: false,
    secrets: ["sk-test-secret-value"],
    groupReplyOptional: false,
    state: { reply: state },
    ...overrides,
  } as unknown as RunContext;
  return { ctx, append };
}

describe("showRetractedText", () => {
  it("resets the live preview to the text the reply keeps, so the draft leaves the screen", async () => {
    const state = reply({
      hasStreamedText: true,
      currentTextSegment: `Checked the folder.\n\n${draft}`,
      pendingProgress: draft,
    });
    const { ctx, append } = liveContext(state);

    retractStreamedText(state, draft);
    await showRetractedText(ctx);

    expect(append).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "thread.progress",
        payload: { reset: true, text: "Checked the folder." },
      }),
    );
    expect(state.pendingProgress).toBe("");
  });

  it("keeps earlier narration that a tool step had already moved into the steps", async () => {
    const state = reply({
      hasStreamedText: true,
      messageSegments: [{ kind: "text", text: "Earlier narration. " }],
      currentTextSegment: draft,
    });
    const { ctx, append } = liveContext(state);

    retractStreamedText(state, draft);
    await showRetractedText(ctx);

    expect(append.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ payload: { reset: true, text: "Earlier narration. " } }),
    );
  });

  it("redacts secrets from the kept text it sends", async () => {
    const state = reply({
      hasStreamedText: true,
      currentTextSegment: "Token is sk-test-secret-value.",
    });
    const { ctx, append } = liveContext(state);

    await showRetractedText(ctx);

    const sent = JSON.stringify(append.mock.calls[0]?.[0]);
    expect(sent).not.toContain("sk-test-secret-value");
  });

  it("publishes nothing when the preview never streamed, or for a routine or scripted run", async () => {
    const quiet = reply({ currentTextSegment: draft });
    const first = liveContext(quiet);
    await showRetractedText(first.ctx);
    expect(first.append).not.toHaveBeenCalled();

    const routine = reply({ hasStreamedText: true, currentTextSegment: draft });
    const second = liveContext(routine, {
      run: { id: "run-1", spaceId: "space-1", trigger: "routine" },
    } as Partial<RunContext>);
    await showRetractedText(second.ctx);
    expect(second.append).not.toHaveBeenCalled();

    const scripted = reply({ hasStreamedText: true, currentTextSegment: draft });
    const third = liveContext(scripted, { scripted: true });
    await showRetractedText(third.ctx);
    expect(third.append).not.toHaveBeenCalled();
  });
});
