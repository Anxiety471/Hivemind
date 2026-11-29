import { expectLinearTime } from "@rakazo/contracts/test-timing";
import { describe, expect, it } from "vitest";
import {
  foldToolOutput,
  formatToolOutput,
  isNumericCell,
  rankTools,
  reindentJson,
  shortenOpaqueId,
  TABLE_MAX_ROWS,
  visibleToolLine,
} from "./tool-output";

const text = (value: string, tone: "normal" | "error" = "normal") => ({
  kind: "text" as const,
  text: value,
  tone,
});

describe("formatToolOutput shell envelope", () => {
  it("shows a zero-exit stdout as terminal text, without the envelope or the exit code", () => {
    const result = formatToolOutput('{"stdout":"logged work_log #1815\\n","stderr":"","code":0}');
    expect(result).toEqual({ sections: [text("logged work_log #1815")], formatted: true });
  });

  it("keeps a non-zero exit code and the stderr apart from stdout", () => {
    const result = formatToolOutput(
      '{"stdout":"partial\\n","stderr":"permission denied\\n","code":2}',
    );
    expect(result).toEqual({
      sections: [text("partial"), text("permission denied", "error")],
      exitCode: 2,
      formatted: true,
    });
  });

  it("reads exitCode as well as code and accepts stdout alone", () => {
    expect(formatToolOutput('{"stdout":"x","exitCode":1}').exitCode).toBe(1);
    expect(formatToolOutput('{"stdout":"x"}')).toEqual({ sections: [text("x")], formatted: true });
  });

  it("drops an empty silent result", () => {
    expect(formatToolOutput('{"stdout":"","stderr":"","code":0}')).toEqual({
      sections: [],
      formatted: true,
    });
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
      {
        kind: "data",
        format: "json",
        view: {
          type: "group",
          entries: [
            { key: "stdout", label: "Stdout", value: { type: "text", text: "x" } },
            {
              key: "comment",
              label: "Comment",
              value: {
                type: "group",
                entries: [{ key: "id", label: "Id", value: { type: "text", text: "c1" } }],
              },
            },
          ],
        },
      },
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
        kind: "data",
        format: "json",
        view: {
          type: "table",
          table: {
            kind: "table",
            columns: ["id", "state", "owner"],
            rows: [
              ["a1", "open", ""],
              ["b2", "", '{"name":"x"}'],
              ["c3", "done", ""],
            ],
          },
        },
      },
    ]);
  });

  it("shows a JSON array of scalars as a list", () => {
    expect(formatToolOutput("[1, 2, 3]").sections).toEqual([
      {
        kind: "data",
        format: "json",
        view: {
          type: "list",
          items: [
            { type: "number", text: "1" },
            { type: "number", text: "2" },
            { type: "number", text: "3" },
          ],
        },
      },
    ]);
  });

  it("shows a valid object as labelled, nested groups", () => {
    const result = formatToolOutput('{"ticketId":"t-9","owner":{"fullName":"Ada"},"count":2}');
    expect(result.formatted).toBe(true);
    expect(result.sections[0]).toEqual({
      kind: "data",
      format: "json",
      view: {
        type: "group",
        entries: [
          { key: "ticketId", label: "Ticket id", value: { type: "text", text: "t-9" } },
          {
            key: "owner",
            label: "Owner",
            value: {
              type: "group",
              entries: [
                { key: "fullName", label: "Full name", value: { type: "text", text: "Ada" } },
              ],
            },
          },
          { key: "count", label: "Count", value: { type: "number", text: "2" } },
        ],
      },
    });
  });

  it("keeps arrays of arrays as their compact JSON", () => {
    expect(formatToolOutput("[[1],[]]").sections[0]).toEqual({
      kind: "data",
      format: "json",
      view: { type: "raw", text: "[[1],[]]" },
    });
  });

  it("reads a truncated object that ends in an ellipsis as a partial data view", () => {
    const value = '{"comment":{"id":"cmx0p","ticketId":"t-9","body":"02:05 PH…';
    expect(formatToolOutput(value).sections[0]).toEqual({
      kind: "data",
      format: "json",
      partial: true,
      view: {
        type: "group",
        entries: [
          {
            key: "comment",
            label: "Comment",
            value: {
              type: "group",
              entries: [
                { key: "id", label: "Id", value: { type: "text", text: "cmx0p" } },
                { key: "ticketId", label: "Ticket id", value: { type: "text", text: "t-9" } },
                { key: "body", label: "Body", value: { type: "text", text: "02:05 PH" } },
              ],
            },
          },
        ],
      },
    });
  });

  it("reads a truncated array as a partial table of the objects that arrived", () => {
    const result = formatToolOutput('[{"id":"a1"},{"id":"b2"},{"id":');
    expect(result.sections[0]).toMatchObject({ kind: "data", partial: true });
    expect(JSON.stringify(result.sections[0])).toContain("b2");
    expect(JSON.stringify(result.sections[0])).not.toContain('"id":"');
  });

  it("reads a value cut right after a colon as the members before it", () => {
    expect(formatToolOutput('{"a":1,"b":…').sections[0]).toMatchObject({
      kind: "data",
      partial: true,
      view: { type: "group", entries: [{ key: "a", value: { type: "number", text: "1" } }] },
    });
  });

  it("keeps braces, commas, colons and escaped quotes inside a string value", () => {
    const value = '{"msg":"a {b} [c], d: \\"e\\" \\\\","n":1}';
    expect(JSON.parse(value)).toEqual({ msg: 'a {b} [c], d: "e" \\', n: 1 });
    expect(formatToolOutput(value).sections[0]).toEqual({
      kind: "data",
      format: "json",
      view: {
        type: "group",
        entries: [
          {
            key: "msg",
            label: "Msg",
            value: { type: "text", text: 'a {b} [c], d: "e" \\' },
          },
          { key: "n", label: "N", value: { type: "number", text: "1" } },
        ],
      },
    });
  });

  it("does not treat brace-led prose as JSON", () => {
    expect(formatToolOutput("{not json} and more…")).toEqual({
      formatted: false,
      sections: [text("{not json} and more…")],
    });
  });
});

