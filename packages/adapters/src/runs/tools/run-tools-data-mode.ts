import { createHash } from "node:crypto";
import {
  ARTIFACT_DESCRIPTION_MAX_LENGTH,
  ATTACHMENT_MAX_BYTES,
  FILE_UPLOAD_MAX_BYTES,
  fileContentPath,
  MAX_CHART_DATA_ROWS,
} from "@rakazo/contracts";
import {
  AttachmentValidationError,
  ClientError,
  normalizeFileSlug,
  slugifyFileName,
  validateDriveName,
} from "@rakazo/core";
import type {
  TabularAggregate,
  TabularCell,
  TabularFilter,
  TabularFilterOp,
  TabularPlotType,
  TabularQuery,
  TabularRow,
  TabularSort,
} from "@rakazo/core/documents/tabular-data";
import {
  buildPlotSpecFromTable,
  checkTabularDataset,
  inspectTabularDataset,
  parseCsvText,
  parseJsonTable,
  parseXlsxTables,
  queryTabularDataset,
  serializeCsv,
} from "@rakazo/core/documents/tabular-data";
import {
  ensureBotDriveFolder,
  LISTED_ARTIFACT,
  withResolvedArtifactVersion,
  withTransactionRetry,
} from "@rakazo/db";
import { bestEffort, getLogger } from "@rakazo/logging";
import { DATA_MODE, DATA_MODE_ACTIONS } from "../../tools/data-mode.tool-definition.js";
import type { RunContext } from "../assembly/run-context.js";
import type { ToolCall, ToolHandler, ToolHandlers } from "./run-tool-gate.js";
import type { SheetSpec } from "./run-tools-data-mode-sheet.js";
import {
  docutilCheck,
  generateXlsx,
  isSpreadsheetError,
  SOURCE_MAX_BYTES,
} from "./run-tools-data-mode-sheet.js";
import { artifactGroupId } from "./run-tools-files.js";

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const CSV_MIME = "text/csv";
/** Rows a turn-end card previews; the block schema allows this many. */
const PREVIEW_ROWS = 50;
const MAX_SHEETS = 20;
const MAX_FORMULAS = 500;
const MAX_SHEET_NAME = 31;
const CELL_REFERENCE = /^[A-Z]{1,3}[1-9][0-9]{0,6}$/;

/** The card a data-mode turn ends with, matching `ModeResultBlock` for mode "data". */
export type DataModeTurnEvent = {
  title?: string;
  sourceName?: string;
  columns: string[];
  rows: Array<Record<string, string | number | boolean | null>>;
  totalRows: number;
  truncated?: boolean;
  summary?: Record<string, string | number>;
  formulaCheck?: { ok: boolean; errors: string[] };
  files?: Array<{
    fileId?: string;
    name: string;
    mimeType?: string;
    version?: number;
    size?: number;
    contentUrl?: string;
  }>;
};

export type DataModeTurnRecorder = (event: DataModeTurnEvent) => void;

const turnRecorders = new WeakMap<RunContext, DataModeTurnRecorder>();

/** Hands each finished data-mode action to the caller that renders the turn-end card. */
export function registerDataModeTurnRecorder(
  ctx: RunContext,
  recorder: DataModeTurnRecorder,
): void {
  turnRecorders.set(ctx, recorder);
}

function recordTurnEvent(ctx: RunContext, event: DataModeTurnEvent): void {
  const recorder = turnRecorders.get(ctx);
  if (!recorder) return;
  try {
    recorder(event);
  } catch (error) {
    getLogger().warn("data mode turn event failed", { error });
  }
}

function invalidArgs(message: string): ClientError {
  return new ClientError("BAD_REQUEST", message, "invalid_data_mode_arguments");
}

function actionOf(call: ToolCall): string {
  const action = call.args.action;
  if (typeof action !== "string" || !(DATA_MODE_ACTIONS as readonly string[]).includes(action)) {
    throw new ClientError(
      "BAD_REQUEST",
      `Unknown data_mode action "${String(action)}". Use ${DATA_MODE_ACTIONS.join(", ")}.`,
      "invalid_data_mode_action",
    );
  }
  return action;
}

