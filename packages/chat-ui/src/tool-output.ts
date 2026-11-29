import { parse as parseYaml } from "yaml";
import type { ValueView } from "./data-view";
import { dataViewFromValue, dataViewLines, limitDataView } from "./data-view";
import type { JsonSegment } from "./json-segments";
import { jsonSegments, stripCutMarker } from "./json-segments";

/** A run of output text; `error` tones stderr so a client can colour it apart from stdout. */
export type ToolOutputText = { kind: "text"; text: string; tone: "normal" | "error" };

/**
 * Rows the output reads as a table. `totalRows` is set when the source had more rows than the
 * table keeps, so a client can say how many were left out.
 */
export type ToolOutputTable = {
  kind: "table";
  /** Empty names are columns the output gives no name to. */
  columns: string[];
  rows: string[][];
  /** Columns that hold byte counts, drawn as sizes with the exact number kept. */
  sizeColumns?: number[];
  totalRows?: number;
};

/** Markdown a bot or tool wrote; a client renders it with its markdown renderer. */
export type ToolOutputMarkdown = { kind: "markdown"; text: string };

export type ToolOutputDiffLine = {
  kind: "add" | "remove" | "hunk" | "meta" | "context";
  text: string;
};

/** A unified diff, one line per entry, so a client can tint added and removed lines. */
export type ToolOutputDiff = { kind: "diff"; lines: ToolOutputDiffLine[] };

/** A JSON or YAML document as a readable view of its values. */
/** `partial` marks a JSON value the output cut short: the view shows what arrived, then an ellipsis. */
export type ToolOutputData = {
  kind: "data";
  format: "json" | "yaml";
  view: ValueView;
  partial?: boolean;
};

/** A TOML document, drawn once a client has loaded its parser; `text` shows until then. */
export type ToolOutputToml = { kind: "toml"; text: string };

/** Several JSON values, one per line, each read on its own; the renderer divides them. */
export type ToolOutputValues = { kind: "values"; items: ValueView[] };

/** Short labels, each followed by a JSON value, one per line: `MEM fix: {"ok":true}`. */
export type ToolOutputLabeled = {
  kind: "labeled";
  entries: { label: string; view: ValueView }[];
};

export type ToolOutputSection =
  | ToolOutputText
  | ToolOutputTable
  | ToolOutputMarkdown
  | ToolOutputDiff
  | ToolOutputData
  | ToolOutputToml
  | ToolOutputLabeled
  | ToolOutputValues;

export type ToolOutput = {
  sections: ToolOutputSection[];
  /** Set only for a shell result that exited non-zero. */
  exitCode?: number;
  /**
   * Whether the sections differ from the output as written (a table, markdown, a diff, a shell
   * envelope, JSON, or a timestamp shown compact). A client offers the raw text only then.
   */
  formatted: boolean;
};

/** Most rows a table keeps; a longer one says how many it left out. */
export const TABLE_MAX_ROWS = 50;

const SHELL_KEYS = new Set(["stdout", "stderr", "code", "exitCode"]);

/**
 * Turns a tool's text output into what a person reads: a shell result's stdout and stderr as
 * terminal text, a JSON array of objects as a table, JSON pretty-printed (also when the server
 * cut it short), markdown, diffs, delimited rows as tables, and anything else as is. Unsure
 * output stays text.
 */
