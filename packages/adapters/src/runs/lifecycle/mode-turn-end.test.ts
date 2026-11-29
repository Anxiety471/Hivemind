import type { MessageBlock, ModeResultBlock } from "@rakazo/contracts";
import { MODE_RESULT_MAX_TOOLS, ModeResultBlockSchema } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import {
  buildModeTurnEndBlocks,
  createModeTurnState,
  formatModeResultPlainText,
  recordCodeModeTurn,
  recordDataModeTurn,
  recordDocModeTurn,
} from "./mode-turn-end.js";

function modeResult(blocks: MessageBlock[]): ModeResultBlock {
  const block = blocks.find((candidate): candidate is ModeResultBlock => {
    return candidate.kind === "mode_result";
  });
  if (!block) throw new Error("expected a mode result block");
  return ModeResultBlockSchema.parse(block);
}

function fileCards(blocks: MessageBlock[]): Extract<MessageBlock, { kind: "file" }>[] {
  return blocks.filter(
    (candidate): candidate is Extract<MessageBlock, { kind: "file" }> => candidate.kind === "file",
  );
}

describe("buildModeTurnEndBlocks", () => {
  it("adds nothing for a run that used no mode", () => {
    expect(buildModeTurnEndBlocks(createModeTurnState(), [{ kind: "text", text: "done" }])).toEqual(
      [],
    );
  });

  it("aggregates every code-mode script into one receipt", () => {
    const state = createModeTurnState();
    recordCodeModeTurn(state, {
      calls: ["drive_search", "shell"],
      writesCount: 1,
      durationMs: 400,
      savedCommands: ["weekly-report"],
    });
    recordCodeModeTurn(state, {
      calls: ["drive_search", "doc_create"],
      writesCount: 2,
      durationMs: 800,
      savedCommands: ["weekly-report", "tidy-thread"],
      returnValue: { fileId: "file-1", ok: true },
      output: "created the draft",
    });
    const block = modeResult(buildModeTurnEndBlocks(state, []));
    expect(block).toMatchObject({
      kind: "mode_result",
      mode: "code",
      status: "ok",
      callsCount: 4,
      writesCount: 3,
      durationMs: 1_200,
      tools: ["drive_search", "shell", "doc_create"],
      toolCounts: [2, 1, 1],
      savedCommands: ["weekly-report", "tidy-thread"],
      returnPreview: '{"fileId":"file-1","ok":true}',
      outputPreview: "created the draft",
    });
    expect(ModeResultBlockSchema.parse(block)).toBeTruthy();
  });

  it("counts the calls to each tool, in the order the tools were first called", () => {
    const state = createModeTurnState();
    recordCodeModeTurn(state, {
      calls: ["ticket_get", "ticket_get", "ticket_get", "shell", "ticket_get"],
      writesCount: 0,
    });
    recordCodeModeTurn(state, { calls: ["shell", "message_bot"], writesCount: 0 });
    const block = modeResult(buildModeTurnEndBlocks(state, []));
    expect(block.tools).toEqual(["ticket_get", "shell", "message_bot"]);
    expect(block.toolCounts).toEqual([4, 2, 1]);
    expect(block.toolCounts).toHaveLength(block.tools?.length ?? 0);
  });

  it("keeps the counts aligned with the tools it caps", () => {
    const state = createModeTurnState();
    recordCodeModeTurn(state, {
      calls: [
        ...Array.from({ length: MODE_RESULT_MAX_TOOLS + 3 }, (_, index) => `tool-${index}`),
        "tool-0",
      ],
      writesCount: 0,
    });
    const block = modeResult(buildModeTurnEndBlocks(state, []));
    expect(block.tools).toHaveLength(MODE_RESULT_MAX_TOOLS);
    expect(block.toolCounts).toHaveLength(MODE_RESULT_MAX_TOOLS);
    expect(block.toolCounts?.[0]).toBe(2);
    expect(block.toolCounts?.[1]).toBe(1);
  });

  it("keeps a report's output whole up to 4000 characters, then cuts it", () => {
    const report = `**Keep**\n${"- a finding that runs on for a while\n".repeat(60)}`;
    expect(report.length).toBeGreaterThan(600);
    const state = createModeTurnState();
    recordCodeModeTurn(state, { calls: ["shell"], writesCount: 0, output: report });
    expect(modeResult(buildModeTurnEndBlocks(state, [])).outputPreview).toBe(report.trim());

    const long = "x".repeat(5_000);
    const cut = createModeTurnState();
    recordCodeModeTurn(cut, { calls: ["shell"], writesCount: 0, output: long });
    const preview = modeResult(buildModeTurnEndBlocks(cut, [])).outputPreview ?? "";
    expect(preview.length).toBe(4_001);
    expect(preview.endsWith("…")).toBe(true);
  });

  it("names the tool that failed a script, and only on a failed receipt", () => {
    const failed = createModeTurnState();
    recordCodeModeTurn(failed, {
      calls: ["ticket_get", "message_bot"],
      writesCount: 0,
      failedTool: "message_bot",
      error: "Error: the bot does not cover this subject",
    });
    expect(modeResult(buildModeTurnEndBlocks(failed, []))).toMatchObject({
      status: "error",
      failedTool: "message_bot",
    });

    const passed = createModeTurnState();
    recordCodeModeTurn(passed, { calls: ["ticket_get"], writesCount: 0, failedTool: "ticket_get" });
    expect(modeResult(buildModeTurnEndBlocks(passed, [])).failedTool).toBeUndefined();
  });

  it("caps the tools and saved commands a receipt names", () => {
    const state = createModeTurnState();
    recordCodeModeTurn(state, {
      calls: Array.from({ length: 40 }, (_, index) => `tool-${index}`),
      writesCount: 0,
      savedCommands: Array.from({ length: 25 }, (_, index) => `command-${index}`),
    });
    const block = modeResult(buildModeTurnEndBlocks(state, []));
    expect(block.tools).toHaveLength(MODE_RESULT_MAX_TOOLS);
    expect(block.tools?.[0]).toBe("tool-0");
    expect(block.savedCommands).toHaveLength(20);
    expect(block.savedCommands?.[19]).toBe("command-19");
  });

  it("ends as the last script ended", () => {
    const errored = createModeTurnState();
    recordCodeModeTurn(errored, { calls: ["shell"], writesCount: 0, error: "Command exited 1" });
    expect(modeResult(buildModeTurnEndBlocks(errored, []))).toMatchObject({
      status: "error",
      error: "Command exited 1",
    });

    const paused = createModeTurnState();
    recordCodeModeTurn(paused, { calls: ["ask_user"], writesCount: 0, paused: true });
    expect(modeResult(buildModeTurnEndBlocks(paused, []))).toMatchObject({ status: "paused" });

    const truncated = createModeTurnState();
    recordCodeModeTurn(truncated, { calls: ["shell"], writesCount: 0, truncated: true });
    expect(modeResult(buildModeTurnEndBlocks(truncated, []))).toMatchObject({
      status: "truncated",
    });

    const recovered = createModeTurnState();
    recordCodeModeTurn(recovered, { calls: ["shell"], writesCount: 0, error: "first failed" });
    recordCodeModeTurn(recovered, { calls: ["shell"], writesCount: 0, output: "worked" });
    expect(modeResult(buildModeTurnEndBlocks(recovered, []))).toMatchObject({
      status: "ok",
      error: undefined,
    });
  });

  it("cuts long previews and drops an output identical to the return value", () => {
    const state = createModeTurnState();
    const long = "a".repeat(4_500);
    recordCodeModeTurn(state, {
      calls: ["shell"],
      writesCount: 0,
      returnValue: long,
      output: long,
    });
    const block = modeResult(buildModeTurnEndBlocks(state, []));
    expect(block.returnPreview).toHaveLength(4_001);
    expect(block.returnPreview?.endsWith("…")).toBe(true);
    expect(block.outputPreview).toBeUndefined();
  });
});