function stringArg(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function objectArg(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw invalidArgs(`${what} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function listArg(value: unknown, what: string): unknown[] {
  if (!Array.isArray(value)) throw invalidArgs(`${what} must be an array.`);
  return value;
}

function stringListArg(value: unknown, what: string): string[] {
  return listArg(value, what).map((item) => {
    const text = stringArg(item);
    if (!text) throw invalidArgs(`${what} must hold non-empty strings.`);
    return text;
  });
}

function scalarCell(value: unknown, column: string, rowNumber: number): TabularCell {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  throw invalidArgs(
    `Row ${rowNumber} column "${column}" is not text, a number, a boolean or null.`,
  );
}

function readQueryArgs(args: Record<string, unknown>): TabularQuery {
  const query: TabularQuery = {};
  if (args.where !== undefined) {
    query.where = listArg(args.where, "where").map((item, index) => {
      const entry = objectArg(item, `where entry ${index + 1}`);
      const column = stringArg(entry.column);
      const op = stringArg(entry.op);
      if (!column || !op) throw invalidArgs("Every where entry needs a column and an op.");
      return {
        column,
        op: op as TabularFilterOp,
        ...(entry.value === undefined ? {} : { value: entry.value }),
      } satisfies TabularFilter;
    });
  }
  if (args.group_by !== undefined) query.group_by = stringListArg(args.group_by, "group_by");
  if (args.aggregates !== undefined) {
    query.aggregates = listArg(args.aggregates, "aggregates").map((item, index) => {
      const entry = objectArg(item, `aggregate ${index + 1}`);
      const as = stringArg(entry.as);
      const op = stringArg(entry.op);
      if (!as || !op) throw invalidArgs("Every aggregate needs an alias in as and an op.");
      return {
        as,
        op: op as TabularAggregate["op"],
        ...(entry.column === undefined ? {} : { column: stringArg(entry.column) }),
      } satisfies TabularAggregate;
    });
  }
  if (args.select !== undefined) query.select = stringListArg(args.select, "select");
  if (args.sort_by !== undefined) {
    query.sort_by = listArg(args.sort_by, "sort_by").map((item, index) => {
      const entry = objectArg(item, `sort_by entry ${index + 1}`);
      const column = stringArg(entry.column);
      if (!column) throw invalidArgs("Every sort_by entry needs a column.");
      const dir = entry.dir === undefined ? undefined : stringArg(entry.dir);
      if (dir !== undefined && dir !== "asc" && dir !== "desc") {
        throw invalidArgs('sort_by dir is "asc" or "desc".');
      }
      return { column, ...(dir === undefined ? {} : { dir }) } satisfies TabularSort;
    });
  }
  if (args.limit !== undefined) {
    if (typeof args.limit !== "number") throw invalidArgs("limit must be a number.");
    query.limit = args.limit;
  }
  return query;
}

// ---------------------------------------------------------------------------------------------
// Sources
// ---------------------------------------------------------------------------------------------

type SourceKind = "csv" | "tsv" | "json" | "xlsx";

type DriveFile = {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  storageKey: string;
  version: number;
};

type LoadedTable = {
  sourceName: string;
  kind: SourceKind;
  columns: string[];
  rows: TabularRow[];
  sheetName?: string;
  sheets?: string[];
  formulaErrors: string[];
  file?: DriveFile & { bytes: Uint8Array };
};

function sourceKind(mimeType: string, name: string): SourceKind {
  const lower = name.toLowerCase();
  if (lower.endsWith(".csv")) return "csv";
  if (lower.endsWith(".tsv")) return "tsv";
  if (lower.endsWith(".json")) return "json";
  if (lower.endsWith(".xlsx") || mimeType === XLSX_MIME) return "xlsx";
  if (mimeType === CSV_MIME) return "csv";
  if (mimeType === "text/tab-separated-values") return "tsv";
  if (mimeType === "application/json") return "json";
  throw new ClientError(
    "BAD_REQUEST",
    `data_mode reads CSV, TSV, JSON and XLSX files, and "${name}" is ${mimeType || "an unknown type"}.`,
    "unsupported_data_mode_source",
  );
}

async function loadDriveFile(ctx: RunContext, fileId: string): Promise<DriveFile> {
  const row = await ctx.deps.prisma.artifact.findFirst({
    where: { id: fileId, spaceId: ctx.run.spaceId, trashedAt: null, ...LISTED_ARTIFACT },
    select: {
      id: true,
      name: true,
      mimeType: true,
      size: true,
      storageKey: true,
      version: true,
    },
  });
  if (!row) {
    throw new ClientError("NOT_FOUND", "File not found in Space Drive.", "file_not_found");
  }
  return row;
}

async function readSourceBytes(ctx: RunContext, file: DriveFile): Promise<Uint8Array> {
  const artifacts = ctx.deps.artifacts;
  if (!artifacts) {
    throw new ClientError(
      "SERVICE_UNAVAILABLE",
      "Space Drive storage is unavailable in this run.",
      "storage_unavailable",
    );
  }
  if (file.size > SOURCE_MAX_BYTES) {
    throw new ClientError(
      "BAD_REQUEST",
      `"${file.name}" is over the ${Math.round(SOURCE_MAX_BYTES / (1024 * 1024))} MB data_mode read limit.`,
      "source_too_large",
    );
  }
  const bytes = await artifacts.get(file.storageKey, ctx.context);
  if (bytes.byteLength > SOURCE_MAX_BYTES) {
    throw new ClientError(
      "BAD_REQUEST",
      `"${file.name}" is over the ${Math.round(SOURCE_MAX_BYTES / (1024 * 1024))} MB data_mode read limit.`,
      "source_too_large",
    );
  }
  return bytes;
}

function tableFromBytes(
  kind: SourceKind,
  bytes: Uint8Array,
  sheet: string | undefined,
): Omit<LoadedTable, "sourceName"> {
  if (kind === "xlsx") {
    const parsed = parseXlsxTables(bytes, sheet);
    return {
      kind,
      columns: parsed.columns,
      rows: parsed.rows,
      sheetName: parsed.selectedSheet,
      sheets: parsed.sheets,
      formulaErrors: parsed.formulaErrors,
    };
  }
  const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  if (kind === "json") return { kind, ...parseJsonTable(text), formulaErrors: [] };
  return { kind, ...parseCsvText(text, kind === "tsv" ? "\t" : ","), formulaErrors: [] };
}

function tableFromInlineRows(args: Record<string, unknown>): LoadedTable {
  const raw = args.rows;
  if (!Array.isArray(raw) || raw.length === 0) {
    throw invalidArgs("Provide a file_id to read a Space Drive table, or a non-empty rows array.");
  }
  const columns = args.columns === undefined ? undefined : stringListArg(args.columns, "columns");
  const records = raw.map((item, index) => objectArg(item, `rows entry ${index + 1}`));
  const names = columns ?? [];
  const seen = new Set(names);
  for (const record of records) {
    for (const key of Object.keys(record)) {
      if (seen.has(key)) continue;
      seen.add(key);
      names.push(key);
    }
  }
  if (names.length === 0) throw invalidArgs("rows must name at least one column.");
  const rows = records.map((record, index) => {
    const unknown = Object.keys(record).filter((key) => !names.includes(key));
    if (unknown.length > 0) {
      throw invalidArgs(`Row ${index + 1} has columns not in columns: ${unknown.join(", ")}.`);
    }
    const row: TabularRow = {};
    for (const column of names) row[column] = scalarCell(record[column], column, index + 1);
    return row;
  });
  return { sourceName: "inline data", kind: "csv", columns: [...names], rows, formulaErrors: [] };
}

async function loadTable(ctx: RunContext, args: Record<string, unknown>): Promise<LoadedTable> {
  const fileId = stringArg(args.file_id);
  if (!fileId) return tableFromInlineRows(args);
  const file = await loadDriveFile(ctx, fileId);
  const bytes = await readSourceBytes(ctx, file);
  const kind = sourceKind(file.mimeType, file.name);
  const table = tableFromBytes(kind, bytes, stringArg(args.sheet));
  return { sourceName: file.name, ...table, file: { ...file, bytes } };
}

function previewRows(rows: TabularRow[]): TabularRow[] {
  return rows.slice(0, PREVIEW_ROWS);
}

function formulaCheckOf(errors: string[]): { ok: boolean; errors: string[] } {
  return { ok: errors.length === 0, errors };
}

function eventTitle(args: Record<string, unknown>, fallback: string): string | undefined {
  return stringArg(args.title) ?? fallback;
}

// ---------------------------------------------------------------------------------------------
// inspect and query
// ---------------------------------------------------------------------------------------------

async function inspectDataMode(ctx: RunContext, call: ToolCall): Promise<unknown> {
  const source = await loadTable(ctx, call.args);
  const inspection = inspectTabularDataset({
    columns: source.columns,
    rows: source.rows,
    ...(source.sheetName === undefined ? {} : { sheetName: source.sheetName }),
    ...(source.sheets === undefined ? {} : { sheets: source.sheets }),
    formulaErrors: source.formulaErrors,
  });
  recordTurnEvent(ctx, {
    title: eventTitle(call.args, `Inspected ${source.sourceName}`),
    sourceName: source.sourceName,
    columns: source.columns,
    rows: previewRows(source.rows),
    totalRows: source.rows.length,
    ...(source.formulaErrors.length > 0
      ? { formulaCheck: formulaCheckOf(source.formulaErrors) }
      : {}),
  });
  return call.finish({
    ok: true,
    sourceName: source.sourceName,
    ...(source.sheetName === undefined ? {} : { sheetName: source.sheetName }),
    ...(source.sheets === undefined ? {} : { sheets: source.sheets }),
    rowCount: inspection.rowCount,
    columnCount: inspection.columnCount,
    columns: inspection.columns,
    formulaErrors: inspection.formulaErrors,
    report: inspection.report,
    samples: inspection.samples,
  });
}

async function queryDataMode(ctx: RunContext, call: ToolCall): Promise<unknown> {
  const source = await loadTable(ctx, call.args);
  const result = queryTabularDataset(source.rows, source.columns, readQueryArgs(call.args));
  recordTurnEvent(ctx, {
    title: eventTitle(call.args, `Query: ${source.sourceName}`),
    sourceName: source.sourceName,
    columns: result.columns,
    rows: previewRows(result.rows),
    totalRows: result.totalRows,
    truncated: result.truncated,
    summary: result.summary,
  });
  return call.finish({
    ok: true,
    sourceName: source.sourceName,
    columns: result.columns,
    rows: result.rows,
    totalRows: result.totalRows,
    truncated: result.truncated,
    summary: result.summary,
  });
}

// ---------------------------------------------------------------------------------------------
// check
// ---------------------------------------------------------------------------------------------

async function checkDataMode(ctx: RunContext, call: ToolCall): Promise<unknown> {
  const source = await loadTable(ctx, call.args);
  const options = {
    ...(call.args.required_columns === undefined
      ? {}
      : { requiredColumns: stringListArg(call.args.required_columns, "required_columns") }),
    ...(call.args.numeric_columns === undefined
      ? {}
      : { numericColumns: stringListArg(call.args.numeric_columns, "numeric_columns") }),
  };
  const check = checkTabularDataset(source, options);
  const errors = [...check.errors];
  const warnings = [...check.warnings];
  const formulaErrors = [...source.formulaErrors];
  if (source.file && source.kind === "xlsx" && ctx.deps.sandbox) {
    try {
      const computer = await ctx.computer.get("tool", call.name);
      const sandboxCheck = await docutilCheck(ctx, computer, source.file.bytes);
      if (sandboxCheck) {
        for (const message of sandboxCheck.errors) {
          const formulaError = isSpreadsheetError(message);
          if (formulaError) formulaErrors.push(formulaError);
          else if (!errors.includes(message)) errors.push(message);
        }
        for (const message of sandboxCheck.warnings) {
          if (!warnings.includes(message)) warnings.push(message);
        }
      }
    } catch (error) {
      warnings.push(
        `docutil check did not run: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  recordTurnEvent(ctx, {
    title: eventTitle(call.args, `Checked ${source.sourceName}`),
    sourceName: source.sourceName,
    columns: source.columns,
    rows: previewRows(source.rows),
    totalRows: source.rows.length,
    formulaCheck: formulaCheckOf(formulaErrors),
  });
  return call.finish({
    ok: errors.length === 0,
    sourceName: source.sourceName,
    errors,
    warnings,
    formulaErrors,
  });
}

// ---------------------------------------------------------------------------------------------
// build_sheet
// ---------------------------------------------------------------------------------------------

function readSheetSpecs(args: Record<string, unknown>): SheetSpec[] {
  const raw = listArg(args.sheets, "sheets");
  if (raw.length === 0) throw invalidArgs("sheets must hold at least one sheet.");
  if (raw.length > MAX_SHEETS) throw invalidArgs(`sheets must hold at most ${MAX_SHEETS} sheets.`);
  const names = new Set<string>();
  return raw.map((item, index) => {
    const sheet = objectArg(item, `sheet ${index + 1}`);
    const name = stringArg(sheet.name);
    if (!name) throw invalidArgs(`Sheet ${index + 1} needs a name.`);
    if (name.length > MAX_SHEET_NAME) {
      throw invalidArgs(`Sheet name "${name}" is longer than ${MAX_SHEET_NAME} characters.`);
    }
    if (names.has(name)) throw invalidArgs(`Sheet name "${name}" is used twice.`);
    names.add(name);
    const columns = stringListArg(sheet.columns, `sheet "${name}" columns`);
    if (columns.length === 0) throw invalidArgs(`Sheet "${name}" needs at least one column.`);
    if (new Set(columns).size !== columns.length) {
      throw invalidArgs(`Sheet "${name}" has duplicate column names.`);
    }
    const rows = listArg(sheet.rows, `sheet "${name}" rows`).map((row, rowIndex) => {
      const record = objectArg(row, `sheet "${name}" row ${rowIndex + 1}`);
      const unknown = Object.keys(record).filter((key) => !columns.includes(key));
      if (unknown.length > 0) {
        throw invalidArgs(
          `Sheet "${name}" row ${rowIndex + 1} has columns not in columns: ${unknown.join(", ")}.`,
        );
      }
      const out: TabularRow = {};
      for (const column of columns) {
        out[column] = scalarCell(record[column], column, rowIndex + 1);
      }
      return out;
    });
    const formulas =
      sheet.formulas === undefined
        ? []
        : listArg(sheet.formulas, `sheet "${name}" formulas`).map((formula, formulaIndex) => {
            const entry = objectArg(formula, `sheet "${name}" formula ${formulaIndex + 1}`);
            const cell = stringArg(entry.cell)?.toUpperCase();
            const text = stringArg(entry.formula);
            if (!cell || !CELL_REFERENCE.test(cell)) {
              throw invalidArgs(
                `Sheet "${name}" formula ${formulaIndex + 1} needs a cell reference such as D14.`,
              );
            }
            if (!text?.startsWith("=")) {
              throw invalidArgs(`Sheet "${name}" formula for ${cell} must start with "=".`);
            }
            return { cell, formula: text };
          });
    if (formulas.length > MAX_FORMULAS) {
      throw invalidArgs(`Sheet "${name}" has more than ${MAX_FORMULAS} formulas.`);
    }
    const currencyColumns =
      sheet.currency_columns === undefined
        ? []
        : stringListArg(sheet.currency_columns, `sheet "${name}" currency_columns`);
    const missingCurrency = currencyColumns.filter((column) => !columns.includes(column));
    if (missingCurrency.length > 0) {
      throw invalidArgs(
        `Sheet "${name}" has currency columns that are not columns: ${missingCurrency.join(", ")}.`,
      );
    }
    const flag = (value: unknown, what: string) => {
      if (value === undefined) return false;
      if (typeof value !== "boolean") throw invalidArgs(`${what} must be true or false.`);
      return value;
    };
    return {
      name,
      columns,
      rows,
      formulas,
      totalsRow: flag(sheet.totals_row, `sheet "${name}" totals_row`),
      freezeHeader: flag(sheet.freeze_header, `sheet "${name}" freeze_header`),
      currencyColumns,
    };
  });
}

type SavedFile = {
  fileId: string;
  name: string;
  mimeType: string;
  version: number;
  size: number;
  contentUrl: string;
};

async function saveToDrive(
  ctx: RunContext,
  input: {
    name: string;
    mimeType: string;
    bytes: Uint8Array;
    description: string | undefined;
    slug: string | undefined;
    folderId: string | undefined;
  },
): Promise<SavedFile> {
  const { deps, run, bot, context } = ctx;
  const artifacts = deps.artifacts;
  if (!artifacts) {
    throw new ClientError(
      "SERVICE_UNAVAILABLE",
      "Space Drive storage is unavailable in this run.",
      "storage_unavailable",
    );
  }
  const maxBytes =
    deps.maxFileUploadSizeBytes ??
    Math.max(deps.maxUploadSizeBytes ?? ATTACHMENT_MAX_BYTES, FILE_UPLOAD_MAX_BYTES);
  if (input.bytes.byteLength > maxBytes) {
    throw new ClientError(
      "BAD_REQUEST",
      `The generated sheet is over the ${Math.round(maxBytes / (1024 * 1024))} MB upload limit.`,
      "file_too_large",
    );
  }
  const groupId = await artifactGroupId(ctx);
  const folderId =
    input.folderId ??
    (await ensureBotDriveFolder(deps.prisma, {
      spaceId: run.spaceId,
      userId: run.userId,
      botId: bot.id,
      botName: bot.name,
    }));
  const hash = createHash("sha256").update(input.bytes).digest("hex");
  const stored = await artifacts.put(
    { name: input.name, mimeType: input.mimeType, bytes: input.bytes },
    context,
  );
  try {
    const row = await withTransactionRetry(() =>
      withResolvedArtifactVersion(
        deps.prisma,
        {
          spaceId: run.spaceId,
          folderId,
          botId: bot.id,
          groupId,
          name: input.name,
        },
        (tx, { rootArtifactId, version }) =>
          tx.artifact.create({
            data: {
              spaceId: run.spaceId,
              userId: run.userId,
              botId: bot.id,
              groupId,
              folderId,
              runId: run.id,
              source: "bot",
              name: input.name,
              slug: input.slug,
              description: input.description,
              mimeType: input.mimeType,
              size: input.bytes.byteLength,
              hash,
              storageKey: stored.id,
              rootArtifactId,
              version,
            },
          }),
      ),
    );
    await bestEffort(
      "data_mode space change",
      Promise.resolve(deps.events.publishSpaceChange?.(run.spaceId, "files")),
    );
    return {
      fileId: row.id,
      name: row.name,
      mimeType: row.mimeType,
      version: row.version,
      size: input.bytes.byteLength,
      contentUrl: fileContentPath(row.id),
    };
  } catch (error) {
    await bestEffort("data_mode cleanup orphan blob", artifacts.remove(stored.id, context));
    throw error;
  }
}

function sheetFileName(
  name: string | undefined,
  sheetName: string,
  format: "xlsx" | "csv",
): string {
  const raw = name ?? sheetName;
  const stem = raw.replace(/\.(csv|tsv|json|xlsx)$/i, "").trim();
  if (!stem) throw invalidArgs("name must contain a file name.");
  return `${stem}.${format}`;
}

async function requireFolder(
  ctx: RunContext,
  folderId: string | undefined,
): Promise<string | undefined> {
  if (!folderId) return undefined;
  const folder = await ctx.deps.prisma.fileFolder.findFirst({
    where: { id: folderId, spaceId: ctx.run.spaceId, trashedAt: null },
    select: { id: true },
  });
  if (!folder) {
    throw new ClientError("NOT_FOUND", "Destination folder not found.", "folder_not_found");
  }
  return folder.id;
}

async function buildSheetDataMode(ctx: RunContext, call: ToolCall): Promise<unknown> {
  const sheets = readSheetSpecs(call.args);
  const requestedFormat = stringArg(call.args.format);
  if (requestedFormat !== undefined && requestedFormat !== "xlsx" && requestedFormat !== "csv") {
    throw invalidArgs('format is "xlsx" or "csv".');
  }
  const format: "xlsx" | "csv" =
    requestedFormat === "csv"
      ? "csv"
      : requestedFormat === "xlsx" || ctx.deps.sandbox
        ? "xlsx"
        : "csv";
  if (format === "csv" && sheets.length > 1) {
    throw invalidArgs("CSV holds one sheet; send one sheet or use format xlsx.");
  }
  const folderId = await requireFolder(ctx, stringArg(call.args.folder_id));
  let name: string;
  try {
    name = validateDriveName(sheetFileName(stringArg(call.args.name), sheets[0]!.name, format));
  } catch (error) {
    if (error instanceof AttachmentValidationError) {
      throw invalidArgs(error.message);
    }
    throw error;
  }
  let slug: string | undefined;
  const slugArg = stringArg(call.args.slug);
  try {
    slug = slugArg ? normalizeFileSlug(slugArg) : slugifyFileName(name);
  } catch (error) {
    if (error instanceof AttachmentValidationError) {
      throw invalidArgs(error.message);
    }
    throw error;
  }
  const descriptionArg = stringArg(call.args.description);
  const description = descriptionArg?.slice(0, ARTIFACT_DESCRIPTION_MAX_LENGTH);
  const sheet = sheets[0]!;
  let bytes: Uint8Array;
  let mimeType: string;
  let formulaErrors: string[] = [];
  if (format === "csv") {
    bytes = new TextEncoder().encode(serializeCsv(sheet.columns, sheet.rows));
    mimeType = CSV_MIME;
  } else {
    const generated = await generateXlsx(ctx, call, sheets);
    bytes = generated.bytes;
    mimeType = XLSX_MIME;
    formulaErrors = generated.formulaErrors;
  }
  const saved = await saveToDrive(ctx, {
    name,
    mimeType,
    bytes,
    description,
    slug,
    folderId,
  });
  recordTurnEvent(ctx, {
    title: eventTitle(call.args, `Built ${name}`),
    sourceName: name,
    columns: sheet.columns,
    rows: previewRows(sheet.rows),
    totalRows: sheet.rows.length,
    formulaCheck: formulaCheckOf(formulaErrors),
    files: [saved],
  });
  return call.finish({
    ok: true,
    ...saved,
    formulaCheck: formulaCheckOf(formulaErrors),
    columns: sheet.columns,
    rows: previewRows(sheet.rows),
    totalRows: sheet.rows.length,
  });
}

// ---------------------------------------------------------------------------------------------
// chart
// ---------------------------------------------------------------------------------------------

async function chartDataMode(ctx: RunContext, call: ToolCall): Promise<unknown> {
  const source = await loadTable(ctx, call.args);
  const chartType = stringArg(call.args.chart_type) as TabularPlotType | undefined;
  if (!chartType) {
    throw invalidArgs('chart needs chart_type: "bar", "line", "scatter" or "pie".');
  }
  const x = stringArg(call.args.x);
  const y = stringArg(call.args.y);
  if (!x || !y) throw invalidArgs("chart needs x and y column names.");
  const data = source.rows.slice(0, MAX_CHART_DATA_ROWS);
  const spec = buildPlotSpecFromTable({
    columns: source.columns,
    rows: data,
    chartType,
    x,
    y,
    ...(stringArg(call.args.series) === undefined ? {} : { series: stringArg(call.args.series) }),
    ...(stringArg(call.args.title) === undefined ? {} : { title: stringArg(call.args.title) }),
  });
  const summarized = queryTabularDataset(source.rows, source.columns, {});
  recordTurnEvent(ctx, {
    title: eventTitle(call.args, `Chart: ${source.sourceName}`),
    sourceName: source.sourceName,
    columns: source.columns,
    rows: previewRows(data),
    totalRows: source.rows.length,
    truncated: source.rows.length > data.length,
    summary: summarized.summary,
  });
  return call.finish({
    ok: true,
    sourceName: source.sourceName,
    chartType,
    name: stringArg(call.args.title) ?? `${y} by ${x}`,
    spec,
    data,
    totalRows: source.rows.length,
    truncated: source.rows.length > data.length,
    summary: summarized.summary,
  });
}

// ---------------------------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------------------------

/** One tool with an action, so data mode owns one definition and one handler. */
export const dataModeTool: ToolHandler = async (ctx, call) => {
  const action = actionOf(call);
  if (action === "inspect") return inspectDataMode(ctx, call);
  if (action === "query") return queryDataMode(ctx, call);
  if (action === "check") return checkDataMode(ctx, call);
  if (action === "build_sheet") return buildSheetDataMode(ctx, call);
  return chartDataMode(ctx, call);
};

export const dataModeTools: ToolHandlers = { [DATA_MODE]: dataModeTool };
