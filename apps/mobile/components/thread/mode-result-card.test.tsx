import type { ModeResultBlock } from "@rakazo/contracts";
import type { ReactNode } from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", async () => {
  const { createElement: create } = await import("react");
  return {
    Platform: {
      OS: "ios",
      select: (options: { ios?: unknown; default?: unknown }) => options.ios ?? options.default,
    },
    Pressable: ({
      accessibilityLabel,
      accessibilityState,
      children,
    }: {
      accessibilityLabel?: string;
      accessibilityState?: { expanded?: boolean };
      children?: ReactNode;
    }) =>
      create(
        "button",
        {
          type: "button",
          "aria-label": accessibilityLabel,
          "aria-expanded": accessibilityState?.expanded ? "true" : "false",
        },
        children,
      ),
    ScrollView: "div",
    StyleSheet: { create: <T,>(styles: T) => styles, hairlineWidth: 1 },
    Text: "span",
    View: "div",
  };
});

vi.mock("@rakazo/chat-ui/native", async () => {
  const { createElement: create } = await import("react");
  return {
    ChatMarkdown: ({ children }: { children?: string }) =>
      create("div", { "data-markdown": "true" }, children),
    useNativeLinkConfirm: () => () => undefined,
  };
});

vi.mock("../../lib/native/native", () => ({
  useResolvedAppearance: () => "dark",
  useMobileTokens: () => ({
    card: "#202020",
    border: "#383838",
    foreground: "#ffffff",
    muted: "#2a2a2a",
    mutedForeground: "#a0a0a0",
    success: "#4caf50",
    warning: "#ffb300",
    destructive: "#ef5350",
  }),
}));

vi.mock("../native/native-symbol", () => ({
  NativeSymbol: () => null,
}));

import { ModeResultCard } from "./mode-result-card";

function render(block: ModeResultBlock): string {
  return renderToStaticMarkup(createElement(ModeResultCard, { block }));
}

const code: ModeResultBlock = {
  kind: "mode_result",
  mode: "code",
  status: "ok",
  callsCount: 5,
  writesCount: 1,
  durationMs: 1_200,
  tools: ["shell", "drive_search"],
  returnPreview: "created the draft",
};

describe("ModeResultCard", () => {
  it("collapses a clean code receipt to its header, naming the metrics and tools", () => {
    const html = render(code);
    expect(html).toContain("Code receipt");
    expect(html).toContain("5 calls");
    expect(html).toContain("1 write");
    expect(html).toContain("1.2s");
    expect(html).toContain("shell");
    expect(html).toContain("drive_search");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("created the draft");
  });

  it("opens a failed code receipt by default", () => {
    const html = render({
      ...code,
      status: "error",
      tools: ["shell"],
      error: "Command exited 1",
    });
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain("shell");
    expect(html).toContain("created the draft");
    expect(html).toContain("Failed");
    expect(html).toContain("Command exited 1");
  });

  it("shows a shell result's stdout as text, not its JSON envelope", () => {
    const html = render({
      ...code,
      status: "error",
      returnPreview: undefined,
      outputPreview: '{"stdout":"logged work_log #1815\\n","stderr":"","code":0}',
    });
    expect(html).toContain("logged work_log #1815");
    expect(html).not.toContain('"stdout"');
  });

  it("lists a document turn's files and its check", () => {
    const html = render({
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
          action: "patched",
        },
      ],
      check: { ok: true, errors: [], warnings: ["Footer repeats the title"] },
    });
    expect(html).toContain("Quarterly report");
    expect(html).toContain("client-report");
    expect(html).toContain("Report.docx");
    expect(html).toContain("Edited");
    expect(html).toContain("v2");
    expect(html).toContain("3 pages");
    expect(html).toContain("Footer repeats the title");
    expect(html).toContain("Warnings");
    expect(html).not.toContain("aria-expanded");
  });

  it("previews a data turn's first rows and its total", () => {
    const html = render({
      kind: "mode_result",
      mode: "data",
      status: "error",
      sourceName: "sales.xlsx",
      columns: ["region", "amount"],
      rows: Array.from({ length: 12 }, (_, index) => ({
        region: `North ${index + 1}`,
        amount: index + 1,
      })),
      totalRows: 40,
      formulaCheck: { ok: false, errors: ["#REF! in C4"] },
    });
    expect(html).toContain("sales.xlsx");
    expect(html).toContain("region");
    expect(html).toContain("North 1");
    expect(html).toContain("North 5");
    expect(html).not.toContain("North 6");
    expect(html).toContain("Showing 5 of 40 rows");
    expect(html).toContain("#REF! in C4");
    expect(html).toContain("Failed");
  });

  it("says when every formula checked out", () => {
    const html = render({
      kind: "mode_result",
      mode: "data",
      status: "ok",
      columns: ["amount"],
      rows: [{ amount: 1 }],
      totalRows: 1,
      formulaCheck: { ok: true, errors: [] },
    });
    expect(html).toContain("Formulas pass");
    expect(html).not.toContain("Failed");
  });
});

