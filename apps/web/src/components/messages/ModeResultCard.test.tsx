// @vitest-environment jsdom

import type { ModeResultBlock } from "@rakazo/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ModeResultCard } from "./ModeResultCard";

let root: ReturnType<typeof createRoot> | undefined;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  container.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

function render(block: ModeResultBlock) {
  return act(async () => root?.render(<ModeResultCard block={block} />));
}

function status(): string | undefined {
  return container.querySelector('[data-testid="mode-status"]')?.textContent ?? undefined;
}

function header(): HTMLButtonElement | null {
  return container.querySelector<HTMLButtonElement>("button[aria-expanded]");
}

async function openReceipt() {
  await act(async () => header()?.click());
}

function buttonWithText(text: string): HTMLButtonElement | undefined {
  return [...container.querySelectorAll("button")].find((button) =>
    button.textContent?.includes(text),
  );
}

const code: ModeResultBlock = {
  kind: "mode_result",
  mode: "code",
  status: "ok",
  callsCount: 5,
  writesCount: 1,
  durationMs: 1_200,
  tools: ["shell", "drive_search"],
  savedCommands: ["weekly-report"],
  returnPreview: '{"fileId":"file-1"}',
  outputPreview: "created the draft",
};

describe("ModeResultCard code receipt", () => {
  it("collapses a clean receipt to one header row naming its metrics and tools", async () => {
    await render(code);
    expect(header()?.getAttribute("aria-expanded")).toBe("false");
    expect(header()?.textContent).toContain("Code receipt");
    expect(header()?.textContent).toContain("5 calls");
    expect(header()?.textContent).toContain("1 write");
    expect(header()?.textContent).toContain("1.2s");
    expect(header()?.textContent).toContain("shell");
    expect(header()?.textContent).toContain("drive_search");
    expect(container.textContent).not.toContain("created the draft");
    expect(status()).toBeUndefined();
    expect(container.querySelector('[data-testid="mode-done"]')).not.toBeNull();
  });

  it("opens a clean receipt from its header", async () => {
    await render(code);
    await openReceipt();
    expect(header()?.getAttribute("aria-expanded")).toBe("true");
    expect(container.textContent).toContain("drive_search");
    expect(container.textContent).toContain("weekly-report");
    expect(container.textContent).toContain('{\n  "fileId": "file-1"\n}');
    expect(container.textContent).toContain("created the draft");
    expect(container.textContent).toContain("Returned");
    expect(container.textContent).toContain("Output");
  });

  it("counts the tools the collapsed hint leaves out", async () => {
    await render({ ...code, tools: ["shell", "drive_search", "docs_write", "memory", "web"] });
    expect(header()?.textContent).toContain("shell");
    expect(header()?.textContent).toContain("drive_search");
    expect(header()?.textContent).toContain("+3");
    expect(header()?.textContent).not.toContain("docs_write");
  });

  it("shows a shell result's stdout as text, not its JSON envelope", async () => {
    await render({
      ...code,
      returnPreview: undefined,
      outputPreview: '{"stdout":"logged work_log #1815\\n","stderr":"","code":0}',
    });
    await openReceipt();
    const output = container.querySelector("pre")?.textContent;
    expect(output).toBe("logged work_log #1815");
    expect(container.textContent).not.toContain('"stdout"');
    expect(container.textContent).not.toContain("Exit");
  });

  it("shows a non-zero exit code and stderr beside the output", async () => {
    await render({
      ...code,
      returnPreview: undefined,
      outputPreview: '{"stdout":"","stderr":"permission denied\\n","code":2}',
    });
    await openReceipt();
    expect(container.querySelector("pre")?.textContent).toBe("permission denied");
    expect(container.textContent).toContain("Exit 2");
  });

  it("pretty-prints a JSON result the server cut short", async () => {
    await render({
      ...code,
      returnPreview: '{"comment":{"id":"cmx0p","body":"02:05 PH…',
      outputPreview: undefined,
    });
    await openReceipt();
    expect(container.querySelector("pre")?.textContent).toBe(
      '{\n  "comment": {\n    "id": "cmx0p",\n    "body": "02:05 PH…',
    );
  });

  it("copies the original output from its icon button", async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    await render({
      ...code,
      returnPreview: undefined,
      outputPreview: '{"stdout":"done\\n","stderr":"","code":0}',
    });
    await openReceipt();
    await act(async () =>
      container.querySelector<HTMLButtonElement>('button[aria-label="Copy"]')?.click(),
    );
    expect(writeText).toHaveBeenCalledWith('{"stdout":"done\\n","stderr":"","code":0}');
  });

  it("names a failure and opens it by default", async () => {
    await render({
      kind: "mode_result",
      mode: "code",
      status: "error",
      callsCount: 2,
      writesCount: 0,
      tools: ["shell"],
      error: "Command exited 1",
    });
    expect(header()?.getAttribute("aria-expanded")).toBe("true");
    expect(status()).toBe("Failed");
    expect(container.textContent).toContain("Command exited 1");
    expect(container.querySelector("p.text-destructive")?.textContent).toContain(
      "Command exited 1",
    );
  });

  it("opens a receipt that was cut short by default", async () => {
    await render({ ...code, status: "truncated" });
    expect(header()?.getAttribute("aria-expanded")).toBe("true");
    expect(status()).toBe("Cut short");
  });

  it("names a failure and its message", async () => {
    await render({
      kind: "mode_result",
      mode: "code",
      status: "error",
      callsCount: 2,
      writesCount: 0,
      tools: ["shell"],
      error: "Command exited 1",
    });
    expect(status()).toBe("Failed");
    expect(container.textContent).toContain("Command exited 1");
    expect(container.querySelector("p.text-destructive")?.textContent).toContain(
      "Command exited 1",
    );
  });

  it("folds a long preview behind a toggle", async () => {
    await render({
      kind: "mode_result",
      mode: "code",
      status: "ok",
      callsCount: 1,
      writesCount: 0,
      returnPreview: Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join("\n"),
    });
    await openReceipt();
    expect(container.querySelector("pre")?.textContent).toContain("line 8");
    expect(container.querySelector("pre")?.textContent).not.toContain("line 9");
    await act(async () => buttonWithText("Show all")?.click());
    expect(container.querySelector("pre")?.textContent).toContain("line 9");
    expect(buttonWithText("Show less")).toBeDefined();
  });
});

