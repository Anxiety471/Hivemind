import { describe, expect, it } from "vitest";
import { AskItemSchema, MessageBlock } from "./message-blocks.js";

describe("ask blocks with batch items", () => {
  it("keeps single-question asks valid without items", () => {
    const block = {
      kind: "ask",
      text: "Which city?",
      status: "pending",
      actions: [{ id: "choice-1", label: "Berlin", recommended: true }],
    };
    expect(MessageBlock.parse(block)).toEqual(block);
  });

  it("keeps the board ticket a single question is about", () => {
    const block = {
      kind: "ask",
      text: "Ship TASK-7?",
      status: "pending",
      ticketRef: "TASK-7",
      actions: [{ id: "choice-1", label: "Ship" }],
    };
    expect(MessageBlock.parse(block)).toEqual(block);
  });

  it("accepts actionable and FYI items on one ask", () => {
    const block = {
      kind: "ask",
      text: "Still open",
      status: "pending",
      items: [
        {
          id: "item-1",
          question: "Ship the notes?",
          detail: "Draft is in the thread.",
          ticketRef: "OPS-12",
          actions: [{ id: "choice-1", label: "Ship", recommended: true }],
        },
        { id: "item-2", question: "Nightly build passed" },
      ],
    };
    expect(MessageBlock.parse(block)).toEqual(block);
  });

  it("rejects an item without an id or question", () => {
    expect(AskItemSchema.safeParse({ question: "Missing id" }).success).toBe(false);
    expect(AskItemSchema.safeParse({ id: "item-1" }).success).toBe(false);
  });
});

describe("mode result blocks", () => {
  it("keeps the fields a document or data turn ends with", () => {
    expect(
      MessageBlock.parse({
        kind: "mode_result",
        mode: "doc",
        title: "Offer letter",
        status: "ok",
        templateName: "Standard offer",
        documents: [{ name: "offer.docx", version: 1, action: "exported" }],
        check: { ok: true, errors: [], warnings: [] },
      }),
    ).toMatchObject({ mode: "doc", documents: [{ action: "exported" }] });
    expect(
      MessageBlock.parse({
        kind: "mode_result",
        mode: "data",
        status: "ok",
        columns: ["name", "amount"],
        rows: [{ name: "Ada", amount: 2, flagged: false, note: null }],
        totalRows: 1,
        truncated: false,
      }),
    ).toMatchObject({ mode: "data", rows: [{ amount: 2, flagged: false, note: null }] });
  });

  it("requires what a mode cannot end without", () => {
    expect(
      MessageBlock.safeParse({ kind: "mode_result", mode: "code", status: "ok" }).success,
    ).toBe(false);
    expect(
      MessageBlock.safeParse({
        kind: "mode_result",
        mode: "doc",
        status: "paused",
        documents: [],
      }).success,
    ).toBe(false);
    expect(
      MessageBlock.safeParse({ kind: "mode_result", mode: "data", status: "ok" }).success,
    ).toBe(false);
  });

  it("reads a code result stored before tool counts, and refuses a zero count", () => {
    const block = {
      kind: "mode_result",
      mode: "code",
      status: "ok",
      callsCount: 1,
      writesCount: 0,
      tools: ["shell"],
    };
    expect(MessageBlock.safeParse(block).success).toBe(true);
    expect(MessageBlock.safeParse({ ...block, toolCounts: [1] }).success).toBe(true);
    expect(MessageBlock.safeParse({ ...block, toolCounts: [0] }).success).toBe(false);
  });

  it("refuses a code result that names more tools than the cap", () => {
    const tools = Array.from({ length: 33 }, (_, index) => `tool_${index}`);
    expect(
      MessageBlock.safeParse({
        kind: "mode_result",
        mode: "code",
        status: "ok",
        callsCount: 1,
        writesCount: 0,
        tools,
      }).success,
    ).toBe(false);
  });
});