describe("document mode receipts", () => {
  it("deduplicates a document and replaces its file card with the latest action", () => {
    const state = createModeTurnState();
    recordDocModeTurn(state, {
      templateName: "client-report",
      documents: [
        {
          fileId: "file-1",
          name: "Report.docx",
          mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          version: 1,
          size: 2_048,
          action: "created",
        },
      ],
      check: { ok: true, errors: [], warnings: [] },
    });
    recordDocModeTurn(state, {
      documents: [
        {
          fileId: "file-1",
          name: "Report.docx",
          mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          version: 2,
          pages: 3,
          size: 4_096,
          action: "patched",
        },
        {
          fileId: "file-2",
          name: "Notes.md",
          mimeType: "text/markdown",
          size: 512,
          action: "inspected",
        },
      ],
    });
    const blocks = buildModeTurnEndBlocks(state, []);
    const block = modeResult(blocks);
    expect(block).toMatchObject({ mode: "doc", status: "ok", templateName: "client-report" });
    expect(block.documents).toEqual([
      {
        fileId: "file-1",
        name: "Report.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        version: 2,
        pages: 3,
        size: 4_096,
        action: "patched",
      },
      {
        fileId: "file-2",
        name: "Notes.md",
        mimeType: "text/markdown",
        size: 512,
        action: "inspected",
      },
    ]);
    expect(fileCards(blocks)).toEqual([
      {
        kind: "file",
        artifactId: "file-1",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        name: "Report.docx",
        size: 4_096,
      },
    ]);
  });

  it("skips a file card the reply already carries", () => {
    const state = createModeTurnState();
    recordDocModeTurn(state, {
      documents: [
        {
          fileId: "file-1",
          name: "Report.docx",
          mimeType: "text/markdown",
          size: 10,
          action: "created",
        },
      ],
    });
    const existing: MessageBlock = {
      kind: "file",
      artifactId: "file-1",
      mimeType: "text/markdown",
      name: "Report.docx",
      size: 10,
    };
    expect(fileCards(buildModeTurnEndBlocks(state, [existing]))).toEqual([]);
  });

  it("ends with warnings or an error when the check found them", () => {
    const warned = createModeTurnState();
    recordDocModeTurn(warned, {
      documents: [{ fileId: "file-1", name: "Report.md", action: "created" }],
      check: { ok: true, errors: [], warnings: ["Footer repeats the title"] },
    });
    expect(modeResult(buildModeTurnEndBlocks(warned, []))).toMatchObject({
      status: "warning",
      check: { ok: true, warnings: ["Footer repeats the title"] },
    });

    const failed = createModeTurnState();
    recordDocModeTurn(failed, {
      documents: [{ fileId: "file-1", name: "Report.md", action: "created" }],
      check: { ok: false, errors: ["A placeholder remains"], warnings: [] },
    });
    expect(modeResult(buildModeTurnEndBlocks(failed, []))).toMatchObject({
      status: "error",
      check: { ok: false, errors: ["A placeholder remains"] },
    });

    const errored = createModeTurnState();
    recordDocModeTurn(errored, {
      documents: [],
      error: "The document no longer exists",
    });
    expect(modeResult(buildModeTurnEndBlocks(errored, []))).toMatchObject({
      status: "error",
      error: "The document no longer exists",
    });
  });
});