describe("ModeResultCard document receipt", () => {
  const doc: ModeResultBlock = {
    kind: "mode_result",
    mode: "doc",
    status: "warning",
    title: "Quarterly report",
    templateName: "client-report",
    documents: [
      {
        fileId: "file-1",
        name: "Report.docx",
        version: 2,
        pages: 3,
        contentUrl: "/api/v1/files/file-1/content",
        action: "patched",
      },
    ],
    check: { ok: true, errors: [], warnings: ["Footer repeats the title"] },
  };

  it("lists the documents, template and the check's issues", async () => {
    await render(doc);
    expect(container.textContent).toContain("Quarterly report");
    expect(container.textContent).toContain("client-report");
    expect(container.textContent).toContain("Report.docx");
    expect(container.textContent).toContain("Edited");
    expect(container.textContent).toContain("v2");
    expect(container.textContent).toContain("3 pages");
    expect(container.textContent).toContain("1 QA issue");
    expect(container.textContent).toContain("Footer repeats the title");
    expect(container.querySelector("a")?.getAttribute("href")).toBe("/api/v1/files/file-1/content");
    expect(status()).toBe("Warnings");
  });

  it("keeps a clean document receipt open with no Done pill", async () => {
    await render({ ...doc, status: "ok", check: { ok: true, errors: [], warnings: [] } });
    expect(container.textContent).toContain("Report.docx");
    expect(status()).toBeUndefined();
    expect(container.querySelector('[data-testid="mode-done"]')).not.toBeNull();
  });

  it("shows a passed check quietly", async () => {
    await render({
      ...doc,
      status: "ok",
      check: { ok: true, errors: [], warnings: [] },
    });
    expect(container.textContent).toContain("QA passed");
    expect(container.textContent).toContain("1 file");
    expect(container.querySelector("button[aria-expanded]")).toBeNull();
  });
});

