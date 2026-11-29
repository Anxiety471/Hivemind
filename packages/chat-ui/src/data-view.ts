import type { ToolOutputTable } from "./tool-output";

/**
 * A parsed JSON, YAML or TOML value as a person reads it: key/value groups, lists, a table for an
 * array of flat objects, and typed scalars. Anything deeper than a few levels, or not a plain
 * value, stays as its compact text.
 */
export type ValueView =
  | { type: "empty" }
  | { type: "boolean"; value: boolean }
  | { type: "number"; text: string }
  | { type: "time"; full: string }
  | { type: "link"; href: string }
  | { type: "text"; text: string }
  | { type: "list"; items: ValueView[] }
  | { type: "table"; table: ToolOutputTable }
  | { type: "group"; entries: DataEntry[] }
  | { type: "raw"; text: string };

export type DataEntry = { key: string; label: string; value: ValueView };

/** Nested groups past this depth read as their compact JSON instead. */
const MAX_DEPTH = 3;
/** Most rows a table or list the view draws; a longer one says how many it left out. */
const MAX_LIST_ITEMS = 50;

const FULL_TIMESTAMP =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?$/;
const WEB_LINK = /^https?:\/\/\S+$/;

/** The view of a parsed value. The same value always gives the same view. */
export function dataViewFromValue(value: unknown, depth = 0): ValueView {
  if (value === null || value === undefined || value === "") return { type: "empty" };
  if (typeof value === "boolean") return { type: "boolean", value };
  if (typeof value === "number") return { type: "number", text: String(value) };
  if (typeof value === "string") return stringView(value);
  if (Array.isArray(value)) return arrayView(value, depth);
  if (isRecord(value)) {
    if (depth >= MAX_DEPTH) return { type: "raw", text: JSON.stringify(value) };
    return {
      type: "group",
      entries: Object.entries(value).map(([key, entry]) => ({
        key,
        label: humanizeKey(key),
        value: dataViewFromValue(entry, depth + 1),
      })),
    };
  }
  return { type: "text", text: String(value) };
}

function stringView(value: string): ValueView {
  const text = value.trim();
  if (text === "") return { type: "empty" };
  if (FULL_TIMESTAMP.test(text) && !Number.isNaN(Date.parse(text)))
    return { type: "time", full: text };
  if (WEB_LINK.test(text)) return { type: "link", href: text };
  return { type: "text", text: value };
}

function arrayView(value: unknown[], depth: number): ValueView {
  if (value.length === 0) return { type: "list", items: [] };
  if (value.every(isRecord)) {
    const table = flatObjectTable(value as Record<string, unknown>[]);
    if (table) return { type: "table", table };
  }
  if (value.every((item) => !isRecord(item) && !Array.isArray(item))) {
    const kept = value.slice(0, MAX_LIST_ITEMS);
    return {
      type: "list",
      items: kept.map((item) => dataViewFromValue(item, depth + 1)),
    };
  }
  return { type: "raw", text: JSON.stringify(value) };
}

/**
 * A table over an array of objects: the union of their keys in first-seen order, nested values as
 * compact JSON. Undefined when the objects have no keys.
 */
export function flatObjectTable(records: Record<string, unknown>[]): ToolOutputTable | undefined {
  const columns: string[] = [];
  for (const record of records) {
    for (const key of Object.keys(record)) if (!columns.includes(key)) columns.push(key);
  }
  if (columns.length === 0) return undefined;
  const kept = records.slice(0, MAX_LIST_ITEMS);
  return {
    kind: "table",
    columns,
    rows: kept.map((record) => columns.map((column) => cellText(record[column]))),
    ...(records.length > kept.length ? { totalRows: records.length } : {}),
  };
}

function cellText(value: unknown): string {
  if (value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "object" && value !== null) return JSON.stringify(value);
  return String(value);
}

/**
 * A key as a label: `ticketId` reads "Ticket id", `snake_case` reads "Snake case". All-caps keys
 * such as `URL` keep their case.
 */
export function humanizeKey(key: string): string {
  if (/^[A-Z0-9]+$/.test(key)) return key;
  const words = key
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Lines a view takes on screen: one per entry, one for a list, and a table's rows and header. */
export function dataViewLines(view: ValueView): number {
  if (view.type === "group") {
    return view.entries.reduce(
      (count, entry) => count + 1 + (isBlockView(entry.value) ? dataViewLines(entry.value) : 0),
      0,
    );
  }
  if (view.type === "table") {
    return view.table.rows.length + (view.table.columns.some((name) => name !== "") ? 1 : 0);
  }
  return 1;
}

function isBlockView(view: ValueView): boolean {
  return view.type === "group" || view.type === "table";
}

/** The view cut to `maxLines`, keeping whole entries first. */
export function limitDataView(view: ValueView, maxLines: number): ValueView {
  if (view.type === "group") {
    const entries: DataEntry[] = [];
    let budget = maxLines;
    for (const entry of view.entries) {
      if (budget <= 0) break;
      budget -= 1;
      if (isBlockView(entry.value) && budget > 0) {
        const value = limitDataView(entry.value, budget);
        budget -= dataViewLines(value);
        entries.push({ ...entry, value });
      } else {
        entries.push(entry);
      }
    }
    return { type: "group", entries };
  }
  if (view.type === "table") {
    const header = view.table.columns.some((name) => name !== "") ? 1 : 0;
    const rows = Math.max(0, maxLines - header);
    return { type: "table", table: { ...view.table, rows: view.table.rows.slice(0, rows) } };
  }
  return view;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
