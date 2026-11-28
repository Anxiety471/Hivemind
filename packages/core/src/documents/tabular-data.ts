/**
 * Pure tabular helpers for data mode: parse CSV, TSV, JSON and XLSX into rows, profile and query
 * them, check them for problems, and shape a plot spec. Nothing here does I/O; the run handler
 * reads bytes from Space Drive or the computer and calls these functions.
 */
import { ClientError } from "../primitives/client-error.js";
import type { ParsedXlsxTables } from "./tabular-data-xlsx.js";
import { readXlsxTables, TABULAR_MAX_COLUMNS, TABULAR_MAX_ROWS } from "./tabular-data-xlsx.js";

export type TabularCell = string | number | boolean | null;
export type TabularRow = Record<string, TabularCell>;

export type TabularDataset = { columns: string[]; rows: TabularRow[] };

export type TabularColumnType = "number" | "string" | "boolean" | "mixed" | "empty";

export type { ParsedXlsxTables } from "./tabular-data-xlsx.js";
export { TABULAR_MAX_COLUMNS, TABULAR_MAX_ROWS } from "./tabular-data-xlsx.js";

/** Bounds shared by every parser and query, so one table cannot flood a turn. */
export const TABULAR_QUERY_DEFAULT_LIMIT = 50;
export const TABULAR_QUERY_MAX_LIMIT = 200;
export const TABULAR_INSPECT_SAMPLES = 10;
const MAX_DISTINCT_VALUES = 1_000;
const MAX_REPORTED_PROBLEMS = 20;
const MAX_PROFILED_COLUMNS = 64;
const MAX_SUMMARIZED_COLUMNS = 8;

function invalidSource(message: string): ClientError {
  return new ClientError("BAD_REQUEST", message, "invalid_tabular_source");
}

function invalidQuery(message: string): ClientError {
  return new ClientError("BAD_REQUEST", message, "invalid_tabular_query");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPlainNumberText(text: string): boolean {
  // Leading zeros stay text: they usually are identifiers such as 00123.
  if (/^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(text)) return true;
  return /^[+-]?\.\d+(?:[eE][+-]?\d+)?$/.test(text);
}

function numericValue(cell: TabularCell): number | undefined {
  if (typeof cell === "number") return Number.isFinite(cell) ? cell : undefined;
  if (typeof cell === "string") {
    const text = cell.trim();
    if (text === "" || !isPlainNumberText(text)) return undefined;
    const number = Number(text);
    return Number.isFinite(number) ? number : undefined;
  }
  return undefined;
}

function roundNumber(value: number, digits = 6): number {
  const factor = 10 ** digits;
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function cellText(cell: TabularCell): string {
  if (cell === null) return "";
  if (typeof cell === "boolean") return cell ? "true" : "false";
  return String(cell);
}

function coerceTextCell(raw: string, quoted: boolean): TabularCell {
  const text = raw.trim();
  if (text === "") return quoted ? "" : null;
  const lower = text.toLowerCase();
  if (lower === "true") return true;
  if (lower === "false") return false;
  if (isPlainNumberText(text)) {
    const number = Number(text);
    if (Number.isFinite(number)) return number;
  }
  return text;
}

/** Distinct values are compared by type as well as text, so 1 and "1" stay different. */
function distinctKey(cell: TabularCell): string {
  return cell === null ? "null:" : `${typeof cell}:${cellText(cell)}`;
}

// ---------------------------------------------------------------------------------------------
// CSV and TSV
// ---------------------------------------------------------------------------------------------

const DELIMITER_CANDIDATES = [",", "\t", ";"] as const;

type DelimitedRecord = { fields: string[]; quoted: boolean[] };

function firstLine(text: string): string {
  let quoted = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') index++;
        else quoted = false;
      }
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === "\n" || char === "\r") return text.slice(0, index);
  }
  return text;
}

