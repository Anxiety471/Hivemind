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
  totalRows?: number;
};

export type ToolOutputSection = ToolOutputText | ToolOutputTable;

export type ToolOutput = {
  sections: ToolOutputSection[];
  /** Set only for a shell result that exited non-zero. */
  exitCode?: number;
};

/** Most rows a table keeps; a longer one says how many it left out. */
export const TABLE_MAX_ROWS = 50;

const SHELL_KEYS = new Set(["stdout", "stderr", "code", "exitCode"]);

/**
 * Turns a tool's text output into what a person reads: a shell result's stdout and stderr as
 * terminal text, a JSON array of objects as a table, JSON pretty-printed (also when the server
 * cut it short), delimited rows as a table, and anything else as is.
 */
export function formatToolOutput(text: string): ToolOutput {
  const shell = parseShellEnvelope(text);
  if (shell) {
    const sections = [
      ...outputSections(withoutFinalNewline(shell.stdout), "normal"),
      ...outputSections(withoutFinalNewline(shell.stderr), "error"),
    ];
    return shell.exitCode !== undefined && shell.exitCode !== 0
      ? { sections, exitCode: shell.exitCode }
      : { sections };
  }
  const objects = jsonObjectRows(text);
  if (objects) return { sections: [objects] };
  if (looksLikeJson(text)) {
    return { sections: [textSection(reindentJson(text.trim()), "normal")] };
  }
  return { sections: outputSections(text, "normal") };
}

/**
 * Keeps the first `maxLines` lines across the sections, dropping the rest. A table counts its
 * header and rows. `folded` says whether anything was dropped, so the client knows to offer the
 * full output.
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

/** A cell that is only a number, so a client can set it right-aligned. */
export function isNumericCell(value: string): boolean {
  return /^-?\d+(\.\d+)?$/.test(value);
}

function sectionLines(section: ToolOutputSection): number {
  if (section.kind === "table") {
    return section.rows.length + (section.columns.some((name) => name !== "") ? 1 : 0);
  }
  return section.text.split("\n").length;
}

function textSection(text: string, tone: ToolOutputText["tone"]): ToolOutputText {
  return { kind: "text", text, tone };
}

/**
 * Plain output split into text and tables: a run of two or more lines that each split on `|` into
 * the same number of cells becomes a table; any other line stays text.
 */
function outputSections(text: string, tone: ToolOutputText["tone"]): ToolOutputSection[] {
  const lines = text.split("\n");
  const sections: ToolOutputSection[] = [];
  let pending: string[] = [];
  const flush = () => {
    if (pending.length > 0) sections.push(textSection(pending.join("\n"), tone));
    pending = [];
  };
  let index = 0;
  while (index < lines.length) {
    const run = pipeRunEnd(lines, index);
    if (run === index) {
      pending.push(lines[index] ?? "");
      index++;
      continue;
    }
    const table = pipeTable(lines.slice(index, run).map((line) => pipeCells(line) ?? []));
    if (table) {
      flush();
      sections.push(table);
    } else {
      pending.push(...lines.slice(index, run));
    }
    index = run;
  }
  flush();
  return sections.filter((section) => section.kind === "table" || section.text.length > 0);
}

/** The index after the last line from `start` that splits into cells; `start` when none does. */
function pipeRunEnd(lines: readonly string[], start: number): number {
  let end = start;
  while (end < lines.length && pipeCells(lines[end] ?? "") !== undefined) end++;
  return end;
}

/** The cells of a line that splits on `|` into two or more, ignoring one outer bar on each side. */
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

/** A JSON array of objects, as a table with the union of their keys in first-seen order. */
function jsonObjectRows(text: string): ToolOutputTable | undefined {
  const trimmed = text.trim();
  if (!trimmed.startsWith("[") || !isValidJson(trimmed)) return undefined;
  const value: unknown = JSON.parse(trimmed);
  if (!Array.isArray(value) || value.length === 0 || !value.every(isRecord)) return undefined;
  const records = value as Record<string, unknown>[];
  const columns: string[] = [];
  for (const record of records) {
    for (const key of Object.keys(record)) if (!columns.includes(key)) columns.push(key);
  }
  if (columns.length === 0) return undefined;
  const rows = records
    .slice(0, TABLE_MAX_ROWS)
    .map((record) => columns.map((column) => cellText(record[column])));
  return {
    kind: "table",
    columns,
    rows,
    ...(records.length > rows.length ? { totalRows: records.length } : {}),
  };
}

function cellText(value: unknown): string {
  if (value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "object" && value !== null) return JSON.stringify(value);
  return String(value);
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