export function formatToolOutput(text: string): ToolOutput {
  const shell = parseShellEnvelope(text);
  if (shell) {
    const sections: ToolOutputSection[] = [
      ...outputSections(withoutFinalNewline(shell.stdout)),
      ...(shell.stderr ? [textSection(withoutFinalNewline(shell.stderr), "error")] : []),
    ];
    const exitCode =
      shell.exitCode !== undefined && shell.exitCode !== 0 ? shell.exitCode : undefined;
    return {
      sections: nonEmpty(sections),
      formatted: true,
      ...(exitCode === undefined ? {} : { exitCode }),
    };
  }
  const mermaid = mermaidFence(text);
  if (mermaid) return { sections: [{ kind: "markdown", text: mermaid }], formatted: true };
  const json = parseJsonValue(text);
  if (json !== undefined) {
    return {
      sections: [{ kind: "data", format: "json", view: dataViewFromValue(json) }],
      formatted: true,
    };
  }
  const values = jsonLinesValues(text);
  if (values) return { sections: [{ kind: "values", items: values }], formatted: true };
  const labeled = labeledJsonLines(text);
  if (labeled) return { sections: [{ kind: "labeled", entries: labeled }], formatted: true };
  const segments = jsonSegments(text);
  if (segments) return { sections: segments.flatMap(segmentSections), formatted: true };
  if (looksLikeJson(text)) {
    return { sections: [textSection(reindentJson(text.trim()), "normal")], formatted: true };
  }
  const lines = text.split("\n");
  if (looksLikeToml(lines)) return { sections: [{ kind: "toml", text }], formatted: true };
  const yaml = parseYamlDocument(text, lines);
  if (yaml !== undefined) {
    return {
      sections: [{ kind: "data", format: "yaml", view: dataViewFromValue(yaml) }],
      formatted: true,
    };
  }
  const sections = outputSections(text);
  return { sections, formatted: isFormatted(text, sections) };
}

/**
 * Keeps the first `maxLines` lines across the sections, dropping the rest. A table counts its
 * header and rows, a diff its lines. `folded` says whether anything was dropped, so the client
 * knows to offer the full output.
 */
export function foldToolOutput(
  sections: ToolOutputSection[],
  maxLines: number,
): { sections: ToolOutputSection[]; folded: boolean } {
  const total = sections.reduce((count, section) => count + sectionLines(section), 0);
  if (total <= maxLines) return { sections, folded: false };
  let budget = maxLines;
  const kept: ToolOutputSection[] = [];
  for (const section of sections) {
    if (budget <= 0) break;
    if (section.kind === "table") {
      const header = section.columns.some((name) => name !== "") ? 1 : 0;
      const rows = Math.max(0, budget - header);
      if (rows === 0) break;
      kept.push({ ...section, rows: section.rows.slice(0, rows) });
      budget -= header + Math.min(rows, section.rows.length);
      continue;
    }
    if (section.kind === "diff") {
      kept.push({ ...section, lines: section.lines.slice(0, budget) });
      budget -= Math.min(section.lines.length, budget);
      continue;
    }
    if (section.kind === "data") {
      kept.push({ ...section, view: limitDataView(section.view, budget) });
      budget -= dataViewLines(section.view);
      continue;
    }
    if (section.kind === "values") {
      const items: typeof section.items = [];
      for (const item of section.items) {
        const lines = dataViewLines(item);
        if (budget < lines && items.length > 0) break;
        items.push(item);
        budget -= lines;
      }
      kept.push({ ...section, items });
      if (items.length < section.items.length) break;
      continue;
    }
    if (section.kind === "labeled") {
      const entries: typeof section.entries = [];
      for (const entry of section.entries) {
        const lines = 1 + dataViewLines(entry.view);
        if (budget < lines && entries.length > 0) break;
        entries.push(entry);
        budget -= lines;
      }
      kept.push({ ...section, entries });
      if (entries.length < section.entries.length) break;
      continue;
    }
    const lines = section.text.split("\n");
    kept.push({ ...section, text: lines.slice(0, budget).join("\n") });
    budget -= lines.length;
  }
  return { sections: kept, folded: true };
}

/**
 * A short form of an id a person would not read whole: one token of 20 or more letters, digits,
 * `_` or `-` with both letters and digits. Shown as its first six and last four characters.
 */
export function shortenOpaqueId(value: string): string | undefined {
  if (value.length < 20 || !/^[a-z0-9_-]+$/.test(value)) return undefined;
  if (!/[a-z]/.test(value) || !/[0-9]/.test(value)) return undefined;
  return `${value.slice(0, 6)}…${value.slice(-4)}`;
}

/** A cell that is only a number, so a client can set it right-aligned. */
export function isNumericCell(value: string): boolean {
  return /^-?\d+(\.\d+)?$/.test(value);
}

/** A tool with the calls it made; `count` is 1 when the receipt carries no counts. */
export type RankedTool = { name: string; count: number };

/**
 * The tools a receipt names, most-called first. Ties keep the order the tools were first called
 * in, so the list is stable across renders.
 */
