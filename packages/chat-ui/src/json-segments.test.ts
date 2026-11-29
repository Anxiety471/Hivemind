import { expectLinearTime } from "@rakazo/contracts/test-timing";
import { describe, expect, it } from "vitest";
import { jsonSegments } from "./json-segments";
import { formatToolOutput } from "./tool-output";

const NOTE = "Sent to Engineer Bot · Software. Delivery is async; a reply wakes you later.";
const bot = (id: string, name: string) => JSON.stringify({ ok: true, botId: id, name, note: NOTE });
/** Three results printed with one console.log(a, b, c): one line, joined by spaces. */
const ONE_LINE = [
  bot("cmx0example0000000000001", "Engineer Bot · Software"),
  bot("cmx0example0000000000002", "Engineer Bot · Research"),
  bot("cmx0example0000000000003", "Engineer Bot · Review"),
].join(" ");

function kinds(sections: { kind: string }[]): string[] {
  return sections.map((section) => section.kind);
}

describe("formatToolOutput on console output that joins JSON values on one line", () => {
  it("reads three objects back to back as three data views", () => {
    const result = formatToolOutput(ONE_LINE);
    expect(result.formatted).toBe(true);
    expect(kinds(result.sections)).toEqual(["data", "data", "data"]);
    const first = result.sections[0];
    expect(first).toMatchObject({
      kind: "data",
      format: "json",
      view: {
        type: "group",
        entries: [
          { key: "ok", label: "Ok", value: { type: "boolean", value: true } },
          { key: "botId", label: "Bot id", value: { type: "text" } },
          { key: "name", label: "Name", value: { type: "text", text: "Engineer Bot · Software" } },
          { key: "note", label: "Note", value: { type: "text", text: NOTE } },
        ],
      },
    });
    expect(first).not.toHaveProperty("partial");
  });

  it("reads the line cut mid-string as complete values plus a partial one", () => {
    const cut = ONE_LINE.slice(0, 250);
    const result = formatToolOutput(cut);
    expect(result.formatted).toBe(true);
    expect(kinds(result.sections)).toEqual(["data", "data"]);
    const last = result.sections[1];
    expect(last).toMatchObject({ kind: "data", partial: true });
    expect(JSON.stringify(last)).toContain("cmx0example0000000000002");
  });

  it("reads the same cut line with its ellipsis as the same partial view", () => {
    const plain = formatToolOutput(ONE_LINE.slice(0, 250));
    const withEllipsis = formatToolOutput(`${ONE_LINE.slice(0, 250)}…`);
    expect(withEllipsis).toEqual(plain);
  });

  it("reads a line cut right after a key as the members before it", () => {
    const second = ONE_LINE.indexOf("cmx0example0000000000002");
    const cut = ONE_LINE.slice(0, ONE_LINE.indexOf('"note"', second) + '"note"'.length);
    const result = formatToolOutput(cut);
    expect(kinds(result.sections)).toEqual(["data", "data"]);
    expect(result.sections[1]).toMatchObject({
      kind: "data",
      partial: true,
      view: { type: "group", entries: [{ key: "ok" }, { key: "botId" }, { key: "name" }] },
    });
  });

  it("reads a line cut inside an escape as the text before the escape", () => {
    const cut = `${bot("cmx0example0000000000001", "x")} {"name":"caf\\u00`;
    const result = formatToolOutput(cut);
    expect(kinds(result.sections)).toEqual(["data", "data"]);
    expect(result.sections[1]).toMatchObject({ partial: true });
    expect(JSON.stringify(result.sections[1])).not.toContain("\\u00");
  });
});

describe("jsonSegments", () => {
  it("keeps the prose around values and drops whitespace between them", () => {
    const segments = jsonSegments(`${bot("cmx0example0000000000001", "A")}\nDone in 2 seconds.`);
    expect(segments?.map((segment) => segment.kind)).toEqual(["json", "text"]);
    expect(segments?.at(-1)).toEqual({ kind: "text", text: "Done in 2 seconds." });
  });

  it("reads JSON after a label and prose before a value", () => {
    const segments = jsonSegments(`Result: {"ok":true,"n":2} and then more`);
    expect(segments).toEqual([
      { kind: "text", text: "Result:" },
      { kind: "json", value: { ok: true, n: 2 }, partial: false },
      { kind: "text", text: "and then more" },
    ]);
  });

  it("reads a JSON value with a prose line after it as a data view and text", () => {
    const result = formatToolOutput(`${bot("cmx0example0000000000001", "A")}\nDone in 2 seconds.`);
    expect(kinds(result.sections)).toEqual(["data", "text"]);
    expect(result.sections[1]).toEqual({
      kind: "text",
      text: "Done in 2 seconds.",
      tone: "normal",
    });
  });

  it("keeps a table beside a JSON value as a table", () => {
    const result = formatToolOutput(
      `id | name | state\n1 | a | open\n${bot("cmx0example0000000000001", "A")}`,
    );
    expect(kinds(result.sections)).toEqual(["table", "data"]);
  });

  it("keeps braces in passing prose as text", () => {
    for (const prose of [
      "Use {} to start an empty set.",
      "Set {a, b} to continue, then press enter.",
      "The pattern {x} stands for a name, and [1, 2] for a range.",
    ]) {
      expect(jsonSegments(prose)).toBeUndefined();
      const result = formatToolOutput(prose);
      expect(result.formatted).toBe(false);
      expect(kinds(result.sections)).toEqual(["text"]);
    }
  });

  it("keeps a code snippet with braces as text", () => {
    const code = [
      "function total(items) {",
      "  return items.map((item) => { return item.price; });",
      "}",
      'if (ready) { console.log("done") }',
    ].join("\n");
    expect(jsonSegments(code)).toBeUndefined();
    expect(kinds(formatToolOutput(code).sections)).toEqual(["text"]);
  });

  it("stops after its value limit and leaves the rest as text", () => {
    const many = Array.from({ length: 80 }, (_, index) => `{"n":${index}}`).join(" ");
    const segments = jsonSegments(many) ?? [];
    expect(segments.filter((segment) => segment.kind === "json")).toHaveLength(60);
    expect(segments.at(-1)?.kind).toBe("text");
  });

  it("reads long hostile input in linear time", () => {
    expectLinearTime(() => {
      jsonSegments(`${"{".repeat(50_000)}x`);
      jsonSegments(`${'{"a":'.repeat(20_000)}`);
      jsonSegments(`${"[".repeat(40_000)}]${"}".repeat(40_000)}`);
      jsonSegments(`${'{"a":1} x '.repeat(4_000)}`);
      jsonSegments(`${'{"a":"'.repeat(15_000)}\\`);
    });
  });
});
