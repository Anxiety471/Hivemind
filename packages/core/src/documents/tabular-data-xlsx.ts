/**
 * Reads one XLSX sheet from its bytes: a bounded ZIP reader over the workbook parts, with the
 * first non-empty row as the header and Excel error cells reported at their coordinates.
 */
import { unzipSync } from "fflate";
import { ClientError } from "../primitives/client-error.js";
import {
  OFFICE_MAX_ARCHIVE_BYTES,
  OFFICE_MAX_ENTRIES,
  OFFICE_MAX_XML_BYTES,
} from "./extract-document-text.js";
import type { TabularCell, TabularRow } from "./tabular-data.js";
import type { XmlElement } from "./xml-tree.js";
import { childElements, descendantElements, localName, parseXmlTree, textOf } from "./xml-tree.js";

export const TABULAR_MAX_ROWS = 100_000;
export const TABULAR_MAX_COLUMNS = 512;

/** Excel writes a failed formula as one of these values, in an error cell or as text. */
const SPREADSHEET_ERRORS = new Set([
  "#REF!",
  "#DIV/0!",
  "#VALUE!",
  "#NAME?",
  "#N/A",
  "#NUM!",
  "#NULL!",
]);

export type ParsedXlsxTables = {
  sheets: string[];
  selectedSheet: string;
  columns: string[];
  rows: TabularRow[];
  formulaErrors: string[];
};

function invalidSource(message: string): ClientError {
  return new ClientError("BAD_REQUEST", message, "invalid_tabular_source");
}