describe("data mode receipts", () => {
  it("keeps the latest table with rows and carries the newest formula check and files", () => {
    const state = createModeTurnState();
    recordDataModeTurn(state, {
      sourceName: "sales.xlsx",
      columns: ["region", "amount"],
      rows: [
        { region: "North", amount: 12 },
        { region: "South", amount: 8 },
      ],
      totalRows: 2,
      formulaCheck: { ok: false, errors: ["#REF! in C4"] },
    });
    recordDataModeTurn(state, {
      columns: ["region", "amount"],
      rows: [],
      totalRows: 2,
      summary: { total: 20 },
      files: [
        { fileId: "file-2", name: "sales.xlsx", mimeType: "text/csv", size: 512, version: 1 },
      ],
    });
    const blocks = buildModeTurnEndBlocks(state, []);
    const block = modeResult(blocks);
    expect(block).toMatchObject({
      mode: "data",
      status: "error",
      sourceName: "sales.xlsx",
      columns: ["region", "amount"],
      rows: [
        { region: "North", amount: 12 },
        { region: "South", amount: 8 },
      ],
      totalRows: 2,
      summary: { total: 20 },
      formulaCheck: { ok: false, errors: ["#REF! in C4"] },
    });
    expect(fileCards(blocks)).toEqual([
      { kind: "file", artifactId: "file-2", mimeType: "text/csv", name: "sales.xlsx", size: 512 },
    ]);
  });

  it("clamps the preview rows, columns and long cells", () => {
    const state = createModeTurnState();
    recordDataModeTurn(state, {
      columns: Array.from({ length: 30 }, (_, index) => `column-${index}`),
      rows: Array.from({ length: 60 }, (_, index) => ({
        name: `${index}-${"x".repeat(500)}`,
      })),
      totalRows: 120,
    });
    const block = modeResult(buildModeTurnEndBlocks(state, []));
    expect(block.rows).toHaveLength(50);
    expect(block.columns).toHaveLength(20);
    expect(block.totalRows).toBe(120);
    expect(String(block.rows?.[0]?.name)).toHaveLength(201);
  });

  it("does not duplicate a file card the reply already carries", () => {
    const state = createModeTurnState();
    recordDataModeTurn(state, {
      columns: ["amount"],
      rows: [{ amount: 1 }],
      totalRows: 1,
      files: [
        { fileId: "file-3", name: "summary.xlsx", mimeType: "text/csv", size: 12 },
        { name: "unsaved.csv" },
      ],
    });
    const existing: MessageBlock = {
      kind: "file",
      artifactId: "file-3",
      mimeType: "text/csv",
      name: "summary.xlsx",
      size: 12,
    };
    expect(fileCards(buildModeTurnEndBlocks(state, [existing]))).toEqual([]);
  });
});

