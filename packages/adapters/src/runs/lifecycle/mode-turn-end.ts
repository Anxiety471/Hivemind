import type { MessageBlock, ModeResultBlock, ModeResultMode } from "@rakazo/contracts";
import {
  MODE_RESULT_MAX_TOOLS,
  MODE_RESULT_PREVIEW_ROWS,
  ModeResultBlockSchema,
} from "@rakazo/contracts";
import { truncatePlainText } from "@rakazo/core";

/** Preview characters one summary line carries; longer text is cut with an ellipsis. */
const PREVIEW_MAX_CHARS = 600;
/** A script's returned value or output, long enough for a report; the card folds it to a few lines. */
const OUTPUT_PREVIEW_MAX_CHARS = 4000;
/** A table cell's own preview, so one long cell never fills the card. */
const CELL_MAX_CHARS = 200;
/**
 * Names one result lists beside its rows: documents, files, saved commands and check messages.
 * The contracts schema keeps its own copy private, so a result cuts its lists to the same length.
 */
const LIST_MAX = 20;

/** One code-mode script's ending, as the turn's receipt reads it. */
export type CodeModeTurnObservation = {
  /** The tool and command names the script called, in call order. */
  calls: string[];
  writesCount: number;
  durationMs?: number;
  /** Commands the script saved or updated this turn. */
  savedCommands?: string[];
  /** The tool whose failure ended the script, when the runtime knows it. */
  failedTool?: string;
  returnValue?: unknown;
  output?: string;
  truncated?: boolean;
  paused?: boolean;
  error?: string;
};

/** One document a document-mode call made, changed, read or checked. */
export type DocModeTurnDocument = {
  fileId?: string;
  name: string;
  mimeType?: string;
  version?: number;
  pages?: number;
  size?: number;
  contentUrl?: string;
  action: "created" | "patched" | "exported" | "inspected" | "checked";
};

/** One document-mode call's ending. */
export type DocModeTurnObservation = {
  title?: string;
  templateName?: string;
  documents: DocModeTurnDocument[];
  check?: { ok: boolean; errors: string[]; warnings: string[] };
  error?: string;
};

/** One file a data-mode call wrote beside its preview table. */
export type DataModeTurnFile = {
  fileId?: string;
  name: string;
  mimeType?: string;
  version?: number;
  size?: number;
  contentUrl?: string;
};

/** One data-mode call's ending: the table it read and the files it wrote. */
export type DataModeTurnObservation = {
  title?: string;
  sourceName?: string;
  columns: string[];
  rows: Array<Record<string, string | number | boolean | null>>;
  totalRows: number;
  truncated?: boolean;
  summary?: Record<string, string | number>;
  formulaCheck?: { ok: boolean; errors: string[] };
  files?: DataModeTurnFile[];
  error?: string;
};

/** What one run's mode calls left behind, gathered until the turn ends. */
export type ModeTurnState = {
  codeRuns: CodeModeTurnObservation[];
  docRuns: DocModeTurnObservation[];
  dataRuns: DataModeTurnObservation[];
};

export function createModeTurnState(): ModeTurnState {
  return { codeRuns: [], docRuns: [], dataRuns: [] };
}

export function recordCodeModeTurn(
  state: ModeTurnState,
  observation: CodeModeTurnObservation,
): void {
  state.codeRuns.push(observation);
}

export function recordDocModeTurn(state: ModeTurnState, observation: DocModeTurnObservation): void {
  state.docRuns.push(observation);
}

export function recordDataModeTurn(
  state: ModeTurnState,
  observation: DataModeTurnObservation,
): void {
  state.dataRuns.push(observation);
}

/**
 * The blocks a mode turn ends with: one `mode_result` receipt per mode it used, plus a `file`
 * card for every document or spreadsheet written with enough to open it, skipping files the
 * reply already carries.
 */
export function buildModeTurnEndBlocks(
  state: ModeTurnState | undefined,
  existingBlocks: readonly MessageBlock[],
): MessageBlock[] {
  if (!state) return [];
  const knownFiles = new Set<string>();
  for (const block of existingBlocks) {
    if (block.kind === "file") knownFiles.add(block.artifactId);
  }
  const blocks: MessageBlock[] = [];
  const codeLast = state.codeRuns.at(-1);
  if (codeLast) blocks.push(buildCodeModeResult(state.codeRuns, codeLast));
  const docLast = state.docRuns.at(-1);
  if (docLast) {
    const aggregate = aggregateDocModeRuns(state.docRuns);
    blocks.push(docModeResult(aggregate));
    const written = aggregate.documents.filter(
      (doc) => doc.action !== "inspected" && doc.action !== "checked",
    );
    blocks.push(...fileBlocks(written, knownFiles));
  }
  const dataLast = state.dataRuns.at(-1);
  if (dataLast) {
    const aggregate = aggregateDataModeRuns(state.dataRuns, dataLast);
    blocks.push(dataModeResult(aggregate));
    blocks.push(...fileBlocks(aggregate.files, knownFiles));
  }
  return blocks;
}

