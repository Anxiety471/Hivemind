import { expectLinearTime } from "@rakazo/contracts/test-timing";
import { describe, expect, it } from "vitest";
import { formatToolError, wrapSignature } from "./tool-error";
import { formatToolOutput } from "./tool-output";

const owner =
  "Error: Bot Alpha does not cover this subject; Bot Beta does. Message Bot Beta instead. Nothing was sent.\n" +
  'Expected: codemode.message_bot({ bot_id?: string; confirm_name?: string; message: string; files?: Array<string>; intent: "request" | "result" | "question" | "status" | "fyi" }) => JSON. Call codemode.describe({ name: "message_bot" }) for full description and schema.';

describe("formatToolError", () => {
  it("drops the leading name, keeps the sentences first, and folds the call signature out", () => {
    const view = formatToolError(owner);
    expect(view.message).toBe(
      "Bot Alpha does not cover this subject; Bot Beta does. Message Bot Beta instead. Nothing was sent.",
    );
    expect(view.signature?.[0]).toBe("codemode.message_bot({ bot_id?: string;");
    expect(view.signature?.[1]).toBe("  confirm_name?: string;");
    expect(view.signature?.at(-1)).toBe(
      '  intent: "request" | "result" | "question" | "status" | "fyi" }) => JSON.',
    );
    expect(view.hint).toBe(
      'Call codemode.describe({ name: "message_bot" }) for full description and schema.',
    );
  });

  it("keeps an error without a signature as one plain message", () => {
    expect(formatToolError("Error: the ticket was not found")).toEqual({
      message: "the ticket was not found",
    });
  });

  it("keeps a stack trace's lines as code, under its first line", () => {
    const view = formatToolError(
      "TypeError: cannot read a property\n    at readTicket (ticket.js:12:3)\n    at run (run.js:40:9)",
    );
    expect(view.message).toBe("TypeError: cannot read a property");
    expect(view.trace).toEqual(["    at readTicket (ticket.js:12:3)", "    at run (run.js:40:9)"]);
    expect(view.signature).toBeUndefined();
  });

  it("does not split an error whose Expected is prose rather than a call", () => {
    expect(formatToolError("Expected: a number, got text").signature).toBeUndefined();
  });
});

describe("wrapSignature", () => {
  it("breaks at the semicolons and commas inside its braces, not inside generics", () => {
    expect(wrapSignature("f({ a: string; b: Array<string, number> }) => JSON")).toEqual([
      "f({ a: string;",
      "  b: Array<string, number> }) => JSON",
    ]);
  });

  it("leaves a signature with no braces on one line", () => {
    expect(wrapSignature("f(a: string, b: number) => JSON")).toEqual([
      "f(a: string, b: number) => JSON",
    ]);
  });
});

describe("labeled JSON output", () => {
  it("draws a label and its JSON value as a key and its value", () => {
    expect(formatToolOutput('MEM fix: {"ok":true}').sections).toEqual([
      {
        kind: "labeled",
        entries: [
          {
            label: "MEM fix",
            view: {
              type: "group",
              entries: [{ key: "ok", label: "Ok", value: { type: "boolean", value: true } }],
            },
          },
        ],
      },
    ]);
  });

  it("draws several labeled lines as one entry each", () => {
    const result = formatToolOutput('step one: {"ok":true}\nstep two: [1, 2]');
    expect(result.sections[0]).toMatchObject({ kind: "labeled" });
    expect((result.sections[0] as { entries: unknown[] }).entries).toHaveLength(2);
  });

  it("does not read a URL with a colon as a label", () => {
    expect(formatToolOutput('https://example.com/x: {"ok":true}').sections[0]?.kind).not.toBe(
      "labeled",
    );
  });

  it("does not read prose with a colon as labeled JSON", () => {
    expect(formatToolOutput("Note: this is prose").sections[0]?.kind).toBe("text");
    expect(formatToolOutput('Note: {"not": closed').sections[0]?.kind).not.toBe("labeled");
  });

  it("keeps labeled output in the same group when only some lines match", () => {
    expect(formatToolOutput('MEM fix: {"ok":true}\nand more prose').sections[0]?.kind).not.toBe(
      "labeled",
    );
  });
});

describe("formatToolError on hostile input", () => {
  it("reads long runs of whitespace, parentheses and arrows in linear time", () => {
    expectLinearTime(() => {
      formatToolError(`Bad.\nExpected: codemode.a(${"\t".repeat(50_000)}`);
      formatToolError(`Bad.\nExpected: codemode.a(${")=>!".repeat(20_000)}`);
      formatToolError(`Bad.\nExpected: codemode.a({ x: 1 })${" ".repeat(50_000)}Call codemode.b(`);
    });
  });
});
