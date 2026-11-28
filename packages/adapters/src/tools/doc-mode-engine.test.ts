import { ClientError } from "@rakazo/core";
import { describe, expect, it } from "vitest";
import {
  checkDocumentContent,
  countDocumentTables,
  defaultDocumentName,
  documentFormatOfFile,
  documentHeadings,
  exportTargetsFor,
  fillTemplateText,
  inspectDocumentText,
  isTextDocumentFormat,
  mergeDocumentChecks,
  parseDocumentEdits,
  parseDocumentRules,
  parseDocumentVariables,
  parseDocutilVerdict,
  patchDocumentText,
  templateTagsOf,
  withDocumentExtension,
} from "./doc-mode-engine.js";

const REPORT = [
  "# Quarterly Report",
  "",
  "Revenue grew in every region.",
  "",
  "## Findings",
  "",
  "Old body.",
  "",
  "## Next Steps",
  "",
  "Ship the fix.",
].join("\n");

describe("inspectDocumentText", () => {
  it("lists headings with their levels and lines", () => {
    expect(documentHeadings(REPORT)).toEqual([
      { level: 1, text: "Quarterly Report", line: 1 },
      { level: 2, text: "Findings", line: 5 },
      { level: 2, text: "Next Steps", line: 9 },
    ]);
  });

  it("reads Typst headings and ignores assignments", () => {
    const typst = ["= Report", "", "== Findings", "", "#let total = 12"].join("\n");
    expect(documentHeadings(typst)).toEqual([
      { level: 1, text: "Report", line: 1 },
      { level: 2, text: "Findings", line: 3 },
    ]);
  });

  it("counts words, characters, tables and template tags", () => {
    const source = [
      "# Invoice",
      "",
      "| Item | Price |",
      "| --- | --- |",
      "| Hosting | 20 |",
      "",
      "Thanks, {{client}}.",
    ].join("\n");
    const outline = inspectDocumentText(source, "markdown");
    expect(outline.headings).toEqual([{ level: 1, text: "Invoice", line: 1 }]);
    expect(outline.tableCount).toBe(1);
    expect(outline.templateTags).toEqual(["client"]);
    expect(outline.charCount).toBe(source.length);
    expect(outline.wordCount).toBeGreaterThan(5);
    expect(outline.preview.startsWith("# Invoice")).toBe(true);
  });

  it("counts the tables a format writes", () => {
    expect(countDocumentTables('before <table class="x"></table> after', "html")).toBe(1);
    expect(countDocumentTables("before <table></table> after", "markdown")).toBe(0);
    expect(countDocumentTables("#table(columns: 2)[a][b]", "typst")).toBe(1);
  });

  it("cuts a long preview", () => {
    const outline = inspectDocumentText("word ".repeat(200), "markdown");
    expect(outline.preview.length).toBeLessThanOrEqual(281);
    expect(outline.preview.endsWith("…")).toBe(true);
  });
});