function countOutsideQuotes(line: string, delimiter: string): number {
  let quoted = false;
  let count = 0;
  for (let index = 0; index < line.length; index++) {
    const char = line[index];
    if (quoted) {
      if (char === '"') {
        if (line[index + 1] === '"') index++;
        else quoted = false;
      }
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === delimiter) count++;
  }
  return count;
}

/** The delimiter the header line uses most; ties favor the comma, the RFC 4180 default. */
function sniffDelimiter(text: string): string {
  const line = firstLine(text);
  let best: string = DELIMITER_CANDIDATES[0];
  let bestCount = 0;
  for (const candidate of DELIMITER_CANDIDATES) {
    const count = countOutsideQuotes(line, candidate);
    if (count > bestCount) {
      best = candidate;
      bestCount = count;
    }
  }
  return best;
}

/** RFC 4180 records: quoted fields, doubled quotes, and line breaks inside quotes. */
function readDelimitedRecords(text: string, delimiter: string): DelimitedRecord[] {
  const records: DelimitedRecord[] = [];
  let fields: string[] = [];
  let quoted: boolean[] = [];
  let field = "";
  let fieldQuoted = false;
  let inQuotes = false;
  let index = 0;

  const endField = () => {
    fields.push(field);
    quoted.push(fieldQuoted);
    field = "";
    fieldQuoted = false;
  };
  const endRecord = () => {
    endField();
    records.push({ fields, quoted });
    fields = [];
    quoted = [];
  };

  while (index < text.length) {
    const char = text[index]!;
    if (inQuotes) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 2;
          continue;
        }
        inQuotes = false;
        index += 1;
        continue;
      }
      field += char;
      index += 1;
      continue;
    }
    if (char === '"' && field === "" && !fieldQuoted) {
      inQuotes = true;
      fieldQuoted = true;
      index += 1;
      continue;
    }
    if (char === delimiter) {
      endField();
      index += 1;
      continue;
    }
    if (char === "\r" || char === "\n") {
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      endRecord();
      index += 1;
      continue;
    }
    field += char;
    index += 1;
  }
  if (field !== "" || fields.length > 0 || fieldQuoted) endRecord();
  return records;
}

function headerName(raw: string, index: number): string {
  const name = raw.trim();
  return name === "" ? `column_${index + 1}` : name;
}

function uniqueColumns(names: string[]): string[] {
  const seen = new Map<string, number>();
  return names.map((name) => {
    const count = (seen.get(name) ?? 0) + 1;
    seen.set(name, count);
    return count === 1 ? name : `${name} (${count})`;
  });
}

/**
 * Parses RFC 4180 CSV or TSV text into columns and rows. The first record names the columns;
 * later records may be shorter (missing cells become null) or wider (extra columns are named by
 * position). Finite numbers and booleans are coerced; text that looks like an identifier, such
 * as "00123", stays a string. An unquoted empty cell is null, a quoted one keeps "".
 */
export function parseCsvText(text: string, delimiter?: string): TabularDataset {
  const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const separator = delimiter ?? sniffDelimiter(clean);
  if (separator.length !== 1 || separator === '"' || separator === "\r" || separator === "\n") {
    throw invalidSource("The delimiter must be a single character that is not a quote or newline.");
  }
  const records = readDelimitedRecords(clean, separator);
  if (records.length === 0) return { columns: [], rows: [] };
  if (records.length - 1 > TABULAR_MAX_ROWS) {
    throw invalidSource(
      `The table has more than ${TABULAR_MAX_ROWS.toLocaleString("en-US")} rows; narrow it before reading.`,
    );
  }
  let width = 0;
  for (const record of records) width = Math.max(width, record.fields.length);
  if (width > TABULAR_MAX_COLUMNS) {
    throw invalidSource(
      `The table has more than ${TABULAR_MAX_COLUMNS} columns; select the ones you need first.`,
    );
  }
  const header = records[0]!.fields;
  const names = Array.from({ length: width }, (_, index) => headerName(header[index] ?? "", index));
  const columns = uniqueColumns(names);
  const rows = records.slice(1).map((record) => {
    const row: TabularRow = {};
    for (let index = 0; index < width; index++) {
      const raw = record.fields[index] ?? "";
      const isQuoted = record.quoted[index] ?? false;
      const present = index < record.fields.length;
      row[columns[index]!] = present ? coerceTextCell(raw, isQuoted) : null;
    }
    return row;
  });
  return { columns, rows };
}

