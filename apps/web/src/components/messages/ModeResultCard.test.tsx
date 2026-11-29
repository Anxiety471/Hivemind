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
    expect(container.textContent).toContain("File id");
    expect(container.textContent).toContain("file-1");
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
    expect(container.querySelector("pre")).toBeNull();
    expect(container.textContent).toContain("cmx0p");
    expect(container.textContent).toContain("02:05 PH");
    expect(container.textContent).toContain("…");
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
    expect(header()?.textContent).toContain("ticket_get×6");
    await openReceipt();
    const rows = [...container.querySelectorAll("ul.font-mono > li")].map((li) => li.textContent);
    expect(rows).toEqual(["ticket_get6", "memory3", "shell"]);
  });

  it("drops a connected server's prefix from its tools and names the server beside them", async () => {
    await render({
      ...code,
      tools: ["mcp__docs-server__search_files"],
      toolCounts: [5],
      returnPreview: undefined,
      outputPreview: "=== Root ===\nreport.pdf\n\n--- Images ---\nimage.png",
    });
    expect(header()?.textContent).toContain("search_files×5");
    expect(header()?.textContent).not.toContain("mcp__");
    await openReceipt();
    const row = container.querySelector("ul.font-mono > li");
    expect(row?.textContent).toBe("search_filesdocs-server5");
    expect(row?.querySelector("[title]")?.getAttribute("title")).toBe(
      "mcp__docs-server__search_files",
    );
    expect([...container.querySelectorAll("p")].map((p) => p.textContent)).toEqual(
      expect.arrayContaining(["Root", "Images"]),
    );
    expect([...container.querySelectorAll("pre")].map((pre) => pre.textContent)).toEqual([
      "report.pdf",
      "image.png",
    ]);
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

describe("ModeResultCard formatted output", () => {
  const open = { ...code, status: "truncated" as const, returnPreview: undefined };
  const report = [
    "**Keep — decision closed.**",
    "",
    "- `WAKE_SENDER_REQUIRED=1`",
    "- checked at 2000-01-01T12:00:00.000Z",
  ].join("\n");

  function rawToggle(): HTMLButtonElement | undefined {
    return [...container.querySelectorAll("button")].find((button) =>
      ["Show raw", "Show formatted"].includes(button.getAttribute("aria-label") ?? ""),
    );
  }

  it("draws a markdown report with its markup, not its asterisks", async () => {
    await render({ ...open, outputPreview: report });
    expect(container.querySelector("strong")?.textContent).toContain("Keep");
    const listItems = [...container.querySelectorAll("li")].filter(
      (li) => !li.parentElement?.matches("ul.font-mono"),
    );
    expect(listItems).toHaveLength(2);
    expect(container.textContent).not.toContain("**Keep");
  });

  it("shows the exact text when the raw view is on, and offers the formatted view back", async () => {
    await render({ ...open, outputPreview: report });
    await act(async () => rawToggle()?.click());
    expect(rawToggle()?.getAttribute("aria-label")).toBe("Show formatted");
    expect(container.textContent).toContain("**Keep");
  });

  it("offers no raw view for plain output", async () => {
    await render({ ...open, outputPreview: "created the draft" });
    expect(rawToggle()).toBeUndefined();
  });

  it("tints added and removed diff lines and mutes the hunk header", async () => {
    await render({
      ...open,
      outputPreview: ["@@ -1,2 +1,2 @@", "-old line", "+new line"].join("\n"),
    });
    const added = [...container.querySelectorAll("div")].find(
      (el) => el.textContent === "+new line",
    );
    const removed = [...container.querySelectorAll("div")].find(
      (el) => el.textContent === "-old line",
    );
    expect(added?.className).toContain("bg-success/15");
    expect(removed?.className).toContain("bg-destructive/15");
  });

  it("draws a quoted CSV with its header as the table's columns", async () => {
    await render({
      ...open,
      outputPreview: 'id,name\n1,"Ada, Lovelace"\n2,Grace',
    });
    expect([...container.querySelectorAll("th")].map((cell) => cell.textContent)).toEqual([
      "id",
      "name",
    ]);
    expect(container.textContent).toContain("Ada, Lovelace");
  });

  it("reads YAML as labelled rows", async () => {
    await render({
      ...open,
      outputPreview: "name: rakazo\nhost: example.internal\nport: 3100",
    });
    const labels = [...container.querySelectorAll("dt")].map((dt) => dt.textContent);
    expect(labels).toEqual(["Name", "Host", "Port"]);
    expect(container.querySelector("dt")?.getAttribute("title")).toBe("name");
  });

  it("draws an ISO timestamp compact, with the full value in its title", async () => {
    const stamp = "2000-01-01T12:00:00.000Z";
    await render({ ...open, outputPreview: `done ${stamp} | ok\nsecond ${stamp} | ok` });
    const time = container.querySelector("time");
    expect(time?.getAttribute("title")).toBe(stamp);
    expect(time?.textContent).not.toBe(stamp);
  });

  it("keeps HTML as text, never as elements", async () => {
    await render({ ...open, outputPreview: "<script>alert(1)</script>" });
    expect(container.querySelector("script")).toBeNull();
    expect(container.textContent).toContain("<script>alert(1)</script>");
  });
});

describe("ModeResultCard alignment and prose", () => {
  it("indents nested keys by depth and keeps every value cell in the same grid", async () => {
    await render({
      ...code,
      status: "truncated",
      returnPreview: '{"owner":{"team":{"name":"Platform"}},"state":"doing"}',
      outputPreview: undefined,
    });
    const name = [...container.querySelectorAll("dt")].find((dt) => dt.textContent === "Name");
    const state = [...container.querySelectorAll("dt")].find((dt) => dt.textContent === "State");
    expect((name as HTMLElement | undefined)?.style.paddingLeft).toBe("1.5rem");
    expect((state as HTMLElement | undefined)?.style.paddingLeft).toBe("0rem");
    for (const row of container.querySelectorAll("dl dl, dl > div.grid")) {
      expect(row.className).not.toMatch(/pl-/);
    }
    expect(container.querySelectorAll("div.grid").length).toBeGreaterThan(0);
  });

  it("draws prose beside a table in the body font, not mono", async () => {
    await render({
      ...code,
      status: "truncated",
      returnPreview: undefined,
      outputPreview: "Open tickets:\n\n| id | state |\n| --- | --- |\n| 1 | open |\n| 2 | done |",
    });
    const prose = [...container.querySelectorAll("div")].find(
      (el) => el.textContent === "Open tickets:",
    );
    expect(prose?.className).not.toContain("font-mono");
  });

  it("keeps terminal text in mono when nothing else is in the output", async () => {
    await render({
      ...code,
      status: "truncated",
      returnPreview: undefined,
      outputPreview: "plain line one\nplain line two",
    });
    expect(container.querySelector("pre")?.className).toContain("font-mono");
  });
});

describe("ModeResultCard failed receipts", () => {
  const error =
    "Error: Bot Alpha does not cover this subject; Bot Beta does. Message Bot Beta instead. Nothing was sent.\n" +
    'Expected: codemode.message_bot({ bot_id?: string; message: string; intent: "request" | "fyi" }) => JSON. Call codemode.describe({ name: "message_bot" }) for full description and schema.';

  it("leads with the sentences and folds the call signature behind a disclosure", async () => {
    await render({
      ...code,
      status: "error",
      error,
      returnPreview: undefined,
      outputPreview: undefined,
    });
    const message = container.querySelector("p.text-destructive");
    expect(message?.textContent).toBe(
      "Bot Alpha does not cover this subject; Bot Beta does. Message Bot Beta instead. Nothing was sent.",
    );
    expect(container.textContent).not.toContain("Error: Bot Alpha");
    expect(container.textContent).not.toContain("codemode.message_bot(");
    const disclosure = [...container.querySelectorAll("button")].find(
      (b) => b.textContent?.includes("Show all") && b.getAttribute("aria-expanded") === "false",
    );
    await act(async () => disclosure?.click());
    expect(container.textContent).toContain("codemode.message_bot({ bot_id?: string;");
    expect(container.textContent).toContain('Call codemode.describe({ name: "message_bot" })');
  });

  it("keeps the failed tool visible past the top eight, in the destructive tone", async () => {
    const names = Array.from({ length: 11 }, (_, index) => `tool_${index}`);
    await render({
      ...code,
      status: "error",
      tools: names,
      toolCounts: names.map((_, index) => 20 - index),
      failedTool: "tool_10",
      error: "Error: boom",
      returnPreview: undefined,
      outputPreview: undefined,
    });
    expect(header()?.getAttribute("aria-expanded")).toBe("true");
    const failed = [...container.querySelectorAll("span")].find(
      (el) =>
        el.textContent === "tool_10" && el.parentElement?.className.includes("text-destructive"),
    );
    expect(failed).toBeDefined();
    expect(container.textContent).toContain("+2");
  });

  it("shows the tools beyond the top eight in place when asked", async () => {
    const names = Array.from({ length: 11 }, (_, index) => `tool_${index}`);
    await render({
      ...code,
      status: "ok",
      tools: names,
      toolCounts: names.map((_, index) => 20 - index),
      returnPreview: undefined,
      outputPreview: "done",
    });
    await openReceipt();
    expect(container.textContent).not.toContain("tool_9");
    const toggle = [...container.querySelectorAll("button")].find(
      (b) => b.textContent?.includes("Show all") && b.getAttribute("aria-expanded") === "false",
    );
    await act(async () => toggle?.click());
    expect(container.textContent).toContain("tool_9");
    expect(container.textContent).toContain("Show less");
  });

  it("draws labeled JSON as a label beside its value", async () => {
    await render({
      ...code,
      status: "truncated",
      returnPreview: undefined,
      outputPreview: 'MEM fix: {"ok":true}',
    });
    expect(container.textContent).toContain("MEM fix");
    expect(container.textContent).toContain("Ok");
    expect(container.textContent).not.toContain('{"ok":true}');
  });
});

describe("ModeResultCard overflow and JSON Lines", () => {
  const owner = [
    '[{"n":"file-a.pdf","id":"cmx0example0000000000001","size":35136428,"folder":"bf_0000000000000000000000000001"},{"n":"file-b.docx","id":"cmx0example0000000000002","size":22427387,"folder":"bf_0000000000000000000000000002"}, …]',
    '["file-c.pdf","file-d.docx","file-e.pdf", …]',
  ].join("\n");

  it("draws JSON Lines as separate values with a divider, and sizes and ids humanized", async () => {
    await render({ ...code, status: "truncated", returnPreview: undefined, outputPreview: owner });
    expect(container.querySelectorAll("hr")).toHaveLength(1);
    const size = [...container.querySelectorAll("td")].find((td) => td.textContent === "33.5 MB");
    expect(size?.getAttribute("title")).toBe("35136428");
    expect(container.textContent).toContain("cmx0ex…0001");
    expect(container.textContent).not.toContain("cmx0example0000000000001");
    expect(container.textContent).toContain("file-c.pdf");
  });

  it("keeps a long list's first twenty items behind a Show all control", async () => {
    const items = Array.from({ length: 25 }, (_, index) => `item-${index + 1}`);
    await render({
      ...code,
      status: "truncated",
      returnPreview: undefined,
      outputPreview: JSON.stringify(items),
    });
    expect(container.textContent).toContain("item-20");
    expect(container.textContent).not.toContain("item-21");
    await act(async () => buttonWithText("Show all")?.click());
    expect(container.textContent).toContain("item-25");
  });

  it("keeps the card and its output panel inside their container, with long text wrapping", async () => {
    await render({
      ...code,
      status: "truncated",
      returnPreview: undefined,
      outputPreview: "x".repeat(2_000),
    });
    const card = container.querySelector("div.rounded-xl");
    expect(card?.className).toContain("min-w-0");
    expect(card?.className).toContain("max-w-full");
    const panel = container.querySelector("div.overflow-hidden.rounded-lg");
    expect(panel?.className).toContain("min-w-0");
    const scroller = container.querySelector("div.max-h-80");
    expect(scroller?.className).toContain("min-w-0");
    expect(container.querySelector("pre, div.wrap-anywhere")?.className).toContain("wrap-anywhere");
  });

  it("scrolls a wide table inside its own box, never the card", async () => {
    await render({
      ...code,
      status: "truncated",
      returnPreview: undefined,
      outputPreview: `id | ${"a".repeat(300)}\n1 | ${"b".repeat(300)}`,
    });
    const scroller = container.querySelector("table")?.parentElement;
    expect(scroller?.className).toContain("overflow-x-auto");
    expect(scroller?.className).toContain("min-w-0");
    expect(container.querySelector("div.rounded-xl")?.className).toContain("max-w-full");
  });
});

describe("ModeResultCard live receipt shapes", () => {
  const note = "Sent to Engineer Bot · Software. Delivery is async; a reply wakes you later.";
  const result = (id: string, name: string) => JSON.stringify({ ok: true, botId: id, name, note });
  // Three results from one console.log(a, b, c): one line, joined by spaces, no ellipsis.
  const joined = [
    result("cmx0example0000000000001", "Engineer Bot · Software"),
    result("cmx0example0000000000002", "Engineer Bot · Research"),
    result("cmx0example0000000000003", "Engineer Bot · Review"),
  ].join(" ");

  it("draws joined JSON values as data with the raw toggle, not as plain text", async () => {
    await render({ ...code, status: "ok", returnPreview: undefined, outputPreview: joined });
    await openReceipt();
    expect(container.querySelector("button[aria-label='Show raw']")).not.toBeNull();
    expect(container.querySelector("pre")).toBeNull();
    expect(container.textContent).toContain("Engineer Bot · Research");
    expect(container.textContent).toContain("Bot id");
    expect(container.textContent).toContain("cmx0ex…0001");
  });

  it("draws a value the output cut mid-string as a partial view with an ellipsis", async () => {
    await render({
      ...code,
      status: "truncated",
      returnPreview: undefined,
      outputPreview: joined.slice(0, 250),
    });
    expect(container.querySelector("pre")).toBeNull();
    expect(container.textContent).toContain("cmx0ex…0002");
    expect(container.textContent).toContain("…");
  });

  it("keeps every text path wrapping inside the card", async () => {
    const long = "y".repeat(2_000);
    await render({
      ...code,
      status: "truncated",
      returnPreview: undefined,
      outputPreview: [
        `id | body | state\n1 | ${long} | open`,
        long,
        `MEM fix: {"ok":true,"detail":"${long}"}`,
        `{"detail":"${long}"}`,
      ].join("\n"),
    });
    const scroller = container.querySelector("div.max-h-80");
    expect(scroller?.className).toContain("wrap-anywhere");
    expect(container.querySelectorAll(".wrap-anywhere").length).toBeGreaterThanOrEqual(4);
    expect(container.querySelector("dl dd.wrap-anywhere")).not.toBeNull();
    expect(container.querySelector("dd.wrap-anywhere")).not.toBeNull();
    const cell = container.querySelector("td.wrap-anywhere");
    expect(cell).not.toBeNull();
    expect(cell?.closest("div.overflow-x-auto")?.className).toContain("min-w-0");
  });
});
