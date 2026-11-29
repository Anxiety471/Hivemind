import { describe, expect, it } from "vitest";
import {
  foldToolOutput,
  formatToolOutput,
  isNumericCell,
  rankTools,
  reindentJson,
  shortenOpaqueId,
  TABLE_MAX_ROWS,
} from "./tool-output";

const text = (value: string, tone: "normal" | "error" = "normal") => ({
  kind: "text" as const,
  text: value,
  tone,
});

describe("formatToolOutput shell envelope", () => {
  it("shows a zero-exit stdout as terminal text, without the envelope or the exit code", () => {
    const result = formatToolOutput('{"stdout":"logged work_log #1815\\n","stderr":"","code":0}');
    expect(result).toEqual({ sections: [text("logged work_log #1815")] });
  });

  it("keeps a non-zero exit code and the stderr apart from stdout", () => {
    const result = formatToolOutput(
      '{"stdout":"partial\\n","stderr":"permission denied\\n","code":2}',
    );
    expect(result).toEqual({
      sections: [text("partial"), text("permission denied", "error")],
      exitCode: 2,
    });
  });

  it("reads exitCode as well as code and accepts stdout alone", () => {
    expect(formatToolOutput('{"stdout":"x","exitCode":1}').exitCode).toBe(1);
    expect(formatToolOutput('{"stdout":"x"}')).toEqual({ sections: [text("x")] });
  });

  it("drops an empty silent result", () => {
    expect(formatToolOutput('{"stdout":"","stderr":"","code":0}')).toEqual({ sections: [] });
  });

  it("shows a table in a shell result's stdout as a table", () => {
    const result = formatToolOutput(
      '{"stdout":"id | state\\n--- | ---\\n1 | open\\n2 | closed\\n","stderr":"","code":0}',
    );
    expect(result.sections).toEqual([
      {
        kind: "table",
        columns: ["id", "state"],
        rows: [
          ["1", "open"],
          ["2", "closed"],
        ],
      },
    ]);
  });

  it("treats an object with other keys as JSON, not a shell envelope", () => {
    const result = formatToolOutput('{"stdout":"x","comment":{"id":"c1"}}');
    expect(result.exitCode).toBeUndefined();
    expect(result.sections).toEqual([
      text('{\n  "stdout": "x",\n  "comment": {\n    "id": "c1"\n  }\n}'),
    ]);
  });
});

describe("formatToolOutput JSON", () => {
  it("shows a JSON array of objects as a table over the union of their keys", () => {
    const result = formatToolOutput(
      '[{"id":"a1","state":"open"},{"id":"b2","owner":{"name":"x"}},{"state":"done","id":"c3"}]',
    );
    expect(result.sections).toEqual([
      {
        kind: "table",
        columns: ["id", "state", "owner"],
        rows: [
          ["a1", "open", ""],
          ["b2", "", '{"name":"x"}'],
          ["c3", "done", ""],
        ],
      },
    ]);
  });

  it("keeps a JSON array of scalars as JSON text", () => {
    expect(formatToolOutput("[1, 2, 3]").sections).toEqual([text("[\n  1,\n  2,\n  3\n]")]);
  });

  it("pretty-prints a valid object with two-space indentation", () => {
    expect(formatToolOutput('{"fileId":"file-1","count":2}').sections).toEqual([
      text('{\n  "fileId": "file-1",\n  "count": 2\n}'),
    ]);
  });

  it("pretty-prints a valid array of arrays and keeps empty containers on one line", () => {
    expect(formatToolOutput("[[1],[]]").sections[0]).toEqual(text("[\n  [\n    1\n  ],\n  []\n]"));
  });

  it("indents a truncated object that ends in an ellipsis", () => {
    const value = '{"comment":{"id":"cmx0p","ticketId":"t-9","body":"02:05 PH…';
    expect(formatToolOutput(value).sections[0]).toEqual(
      text('{\n  "comment": {\n    "id": "cmx0p",\n    "ticketId": "t-9",\n    "body": "02:05 PH…'),
    );
  });

  it("keeps a truncated array as JSON text, not a table", () => {
    const result = formatToolOutput('[{"id":"a1"},{"id":"b2"},{"id":');
    expect(result.sections[0]?.kind).toBe("text");
  });

  it("indents a truncated value cut right after a colon", () => {
    expect(formatToolOutput('{"a":1,"b":…').sections[0]).toEqual(text('{\n  "a": 1,\n  "b": …'));
  });

  it("leaves braces, commas, colons and escaped quotes inside strings alone", () => {
    const value = '{"msg":"a {b} [c], d: \\"e\\" \\\\","n":1}';
    expect(JSON.parse(value)).toEqual({ msg: 'a {b} [c], d: "e" \\', n: 1 });
    expect(formatToolOutput(value).sections[0]).toEqual(
      text('{\n  "msg": "a {b} [c], d: \\"e\\" \\\\",\n  "n": 1\n}'),
    );
  });

  it("does not treat brace-led prose as JSON", () => {
    expect(formatToolOutput("{not json} and more…")).toEqual({
      sections: [text("{not json} and more…")],
    });
  });
});