// ---------------------------------------------------------------------------------------------
// JSON
// ---------------------------------------------------------------------------------------------

function jsonCell(value: unknown, column: string, rowNumber: number): TabularCell {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw invalidSource(`Row ${rowNumber} column "${column}" is not a finite number.`);
    }
    return value;
  }
  throw invalidSource(
    `Row ${rowNumber} column "${column}" is not text, a number, a boolean or null; flatten the row first.`,
  );
}

/**
 * Parses a JSON table: an array of flat objects, or an object with a `rows` array. Columns are
 * the union of every row's keys in first-seen order; a row that omits a key gets null there.
 */
export function parseJsonTable(text: string): TabularDataset {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw invalidSource(
      'The JSON data is not valid JSON; expected an array of rows or {"rows": [...]}',
    );
  }
  const rawRows = Array.isArray(parsed)
    ? parsed
    : isRecord(parsed) && Array.isArray(parsed.rows)
      ? parsed.rows
      : undefined;
  if (!rawRows) {
    throw invalidSource('The JSON data must be an array of rows or an object with a "rows" array.');
  }
  if (rawRows.length > TABULAR_MAX_ROWS) {
    throw invalidSource(
      `The table has more than ${TABULAR_MAX_ROWS.toLocaleString("en-US")} rows; narrow it before reading.`,
    );
  }
  const columns: string[] = [];
  const seen = new Set<string>();
  for (const [index, raw] of rawRows.entries()) {
    if (!isRecord(raw)) throw invalidSource(`Row ${index + 1} is not an object.`);
    for (const key of Object.keys(raw)) {
      if (seen.has(key)) continue;
      seen.add(key);
      columns.push(key);
    }
  }
  if (columns.length > TABULAR_MAX_COLUMNS) {
    throw invalidSource(
      `The table has more than ${TABULAR_MAX_COLUMNS} columns; select the ones you need first.`,
    );
  }
  const rows = rawRows.map((raw, index) => {
    const record = raw as Record<string, unknown>;
    const row: TabularRow = {};
    for (const column of columns) row[column] = jsonCell(record[column], column, index + 1);
    return row;
  });
  return { columns, rows };
}

/**
 * Reads an XLSX workbook from its bytes and tabulates one sheet. Sheet names are returned so a
 * caller can ask for another one; error cells are reported with their exact coordinates, e.g.
 * `Sheet1!D14: #DIV/0!`.
 */
export function parseXlsxTables(bytes: Uint8Array, sheetName?: string): ParsedXlsxTables {
  return readXlsxTables(bytes, sheetName);
}

// ---------------------------------------------------------------------------------------------
// Inspect
// ---------------------------------------------------------------------------------------------

export type TabularColumnProfile = {
  column: string;
  type: TabularColumnType;
  nulls: number;
  distinct: number;
  distinctCapped: boolean;
  min?: number;
  max?: number;
  sum?: number;
  avg?: number;
};

export type TabularInspection = {
  sheetName?: string;
  sheets?: string[];
  columns: TabularColumnProfile[];
  rowCount: number;
  columnCount: number;
  formulaErrors: string[];
  samples: TabularRow[];
  report: string;
};