/** One plain line naming what a mode turn did, for notifications, voice and text-only clients. */
export function formatModeResultPlainText(block: ModeResultBlock): string {
  const title = block.title?.trim();
  const heading = title ? oneLine(preview(title, 120)) : MODE_LABELS[block.mode];
  const details = modeDetails(block);
  const note = statusNote(block);
  const line = `${heading}: ${details}`;
  return note ? `${line} — ${note}` : line;
}

const MODE_LABELS: Record<ModeResultMode, string> = {
  code: "Code",
  doc: "Documents",
  data: "Data",
};

function modeDetails(block: ModeResultBlock): string {
  switch (block.mode) {
    case "code": {
      const parts = [count(block.callsCount ?? 0, "call")];
      if (block.writesCount) parts.push(count(block.writesCount, "write"));
      if (block.durationMs) parts.push(formatDuration(block.durationMs));
      return parts.join(", ");
    }
    case "doc": {
      const parts = [count(block.documents?.length ?? 0, "document")];
      if (block.check && block.status === "ok") parts.push("QA passed");
      return parts.join(", ");
    }
    case "data": {
      const parts = [
        count(block.totalRows ?? 0, "row"),
        count(block.columns?.length ?? 0, "column"),
      ];
      if (block.formulaCheck) {
        parts.push(
          block.formulaCheck.ok
            ? "formulas pass"
            : count(block.formulaCheck.errors.length, "formula error"),
        );
      }
      return parts.join(", ");
    }
  }
}

function statusNote(block: ModeResultBlock): string | undefined {
  switch (block.status) {
    case "ok":
      return undefined;
    case "warning": {
      const warnings = block.check?.warnings.length ?? 0;
      return warnings > 0 ? count(warnings, "QA warning") : "check warned";
    }
    case "paused":
      return "paused";
    case "truncated":
      return "cut short";
    case "error": {
      const error = block.error?.trim();
      if (error) return `failed: ${oneLine(preview(error))}`;
      if (block.check?.ok === false) return "QA failed";
      if (block.formulaCheck?.ok === false) return "formula check failed";
      return "failed";
    }
  }
}

/** The tool that failed the turn's last script, as a name the card can match to its tool line. */
function failedToolName(runs: readonly CodeModeTurnObservation[]): string | undefined {
  const name = lastDefined(runs, (run) => run.failedTool);
  return name ? preview(name, 120) : undefined;
}

function buildCodeModeResult(
  runs: readonly CodeModeTurnObservation[],
  last: CodeModeTurnObservation,
): ModeResultBlock {
  const callsByTool = new Map<string, number>();
  const savedCommands: string[] = [];
  let callsCount = 0;
  let writesCount = 0;
  let durationMs = 0;
  let returnPreview: string | undefined;
  let outputPreview: string | undefined;
  for (const run of runs) {
    callsCount += run.calls.length;
    writesCount += run.writesCount;
    durationMs += run.durationMs ?? 0;
    for (const call of run.calls) {
      const name = preview(call, 120);
      if (name) callsByTool.set(name, (callsByTool.get(name) ?? 0) + 1);
    }
    pushNames(savedCommands, run.savedCommands ?? [], LIST_MAX);
    const returned = returnValueText(run.returnValue);
    if (returned) returnPreview = preview(returned, OUTPUT_PREVIEW_MAX_CHARS);
    const output = run.output?.trim();
    if (output) outputPreview = preview(output, OUTPUT_PREVIEW_MAX_CHARS);
  }
  // Tools keep the order they were first called in, and the counts stay aligned with them.
  const tools = [...callsByTool.keys()].slice(0, MODE_RESULT_MAX_TOOLS);
  const toolCounts = tools.map((tool) => callsByTool.get(tool) ?? 0);
  const status = last.error
    ? "error"
    : last.paused
      ? "paused"
      : last.truncated
        ? "truncated"
        : "ok";
  return ModeResultBlockSchema.parse({
    kind: "mode_result",
    mode: "code",
    status,
    callsCount,
    writesCount,
    durationMs: durationMs || undefined,
    tools,
    toolCounts: tools.length > 0 ? toolCounts : undefined,
    savedCommands: savedCommands.length > 0 ? savedCommands : undefined,
    returnPreview,
    outputPreview: outputPreview === returnPreview ? undefined : outputPreview,
    error: status === "error" ? preview(last.error ?? "") : undefined,
    failedTool: status === "error" ? failedToolName(runs) : undefined,
  });
}