describe("formatToolOutput pipe rows", () => {
  it("reads a plain pipe table as columns without names", () => {
    expect(formatToolOutput("a | b | c\nd | e | f").sections).toEqual([
      {
        kind: "table",
        columns: ["", "", ""],
        rows: [
          ["a", "b", "c"],
          ["d", "e", "f"],
        ],
      },
    ]);
  });

  it("names a column whose cells all read key: value with one key", () => {
    const output = [
      "TASK-484 | doing | decision: none | owner: cmw1 | comments: 2",
      "TASK-486 | doing | decision: none | owner: cmw2 | comments: 10",
    ].join("\n");
    expect(formatToolOutput(output).sections).toEqual([
      {
        kind: "table",
        columns: ["", "", "decision", "owner", "comments"],
        rows: [
          ["TASK-484", "doing", "none", "cmw1", "2"],
          ["TASK-486", "doing", "none", "cmw2", "10"],
        ],
      },
    ]);
  });

  it("uses a markdown header row above its divider as the column names", () => {
    const output = ["| id | state |", "|---|:---:|", "| 1 | open |", "| 2 | closed |"].join("\n");
    expect(formatToolOutput(output).sections).toEqual([
      {
        kind: "table",
        columns: ["id", "state"],
        rows: [
          ["1", "open"],
          ["2", "closed"],
        ],
      },
    ]);
  });

  it("keeps ragged rows as text", () => {
    const output = "a | b | c\nd | e\nf | g | h";
    expect(formatToolOutput(output).sections).toEqual([text(output)]);
  });

  it("keeps a single line with pipes as text", () => {
    expect(formatToolOutput("usage: tool | other")).toEqual({
      sections: [text("usage: tool | other")],
    });
  });

  it("keeps the text around a table as text", () => {
    const output = ["Found two tickets:", "1 | open", "2 | closed", "Done."].join("\n");
    expect(formatToolOutput(output).sections).toEqual([
      text("Found two tickets:"),
      {
        kind: "table",
        columns: ["", ""],
        rows: [
          ["1", "open"],
          ["2", "closed"],
        ],
      },
      text("Done."),
    ]);
  });

  it("caps a long table and says how many rows it left out", () => {
    const rows = Array.from({ length: TABLE_MAX_ROWS + 5 }, (_, index) => `${index} | x`);
    const [section] = formatToolOutput(rows.join("\n")).sections;
    expect(section).toMatchObject({ kind: "table", totalRows: TABLE_MAX_ROWS + 5 });
    expect(section?.kind === "table" ? section.rows.length : 0).toBe(TABLE_MAX_ROWS);
  });

  it("plain text is returned as is", () => {
    expect(formatToolOutput("created the draft")).toEqual({
      sections: [text("created the draft")],
    });
  });

  it("keeps the lines of multi-line text", () => {
    expect(formatToolOutput("first\n  second\n\nfourth").sections).toEqual([
      text("first\n  second\n\nfourth"),
    ]);
  });

  it("returns no sections for empty text", () => {
    expect(formatToolOutput("")).toEqual({ sections: [] });
  });
});

describe("foldToolOutput", () => {
  const lines = (count: number) =>
    Array.from({ length: count }, (_, index) => `line ${index + 1}`).join("\n");

  it("keeps everything when the output fits", () => {
    const sections = [text(lines(8))];
    expect(foldToolOutput(sections, 8)).toEqual({ sections, folded: false });
  });

  it("keeps the first lines and reports that it folded", () => {
    const result = foldToolOutput([text(lines(12))], 8);
    expect(result.folded).toBe(true);
    expect(result.sections[0]).toMatchObject({ kind: "text" });
    expect(
      result.sections[0]?.kind === "text" ? result.sections[0].text.split("\n") : [],
    ).toHaveLength(8);
  });

  it("counts lines across stdout and stderr", () => {
    const result = foldToolOutput([text(lines(6)), text(lines(4), "error")], 8);
    expect(result.folded).toBe(true);
    expect(result.sections).toEqual([text(lines(6)), text("line 1\nline 2", "error")]);
  });

  it("folds a table by its rows and keeps the header", () => {
    const table = {
      kind: "table" as const,
      columns: ["id"],
      rows: Array.from({ length: 12 }, (_, index) => [`r${index}`]),
    };
    const result = foldToolOutput([table], 8);
    expect(result.folded).toBe(true);
    expect(result.sections).toEqual([{ ...table, rows: table.rows.slice(0, 7) }]);
  });
});

describe("shortenOpaqueId", () => {
  it("shortens a long id with letters and digits to its first and last characters", () => {
    expect(shortenOpaqueId("cmwdd554dyp97k8o9jiw4pruf")).toBe("cmwdd5…pruf");
  });

  it("leaves words, short tokens and ids with spaces alone", () => {
    expect(shortenOpaqueId("decisionnonedecisionnone")).toBeUndefined();
    expect(shortenOpaqueId("cmwdd554")).toBeUndefined();
    expect(shortenOpaqueId("two words cmwdd554dyp97k8o9")).toBeUndefined();
  });
});

describe("isNumericCell", () => {
  it("accepts plain numbers only", () => {
    expect(isNumericCell("10")).toBe(true);
    expect(isNumericCell("-3.5")).toBe(true);
    expect(isNumericCell("10 min")).toBe(false);
  });
});

describe("reindentJson", () => {
  it("indents nested containers by two spaces per level", () => {
    expect(reindentJson('{"a":{"b":[1,2]}}')).toBe(
      '{\n  "a": {\n    "b": [\n      1,\n      2\n    ]\n  }\n}',
    );
  });
});

describe("rankTools", () => {
  it("orders tools by calls, keeping first-call order among equal counts", () => {
    expect(rankTools(["shell", "ticket_get", "memory", "web"], [1, 6, 3, 3])).toEqual([
      { name: "ticket_get", count: 6 },
      { name: "memory", count: 3 },
      { name: "web", count: 3 },
      { name: "shell", count: 1 },
    ]);
  });

  it("counts each tool once when the receipt has no counts", () => {
    expect(rankTools(["b", "a"])).toEqual([
      { name: "b", count: 1 },
      { name: "a", count: 1 },
    ]);
  });
});