describe("formatToolOutput YAML and TOML", () => {
  it("reads a YAML mapping as a view", () => {
    const result = formatToolOutput("name: rakazo\nhost: example.internal\nport: 3100");
    expect(result.sections).toEqual([
      {
        kind: "data",
        format: "yaml",
        view: {
          type: "group",
          entries: [
            { key: "name", label: "Name", value: { type: "text", text: "rakazo" } },
            { key: "host", label: "Host", value: { type: "text", text: "example.internal" } },
            { key: "port", label: "Port", value: { type: "number", text: "3100" } },
          ],
        },
      },
    ]);
  });

  it("reads a YAML list of mappings as a table", () => {
    const result = formatToolOutput("- id: a1\n  state: open\n- id: b2\n  state: done");
    expect(result.sections[0]).toMatchObject({
      kind: "data",
      format: "yaml",
      view: { type: "table", table: { columns: ["id", "state"] } },
    });
  });

  it("does not read a markdown list as YAML", () => {
    const result = formatToolOutput("- first item\n- second item");
    expect(result.sections[0]?.kind).toBe("markdown");
  });

  it("does not read one colon as YAML", () => {
    expect(formatToolOutput("Note: this is prose")).toEqual({
      formatted: false,
      sections: [text("Note: this is prose")],
    });
  });

  it("keeps TOML with sections for a renderer to parse", () => {
    const toml = '[server]\nhost = "127.0.0.1"\nport = 3100';
    expect(formatToolOutput(toml).sections).toEqual([{ kind: "toml", text: toml }]);
  });

  it("does not read a TOML-shaped list with prose as TOML", () => {
    expect(formatToolOutput("[note]\nthis line is prose").sections[0]?.kind).not.toBe("toml");
  });
});