function profileColumn(column: string, rows: TabularRow[]): TabularColumnProfile {
  let numbers = 0;
  let strings = 0;
  let booleans = 0;
  let nulls = 0;
  let sum = 0;
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  const distinct = new Set<string>();
  let distinctCapped = false;
  for (const row of rows) {
    const cell = row[column] ?? null;
    if (cell === null) {
      nulls += 1;
      continue;
    }
    if (distinct.size < MAX_DISTINCT_VALUES) distinct.add(distinctKey(cell));
    else distinctCapped = true;
    if (typeof cell === "number") {
      numbers += 1;
      sum += cell;
      min = Math.min(min, cell);
      max = Math.max(max, cell);
    } else if (typeof cell === "boolean") {
      booleans += 1;
    } else {
      strings += 1;
    }
  }
  const kinds = [numbers, strings, booleans].filter((count) => count > 0).length;
  const type: TabularColumnType =
    numbers + strings + booleans === 0
      ? "empty"
      : kinds > 1
        ? "mixed"
        : numbers > 0
          ? "number"
          : strings > 0
            ? "string"
            : "boolean";
  const profile: TabularColumnProfile = {
    column,
    type,
    nulls,
    distinct: distinct.size,
    distinctCapped,
  };
  if (type === "number") {
    profile.min = roundNumber(min);
    profile.max = roundNumber(max);
    profile.sum = roundNumber(sum);
    profile.avg = roundNumber(sum / numbers);
  }
  return profile;
}

/**
 * Profiles a table for the model: inferred type, nulls, distinct values (capped) and numeric
 * range, plus a compact text report and up to ten sample rows.
 */
export function inspectTabularDataset(dataset: {
  columns: string[];
  rows: TabularRow[];
  sheetName?: string;
  sheets?: string[];
  formulaErrors?: string[];
}): TabularInspection {
  const { columns, rows } = dataset;
  const formulaErrors = dataset.formulaErrors ?? [];
  const profiles = columns.map((column) => profileColumn(column, rows));
  const header = dataset.sheetName ? `Sheet "${dataset.sheetName}"` : "Table";
  const sheets = dataset.sheets?.length ? ` · sheets: ${dataset.sheets.join(", ")}` : "";
  const lines = [`${header} · ${rows.length} rows × ${columns.length} columns${sheets}`];
  for (const profile of profiles.slice(0, MAX_PROFILED_COLUMNS)) {
    const parts = [
      `${profile.type}`,
      `${profile.nulls} nulls`,
      `${profile.distinct}${profile.distinctCapped ? "+" : ""} distinct`,
    ];
    if (profile.type === "number") {
      parts.push(
        `min ${profile.min}`,
        `max ${profile.max}`,
        `sum ${profile.sum}`,
        `avg ${profile.avg}`,
      );
    }
    lines.push(`- ${profile.column}: ${parts.join(", ")}`);
  }
  if (profiles.length > MAX_PROFILED_COLUMNS) {
    lines.push(`- ${profiles.length - MAX_PROFILED_COLUMNS} more columns`);
  }
  if (formulaErrors.length > 0) {
    lines.push(`${formulaErrors.length} formula error(s): ${formulaErrors.slice(0, 5).join("; ")}`);
  }
  return {
    ...(dataset.sheetName === undefined ? {} : { sheetName: dataset.sheetName }),
    ...(dataset.sheets === undefined ? {} : { sheets: dataset.sheets }),
    columns: profiles,
    rowCount: rows.length,
    columnCount: columns.length,
    formulaErrors,
    samples: rows.slice(0, TABULAR_INSPECT_SAMPLES),
    report: lines.join("\n"),
  };
}

// ---------------------------------------------------------------------------------------------
// Query
// ---------------------------------------------------------------------------------------------

export type TabularFilterOp =
  | "eq"
  | "neq"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "contains"
  | "in"
  | "is_null"
  | "not_null";

export type TabularFilter = { column: string; op: TabularFilterOp; value?: unknown };

export type TabularAggregate = {
  as: string;
  op: "count" | "sum" | "avg" | "min" | "max";
  column?: string;
};

export type TabularSort = { column: string; dir?: "asc" | "desc" };