describe("ModeResultCard data receipt", () => {
  const rows = Array.from({ length: 12 }, (_, index) => ({
    region: `North ${index + 1}`,
    amount: index + 1,
  }));
  const data: ModeResultBlock = {
    kind: "mode_result",
    mode: "data",
    status: "error",
    sourceName: "sales.xlsx",
    columns: ["region", "amount"],
    rows,
    totalRows: 40,
    summary: { total: 78, average: 6.5 },
    formulaCheck: { ok: false, errors: ["#REF! in C4"] },
    files: [
      {
        fileId: "file-2",
        name: "summary.xlsx",
        version: 3,
        contentUrl: "/api/v1/files/file-2/content",
      },
    ],
  };

  it("renders the summary, the first rows and the footer", async () => {
    await render(data);
    expect(container.textContent).toContain("sales.xlsx");
    expect(container.textContent).toContain("total");
    expect(container.textContent).toContain("78");
    const headers = [...container.querySelectorAll("th")].map((cell) => cell.textContent);
    expect(headers).toEqual(["region", "amount"]);
    expect(container.textContent).toContain("North 1");
    expect(container.textContent).toContain("North 8");
    expect(container.textContent).not.toContain("North 9");
    expect(container.textContent).toContain("Show all 12 preview rows");
    expect(container.textContent).toContain("Showing 12 of 40 rows");
    expect(container.textContent).toContain("#REF! in C4");
    expect(container.textContent).toContain("summary.xlsx");
    expect(status()).toBe("Failed");
  });

  it("opens the rest of the preview rows on request", async () => {
    await render(data);
    await act(async () => buttonWithText("Show all 12 preview rows")?.click());
    expect(container.textContent).toContain("North 9");
    expect(container.textContent).toContain("Show fewer");
  });

  it("says when every formula checked out", async () => {
    await render({
      ...data,
      status: "ok",
      formulaCheck: { ok: true, errors: [] },
    });
    expect(container.textContent).toContain("Formulas pass");
    expect(container.textContent).toContain("40 rows");
    expect(container.textContent).toContain("2 columns");
    expect(container.textContent).toContain("North 1");
    expect(status()).toBeUndefined();
  });
});

describe("ModeResultCard tool counts and tables", () => {
  const owner = "cmwdd554dyp97k8o9jiw4pruf";
  const ticketRows = [
    `TASK-484 | doing | decision: none | owner: ${owner} | workers: ${owner} | comments: 2`,
    `TASK-486 | doing | decision: none | owner: ${owner} | workers: ${owner} | comments: 10`,
  ].join("\n");

  it("names the most-called tools first, with their counts", async () => {
    await render({
      ...code,
      tools: ["shell", "ticket_get", "memory"],
      toolCounts: [1, 6, 3],
      returnPreview: undefined,
      outputPreview: "done",
    });
    expect(header()?.textContent).toContain("ticket_get ×6");
    await openReceipt();
    const line = container.querySelector("p.font-mono")?.textContent ?? "";
    expect(line.indexOf("ticket_get ×6")).toBeLessThan(line.indexOf("memory ×3"));
    expect(line.indexOf("memory ×3")).toBeLessThan(line.indexOf("shell"));
    expect(line).not.toContain("shell ×");
  });

  it("shows pipe rows as a table with id-like cells shortened and numbers right-aligned", async () => {
    await render({ ...code, returnPreview: undefined, outputPreview: ticketRows });
    await openReceipt();
    const headers = [...container.querySelectorAll("th")].map((cell) => cell.textContent);
    expect(headers).toEqual(["", "", "decision", "owner", "workers", "comments"]);
    const cell = [...container.querySelectorAll("td")].find(
      (td) => td.textContent === "cmwdd5…pruf",
    );
    expect(cell?.getAttribute("title")).toBe(owner);
    expect(container.textContent).not.toContain(owner);
    const count = [...container.querySelectorAll("td")].find((td) => td.textContent === "10");
    expect(count?.className).toContain("text-right");
  });

  it("shows a JSON array of objects as a table", async () => {
    await render({
      ...code,
      returnPreview: '[{"id":"a1","state":"open"},{"id":"b2","state":"closed"}]',
      outputPreview: undefined,
    });
    await openReceipt();
    expect([...container.querySelectorAll("th")].map((cell) => cell.textContent)).toEqual([
      "id",
      "state",
    ]);
    expect(container.querySelectorAll("tbody tr")).toHaveLength(2);
  });
});