describe("patchDocumentText", () => {
  it("replaces a section body and keeps its heading", () => {
    const patched = patchDocumentText(REPORT, [
      { op: "replace_section", heading: "findings", content: "New body." },
    ]);
    expect(patched.appliedCount).toBe(1);
    expect(patched.content).toContain("## Findings\n\nNew body.\n\n## Next Steps");
    expect(patched.content).not.toContain("Old body.");
  });

  it("matches a Typst section by its heading text", () => {
    const typst = "= Report\n\n== Findings\n\n=: old\n\n== Risks\n\ntail";
    const patched = patchDocumentText(typst, [
      { op: "replace_section", heading: "Findings", content: "new" },
    ]);
    expect(patched.content).toBe("= Report\n\n== Findings\n\nnew\n\n== Risks\n\ntail");
  });

  it("inserts text at the end of a section", () => {
    const patched = patchDocumentText(REPORT, [
      { op: "insert_after_section", heading: "Findings", content: "Extra detail." },
    ]);
    expect(patched.content).toContain("Old body.\n\nExtra detail.\n\n## Next Steps");
  });

  it("appends a new section at the end of the document", () => {
    const patched = patchDocumentText(REPORT, [
      { op: "append_section", heading: "Risks", content: "One risk." },
    ]);
    expect(patched.content.endsWith("## Risks\n\nOne risk.")).toBe(true);
  });

  it("replaces every exact occurrence of a text", () => {
    const patched = patchDocumentText(REPORT, [
      { op: "replace_text", find: "Revenue grew in every region.", content: "Revenue doubled." },
    ]);
    expect(patched.content).toContain("Revenue doubled.");
    expect(patched.content).not.toContain("Revenue grew");
    const replaced = patchDocumentText("Say hello. Say hello again.", [
      { op: "replace_text", find: "hello", content: "bye" },
    ]);
    expect(replaced.content).toBe("Say bye. Say bye again.");
  });

  it("keeps a replacement containing a dollar sign literal", () => {
    const patched = patchDocumentText("Total: TOTAL", [
      { op: "replace_text", find: "TOTAL", content: "$1,200" },
    ]);
    expect(patched.content).toBe("Total: $1,200");
  });

  it("fills template tags after the edits", () => {
    const patched = patchDocumentText(
      REPORT,
      [{ op: "append_section", heading: "Owner", content: "{{owner}}" }],
      { owner: "Ada" },
    );
    expect(patched.content.endsWith("## Owner\n\nAda")).toBe(true);
    expect(patched.warnings).toEqual([]);
  });

  it("warns about a tag no variable covers", () => {
    const patched = patchDocumentText(REPORT, [], { other: "x" });
    expect(patched.warnings).toEqual([]);
    const tagged = patchDocumentText("Hello {{client}}", [], {});
    expect(tagged.warnings).toEqual(["no value for {{client}}"]);
  });

  it("refuses a section heading the document does not have", () => {
    expect(() =>
      patchDocumentText(REPORT, [{ op: "replace_section", heading: "Budget", content: "x" }]),
    ).toThrow(ClientError);
  });

  it("refuses a replace_text whose text is absent", () => {
    expect(() =>
      patchDocumentText(REPORT, [{ op: "replace_text", find: "missing text", content: "x" }]),
    ).toThrow(/not in the document/);
  });

  it("refuses an unknown edit op", () => {
    expect(() => patchDocumentText(REPORT, [{ op: "rename" as never, content: "x" }])).toThrow(
      /Unknown edit op/,
    );
  });

  it("clears a section body when content is empty", () => {
    const patched = patchDocumentText(REPORT, [
      { op: "replace_section", heading: "Findings", content: "" },
    ]);
    expect(patched.content).toContain("## Findings\n\n## Next Steps");
  });
});

describe("fillTemplateText", () => {
  it("fills spaced and unspaced tags", () => {
    const filled = fillTemplateText("{{client}} owes {{ amount }}.", {
      client: "Acme",
      amount: 120,
    });
    expect(filled.content).toBe("Acme owes 120.");
    expect(filled.replacedCount).toBe(2);
    expect(filled.missingTags).toEqual([]);
  });

  it("names the tags it could not fill and leaves them in place", () => {
    const filled = fillTemplateText("{{client}} and {{owner}}", { client: "Acme" });
    expect(filled.content).toBe("Acme and {{owner}}");
    expect(filled.missingTags).toEqual(["owner"]);
    expect(filled.replacedCount).toBe(1);
  });

  it("reports a tag once however often it appears", () => {
    expect(fillTemplateText("{{a}} {{a}}", {}).missingTags).toEqual(["a"]);
  });

  it("lists template tags once each", () => {
    expect(templateTagsOf("{{a}} {{ a }} {{b}}")).toEqual(["a", "b"]);
  });
});