type DocAggregate = {
  documents: DocModeTurnDocument[];
  title?: string;
  templateName?: string;
  check?: { ok: boolean; errors: string[]; warnings: string[] };
  error?: string;
};

function aggregateDocModeRuns(runs: readonly DocModeTurnObservation[]): DocAggregate {
  const documents = new Map<string, DocModeTurnDocument>();
  let title: string | undefined;
  let templateName: string | undefined;
  let check: DocAggregate["check"];
  let error: string | undefined;
  for (const run of runs) {
    if (run.title?.trim()) title = run.title;
    if (run.templateName?.trim()) templateName = run.templateName;
    if (run.check) check = run.check;
    if (run.error?.trim()) error = run.error;
    for (const doc of run.documents) {
      const key = doc.fileId ?? doc.name;
      const previous = documents.get(key);
      documents.set(key, {
        fileId: doc.fileId ?? previous?.fileId,
        name: doc.name,
        mimeType: doc.mimeType ?? previous?.mimeType,
        version: doc.version ?? previous?.version,
        pages: doc.pages ?? previous?.pages,
        size: doc.size ?? previous?.size,
        contentUrl: doc.contentUrl ?? previous?.contentUrl,
        action: doc.action,
      });
    }
  }
  return { documents: [...documents.values()], title, templateName, check, error };
}

function docModeResult(aggregate: DocAggregate): ModeResultBlock {
  const failed = Boolean(aggregate.error) || aggregate.check?.ok === false;
  const status = failed ? "error" : (aggregate.check?.warnings.length ?? 0) > 0 ? "warning" : "ok";
  // A document name reads best as the card's heading; the engine only titles a run itself when
  // the call named one.
  const title =
    aggregate.title ||
    aggregate.documents.findLast((doc) => doc.action !== "inspected" && doc.action !== "checked")
      ?.name;
  return ModeResultBlockSchema.parse({
    kind: "mode_result",
    mode: "doc",
    status,
    title: title ? preview(title, 200) : undefined,
    templateName: aggregate.templateName ? preview(aggregate.templateName, 200) : undefined,
    documents: aggregate.documents.slice(0, LIST_MAX).map((doc) => ({
      ...doc,
      name: preview(doc.name, 255),
    })),
    check: aggregate.check
      ? {
          ok: aggregate.check.ok,
          errors: aggregate.check.errors.slice(0, LIST_MAX).map((error) => preview(error)),
          warnings: aggregate.check.warnings.slice(0, LIST_MAX).map((warning) => preview(warning)),
        }
      : undefined,
    error: aggregate.error ? preview(aggregate.error) : undefined,
  });
}

type DataAggregate = {
  chosen: DataModeTurnObservation;
  columns: string[];
  summary?: Record<string, string | number>;
  formulaCheck?: { ok: boolean; errors: string[] };
  files: DataModeTurnFile[];
  title?: string;
  sourceName?: string;
  error?: string;
};

function aggregateDataModeRuns(
  runs: readonly DataModeTurnObservation[],
  last: DataModeTurnObservation,
): DataAggregate {
  let chosen = last;
  for (let index = runs.length - 1; index >= 0; index -= 1) {
    const run = runs[index];
    if (run && run.rows.length > 0) {
      chosen = run;
      break;
    }
  }
  let summary: DataAggregate["summary"];
  let formulaCheck: DataAggregate["formulaCheck"];
  let title: string | undefined;
  let sourceName: string | undefined;
  let error: string | undefined;
  const files = new Map<string, DataModeTurnFile>();
  for (const run of runs) {
    if (run.summary) summary = run.summary;
    if (run.formulaCheck) formulaCheck = run.formulaCheck;
    if (run.title?.trim()) title = run.title;
    if (run.sourceName?.trim()) sourceName = run.sourceName;
    if (run.error?.trim()) error = run.error;
    for (const file of run.files ?? []) {
      const key = file.fileId ?? file.name;
      const previous = files.get(key);
      files.set(key, {
        fileId: file.fileId ?? previous?.fileId,
        name: file.name,
        mimeType: file.mimeType ?? previous?.mimeType,
        version: file.version ?? previous?.version,
        size: file.size ?? previous?.size,
        contentUrl: file.contentUrl ?? previous?.contentUrl,
      });
    }
  }
  return {
    chosen,
    columns:
      chosen.columns.length > 0 ? chosen.columns : (lastDefined(runs, (run) => run.columns) ?? []),
    summary,
    formulaCheck,
    files: [...files.values()],
    title,
    sourceName,
    error,
  };
}