describe("formatModeResultPlainText", () => {
  it("names a code receipt's calls, writes and ending", () => {
    expect(
      formatModeResultPlainText({
        kind: "mode_result",
        mode: "code",
        status: "ok",
        callsCount: 5,
        writesCount: 1,
        durationMs: 1_200,
        tools: ["shell"],
      }),
    ).toBe("Code: 5 calls, 1 write, 1.2s");

    expect(
      formatModeResultPlainText({
        kind: "mode_result",
        mode: "code",
        status: "error",
        callsCount: 2,
        writesCount: 0,
        error: "Command exited 1",
      }),
    ).toBe("Code: 2 calls — failed: Command exited 1");
  });

  it("keeps a multi-line failure on one line", () => {
    expect(
      formatModeResultPlainText({
        kind: "mode_result",
        mode: "code",
        status: "error",
        callsCount: 1,
        writesCount: 0,
        error: "Command exited 1\nstderr: not found",
      }),
    ).toBe("Code: 1 call — failed: Command exited 1 stderr: not found");
  });

  it("names the files a document turn touched and its check", () => {
    expect(
      formatModeResultPlainText({
        kind: "mode_result",
        mode: "doc",
        title: "Quarterly report",
        status: "ok",
        documents: [{ name: "Report.docx", action: "created" }],
        check: { ok: true, errors: [], warnings: [] },
      }),
    ).toBe("Quarterly report: 1 document, QA passed");
  });

  it("names the rows a data turn kept and its formula check", () => {
    expect(
      formatModeResultPlainText({
        kind: "mode_result",
        mode: "data",
        status: "error",
        columns: ["region", "amount"],
        rows: [{ region: "North", amount: 12 }],
        totalRows: 42,
        formulaCheck: { ok: false, errors: ["#REF! in C4"] },
      }),
    ).toBe("Data: 42 rows, 2 columns, 1 formula error — formula check failed");
  });
});