function cellText(cell: TabularCell): string {
  if (cell === null) return "";
  if (typeof cell === "boolean") return cell ? "true" : "false";
  return String(cell);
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

class ArchiveLimitError extends Error {}

/** Reads only the named parts of an XLSX ZIP, bounded like extract-document-text.ts. */
function readArchiveParts(
  bytes: Uint8Array,
  wanted: (name: string) => boolean,
): Map<string, string> {
  if (bytes.byteLength > OFFICE_MAX_ARCHIVE_BYTES) throw new ArchiveLimitError("archive too large");
  let entries = 0;
  let declaredTotal = 0;
  const files = unzipSync(bytes, {
    filter(file) {
      entries += 1;
      if (entries > OFFICE_MAX_ENTRIES) throw new ArchiveLimitError("too many entries");
      if (!wanted(file.name)) return false;
      if (file.compression !== 0 && file.compression !== 8) throw new ArchiveLimitError("codec");
      declaredTotal += file.originalSize;
      if (declaredTotal > OFFICE_MAX_XML_BYTES) throw new ArchiveLimitError("xml too large");
      return true;
    },
  });
  const decoder = new TextDecoder("utf-8", { fatal: false });
  const parts = new Map<string, string>();
  for (const [name, data] of Object.entries(files)) parts.set(name, decoder.decode(data));
  return parts;
}

function parsePart(parts: Map<string, string>, name: string): XmlElement | null {
  const xml = parts.get(name);
  return xml === undefined ? null : parseXmlTree(xml);
}

function resolvePartPath(target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const parts = `xl/${target}`.split("/");
  const out: string[] = [];
  for (const part of parts) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
}

function sharedStrings(parts: Map<string, string>): string[] {
  const root = parsePart(parts, "xl/sharedStrings.xml");
  if (!root) return [];
  return childElements(root, "si").map((item) => {
    let text = "";
    const visit = (node: XmlElement) => {
      for (const child of node.children) {
        if (typeof child === "string") continue;
        const local = localName(child.name);
        if (local === "rPh") continue;
        if (local === "t") text += textOf(child);
        else visit(child);
      }
    };
    visit(item);
    return text;
  });
}

function columnIndex(reference: string): number {
  let index = 0;
  for (const char of reference) {
    const code = char.toUpperCase().charCodeAt(0);
    if (code < 65 || code > 90) break;
    index = index * 26 + (code - 64);
  }
  return index - 1;
}

function columnLetter(index: number): string {
  let letters = "";
  let remaining = index;
  while (remaining >= 0) {
    letters = String.fromCharCode(65 + (remaining % 26)) + letters;
    remaining = Math.floor(remaining / 26) - 1;
  }
  return letters;
}

function rowNumber(reference: string | undefined, fallback: number): number {
  if (!reference) return fallback;
  const digits = reference.replace(/^[A-Za-z]+/, "");
  const number = Number(digits);
  return Number.isInteger(number) && number > 0 ? number : fallback;
}

type XlsxCell = { value: TabularCell; error?: string };

function xlsxCellValue(
  cell: XmlElement,
  strings: string[],
  sheetName: string,
  reference: string,
): XlsxCell {
  const type = cell.attributes.t ?? "n";
  const hasFormula = childElements(cell, "f").length > 0;
  const valueElement = childElements(cell, "v")[0];
  const raw =
    type === "inlineStr"
      ? descendantElements(cell, "t")
          .map((node) => textOf(node))
          .join("")
      : valueElement
        ? textOf(valueElement)
        : "";
  const text = raw.trim();
  if (type === "e") {
    return { value: null, error: `${sheetName}!${reference}: ${text || "#ERROR!"}` };
  }
  if (SPREADSHEET_ERRORS.has(text)) {
    return { value: null, error: `${sheetName}!${reference}: ${text}` };
  }
  if (type === "s") return { value: strings[Number(text)] ?? "" };
  if (type === "b") return { value: text === "1" };
  if (type === "str" || type === "inlineStr") return { value: raw };
  if (text === "") return { value: null };
  const number = Number(text);
  return { value: Number.isFinite(number) ? number : hasFormula ? null : raw };
}

/** The used range of one worksheet, with its first non-empty row as the header. */
function sheetTable(
  worksheet: XmlElement,
  strings: string[],
  sheetName: string,
): { columns: string[]; rows: TabularRow[]; formulaErrors: string[] } {
  const grid: Array<Array<TabularCell | undefined>> = [];
  const formulaErrors: string[] = [];
  for (const rowElement of descendantElements(worksheet, "row")) {
    const number = rowNumber(rowElement.attributes.r, grid.length + 1);
    if (number > TABULAR_MAX_ROWS) {
      throw invalidSource(
        `Sheet "${sheetName}" has more than ${TABULAR_MAX_ROWS.toLocaleString("en-US")} rows; narrow it first.`,
      );
    }
    const cells = grid[number - 1] ?? [];
    let nextColumn = 0;
    for (const cellElement of childElements(rowElement, "c")) {
      const reference = cellElement.attributes.r;
      const column = reference ? columnIndex(reference) : nextColumn;
      if (column < 0) continue;
      if (column >= TABULAR_MAX_COLUMNS) {
        throw invalidSource(
          `Sheet "${sheetName}" has more than ${TABULAR_MAX_COLUMNS} columns; select the ones you need first.`,
        );
      }
      nextColumn = column + 1;
      const cellReference = reference ?? `${columnLetter(column)}${number}`;
      const cell = xlsxCellValue(cellElement, strings, sheetName, cellReference);
      if (cell.error) formulaErrors.push(cell.error);
      cells[column] = cell.value;
    }
    grid[number - 1] = cells;
  }
  const hasValue = (cells: Array<TabularCell | undefined> | undefined) =>
    cells?.some((cell) => cell !== undefined && cell !== null && cell !== "") ?? false;
  let start = 0;
  while (start < grid.length && !hasValue(grid[start])) start++;
  const used = grid.slice(start).filter((cells, index, all) => {
    if (hasValue(cells)) return true;
    return all.slice(index).some(hasValue);
  });
  if (used.length === 0) return { columns: [], rows: [], formulaErrors };
  let width = 0;
  for (const cells of used) {
    let last = cells.length;
    while (last > 0 && (cells[last - 1] === undefined || cells[last - 1] === null)) last--;
    width = Math.max(width, last);
  }
  const header = Array.from({ length: width }, (_, index) =>
    headerName(cellText(used[0]![index] ?? null), index),
  );
  const columns = uniqueColumns(header);
  const rows = used.slice(1).map((cells) => {
    const row: TabularRow = {};
    for (let index = 0; index < width; index++) row[columns[index]!] = cells[index] ?? null;
    return row;
  });
  return { columns, rows, formulaErrors };
}

/**
 * Reads an XLSX workbook from its bytes and tabulates one sheet. Sheet names are returned so a
 * caller can ask for another one; error cells are reported with their exact coordinates, e.g.
 * `Sheet1!D14: #DIV/0!`. Archive size, entry count and XML size share the office document caps.
 */
export function readXlsxTables(bytes: Uint8Array, sheetName?: string): ParsedXlsxTables {
  if (bytes.byteLength === 0) throw invalidSource("The spreadsheet is empty.");
  let parts: Map<string, string>;
  try {
    parts = readArchiveParts(
      bytes,
      (name) =>
        name === "xl/workbook.xml" ||
        name === "xl/_rels/workbook.xml.rels" ||
        name === "xl/sharedStrings.xml" ||
        /^xl\/worksheets\/[^/]+\.xml$/.test(name),
    );
  } catch (error) {
    if (error instanceof ArchiveLimitError) {
      throw invalidSource(
        `The spreadsheet is unreadable or over the ${Math.round(OFFICE_MAX_ARCHIVE_BYTES / (1024 * 1024))} MB / ${OFFICE_MAX_ENTRIES} entry read limit.`,
      );
    }
    throw invalidSource("The spreadsheet is not a readable XLSX archive.");
  }
  const workbook = parsePart(parts, "xl/workbook.xml");
  if (!workbook) throw invalidSource("The spreadsheet has no readable workbook part.");
  const relations = new Map<string, string>();
  const rels = parsePart(parts, "xl/_rels/workbook.xml.rels");
  for (const relation of rels ? descendantElements(rels, "Relationship") : []) {
    const id = relation.attributes.Id;
    const target = relation.attributes.Target;
    if (id && target) relations.set(id, resolvePartPath(target));
  }
  const sheets = descendantElements(workbook, "sheet").map((sheet, index) => {
    const relationId = Object.entries(sheet.attributes).find(
      ([key]) => key === "r:id" || key.endsWith(":id"),
    )?.[1];
    return {
      name: sheet.attributes.name ?? `Sheet${index + 1}`,
      path: relationId ? relations.get(relationId) : undefined,
    };
  });
  if (sheets.length === 0) throw invalidSource("The workbook lists no sheets.");
  const names = sheets.map((sheet) => sheet.name);
  const selected = sheetName ? sheets.find((sheet) => sheet.name === sheetName) : sheets[0];
  if (!selected) {
    throw invalidSource(`The workbook has no sheet "${sheetName}". Sheets: ${names.join(", ")}.`);
  }
  const worksheet = selected.path ? parsePart(parts, selected.path) : null;
  if (!worksheet) throw invalidSource(`Sheet "${selected.name}" could not be read.`);
  const strings = sharedStrings(parts);
  const table = sheetTable(worksheet, strings, selected.name);
  return {
    sheets: names,
    selectedSheet: selected.name,
    columns: table.columns,
    rows: table.rows,
    formulaErrors: table.formulaErrors,
  };
}