export function rankTools(tools: readonly string[], counts?: readonly number[]): RankedTool[] {
  return tools
    .map((name, index) => ({ name, count: counts?.[index] ?? 1, index }))
    .sort((left, right) => right.count - left.count || left.index - right.index)
    .map(({ name, count }) => ({ name, count }));
}

/**
 * A tool name split into its own name and the connected server it came from:
 * `mcp__docs__search_files` reads as `search_files` from `docs`. Other names stay whole.
 */
export function splitToolName(name: string): { name: string; source?: string } {
  if (!name.startsWith("mcp__")) return { name };
  const end = name.indexOf("__", 6);
  const source = name.slice(5, end);
  const own = name.slice(end + 2);
  return end < 0 || own === "" ? { name } : { name: own, source };
}

/**
 * The title of a banner line scripts print between parts of their output (`=== Root ===`,
 * `--- Files ---`, `### Files ###`), or undefined for any other line.
 */
export function bannerTitle(line: string): string | undefined {
  if (line.length > 160) return undefined;
  const match = /^\s*(={3,}|-{3,}|#{3,}|\*{3,})\s+(\S.*?)\s+(={3,}|-{3,}|#{3,}|\*{3,})\s*$/.exec(
    line,
  );
  return match?.[2] && match[1]?.[0] === match[3]?.[0] ? match[2] : undefined;
}

/** Tools the expanded receipt shows before its `+N` control; the failed tool always stays shown. */
export const TOOL_LINE_MAX = 8;

/**
 * The tools a receipt's expanded line shows: the top few by count, plus the tool that failed the
 * script when it is further down, so the one the reader needs is never folded away.
 */
export function visibleToolLine(
  tools: readonly RankedTool[],
  failedTool: string | undefined,
  expanded: boolean,
): RankedTool[] {
  if (expanded) return [...tools];
  const top = tools.slice(0, TOOL_LINE_MAX);
  const failed = failedTool ? tools.find((tool) => tool.name === failedTool) : undefined;
  return failed && !top.includes(failed) ? [...top, failed] : top;
}

/** A piece of text, or an ISO-8601 timestamp shown as `display`, with the value it stands for. */
export type TextPart = string | { display: string; full: string };

