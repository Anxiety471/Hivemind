import { crc32, deflateRawSync } from "node:zlib";
import { ClientError } from "@rakazo/core";
import { describe, expect, it, vi } from "vitest";
import type { RunContext } from "../assembly/run-context.js";
import {
  buildModeTurnEndBlocks,
  createModeTurnState,
  recordDataModeTurn,
} from "../lifecycle/mode-turn-end.js";
import type { ToolCall } from "./run-tool-gate.js";
import type { DataModeTurnEvent } from "./run-tools-data-mode.js";
import { dataModeTools, registerDataModeTurnRecorder } from "./run-tools-data-mode.js";

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** A deflated ZIP archive, written here so the adapters package needs no ZIP library. */
function makeZip(files: Record<string, string>): Uint8Array {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = Buffer.from(content, "utf8");
    const data = deflateRawSync(raw);
    const nameBuffer = Buffer.from(name, "utf8");
    const crc = crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuffer.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuffer.length, 28);
    central.writeUInt32LE(offset, 42);
    const entry = Buffer.concat([local, nameBuffer, data]);
    locals.push(entry);
    centrals.push(Buffer.concat([central, nameBuffer]));
    offset += entry.length;
  }
  const centralBytes = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(centralBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, centralBytes, end]));
}

function xlsxBytes(rowsXml: string, sheetName = "Sales"): Uint8Array {
  const workbook = `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${sheetName}" sheetId="1" r:id="rId1"/></sheets></workbook>`;
  const rels = `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`;
  const worksheet = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowsXml}</sheetData></worksheet>`;
  return makeZip({
    "xl/workbook.xml": workbook,
    "xl/_rels/workbook.xml.rels": rels,
    "xl/worksheets/sheet1.xml": worksheet,
  });
}

const GOOD_XLSX = xlsxBytes(
  [
    '<row r="1"><c r="A1" t="inlineStr"><is><t>region</t></is></c><c r="B1" t="inlineStr"><is><t>amount</t></is></c></row>',
    '<row r="2"><c r="A2" t="inlineStr"><is><t>North</t></is></c><c r="B2"><v>10</v></c></row>',
  ].join(""),
);

const ERROR_XLSX = xlsxBytes(
  [
    '<row r="1"><c r="A1" t="inlineStr"><is><t>region</t></is></c><c r="B1" t="inlineStr"><is><t>amount</t></is></c></row>',
    '<row r="2"><c r="A2" t="inlineStr"><is><t>North</t></is></c><c r="B2"><v>10</v></c></row>',
    '<row r="14"><c r="D14" t="e"><v>#DIV/0!</v></c></row>',
  ].join(""),
);

function makeCall(action: string, args: Record<string, unknown> = {}): ToolCall {
  return {
    name: "data_mode",
    args: { action, ...args },
    executionId: "exec-1",
    finish: (result: unknown) => result,
  } as unknown as ToolCall;
}

async function* events(
  items: Array<Record<string, unknown>>,
): AsyncGenerator<Record<string, unknown>> {
  for (const item of items) yield item;
}

type CtxOptions = {
  sandbox?: boolean;
  file?: {
    id: string;
    name: string;
    mimeType: string;
    size: number;
    version: number;
    bytes: Uint8Array;
  };
};

function makeCtx(options: CtxOptions = {}) {
  const created = vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
    id: "art-1",
    name: data.name,
    mimeType: data.mimeType,
    version: data.version,
  }));
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ lock: "1" }]),
    artifact: { findFirst: vi.fn().mockResolvedValue(null), create: created },
  };
  const prisma = {
    artifact: {
      findFirst: vi.fn().mockResolvedValue(
        options.file
          ? {
              id: options.file.id,
              name: options.file.name,
              mimeType: options.file.mimeType,
              size: options.file.size,
              storageKey: "blob-1",
              version: options.file.version,
            }
          : null,
      ),
    },
    fileFolder: { findFirst: vi.fn().mockResolvedValue({ id: "folder-1" }) },
    $transaction: vi.fn(async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)),
  };
  const artifacts = {
    get: vi.fn().mockResolvedValue(options.file?.bytes ?? new Uint8Array()),
    put: vi.fn().mockResolvedValue({ id: "blob-2", hash: "hash" }),
    remove: vi.fn().mockResolvedValue(undefined),
  };
  const sandbox = {
    writeFile: vi.fn().mockResolvedValue(undefined),
    readFile: vi.fn().mockResolvedValue(GOOD_XLSX),
    execute: vi.fn(),
  };
  const deps: Record<string, unknown> = {
    prisma,
    artifacts,
    events: { publishSpaceChange: vi.fn() },
    maxUploadSizeBytes: 10 * 1024 * 1024,
  };
  if (options.sandbox !== false) deps.sandbox = sandbox;
  const ctx = {
    run: { id: "run-1", spaceId: "space-1", userId: "user-1" },
    bot: { id: "bot-1", name: "Analyst" },
    thread: { id: "thread-1", groupId: null },
    source: {},
    secrets: [],
    context: { signal: new AbortController().signal },
    computer: { get: vi.fn().mockResolvedValue({ id: "computer-1", kind: "host" }) },
    deps,
  } as unknown as RunContext;
  return { ctx, prisma, artifacts, sandbox, created };
}

function rowsForArgs(): Array<Record<string, unknown>> {
  return [
    { region: "North", product: "A", amount: 10 },
    { region: "North", product: "B", amount: 20 },
    { region: "South", product: "A", amount: 5 },
  ];
}

describe("data mode inspect", () => {
  it("profiles inline rows and records the turn event", async () => {
    const { ctx } = makeCtx();
    const turn: DataModeTurnEvent[] = [];
    registerDataModeTurnRecorder(ctx, (event) => turn.push(event));

    const result = (await dataModeTools.data_mode!(
      ctx,
      makeCall("inspect", { rows: rowsForArgs() }),
    )) as {
      ok: boolean;
      rowCount: number;
      columns: Array<{ column: string; type: string }>;
      report: string;
      samples: unknown[];
    };

    expect(result.ok).toBe(true);
    expect(result.rowCount).toBe(3);
    expect(result.columns[0]).toMatchObject({ column: "region", type: "string" });
    expect(result.columns[2]).toMatchObject({ column: "amount", type: "number", sum: 35 });
    expect(result.report).toContain("3 rows × 3 columns");
    expect(result.samples).toHaveLength(3);
    expect(turn).toEqual([
      expect.objectContaining({
        columns: ["region", "product", "amount"],
        totalRows: 3,
        sourceName: "inline data",
      }),
    ]);
    expect(turn[0]!.rows).toHaveLength(3);
  });

  it("reads a CSV file from Space Drive", async () => {
    const { ctx, prisma } = makeCtx({
      file: {
        id: "file-1",
        name: "sales.csv",
        mimeType: "text/csv",
        size: 24,
        version: 2,
        bytes: new TextEncoder().encode("region,amount\nNorth,00123\n"),
      },
    });

    const result = (await dataModeTools.data_mode!(
      ctx,
      makeCall("inspect", { file_id: "file-1" }),
    )) as { sourceName: string; samples: Array<Record<string, unknown>> };

    expect(result.sourceName).toBe("sales.csv");
    expect(result.samples).toEqual([{ region: "North", amount: "00123" }]);
    expect(prisma.artifact.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "file-1", spaceId: "space-1", trashedAt: null }),
      }),
    );
  });

  it("refuses an unknown file and an unsupported type", async () => {
    const { ctx } = makeCtx();
    await expect(
      dataModeTools.data_mode!(ctx, makeCall("inspect", { file_id: "missing" })),
    ).rejects.toThrow(ClientError);

    const unsupported = makeCtx({
      file: {
        id: "file-2",
        name: "notes.md",
        mimeType: "text/markdown",
        size: 4,
        version: 1,
        bytes: new TextEncoder().encode("hi"),
      },
    });
    await expect(
      dataModeTools.data_mode!(unsupported.ctx, makeCall("inspect", { file_id: "file-2" })),
    ).rejects.toThrow(/CSV, TSV, JSON and XLSX/);
  });
});

describe("data mode query", () => {
  it("filters and groups inline rows", async () => {
    const { ctx } = makeCtx();
    const result = (await dataModeTools.data_mode!(
      ctx,
      makeCall("query", {
        rows: rowsForArgs(),
        where: [{ column: "amount", op: "gte", value: 10 }],
        group_by: ["region"],
        aggregates: [
          { as: "rows", op: "count" },
          { as: "total", op: "sum", column: "amount" },
        ],
        sort_by: [{ column: "total", dir: "desc" }],
      }),
    )) as {
      columns: string[];
      rows: Array<Record<string, unknown>>;
      totalRows: number;
      truncated: boolean;
      summary: Record<string, number>;
    };

    expect(result.columns).toEqual(["region", "rows", "total"]);
    expect(result.rows).toEqual([{ region: "North", rows: 2, total: 30 }]);
    expect(result.totalRows).toBe(1);
    expect(result.truncated).toBe(false);
    expect(result.summary).toMatchObject({ rows: 1, matched: 2, sum_total: 30 });
  });

  it("rejects a filter over a column the table does not have", async () => {
    const { ctx } = makeCtx();
    await expect(
      dataModeTools.data_mode!(
        ctx,
        makeCall("query", {
          rows: rowsForArgs(),
          where: [{ column: "profit", op: "gt", value: 1 }],
        }),
      ),
    ).rejects.toThrow(ClientError);
  });
});

describe("data mode check", () => {
  it("reports formula errors from an XLSX without a computer", async () => {
    const { ctx } = makeCtx({
      sandbox: false,
      file: {
        id: "file-1",
        name: "book.xlsx",
        mimeType: XLSX_MIME,
        size: ERROR_XLSX.byteLength,
        version: 1,
        bytes: ERROR_XLSX,
      },
    });
    const result = (await dataModeTools.data_mode!(
      ctx,
      makeCall("check", { file_id: "file-1", numeric_columns: ["amount"] }),
    )) as { ok: boolean; errors: string[]; formulaErrors: string[] };

    expect(result.ok).toBe(false);
    expect(result.formulaErrors).toEqual(["Sales!D14: #DIV/0!"]);
    expect(result.errors).toContain("Sales!D14: #DIV/0!");
  });

  it("merges docutil check findings from the computer", async () => {
    const { ctx, sandbox } = makeCtx({
      file: {
        id: "file-1",
        name: "book.xlsx",
        mimeType: XLSX_MIME,
        size: ERROR_XLSX.byteLength,
        version: 1,
        bytes: ERROR_XLSX,
      },
    });
    sandbox.execute
      .mockImplementationOnce(() =>
        events([
          {
            type: "stdout",
            data: JSON.stringify({
              ok: false,
              errors: ["spreadsheet error: Sales!D14 shows #DIV/0!", "empty sheet Sales"],
              warnings: ["formulas have no cached value"],
            }),
          },
          { type: "exit", code: 1 },
        ]),
      )
      .mockImplementationOnce(() => events([{ type: "exit", code: 0 }]));

    const result = (await dataModeTools.data_mode!(
      ctx,
      makeCall("check", { file_id: "file-1" }),
    )) as { ok: boolean; errors: string[]; warnings: string[]; formulaErrors: string[] };

    expect(result.ok).toBe(false);
    expect(result.formulaErrors).toContain("Sales!D14: #DIV/0!");
    expect(result.formulaErrors).toContain("Sales!D14 shows #DIV/0!");
    expect(result.errors).toContain("empty sheet Sales");
    expect(result.warnings).toContain("formulas have no cached value");
    expect(sandbox.writeFile).toHaveBeenCalledOnce();
  });
});

describe("data mode build_sheet", () => {
  const sheetArgs = {
    name: "Report",
    sheets: [
      {
        name: "Sales",
        columns: ["region", "amount"],
        rows: [
          { region: "North", amount: 10 },
          { region: "South", amount: 20 },
        ],
      },
    ],
  };

  it("writes a CSV to Space Drive without a computer", async () => {
    const { ctx, artifacts, created, prisma } = makeCtx({ sandbox: false });
    const turn: DataModeTurnEvent[] = [];
    registerDataModeTurnRecorder(ctx, (event) => turn.push(event));

    const result = (await dataModeTools.data_mode!(ctx, makeCall("build_sheet", sheetArgs))) as {
      ok: boolean;
      fileId: string;
      name: string;
      mimeType: string;
      version: number;
      contentUrl: string;
      formulaCheck: { ok: boolean; errors: string[] };
      totalRows: number;
    };

    expect(result).toMatchObject({
      ok: true,
      fileId: "art-1",
      name: "Report.csv",
      mimeType: "text/csv",
      version: 1,
      contentUrl: "/api/v1/files/art-1/content",
      formulaCheck: { ok: true, errors: [] },
      totalRows: 2,
    });
    const put = artifacts.put.mock.calls[0]![0] as { bytes: Uint8Array; mimeType: string };
    expect(put.mimeType).toBe("text/csv");
    expect(new TextDecoder().decode(put.bytes)).toBe("region,amount\r\nNorth,10\r\nSouth,20\r\n");
    expect(created).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ name: "Report.csv", folderId: "folder-1", version: 1 }),
      }),
    );
    expect(prisma.fileFolder.findFirst).toHaveBeenCalled();
    expect(turn[0]?.files?.[0]).toMatchObject({ fileId: "art-1", name: "Report.csv" });
  });

  it("writes a styled XLSX through the computer and checks it", async () => {
    const { ctx, sandbox } = makeCtx();
    sandbox.execute
      .mockImplementationOnce(() =>
        events([
          { type: "stdout", data: "" },
          { type: "exit", code: 0 },
        ]),
      )
      .mockImplementationOnce(() =>
        events([
          { type: "stdout", data: JSON.stringify({ ok: true, errors: [], warnings: [] }) },
          { type: "exit", code: 0 },
        ]),
      )
      .mockImplementationOnce(() => events([{ type: "exit", code: 0 }]));

    const result = (await dataModeTools.data_mode!(
      ctx,
      makeCall("build_sheet", { ...sheetArgs, format: "xlsx" }),
    )) as {
      ok: boolean;
      name: string;
      mimeType: string;
      formulaCheck: { ok: boolean };
    };

    expect(result).toMatchObject({
      ok: true,
      name: "Report.xlsx",
      mimeType: XLSX_MIME,
      formulaCheck: { ok: true },
    });
    expect(sandbox.writeFile).toHaveBeenCalledTimes(2);
    const specWrite = sandbox.writeFile.mock.calls[0]![1] as { path: string; content: Uint8Array };
    expect(specWrite.path).toMatch(/^\/tmp\/data-mode-.*\.json$/);
    expect(JSON.parse(new TextDecoder().decode(specWrite.content)).sheets[0]).toMatchObject({
      name: "Sales",
      columns: ["region", "amount"],
    });
    const run = sandbox.execute.mock.calls[0] as unknown as [unknown, { argv: string[] }];
    expect(run[1].argv[0]).toBe("python3");
    expect(sandbox.readFile).toHaveBeenCalled();
    expect(sandbox.execute).toHaveBeenCalledTimes(3);
  });

  it("refuses xlsx when the computer is unavailable", async () => {
    const { ctx, artifacts } = makeCtx({ sandbox: false });
    await expect(
      dataModeTools.data_mode!(ctx, makeCall("build_sheet", { ...sheetArgs, format: "xlsx" })),
    ).rejects.toThrow(/computer/);
    expect(artifacts.put).not.toHaveBeenCalled();
  });

  it("validates the sheet spec before writing anything", async () => {
    const { ctx, artifacts } = makeCtx();
    await expect(
      dataModeTools.data_mode!(
        ctx,
        makeCall("build_sheet", {
          sheets: [{ name: "Sales", columns: ["amount"], rows: [{ amount: 1, region: "North" }] }],
        }),
      ),
    ).rejects.toThrow(/columns not in columns/);
    expect(artifacts.put).not.toHaveBeenCalled();
  });
});

describe("data mode chart", () => {
  it("builds a plot spec and records the turn event", async () => {
    const { ctx } = makeCtx();
    const turn: DataModeTurnEvent[] = [];
    registerDataModeTurnRecorder(ctx, (event) => turn.push(event));

    const result = (await dataModeTools.data_mode!(
      ctx,
      makeCall("chart", {
        rows: rowsForArgs(),
        chart_type: "bar",
        x: "region",
        y: "amount",
        title: "Sales by region",
      }),
    )) as { ok: boolean; spec: { title: string; marks: Array<{ type: string }> }; count?: number };

    expect(result.ok).toBe(true);
    expect(result.spec.title).toBe("Sales by region");
    expect(result.spec.marks).toEqual([{ type: "barY", options: { x: "region", y: "amount" } }]);
    expect(turn[0]).toMatchObject({
      title: "Sales by region",
      columns: ["region", "product", "amount"],
      totalRows: 3,
    });
  });

  it("refuses a chart without axes", async () => {
    const { ctx } = makeCtx();
    await expect(
      dataModeTools.data_mode!(ctx, makeCall("chart", { rows: rowsForArgs(), chart_type: "bar" })),
    ).rejects.toThrow(ClientError);
  });
});

describe("data mode dispatch", () => {
  it("feeds the turn's receipt and the card for the spreadsheet it wrote", async () => {
    const { ctx } = makeCtx({ sandbox: false });
    const state = createModeTurnState();
    // Wired exactly as createRunContext does, so this covers the handler's event to the turn end.
    registerDataModeTurnRecorder(ctx, (event) => recordDataModeTurn(state, event));

    await dataModeTools.data_mode!(
      ctx,
      makeCall("build_sheet", {
        name: "Report",
        sheets: [
          {
            name: "Sales",
            columns: ["region", "amount"],
            rows: [
              { region: "North", amount: 10 },
              { region: "South", amount: 20 },
            ],
          },
        ],
      }),
    );

    const blocks = buildModeTurnEndBlocks(state, []);
    expect(blocks[0]).toMatchObject({
      kind: "mode_result",
      mode: "data",
      status: "ok",
      columns: ["region", "amount"],
      totalRows: 2,
      rows: [
        { region: "North", amount: 10 },
        { region: "South", amount: 20 },
      ],
    });
    expect(blocks[1]).toMatchObject({
      kind: "file",
      artifactId: "art-1",
      mimeType: "text/csv",
      name: "Report.csv",
    });
  });

  it("refuses an unknown action", async () => {
    const { ctx } = makeCtx();
    await expect(dataModeTools.data_mode!(ctx, makeCall("pivot"))).rejects.toThrow(
      /Unknown data_mode/,
    );
  });
});