export type TabularQuery = {
  where?: TabularFilter[];
  group_by?: string[];
  aggregates?: TabularAggregate[];
  select?: string[];
  sort_by?: TabularSort[];
  limit?: number;
};

export type TabularQueryResult = {
  columns: string[];
  rows: TabularRow[];
  totalRows: number;
  truncated: boolean;
  summary: Record<string, string | number>;
};

const FILTER_OPS = new Set<TabularFilterOp>([
  "eq",
  "neq",
  "gt",
  "gte",
  "lt",
  "lte",
  "contains",
  "in",
  "is_null",
  "not_null",
]);
const AGGREGATE_OPS = new Set(["count", "sum", "avg", "min", "max"]);

function assertColumn(column: unknown, available: string[], what: string): string {
  if (typeof column !== "string" || column.trim() === "") {
    throw invalidQuery(`${what} needs a column name.`);
  }
  if (!available.includes(column)) {
    throw invalidQuery(
      `${what} names "${column}", which is not in this table. Columns: ${available.join(", ")}.`,
    );
  }
  return column;
}

function cellsEqual(cell: TabularCell, value: unknown): boolean {
  if (cell === null) return value === null;
  const number = numericValue(cell);
  const expected =
    typeof value === "number" || typeof value === "string"
      ? numericValue(value as TabularCell)
      : undefined;
  if (number !== undefined && expected !== undefined) return number === expected;
  if (typeof cell === "boolean") return value === cell;
  return cellText(cell) === String(value ?? "");
}

function compareCells(left: TabularCell, right: unknown): number | undefined {
  if (left === null || right === null || right === undefined) return undefined;
  const leftNumber = numericValue(left);
  const rightNumber =
    typeof right === "number" || typeof right === "string"
      ? numericValue(right as TabularCell)
      : undefined;
  if (leftNumber !== undefined && rightNumber !== undefined) {
    return leftNumber < rightNumber ? -1 : leftNumber > rightNumber ? 1 : 0;
  }
  const a = cellText(left);
  const b = cellText(right as TabularCell);
  return a < b ? -1 : a > b ? 1 : 0;
}

function matchesFilter(row: TabularRow, filter: TabularFilter): boolean {
  const cell = row[filter.column] ?? null;
  switch (filter.op) {
    case "eq":
      return cellsEqual(cell, filter.value);
    case "neq":
      return !cellsEqual(cell, filter.value);
    case "gt":
    case "gte":
    case "lt":
    case "lte": {
      const comparison = compareCells(cell, filter.value);
      if (comparison === undefined) return false;
      if (filter.op === "gt") return comparison > 0;
      if (filter.op === "gte") return comparison >= 0;
      if (filter.op === "lt") return comparison < 0;
      return comparison <= 0;
    }
    case "contains":
      return (
        cell !== null &&
        cellText(cell)
          .toLowerCase()
          .includes(cellText(filter.value as TabularCell).toLowerCase())
      );
    case "in":
      return Array.isArray(filter.value) && filter.value.some((value) => cellsEqual(cell, value));
    case "is_null":
      return cell === null;
    case "not_null":
      return cell !== null;
  }
}

function aggregateValue(rows: TabularRow[], aggregate: TabularAggregate): TabularCell {
  if (aggregate.op === "count") {
    return aggregate.column === undefined
      ? rows.length
      : rows.filter((row) => (row[aggregate.column!] ?? null) !== null).length;
  }
  const cells = rows
    .map((row) => row[aggregate.column!] ?? null)
    .filter((cell): cell is TabularCell => cell !== null);
  if (cells.length === 0) return null;
  const numbers = cells
    .map((cell) => numericValue(cell))
    .filter((value): value is number => value !== undefined);
  if (aggregate.op === "sum" || aggregate.op === "avg") {
    if (numbers.length === 0) return null;
    const total = numbers.reduce((sum, value) => sum + value, 0);
    return roundNumber(aggregate.op === "sum" ? total : total / numbers.length);
  }
  const sorted = [...cells].sort((left, right) => compareCells(left, right) ?? 0);
  return aggregate.op === "min" ? sorted[0]! : sorted[sorted.length - 1]!;
}

