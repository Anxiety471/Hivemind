import { describe, expect, it } from "vitest";
import { foldToolOutput, formatToolOutput, reindentJson } from "./tool-output";

describe("formatToolOutput shell envelope", () => {
  it("shows a zero-exit stdout as terminal text, without the envelope or the exit code", () => {
    const result = formatToolOutput('{"stdout":"logged work_log #1815\\n","stderr":"","code":0}');
    expect(result).toEqual({ sections: [{ text: "logged work_log #1815", tone: "normal" }] });
  });

  it("keeps a non-zero exit code and the stderr apart from stdout", () => {
    const result = formatToolOutput(
      '{"stdout":"partial\\n","stderr":"permission denied\\n","code":2}',
    );
    expect(result).toEqual({
      sections: [
        { text: "partial", tone: "normal" },
        { text: "permission denied", tone: "error" },
      ],
      exitCode: 2,
    });
  });

  it("reads exitCode as well as code and accepts stdout alone", () => {
    expect(formatToolOutput('{"stdout":"x","exitCode":1}').exitCode).toBe(1);
    expect(formatToolOutput('{"stdout":"x"}')).toEqual({
      sections: [{ text: "x", tone: "normal" }],
    });
  });

  it("drops an empty silent result", () => {
    expect(formatToolOutput('{"stdout":"","stderr":"","code":0}')).toEqual({ sections: [] });
  });

  it("treats an object with other keys as JSON, not a shell envelope", () => {
    const result = formatToolOutput('{"stdout":"x","comment":{"id":"c1"}}');
    expect(result.exitCode).toBeUndefined();
    expect(result.sections[0]?.text).toBe(
      '{\n  "stdout": "x",\n  "comment": {\n    "id": "c1"\n  }\n}',
    );
  });
});

describe("formatToolOutput JSON", () => {
  it("pretty-prints a valid object with two-space indentation", () => {
    expect(formatToolOutput('{"fileId":"file-1","count":2}').sections).toEqual([
      { text: '{\n  "fileId": "file-1",\n  "count": 2\n}', tone: "normal" },
    ]);
  });

  it("pretty-prints a valid array and keeps empty containers on one line", () => {
    expect(formatToolOutput('[{"a":[]},{}]').sections[0]?.text).toBe(
      '[\n  {\n    "a": []\n  },\n  {}\n]',
    );
  });

  it("indents a truncated object that ends in an ellipsis", () => {
    const text = '{"comment":{"id":"cmx0p","ticketId":"t-9","body":"02:05 PH…';
    expect(formatToolOutput(text).sections[0]?.text).toBe(
      '{\n  "comment": {\n    "id": "cmx0p",\n    "ticketId": "t-9",\n    "body": "02:05 PH…',
    );
  });

  it("indents a truncated value cut right after a colon", () => {
    expect(formatToolOutput('{"a":1,"b":…').sections[0]?.text).toBe('{\n  "a": 1,\n  "b": …');
  });

  it("leaves braces, commas, colons and escaped quotes inside strings alone", () => {
    const text = '{"msg":"a {b} [c], d: \\"e\\" \\\\","n":1}';
    expect(JSON.parse(text)).toEqual({ msg: 'a {b} [c], d: "e" \\', n: 1 });
    expect(formatToolOutput(text).sections[0]?.text).toBe(
      '{\n  "msg": "a {b} [c], d: \\"e\\" \\\\",\n  "n": 1\n}',
    );
  });

  it("does not treat brace-led prose as JSON", () => {
    expect(formatToolOutput("{not json} and more…")).toEqual({
      sections: [{ text: "{not json} and more…", tone: "normal" }],
    });
  });
});

describe("formatToolOutput plain text", () => {
  it("returns single-line text as is", () => {
    expect(formatToolOutput("created the draft")).toEqual({
      sections: [{ text: "created the draft", tone: "normal" }],
    });
  });

  it("keeps the lines of multi-line text", () => {
    expect(formatToolOutput("first\n  second\n\nfourth").sections).toEqual([
      { text: "first\n  second\n\nfourth", tone: "normal" },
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
    const sections = [{ text: lines(8), tone: "normal" as const }];
    expect(foldToolOutput(sections, 8)).toEqual({ sections, folded: false });
  });

  it("keeps the first lines and reports that it folded", () => {
    const result = foldToolOutput([{ text: lines(12), tone: "normal" }], 8);
    expect(result.folded).toBe(true);
    expect(result.sections[0]?.text.split("\n")).toHaveLength(8);
    expect(result.sections[0]?.text.endsWith("line 8")).toBe(true);
  });

  it("counts lines across stdout and stderr", () => {
    const result = foldToolOutput(
      [
        { text: lines(6), tone: "normal" },
        { text: lines(4), tone: "error" },
      ],
      8,
    );
    expect(result.folded).toBe(true);
    expect(result.sections).toEqual([
      { text: lines(6), tone: "normal" },
      { text: "line 1\nline 2", tone: "error" },
    ]);
  });
});

describe("reindentJson", () => {
  it("indents nested containers by two spaces per level", () => {
    expect(reindentJson('{"a":{"b":[1,2]}}')).toBe(
      '{\n  "a": {\n    "b": [\n      1,\n      2\n    ]\n  }\n}',
    );
  });
});