describe("checkDocumentContent", () => {
  it("passes a clean document", () => {
    const check = checkDocumentContent({ text: REPORT, format: "markdown" });
    expect(check.ok).toBe(true);
    expect(check.errors).toEqual([]);
    expect(check.warnings).toEqual([]);
    expect(check.stats.words).toBeGreaterThan(5);
  });

  it("errors on an unrendered template tag", () => {
    const check = checkDocumentContent({ text: "Dear {{client}},", format: "markdown" });
    expect(check.ok).toBe(false);
    expect(check.errors).toEqual(["unrendered template tag {{client}}"]);
    expect(check.stats.templateTags).toBe(1);
  });

  it("warns about placeholder text and errors when the rule forbids it", () => {
    const text = "Intro.\nTODO: write the summary.\nLorem ipsum dolor sit amet.";
    const soft = checkDocumentContent({ text, format: "markdown" });
    expect(soft.ok).toBe(true);
    expect(soft.warnings).toHaveLength(2);
    const strict = checkDocumentContent({
      text,
      format: "markdown",
      rules: { forbidPlaceholders: true },
    });
    expect(strict.ok).toBe(false);
    expect(strict.errors).toHaveLength(2);
    expect(strict.errors[0]).toMatch(/TODO/);
  });

  it("errors on a table with no filled cells", () => {
    const text = ["| Item | Price |", "| --- | --- |", "|  |  |"].join("\n");
    const check = checkDocumentContent({ text, format: "markdown" });
    expect(check.ok).toBe(false);
    expect(check.errors).toEqual(["1 table has no filled cells"]);
  });

  it("keeps a filled table clean", () => {
    const text = ["| Item | Price |", "| --- | --- |", "| Hosting | 20 |"].join("\n");
    expect(checkDocumentContent({ text, format: "markdown" }).ok).toBe(true);
  });

  it("errors on a running footer with a version and a date only when the rule is on", () => {
    const text = ["# Report", "", "Acme Report | v1.4 | 2026-02-01", "", "Body."].join("\n");
    expect(checkDocumentContent({ text, format: "markdown" }).ok).toBe(true);
    const check = checkDocumentContent({
      text,
      format: "markdown",
      rules: { forbidRunningFooter: true },
    });
    expect(check.ok).toBe(false);
    expect(check.errors[0]).toMatch(/running footer/);
  });

  it("catches a footer repeated on every page", () => {
    const text = Array.from({ length: 4 }, () => "Acme Ltd, 12 March 2026").join("\n");
    const check = checkDocumentContent({
      text,
      format: "markdown",
      rules: { forbidRunningFooter: true },
    });
    expect(check.ok).toBe(false);
  });

  it("leaves a plain body date alone", () => {
    const text = "# Report\n\nWe signed on 2026-02-01 and shipped.";
    const check = checkDocumentContent({
      text,
      format: "markdown",
      rules: { forbidRunningFooter: true },
    });
    expect(check.ok).toBe(true);
  });

  it("errors on AI attribution only when the rule is on", () => {
    const text = "# Report\n\nGenerated by AI from our notes.";
    expect(checkDocumentContent({ text, format: "markdown" }).ok).toBe(true);
    const check = checkDocumentContent({
      text,
      format: "markdown",
      rules: { forbidAiAttribution: true },
    });
    expect(check.ok).toBe(false);
    expect(check.errors[0]).toMatch(/AI attribution/);
  });

  it("catches a named model in a credit line", () => {
    const check = checkDocumentContent({
      text: "This memo was written with ChatGPT.",
      format: "markdown",
      rules: { forbidAiAttribution: true },
    });
    expect(check.ok).toBe(false);
  });

  it("does not read a product name in a sentence as a credit", () => {
    const check = checkDocumentContent({
      text: "We compared Gemini and GPT pricing for the migration.",
      format: "markdown",
      rules: { forbidAiAttribution: true },
    });
    expect(check.ok).toBe(true);
  });

  it("errors when there is nothing to check", () => {
    const check = checkDocumentContent({ format: "markdown" });
    expect(check.ok).toBe(false);
    expect(check.errors[0]).toMatch(/nothing to check/);
  });

  it("reads an unreadable OOXML file as an error", () => {
    const check = checkDocumentContent({
      bytes: new TextEncoder().encode("not a zip"),
      format: "docx",
    });
    expect(check.ok).toBe(false);
    expect(check.errors[0]).toMatch(/not readable/);
  });

  it("leaves PDF text to the caller's extractor", () => {
    const check = checkDocumentContent({ bytes: new Uint8Array([37, 80, 68]), format: "pdf" });
    expect(check.ok).toBe(true);
    expect(check.warnings[0]).toMatch(/PDF text is read/);
  });
});