function groupKey(row: TabularRow, groupBy: string[]): string {
  return JSON.stringify(groupBy.map((column) => distinctKey(row[column] ?? null)));
}

function sortRows(rows: TabularRow[], sortBy: TabularSort[]): TabularRow[] {
  return rows
    .map((row, index) => ({ row, index }))
    .sort((left, right) => {
      for (const sort of sortBy) {
        const a = left.row[sort.column] ?? null;
        const b = right.row[sort.column] ?? null;
        if (a === null && b === null) continue;
        if (a === null) return 1;
        if (b === null) return -1;
        const direction = sort.dir === "desc" ? -1 : 1;
        const comparison = compareCells(a, b) ?? 0;
        if (comparison !== 0) return comparison * direction;
      }
      return left.index - right.index;
    })
    .map((entry) => entry.row);
}

function numericColumnSummary(
  columns: string[],
  rows: TabularRow[],
  summary: Record<string, string | number>,
): void {
  let counted = 0;
  for (const column of columns) {
    if (counted >= MAX_SUMMARIZED_COLUMNS) break;
    const values = rows.map((row) => row[column] ?? null);
    if (values.length === 0) continue;
    const numbers = values
      .map((cell) => numericValue(cell))
      .filter((value): value is number => value !== undefined);
    if (numbers.length !== values.length) continue;
    summary[`sum_${column}`] = roundNumber(
      numbers.reduce((sum, value) => sum + value, 0),
      2,
    );
    counted += 1;
  }
}

/**
 * Filters, groups, aggregates, selects and sorts a table. `limit` defaults to 50 and is capped
 * at 200; `totalRows` counts the result before that limit, so `truncated` says whether rows
 * were dropped. The summary carries the row count and numeric totals for a turn-end card.
 */