const ISO_TIMESTAMP =
  /(?<![\w(/=.:-])\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?(?![\w:])/g;

/**
 * The compact form of an ISO timestamp in the reader's local time: `14:05:54` when it is today,
 * `Nov 29, 14:05` otherwise. Undefined when the value is not a date.
 */
export function compactTimestamp(
  iso: string,
  now = new Date(),
  locale?: string,
): string | undefined {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return undefined;
  if (date.toDateString() === now.toDateString()) {
    return timeFormat(locale, {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).format(date);
  }
  return timeFormat(locale, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

/** A time formatter for the locale, or the device's when the locale is not one Intl knows. */
function timeFormat(
  locale: string | undefined,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  try {
    return new Intl.DateTimeFormat(locale, options);
  } catch {
    return new Intl.DateTimeFormat(undefined, options);
  }
}

/** Splits text at its ISO timestamps, so each can be drawn compact with its full value kept. */
export function splitTimestamps(text: string, now = new Date(), locale?: string): TextPart[] {
  const parts: TextPart[] = [];
  let last = 0;
  for (const match of text.matchAll(ISO_TIMESTAMP)) {
    const display = compactTimestamp(match[0], now, locale);
    if (display === undefined) continue;
    const start = match.index ?? 0;
    if (start > last) parts.push(text.slice(last, start));
    parts.push({ display, full: match[0] });
    last = start + match[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

/** Markdown with each ISO timestamp replaced by its compact form (its full value is in the raw view). */
export function compactTimestampsInMarkdown(
  text: string,
  now = new Date(),
  locale?: string,
): string {
  return text.replace(ISO_TIMESTAMP, (value) => compactTimestamp(value, now, locale) ?? value);
}

function containsTimestamp(text: string): boolean {
  return new RegExp(ISO_TIMESTAMP.source).test(text);
}

function isFormatted(text: string, sections: ToolOutputSection[]): boolean {
  if (text.trim() === "") return false;
  const plain =
    sections.length === 1 &&
    sections[0]?.kind === "text" &&
    sections[0].tone === "normal" &&
    sections[0].text === text;
  return !plain || containsTimestamp(text);
}

function nonEmpty(sections: ToolOutputSection[]): ToolOutputSection[] {
  return sections.filter((section) => section.kind !== "text" || section.text.length > 0);
}

function sectionLines(section: ToolOutputSection): number {
  if (section.kind === "table") {
    return section.rows.length + (section.columns.some((name) => name !== "") ? 1 : 0);
  }
  if (section.kind === "diff") return section.lines.length;
  if (section.kind === "data") return dataViewLines(section.view);
  if (section.kind === "labeled") {
    return section.entries.reduce((count, entry) => count + 1 + dataViewLines(entry.view), 0);
  }
  if (section.kind === "values") {
    return section.items.reduce((count, item) => count + dataViewLines(item), 0);
  }
  return section.text.split("\n").length;
}

function textSection(text: string, tone: ToolOutputText["tone"]): ToolOutputText {
  return { kind: "text", text, tone };
}

/**
 * Output split into its parts, in order: fenced code and markdown, unified diffs, delimited rows,
 * and text. A run of text becomes markdown only when it carries a clear markdown signal.
 */
function outputSections(text: string): ToolOutputSection[] {
  const lines = text.split("\n");
  const sections: ToolOutputSection[] = [];
  let pending: string[] = [];
  const flush = () => {
    // Blank lines around a table belong to the layout, not to the text beside it.
    while (pending.length > 0 && pending[pending.length - 1]?.trim() === "") pending.pop();
    if (pending.length > 0) {
      const body = pending.join("\n");
      sections.push(
        hasMarkdownSignal(pending) ? { kind: "markdown", text: body } : textSection(body, "normal"),
      );
    }
    pending = [];
  };
  let index = 0;
  while (index < lines.length) {
    const fenceEnd = fenceRunEnd(lines, index);
    if (fenceEnd !== undefined) {
      flush();
      sections.push({ kind: "markdown", text: lines.slice(index, fenceEnd).join("\n") });
      index = fenceEnd;
      continue;
    }
    const diffEnd = diffRunEnd(lines, index);
    if (diffEnd !== undefined) {
      flush();
      sections.push(diffSection(lines.slice(index, diffEnd)));
      index = diffEnd;
      continue;
    }
    const run = delimitedTable(lines, index);
    if (run) {
      if (run.table) {
        flush();
        sections.push(run.table);
      } else {
        pending.push(...lines.slice(index, run.end));
      }
      index = run.end;
      continue;
    }
    pending.push(lines[index] ?? "");
    index++;
  }
  flush();
  return mergeMarkdown(nonEmpty(sections));
}

/** Adjacent markdown sections become one, so the renderer reads them as one document. */
function mergeMarkdown(sections: ToolOutputSection[]): ToolOutputSection[] {
  const merged: ToolOutputSection[] = [];
  for (const section of sections) {
    const previous = merged[merged.length - 1];
    if (section.kind === "markdown" && previous?.kind === "markdown") {
      merged[merged.length - 1] = { kind: "markdown", text: `${previous.text}\n${section.text}` };
    } else {
      merged.push(section);
    }
  }
  return merged;
}

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;

/**
 * The index after a fenced block that opens at `start`, or undefined when no fence opens there.
 * A fence the server cut short runs to the end of the text, which the renderer closes.
 */
function fenceRunEnd(lines: readonly string[], start: number): number | undefined {
  const open = FENCE_OPEN.exec(lines[start] ?? "");
  if (!open?.[1]) return undefined;
  const marker = open[1][0];
  const length = open[1].length;
  for (let index = start + 1; index < lines.length; index++) {
    const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(lines[index] ?? "");
    if (close?.[1] && close[1][0] === marker && close[1].length >= length) return index + 1;
  }
  return lines.length;
}

const HUNK_HEADER = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/;
const DIFF_LINE = /^(?:diff |index |--- |\+\+\+ |@@|[+\- \\])/;

/**
 * The index after a unified diff that starts at `start`, or undefined. A diff needs a hunk header
 * (`@@ -a,b +c,d @@`) and starts at `diff --git`, a hunk, or a `---`/`+++` pair.
 */
function diffRunEnd(lines: readonly string[], start: number): number | undefined {
  const line = lines[start] ?? "";
  const starts =
    line.startsWith("diff --git ") ||
    HUNK_HEADER.test(line) ||
    (line.startsWith("--- ") && (lines[start + 1] ?? "").startsWith("+++ "));
  if (!starts) return undefined;
  let end = start;
  while (end < lines.length && DIFF_LINE.test(lines[end] ?? "")) end++;
  const hasHunk = lines.slice(start, end).some((value) => HUNK_HEADER.test(value));
  return hasHunk ? end : undefined;
}

function diffSection(lines: string[]): ToolOutputDiff {
  return {
    kind: "diff",
    lines: lines.map((text) => ({ kind: diffKind(text), text })),
  };
}

function diffKind(line: string): ToolOutputDiffLine["kind"] {
  if (line.startsWith("@@")) return "hunk";
  if (
    line.startsWith("+++ ") ||
    line.startsWith("--- ") ||
    line.startsWith("diff ") ||
    line.startsWith("index ")
  ) {
    return "meta";
  }
  if (line.startsWith("+")) return "add";
  if (line.startsWith("-")) return "remove";
  return "context";
}

/**
 * A table that starts at `start`: a run of pipe rows, or of tab- or comma-separated rows. Returns
 * the index after the run, and the table when the run reads as one (ragged runs stay text).
 */
function delimitedTable(
  lines: readonly string[],
  start: number,
): { end: number; table?: ToolOutputTable } | undefined {
  const line = lines[start] ?? "";
  if (line.includes("|")) {
    const end = pipeRunEnd(lines, start);
    if (end - start < 2) return undefined;
    const rows = lines.slice(start, end).map((value) => pipeCells(value) ?? []);
    return { end, table: pipeTable(rows) };
  }
  if (line.includes("\t")) {
    const end = tabRunEnd(lines, start);
    if (end - start < 2) return undefined;
    const rows = lines
      .slice(start, end)
      .map((value) => value.split("\t").map((cell) => cell.trim()));
    return { end, table: headedTable(rows) };
  }
  if (line.includes(",")) {
    const end = csvRunEnd(lines, start);
    if (end - start < 2) return undefined;
    const parsed = lines.slice(start, end).map((value) => parseCsvLine(value));
    const rows = parsed.filter((cells): cells is string[] => cells !== undefined);
    if (rows.length !== end - start || !readsAsCsv(rows, lines.slice(start, end))) return undefined;
    return { end, table: headedTable(rows) };
  }
  return undefined;
}

/** Pipe rows and the table they make; a markdown divider row names the columns above it. */
function pipeRunEnd(lines: readonly string[], start: number): number {
  let end = start;
  while (end < lines.length && pipeCells(lines[end] ?? "") !== undefined) end++;
  return end;
}

function tabRunEnd(lines: readonly string[], start: number): number {
  const width = (lines[start] ?? "").split("\t").length;
  let end = start;
  while (
    end < lines.length &&
    (lines[end] ?? "").includes("\t") &&
    (lines[end] ?? "").split("\t").length === width
  ) {
    end++;
  }
  return end;
}

function csvRunEnd(lines: readonly string[], start: number): number {
  let end = start;
  while (
    end < lines.length &&
    (lines[end] ?? "").includes(",") &&
    !(lines[end] ?? "").includes("|")
  ) {
    end++;
  }
  return end;
}

/** Quoted CSV fields and identifier-like cells read as a table; prose with commas does not. */
function readsAsCsv(rows: string[][], raw: string[]): boolean {
  const width = rows[0]?.length ?? 0;
  if (width < 2 || rows.some((row) => row.length !== width)) return false;
  if (raw.some((line) => line.includes('"'))) return true;
  return rows.every((row) =>
    row.every((cell) => /^[A-Za-z_][A-Za-z0-9_.:-]*$/.test(cell) || cell === ""),
  );
}

/** One CSV line's cells, honouring quotes with doubled-quote escapes; undefined when unbalanced. */
function parseCsvLine(line: string): string[] | undefined {
  const cells: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < line.length; index++) {
    const char = line[index] ?? "";
    if (quoted) {
      if (char === '"' && line[index + 1] === '"') {
        cell += '"';
        index++;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
    } else if (char === '"' && cell.trim() === "") {
      quoted = true;
      cell = "";
    } else if (char === ",") {
      cells.push(cell.trim());
      cell = "";
    } else {
      cell += char;
    }
  }
  if (quoted) return undefined;
  cells.push(cell.trim());
  return cells;
}

/** A table whose first row names the columns. */
function headedTable(rows: string[][]): ToolOutputTable | undefined {
  const [header, ...body] = rows;
  if (!header || body.length === 0) return undefined;
  const kept = body.slice(0, TABLE_MAX_ROWS);
  return {
    kind: "table",
    columns: header,
    rows: kept,
    ...(body.length > kept.length ? { totalRows: body.length } : {}),
  };
}

/** Pipe cells of a line that splits on `|` into two or more, ignoring one outer bar on each side. */
function pipeCells(line: string): string[] | undefined {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return undefined;
  let parts = trimmed.split("|");
  if (trimmed.startsWith("|")) parts = parts.slice(1);
  if (trimmed.endsWith("|") && trimmed.length > 1) parts = parts.slice(0, -1);
  if (parts.length < 2) return undefined;
  return parts.map((part) => part.trim());
}

/** A markdown divider row such as `|---|:---:|`. */
function isDivider(cells: readonly string[]): boolean {
  return cells.every((cell) => /^:?-{2,}:?$/.test(cell));
}

/**
 * A table from consecutive pipe rows, or undefined when the rows do not share a width of two or
 * more (ragged output stays text). A markdown header row above a divider names the columns;
 * without one, a column whose cells are all `key: value` with the same key takes that key.
 */
function pipeTable(rows: string[][]): ToolOutputTable | undefined {
  const width = rows[0]?.length ?? 0;
  if (rows.length < 2 || width < 2 || rows.some((row) => row.length !== width)) return undefined;
  const hasHeader = isDivider(rows[1] ?? []);
  const header = hasHeader ? (rows[0] ?? []) : undefined;
  const body = hasHeader ? rows.slice(2) : rows;
  if (body.length === 0) return undefined;
  const columns = header ?? keyedColumnNames(body, width);
  const values = header ? body : keyedValues(body, width);
  const kept = values.slice(0, TABLE_MAX_ROWS);
  return {
    kind: "table",
    columns,
    rows: kept,
    ...(values.length > kept.length ? { totalRows: values.length } : {}),
  };
}

/** The shared `key` of each column whose cells all read `key: value`, else an empty name. */
function keyedColumnNames(rows: string[][], width: number): string[] {
  return Array.from({ length: width }, (_, column) => keyOf(rows, column) ?? "");
}

/** `key: value`, with a key short enough to read as a column name. */
const KEY_VALUE = /^([^:]{1,40}):\s*(.*)$/;

function keyOf(rows: string[][], column: number): string | undefined {
  let key: string | undefined;
  for (const row of rows) {
    const match = KEY_VALUE.exec(row[column] ?? "");
    if (!match) return undefined;
    const name = (match[1] ?? "").trim();
    if (key !== undefined && key !== name) return undefined;
    key = name;
  }
  return key;
}

/** The rows with each keyed column's `key: ` prefix taken off its cells. */
function keyedValues(rows: string[][], width: number): string[][] {
  const keyed = Array.from({ length: width }, (_, column) => keyOf(rows, column) !== undefined);
  return rows.map((row) =>
    row.map((cell, column) => (keyed[column] ? (KEY_VALUE.exec(cell)?.[2] ?? cell) : cell)),
  );
}

/**
 * Markdown is only read as markdown when a clear signal is present: a closed bold span, an inline
 * code span, a link with a known scheme, two or more list items (not YAML), two or more quoted
 * lines, or a heading that opens a run of lines. A lone asterisk, a lone `#` comment or a lone
 * dash does not count, so source code and plain logs stay text.
 */
function hasMarkdownSignal(lines: readonly string[]): boolean {
  const text = lines.join("\n");
  if (/\*\*(?=\S)[^\n]*?\S\*\*/.test(text)) return true;
  if (/(^|[^`])`[^`\n]+`(?!`)/.test(text)) return true;
  if (/\[[^\]\n]{1,200}\]\((?:https?:|page:|rakazo-ticket:|mailto:)[^\s)]{1,2000}\)/.test(text))
    return true;
  const yamlLike = lines.some((line) => /^\s*[\w.-]+:(\s|$)/.test(line));
  const listItems = lines.filter((line) => /^ {0,3}(?:[-+]|\d{1,3}[.)])\s+\S/.test(line)).length;
  if (listItems >= 2 && !yamlLike) return true;
  if (lines.filter((line) => /^>\s?\S/.test(line)).length >= 2) return true;
  return lines.length >= 2 && /^#{1,6}\s+\S/.test(lines[0] ?? "");
}

/**
 * Several JSON values, one per line: every line an object or an array, after a cut-off marker the
 * tool wrote at its end is taken off. One line that is not one of these, or a single line, is not
 * this shape and stays text.
 */
function jsonLinesValues(text: string): ValueView[] | undefined {
  const lines = text.split("\n").filter((line) => line.trim() !== "");
  if (lines.length < 2 || lines.length > TABLE_MAX_ROWS) return undefined;
  const items: ValueView[] = [];
  for (const line of lines) {
    const value = parseJsonContainer(stripCutMarker(line.trim()));
    if (value === undefined) return undefined;
    items.push(dataViewFromValue(value));
  }
  return items;
}

/** A JSON object or array, or undefined when the text is not one. */
function parseJsonContainer(text: string): unknown {
  if (!/^[[{]/.test(text)) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Each line a short label, `: `, then a JSON object or array; anything else is not this shape. */
const LABELED_JSON_LINE = /^([A-Za-z][\w .-]{0,39}): (\{[\s\S]*\}|\[[\s\S]*\])$/;

function labeledJsonLines(text: string): ToolOutputLabeled["entries"] | undefined {
  const lines = text.split("\n").filter((line) => line.trim() !== "");
  if (lines.length === 0 || lines.length > TABLE_MAX_ROWS) return undefined;
  const entries: ToolOutputLabeled["entries"] = [];
  for (const line of lines) {
    const match = LABELED_JSON_LINE.exec(line.trim());
    if (!match?.[1] || !match[2]) return undefined;
    let value: unknown;
    try {
      value = JSON.parse(match[2]);
    } catch {
      return undefined;
    }
    entries.push({ label: match[1].trim(), view: dataViewFromValue(value) });
  }
  return entries;
}

/** One piece of mixed output as sections: prose keeps its table and markdown, a JSON value is its data view. */
function segmentSections(segment: JsonSegment): ToolOutputSection[] {
  if (segment.kind === "text") return outputSections(segment.text);
  return [
    {
      kind: "data",
      format: "json",
      view: dataViewFromValue(segment.value),
      ...(segment.partial ? { partial: true } : {}),
    },
  ];
}

function parseJsonValue(text: string): unknown {
  const trimmed = text.trim();
  if (!/^[[{]/.test(trimmed)) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    return undefined;
  }
}

/** A diagram's first line, already trimmed: its keyword and, for graphs, a direction. */
const MERMAID_START =
  /^(?:(?:graph|flowchart) (?:TB|TD|BT|RL|LR)(?: .*)?|pie(?: title .*)?|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|journey|mindmap|timeline|gantt|gitGraph|quadrantChart|requirementDiagram)$/;

/**
 * The whole output as a Mermaid diagram, fenced for the markdown renderer (which draws the
 * diagram, or the code when it cannot). Undefined unless the first line starts a diagram and the
 * output has a body after it.
 */
function mermaidFence(text: string): string | undefined {
  const lines = text.trim().split("\n");
  if (lines.length < 2 || !MERMAID_START.test((lines[0] ?? "").trim())) return undefined;
  const fence = text.includes("```") ? "````" : "```";
  return `${fence}mermaid\n${text.trim()}\n${fence}`;
}

/** TOML: `[section]` headers and `key = value` lines, with comments; nothing else. */
function looksLikeToml(lines: readonly string[]): boolean {
  const content = lines.filter((line) => line.trim() !== "");
  const headers = content.filter((line) =>
    /^\s*\[\[?[A-Za-z0-9_.\- "]+\]\]?\s*$/.test(line),
  ).length;
  const keys = content.filter((line) => /^\s*[A-Za-z0-9_.\-"]+\s*=\s*\S/.test(line)).length;
  const comments = content.filter((line) => /^\s*#/.test(line)).length;
  if (headers < 1 || keys < 1 || headers + keys + comments !== content.length) return false;
  return !hasMarkdownSignal(lines);
}

/**
 * YAML: several `key: value` lines (or a list of mappings, or a `---` document start) that parse
 * to a mapping or sequence. Markdown wins when both read; a list of words or one colon does not.
 */
function parseYamlDocument(text: string, lines: readonly string[]): unknown {
  const keyLines = lines.filter((line) =>
    /^\s*(?:-\s+)?[A-Za-z_][\w.-]*:(?:\s|$)/.test(line),
  ).length;
  const documentStart = /^---\s*$/.test((lines[0] ?? "").trim());
  if (keyLines < 2 && !documentStart) return undefined;
  if (lines.some((line) => line.startsWith("\t")) || hasMarkdownSignal(lines)) return undefined;
  try {
    const value: unknown = parseYaml(text);
    return typeof value === "object" && value !== null ? value : undefined;
  } catch {
    return undefined;
  }
}

type ShellEnvelope = { stdout: string; stderr: string; exitCode?: number };

/** A `{ stdout, stderr?, code? }` object and nothing else, as the shell tool returns. */
function parseShellEnvelope(text: string): ShellEnvelope | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(value) || typeof value.stdout !== "string") return undefined;
  if (Object.keys(value).some((key) => !SHELL_KEYS.has(key))) return undefined;
  if (value.stderr !== undefined && typeof value.stderr !== "string") return undefined;
  const code = value.code ?? value.exitCode;
  if (code !== undefined && typeof code !== "number") return undefined;
  return {
    stdout: value.stdout,
    stderr: typeof value.stderr === "string" ? value.stderr : "",
    exitCode: code,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function withoutFinalNewline(text: string): string {
  return text.endsWith("\n") ? text.slice(0, -1) : text;
}

/** Valid JSON, or a JSON object or array cut off by the server (ending in `…`). */
function looksLikeJson(text: string): boolean {
  const trimmed = text.trim();
  if (!/^[[{]/.test(trimmed)) return false;
  if (isValidJson(trimmed)) return true;
  return trimmed.endsWith("…") && /^[[{]\s*(?:["[{\]}\d-]|true|false|null)/.test(trimmed);
}

function isValidJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Re-indents JSON with two spaces per level. A single pass that tracks string state, so braces,
 * brackets, commas and colons inside strings (escaped quotes included) are left alone, and a
 * value cut off mid-way is indented up to where it stops.
 */
export function reindentJson(source: string): string {
  let out = "";
  let depth = 0;
  let inString = false;
  let escaped = false;
  const breakLine = () => `\n${"  ".repeat(depth)}`;
  for (let index = 0; index < source.length; index++) {
    const char = source[index] ?? "";
    if (inString) {
      out += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    switch (char) {
      case '"':
        inString = true;
        out += char;
        break;
      case "{":
      case "[": {
        const close = char === "{" ? "}" : "]";
        const next = skipWhitespace(source, index + 1);
        if (source[next] === close) {
          out += char + close;
          index = next;
          break;
        }
        depth += 1;
        out += char + breakLine();
        break;
      }
      case "}":
      case "]":
        depth = Math.max(0, depth - 1);
        out += breakLine() + char;
        break;
      case ",":
        out += `,${breakLine()}`;
        break;
      case ":":
        out += ": ";
        break;
      default:
        if (!/\s/.test(char)) out += char;
    }
  }
  return out.trimEnd();
}

function skipWhitespace(source: string, from: number): number {
  let index = from;
  while (index < source.length && /\s/.test(source[index] ?? "")) index++;
  return index;
}