describe("document format helpers", () => {
  it("reads a file's format from its MIME type or extension", () => {
    expect(documentFormatOfFile("application/pdf", "report.pdf")).toBe("pdf");
    expect(documentFormatOfFile("text/markdown", "report.md")).toBe("markdown");
    expect(documentFormatOfFile("application/octet-stream", "report.typ")).toBe("typst");
    expect(
      documentFormatOfFile(
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "report.docx",
      ),
    ).toBe("docx");
  });

  it("knows which formats are text", () => {
    expect(isTextDocumentFormat("markdown")).toBe(true);
    expect(isTextDocumentFormat("typst")).toBe(true);
    expect(isTextDocumentFormat("docx")).toBe(false);
    expect(isTextDocumentFormat("pdf")).toBe(false);
  });

  it("keeps one extension on a name", () => {
    expect(withDocumentExtension("report", "docx")).toBe("report.docx");
    expect(withDocumentExtension("report.pdf", "docx")).toBe("report.docx");
    expect(withDocumentExtension("", "pdf")).toBe("document.pdf");
  });

  it("names a document after its first heading or template", () => {
    expect(defaultDocumentName("# Weekly Update\n\nBody.", "md")).toBe("weekly update.md");
    expect(defaultDocumentName("Body.", "docx", "invoice")).toBe("invoice.docx");
    expect(defaultDocumentName("Body.", "pdf")).toBe("document.pdf");
  });

  it("picks export targets from the format and the source", () => {
    const markdown = { kind: "text" as const, format: "markdown", text: "" };
    const typst = { kind: "text" as const, format: "typst", text: "" };
    expect(exportTargetsFor("", markdown)).toEqual(["docx"]);
    expect(exportTargetsFor("", typst)).toEqual(["pdf"]);
    expect(exportTargetsFor("docx+pdf", markdown)).toEqual(["docx", "pdf"]);
    expect(exportTargetsFor("pdf", markdown)).toEqual(["pdf"]);
    expect(() => exportTargetsFor("xlsx", markdown)).toThrow(ClientError);
  });
});

describe("document mode argument parsing", () => {
  it("keeps only tag values of a supported type", () => {
    expect(parseDocumentVariables({ a: "x", b: 2, c: true, d: { e: 1 } })).toEqual({
      a: "x",
      b: 2,
      c: true,
    });
    expect(parseDocumentVariables(undefined)).toBeUndefined();
    expect(() => parseDocumentVariables(["a"])).toThrow(ClientError);
  });

  it("merges a call's rules over the template's and refuses another value", () => {
    expect(parseDocumentRules({ forbidPlaceholders: true }, { forbidAiAttribution: true })).toEqual(
      {
        forbidPlaceholders: true,
        forbidAiAttribution: true,
      },
    );
    expect(() => parseDocumentRules({ forbidAiAttribution: "yes" })).toThrow(
      /must be true or false/,
    );
    expect(() => parseDocumentRules("strict")).toThrow(ClientError);
  });

  it("reads edits and refuses an unknown op", () => {
    expect(
      parseDocumentEdits([{ op: "append_section", heading: "Risks", content: "One." }]),
    ).toEqual([{ op: "append_section", heading: "Risks", content: "One." }]);
    expect(parseDocumentEdits(undefined)).toEqual([]);
    expect(() => parseDocumentEdits([{ op: "delete", content: "" }])).toThrow(/edits\[0\]\.op/);
    expect(() => parseDocumentEdits("edits")).toThrow(ClientError);
  });

  it("reads docutil's verdict from its last JSON line", () => {
    expect(
      parseDocutilVerdict(
        'noise\n{"ok": false, "errors": ["empty table"], "warnings": ["page 2 has no text"]}\n',
      ),
    ).toEqual({ ok: false, errors: ["empty table"], warnings: ["page 2 has no text"] });
  });

  it("reports a docutil run that printed no verdict", () => {
    const verdict = parseDocutilVerdict("Traceback: command not found");
    expect(verdict.ok).toBe(false);
    expect(verdict.errors[0]).toMatch(/no verdict/);
  });
});

describe("mergeDocumentChecks", () => {
  it("adds the supplement's findings once each", () => {
    const base = checkDocumentContent({ text: "TODO: x", format: "markdown" });
    const merged = mergeDocumentChecks(base, {
      ok: false,
      errors: ["empty table"],
      warnings: ["page 2 has no text"],
    });
    expect(merged.ok).toBe(false);
    expect(merged.errors).toEqual(["empty table"]);
    expect(merged.warnings).toEqual(base.warnings.concat("page 2 has no text"));
    expect(mergeDocumentChecks(base)).toBe(base);
  });
});