describe("formatToolOutput markdown, diffs and delimited rows", () => {
  it("reads the owner's markdown report as markdown, with its timestamp kept in the text", () => {
    const report = [
      "**Keep — decision closed.**",
      "",
      "- `WAKE_SENDER_REQUIRED=1`",
      "- checked at 2026-11-29T06:08:51.403Z",
    ].join("\n");
    expect(formatToolOutput(report).sections).toEqual([{ kind: "markdown", text: report }]);
  });

  it("keeps a single asterisk as plain text", () => {
    expect(formatToolOutput("5 * 3 = 15")).toEqual({
      formatted: false,
      sections: [text("5 * 3 = 15")],
    });
  });

  it("keeps an unclosed bold span as plain text, not markdown", () => {
    expect(formatToolOutput("**Keep the decision").sections[0]?.kind).toBe("text");
  });

  it("keeps a fenced block whose fence is cut short, to the end of the text", () => {
    expect(formatToolOutput("Here:\n```ts\nconst a = 1;\nconst b = ").sections).toEqual([
      text("Here:"),
      { kind: "markdown", text: "```ts\nconst a = 1;\nconst b = " },
    ]);
  });

  it("reads a Mermaid flowchart as a diagram fence", () => {
    const flow = "flowchart LR\n  A[Start] --> B[Done]";
    expect(formatToolOutput(flow).sections).toEqual([
      { kind: "markdown", text: "```mermaid\nflowchart LR\n  A[Start] --> B[Done]\n```" },
    ]);
  });

  it("does not read prose that starts with the word graph as Mermaid", () => {
    expect(formatToolOutput("graph of users\nsecond line").sections[0]?.kind).toBe("text");
  });

  it("reads a unified diff with each line's kind", () => {
    const diff = [
      "diff --git a/x.ts b/x.ts",
      "--- a/x.ts",
      "+++ b/x.ts",
      "@@ -1,2 +1,2 @@",
      " keep",
      "-old line",
      "+new line",
    ].join("\n");
    expect(formatToolOutput(diff).sections).toEqual([
      {
        kind: "diff",
        lines: [
          { kind: "meta", text: "diff --git a/x.ts b/x.ts" },
          { kind: "meta", text: "--- a/x.ts" },
          { kind: "meta", text: "+++ b/x.ts" },
          { kind: "hunk", text: "@@ -1,2 +1,2 @@" },
          { kind: "context", text: " keep" },
          { kind: "remove", text: "-old line" },
          { kind: "add", text: "+new line" },
        ],
      },
    ]);
  });

  it("reads a quoted CSV with a header row as a table", () => {
    const csv = 'id,name,note\n1,"Ada, Lovelace","said ""hi"""\n2,Grace,plain';
    expect(formatToolOutput(csv).sections).toEqual([
      {
        kind: "table",
        columns: ["id", "name", "note"],
        rows: [
          ["1", "Ada, Lovelace", 'said "hi"'],
          ["2", "Grace", "plain"],
        ],
      },
    ]);
  });

  it("reads TSV as a table", () => {
    expect(formatToolOutput("id\tstate\n1\topen\n2\tdone").sections).toEqual([
      {
        kind: "table",
        columns: ["id", "state"],
        rows: [
          ["1", "open"],
          ["2", "done"],
        ],
      },
    ]);
  });

  it("keeps HTML as escaped text", () => {
    expect(formatToolOutput("<script>alert(1)</script>").sections).toEqual([
      text("<script>alert(1)</script>"),
    ]);
  });

  it("reads a markdown table as a table", () => {
    const md = "Results:\n| id | state |\n|---|---|\n| 1 | open |\n| 2 | done |";
    expect(formatToolOutput(md).sections).toEqual([
      text("Results:"),
      {
        kind: "table",
        columns: ["id", "state"],
        rows: [
          ["1", "open"],
          ["2", "done"],
        ],
      },
    ]);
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
      formatted: false,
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
      formatted: false,
      sections: [text("created the draft")],
    });
  });

  it("keeps the lines of multi-line text", () => {
    expect(formatToolOutput("first\n  second\n\nfourth").sections).toEqual([
      text("first\n  second\n\nfourth"),
    ]);
  });

  it("returns no sections for empty text", () => {
    expect(formatToolOutput("")).toEqual({ formatted: false, sections: [] });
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

describe("formatToolOutput on hostile input", () => {
  it("reads long runs of brackets, dashes and tabs in linear time", () => {
    expectLinearTime(() => {
      formatToolOutput(`${"[".repeat(50_000)}](`);
      formatToolOutput(`${"- ".repeat(20_000)}\t`);
      formatToolOutput(`pie${"\t".repeat(50_000)}x`);
      formatToolOutput(`flowchart${" ".repeat(50_000)}x\ny`);
    });
  });
});

describe("visibleToolLine", () => {
  const tools = Array.from({ length: 12 }, (_, index) => ({
    name: `tool_${index}`,
    count: 12 - index,
  }));

  it("shows the top eight tools by count when collapsed", () => {
    expect(visibleToolLine(tools, undefined, false).map((tool) => tool.name)).toEqual(
      tools.slice(0, 8).map((tool) => tool.name),
    );
  });

  it("keeps the failed tool visible even when it sits outside the top eight", () => {
    const shown = visibleToolLine(tools, "tool_10", false).map((tool) => tool.name);
    expect(shown).toHaveLength(9);
    expect(shown.at(-1)).toBe("tool_10");
  });

  it("shows every tool when expanded", () => {
    expect(visibleToolLine(tools, undefined, true)).toHaveLength(12);
  });
});

describe("JSON Lines output", () => {
  const ownerShape = [
    '[{"n":"file-a.pdf","id":"cmx0example0000000000001","size":35136428,"folder":"bf_0000000000000000000000000001"},{"n":"file-b.docx","id":"cmx0example0000000000002","size":22427387,"folder":"bf_0000000000000000000000000002"}, …]',
    '["file-c.pdf","file-d.docx","file-e.pdf","file-f.docx", …]',
  ].join("\n");

  it("reads each line as its own value, with a truncation marker taken off", () => {
    const result = formatToolOutput(ownerShape);
    expect(result.formatted).toBe(true);
    expect(result.sections).toEqual([
      {
        kind: "values",
        items: [
          {
            type: "table",
            table: expect.objectContaining({
              kind: "table",
              columns: ["n", "id", "size", "folder"],
            }),
          },
          {
            type: "list",
            items: [
              { type: "text", text: "file-c.pdf" },
              { type: "text", text: "file-d.docx" },
              { type: "text", text: "file-e.pdf" },
              { type: "text", text: "file-f.docx" },
            ],
          },
        ],
      },
    ]);
  });

  it("marks the size column so its byte counts draw as sizes", () => {
    const [section] = formatToolOutput(ownerShape).sections;
    const table =
      section?.kind === "values" && section.items[0]?.type === "table"
        ? section.items[0].table
        : undefined;
    expect(table?.sizeColumns).toEqual([2]);
  });

  it("keeps JSON Lines off when one line is not a JSON value, and keeps that line as text", () => {
    const result = formatToolOutput('["a","b"]\n{"id":"c3",\nthis line is prose');
    expect(result.sections.map((section) => section.kind)).not.toContain("values");
    expect(JSON.stringify(result.sections)).toContain("this line is prose");
  });

  it("leaves a single JSON value on its own path", () => {
    expect(formatToolOutput('["a","b"]').sections[0]?.kind).toBe("data");
  });

  it("keeps a line that is a number or a string out of JSON Lines", () => {
    expect(formatToolOutput('1\n"two"').sections[0]?.kind).not.toBe("values");
  });

  it("reads long cut-off lines in linear time", () => {
    expectLinearTime(() => {
      formatToolOutput(`[1,2]\n${"[ ".repeat(20_000)}…${" ".repeat(50_000)}]`);
    });
  });
});