export function queryTabularDataset(
  rows: TabularRow[],
  columns: string[],
  query: TabularQuery,
): TabularQueryResult {
  const available = [...columns];
  const filters = query.where ?? [];
  for (const filter of filters) {
    assertColumn(filter.column, available, "where");
    if (!FILTER_OPS.has(filter.op)) {
      throw invalidQuery(
        `Unknown filter op "${String(filter.op)}". Use ${[...FILTER_OPS].join(", ")}.`,
      );
    }
    if (filter.op === "in" && !Array.isArray(filter.value)) {
      throw invalidQuery(`Filter on "${filter.column}" with "in" needs an array value.`);
    }
  }
  const groupBy = (query.group_by ?? []).map((column) =>
    assertColumn(column, available, "group_by"),
  );
  const aggregates = (query.aggregates ?? []).map((aggregate) => {
    if (typeof aggregate.as !== "string" || aggregate.as.trim() === "") {
      throw invalidQuery("Every aggregate needs an alias in `as`.");
    }
    if (!AGGREGATE_OPS.has(aggregate.op)) {
      throw invalidQuery(
        `Unknown aggregate op "${String(aggregate.op)}". Use ${[...AGGREGATE_OPS].join(", ")}.`,
      );
    }
    if (aggregate.op !== "count") {
      assertColumn(aggregate.column, available, `aggregate "${aggregate.as}"`);
    } else if (aggregate.column !== undefined) {
      assertColumn(aggregate.column, available, `aggregate "${aggregate.as}"`);
    }
    return aggregate;
  });
  const aliases = aggregates.map((aggregate) => aggregate.as);
  if (new Set([...groupBy, ...aliases]).size !== groupBy.length + aliases.length) {
    throw invalidQuery("Aggregate aliases and group columns must be unique.");
  }
  const sortBy = (query.sort_by ?? []).map((sort) => ({
    ...sort,
    column: assertColumn(sort.column, [...available, ...groupBy, ...aliases], "sort_by"),
  }));
  const select =
    query.select === undefined
      ? undefined
      : query.select.map((column) =>
          assertColumn(column, [...available, ...groupBy, ...aliases], "select"),
        );
  const requested = query.limit;
  if (requested !== undefined && (!Number.isInteger(requested) || requested < 1)) {
    throw invalidQuery("limit must be a positive whole number.");
  }
  const limit = Math.min(requested ?? TABULAR_QUERY_DEFAULT_LIMIT, TABULAR_QUERY_MAX_LIMIT);

  const filtered =
    filters.length === 0
      ? rows
      : rows.filter((row) => filters.every((filter) => matchesFilter(row, filter)));

  let resultRows: TabularRow[];
  let resultColumns: string[];
  if (groupBy.length > 0) {
    const groups = new Map<string, { cells: TabularRow; rows: TabularRow[] }>();
    for (const row of filtered) {
      const key = groupKey(row, groupBy);
      const group = groups.get(key);
      if (group) group.rows.push(row);
      else {
        const cells: TabularRow = {};
        for (const column of groupBy) cells[column] = row[column] ?? null;
        groups.set(key, { cells, rows: [row] });
      }
    }
    resultColumns = [...groupBy, ...(aggregates.length > 0 ? aliases : ["count"])];
    resultRows = [...groups.values()].map((group) => {
      const out: TabularRow = { ...group.cells };
      if (aggregates.length === 0) out.count = group.rows.length;
      for (const aggregate of aggregates) out[aggregate.as] = aggregateValue(group.rows, aggregate);
      return out;
    });
  } else if (aggregates.length > 0) {
    resultColumns = [...aliases];
    const out: TabularRow = {};
    for (const aggregate of aggregates) out[aggregate.as] = aggregateValue(filtered, aggregate);
    resultRows = [out];
  } else {
    resultColumns = [...columns];
    resultRows = filtered.map((row) => ({ ...row }));
  }

  // Sorting runs before the select so a sort column the caller dropped still orders the rows.
  if (sortBy.length > 0) resultRows = sortRows(resultRows, sortBy);
  if (select !== undefined) {
    resultColumns = select;
    resultRows = resultRows.map((row) =>
      Object.fromEntries(select.map((column) => [column, row[column] ?? null])),
    );
  }

  const totalRows = resultRows.length;
  const summary: Record<string, string | number> = { rows: totalRows, matched: filtered.length };
  numericColumnSummary(resultColumns, resultRows, summary);
  return {
    columns: resultColumns,
    rows: resultRows.slice(0, limit),
    totalRows,
    truncated: totalRows > limit,
    summary,
  };
}

// ---------------------------------------------------------------------------------------------
// Check
// ---------------------------------------------------------------------------------------------

export type TabularCheckResult = { ok: boolean; errors: string[]; warnings: string[] };

function capProblems(problems: string[]): string[] {
  if (problems.length <= MAX_REPORTED_PROBLEMS) return problems;
  const hidden = problems.length - MAX_REPORTED_PROBLEMS;
  return [
    ...problems.slice(0, MAX_REPORTED_PROBLEMS),
    `… and ${hidden} more (${problems.length} total)`,
  ];
}

/**
 * Checks a table before it is delivered: formula errors, required columns, values in columns
 * that must be numeric, and rows whose keys do not match the columns.
 */