function dataModeResult(aggregate: DataAggregate): ModeResultBlock {
  const { chosen } = aggregate;
  const rows = chosen.rows.slice(0, MODE_RESULT_PREVIEW_ROWS).map(clampRow);
  const failed = Boolean(aggregate.error) || aggregate.formulaCheck?.ok === false;
  return ModeResultBlockSchema.parse({
    kind: "mode_result",
    mode: "data",
    status: failed ? "error" : "ok",
    title: aggregate.title ? preview(aggregate.title, 200) : undefined,
    sourceName: aggregate.sourceName ? preview(aggregate.sourceName, 200) : undefined,
    columns: aggregate.columns.slice(0, LIST_MAX).map((column) => preview(column, 120)),
    rows,
    totalRows: Math.max(chosen.totalRows, rows.length),
    truncated: chosen.truncated,
    summary: aggregate.summary,
    formulaCheck: aggregate.formulaCheck
      ? {
          ok: aggregate.formulaCheck.ok,
          errors: aggregate.formulaCheck.errors.slice(0, LIST_MAX).map((error) => preview(error)),
        }
      : undefined,
    files: aggregate.files.slice(0, LIST_MAX).map((file) => ({
      ...file,
      name: preview(file.name, 255),
    })),
    error: aggregate.error ? preview(aggregate.error) : undefined,
  });
}

/** The `file` cards a mode turn adds, for each written file the reply does not already carry. */
function fileBlocks(files: readonly DataModeTurnFile[], knownFiles: Set<string>): MessageBlock[] {
  const blocks: MessageBlock[] = [];
  for (const file of files) {
    const { fileId, mimeType, size } = file;
    if (!fileId || !mimeType || size === undefined || size < 0 || knownFiles.has(fileId)) continue;
    knownFiles.add(fileId);
    blocks.push({
      kind: "file",
      artifactId: fileId,
      mimeType,
      name: preview(file.name, 255),
      size: Math.trunc(size),
    });
  }
  return blocks;
}

function clampRow(
  row: Record<string, string | number | boolean | null>,
): Record<string, string | number | boolean | null> {
  const clamped: Record<string, string | number | boolean | null> = {};
  for (const [key, value] of Object.entries(row)) {
    if (typeof value === "string") {
      clamped[key] = preview(value, CELL_MAX_CHARS);
      continue;
    }
    if (typeof value === "number") {
      clamped[key] = Number.isFinite(value) ? value : null;
      continue;
    }
    clamped[key] = value;
  }
  return clamped;
}

function returnValueText(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") return value.trim() ? value : undefined;
  const text = stringify(value);
  return text?.trim() ? text : undefined;
}

function stringify(value: unknown): string | undefined {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function pushNames(target: string[], values: readonly string[], max: number): void {
  for (const value of values) {
    if (target.length >= max) return;
    const name = preview(value, 120);
    if (name && !target.includes(name)) target.push(name);
  }
}

function lastDefined<T, V>(items: readonly T[], read: (item: T) => V | undefined): V | undefined {
  let found: V | undefined;
  for (const item of items) {
    const value = read(item);
    if (value !== undefined) found = value;
  }
  return found;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function preview(value: string, maxChars = PREVIEW_MAX_CHARS): string {
  const text = value.trim();
  if (text.length <= maxChars) return text;
  return `${truncatePlainText(text, maxChars).trimEnd()}…`;
}

function formatDuration(ms: number): string {
  if (ms < 1_000) return `${ms}ms`;
  const seconds = ms / 1_000;
  return `${Number.isInteger(seconds) ? seconds : seconds.toFixed(1)}s`;
}

function count(value: number, noun: string): string {
  return `${value} ${noun}${value === 1 ? "" : "s"}`;
}