describe("ModeResultCard tool counts and tables", () => {
  const owner = "cmwdd554dyp97k8o9jiw4pruf";

  it("names the most-called tools first, with their counts", () => {
    const html = render({
      ...code,
      status: "truncated",
      tools: ["shell", "ticket_get", "memory"],
      toolCounts: [1, 6, 3],
      returnPreview: undefined,
      outputPreview: "done",
    });
    expect(html).toContain("ticket_get");
    expect(html).toContain("×6");
    expect(html.indexOf("ticket_get")).toBeLessThan(html.indexOf("memory"));
    expect(html.indexOf("memory")).toBeLessThan(html.lastIndexOf("shell"));
  });

  it("shows pipe rows as a grid with id-like cells shortened", () => {
    const html = render({
      ...code,
      status: "truncated",
      returnPreview: undefined,
      outputPreview: [
        `TASK-484 | doing | owner: ${owner} | comments: 2`,
        `TASK-486 | done | owner: ${owner} | comments: 10`,
      ].join("\n"),
    });
    expect(html).toContain("cmwdd5…pruf");
    expect(html).not.toContain(owner);
    expect(html).toContain("owner");
    expect(html).toContain("TASK-484");
  });
});

describe("ModeResultCard formatted output", () => {
  const open = { ...code, status: "truncated" as const, returnPreview: undefined };

  it("hands a markdown report to the markdown renderer", () => {
    const html = render({ ...open, outputPreview: "**Keep** the decision\n- one\n- two" });
    expect(html).toContain('data-markdown="true"');
    expect(html).toContain("**Keep** the decision");
  });

  it("labels YAML values and offers the raw view", () => {
    const html = render({ ...open, outputPreview: "name: rakazo\nport: 3100" });
    expect(html).toContain("Name");
    expect(html).toContain("rakazo");
    expect(html).toContain("Show raw");
  });

  it("offers no raw view for plain output", () => {
    const html = render({ ...open, outputPreview: "created the draft" });
    expect(html).not.toContain("Show raw");
  });

  it("shows a diff's removed and added lines", () => {
    const html = render({ ...open, outputPreview: "@@ -1 +1 @@\n-old line\n+new line" });
    expect(html).toContain("-old line");
    expect(html).toContain("+new line");
  });
});

describe("ModeResultCard failed receipt", () => {
  it("leads with the failure's sentences and keeps the call signature out of sight until asked", () => {
    const html = render({
      ...code,
      status: "error",
      returnPreview: undefined,
      outputPreview: undefined,
      error:
        'Error: Bot Alpha does not cover this subject. Nothing was sent.\nExpected: codemode.message_bot({ bot_id?: string; intent: "fyi" }) => JSON. Call codemode.describe({ name: "message_bot" }) for full description and schema.',
    });
    expect(html).toContain("Bot Alpha does not cover this subject. Nothing was sent.");
    expect(html).not.toContain("Error: Bot Alpha");
    expect(html).toContain("Show all");
    expect(html).not.toContain("codemode.message_bot(");
  });

  it("shows the top eight tools and a control for the rest", () => {
    const names = Array.from({ length: 11 }, (_, index) => `tool_${index}`);
    const html = render({
      ...code,
      status: "truncated",
      tools: names,
      toolCounts: names.map((_, index) => 20 - index),
      returnPreview: undefined,
      outputPreview: "done",
    });
    expect(html).toContain("tool_7");
    expect(html).not.toContain("tool_9");
    expect(html).toContain("+3");
  });
});

describe("ModeResultCard JSON Lines and sizes", () => {
  it("draws each JSON line as its own value, with byte sizes humanized", () => {
    const html = render({
      ...code,
      status: "truncated",
      returnPreview: undefined,
      outputPreview: [
        '[{"n":"file-a.pdf","id":"cmx0example0000000000001","size":35136428}, …]',
        '["file-c.pdf","file-d.docx", …]',
      ].join("\n"),
    });
    expect(html).toContain("33.5 MB");
    expect(html).not.toContain("35136428");
    expect(html).toContain("cmx0ex…0001");
    expect(html).toContain("file-c.pdf");
  });
});

describe("ModeResultCard values joined on one line", () => {
  it("draws three joined JSON values as data, the last one cut short", () => {
    const note = "Sent to Engineer Bot · Software. Delivery is async; a reply wakes you later.";
    const value = (id: string) =>
      JSON.stringify({ ok: true, botId: id, name: "Engineer Bot", note });
    const html = render({
      ...code,
      status: "truncated",
      returnPreview: undefined,
      outputPreview: `${value("cmx0example0000000000001")} ${value("cmx0example0000000000002")} ${value("cmx0example0000000000003").slice(0, 80)}`,
    });
    expect(html).toContain("cmx0ex…0001");
    expect(html).toContain("cmx0ex…0002");
    expect(html).not.toContain("{&quot;ok&quot;");
    expect(html).toContain("…");
  });
});