export function checkTabularDataset(
  dataset: { columns: string[]; rows: TabularRow[]; formulaErrors?: string[] },
  options: { requiredColumns?: string[]; numericColumns?: string[] } = {},
): TabularCheckResult {
  const { columns, rows } = dataset;
  const errors: string[] = [];
  const warnings: string[] = [];
  const knownColumns = new Set(columns);

  for (const formulaError of dataset.formulaErrors ?? []) errors.push(formulaError);
  for (const required of options.requiredColumns ?? []) {
    if (!knownColumns.has(required)) errors.push(`Missing required column "${required}".`);
  }
  for (const column of options.numericColumns ?? []) {
    if (!knownColumns.has(column)) {
      errors.push(`Numeric column "${column}" is not in this table.`);
      continue;
    }
    const offenders: string[] = [];
    for (const [index, row] of rows.entries()) {
      const cell = row[column] ?? null;
      if (cell === null) continue;
      if (typeof cell === "number") continue;
      const number = numericValue(cell);
      if (number !== undefined) continue;
      if (offenders.length < 3) offenders.push(`row ${index + 1}: ${JSON.stringify(cell)}`);
    }
    if (offenders.length > 0) {
      errors.push(`Column "${column}" is not numeric (${offenders.join(", ")}).`);
    }
  }
  const columnSet = new Set(columns);
  for (const [index, row] of rows.entries()) {
    const keys = Object.keys(row);
    const extra = keys.filter((key) => !columnSet.has(key));
    const missing = columns.filter((column) => !(column in row));
    if (extra.length > 0) {
      errors.push(`Row ${index + 1} has columns not in the table: ${extra.join(", ")}.`);
    }
    if (missing.length > 0) {
      errors.push(`Row ${index + 1} is missing columns: ${missing.join(", ")}.`);
    }
  }
  if (rows.length === 0) warnings.push("The table has no data rows.");
  if (columns.length === 0) warnings.push("The table has no columns.");
  return { ok: errors.length === 0, errors: capProblems(errors), warnings };
}

// ---------------------------------------------------------------------------------------------
// CSV output
// ---------------------------------------------------------------------------------------------

function csvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

/** RFC 4180 CSV text: a header row, one row per record, and CRLF line endings. */
export function serializeCsv(columns: string[], rows: TabularRow[]): string {
  const lines = [columns.map(csvField).join(",")];
  for (const row of rows) {
    lines.push(columns.map((column) => csvField(cellText(row[column] ?? null))).join(","));
  }
  return `${lines.join("\r\n")}\r\n`;
}

// ---------------------------------------------------------------------------------------------
// Plot
// ---------------------------------------------------------------------------------------------

export type TabularPlotType = "bar" | "line" | "scatter" | "pie";

export type TabularPlotSpec = {
  title?: string;
  data: TabularRow[];
  marks: Array<{ type: string; options: Record<string, unknown> }>;
};

const PLOT_TYPES = new Set<TabularPlotType>(["bar", "line", "scatter", "pie"]);

/**
 * Shapes table rows into an Observable Plot spec the render_plot tool accepts. A pie is drawn as
 * the waffle mark, the part-of-whole chart this renderer supports.
 */
export function buildPlotSpecFromTable(input: {
  columns: string[];
  rows: TabularRow[];
  chartType: TabularPlotType;
  x: string;
  y: string;
  series?: string;
  title?: string;
}): TabularPlotSpec {
  if (!PLOT_TYPES.has(input.chartType)) {
    throw invalidQuery(
      `Unknown chart_type "${String(input.chartType)}". Use ${[...PLOT_TYPES].join(", ")}.`,
    );
  }
  const x = assertColumn(input.x, input.columns, "x");
  const y = assertColumn(input.y, input.columns, "y");
  const series =
    input.series === undefined ? undefined : assertColumn(input.series, input.columns, "series");
  const marks: TabularPlotSpec["marks"] = [];
  if (input.chartType === "bar") {
    marks.push({ type: "barY", options: { x, y, ...(series ? { fill: series } : {}) } });
  } else if (input.chartType === "line") {
    marks.push({ type: "lineY", options: { x, y, ...(series ? { stroke: series } : {}) } });
  } else if (input.chartType === "scatter") {
    marks.push({ type: "dot", options: { x, y, ...(series ? { fill: series } : {}) } });
  } else {
    marks.push({ type: "waffleY", options: { x, y, fill: series ?? x } });
  }
  return { ...(input.title ? { title: input.title } : {}), data: input.rows, marks };
}
