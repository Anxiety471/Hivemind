import { zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { ClientError } from "../primitives/client-error.js";
import type { TabularRow } from "./tabular-data.js";
import {
  buildPlotSpecFromTable,
  checkTabularDataset,
  inspectTabularDataset,
  parseCsvText,
  parseJsonTable,
  parseXlsxTables,
  queryTabularDataset,
  serializeCsv,
} from "./tabular-data.js";

const ROWS: TabularRow[] = [
  { region: "North", product: "A", amount: 10, active: true },
  { region: "North", product: "B", amount: 20, active: false },
  { region: "South", product: "A", amount: 5, active: true },
  { region: "South", product: "B", amount: 15, active: true },
];
const COLUMNS = ["region", "product", "amount", "active"];

describe("parseCsvText", () => {
  it("keeps quoted commas, newlines and escaped quotes in one cell", () => {
    const csv = 'name,note\n"Acme, Inc.","said ""hello""\nand left"\n';
    expect(parseCsvText(csv)).toEqual({
      columns: ["name", "note"],
      rows: [{ name: "Acme, Inc.", note: 'said "hello"\nand left' }],
    });
  });

  it("strips a BOM and keeps leading-zero identifiers as text", () => {
    const csv = "\uFEFFid,amount,flag\n00123,5,true\n7,2.5,FALSE\n";
    expect(parseCsvText(csv)).toEqual({
      columns: ["id", "amount", "flag"],
      rows: [
        { id: "00123", amount: 5, flag: true },
        { id: 7, amount: 2.5, flag: false },
      ],
    });
  });

  it("tells an unquoted empty cell from a quoted empty one", () => {
    const csv = 'a,b,c\n1,,""\n';
    expect(parseCsvText(csv).rows).toEqual([{ a: 1, b: null, c: "" }]);
  });

  it("pads short rows and names extra columns by position", () => {
    const csv = "a,b\n1\n2,3,4\n";
    expect(parseCsvText(csv)).toEqual({
      columns: ["a", "b", "column_3"],
      rows: [
        { a: 1, b: null, column_3: null },
        { a: 2, b: 3, column_3: 4 },
      ],
    });
  });

  it("reads TSV when asked and sniffs a semicolon header", () => {
    expect(parseCsvText("a\tb\n1\t2\n", "\t").rows).toEqual([{ a: 1, b: 2 }]);
    expect(parseCsvText("a;b\n1;2\n").columns).toEqual(["a", "b"]);
  });

  it("deduplicates repeated and blank headers", () => {
    expect(parseCsvText("a,a,,a\n1,2,3,4\n").columns).toEqual(["a", "a (2)", "column_3", "a (3)"]);
  });

  it("rejects a multi-character delimiter", () => {
    expect(() => parseCsvText("a||b\n1||2\n", "||")).toThrow(ClientError);
  });
});

describe("parseJsonTable", () => {
  it("accepts an array of rows and normalizes the column union", () => {
    const table = parseJsonTable('[{"a":1,"b":null},{"b":true,"c":"x"}]');
    expect(table).toEqual({
      columns: ["a", "b", "c"],
      rows: [
        { a: 1, b: null, c: null },
        { a: null, b: true, c: "x" },
      ],
    });
  });

  it("accepts an object with a rows array", () => {
    expect(parseJsonTable('{"rows":[{"a":"1"}]}').rows).toEqual([{ a: "1" }]);
  });

  it("refuses invalid JSON and nested values", () => {
    expect(() => parseJsonTable("{")).toThrow(ClientError);
    expect(parseJsonTable('{"rows":[{"a":2}]}').rows).toEqual([{ a: 2 }]);
    expect(() => parseJsonTable('[{"a":{"nested":true}}]')).toThrow(ClientError);
  });
});

function xlsx(rowsXml: string, sheetName = "Sales"): Uint8Array {
  const workbook = `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${sheetName}" sheetId="1" r:id="rId1"/></sheets></workbook>`;
  const rels = `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`;
  const worksheet = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowsXml}</sheetData></worksheet>`;
  return zipSync({
    "xl/workbook.xml": new TextEncoder().encode(workbook),
    "xl/_rels/workbook.xml.rels": new TextEncoder().encode(rels),
    "xl/worksheets/sheet1.xml": new TextEncoder().encode(worksheet),
  });
}

function inlineCell(reference: string, text: string): string {
  return `<c r="${reference}" t="inlineStr"><is><t>${text}</t></is></c>`;
}

describe("parseXlsxTables", () => {
  const rowsXml = [
    `<row r="1">${inlineCell("A1", "region")}${inlineCell("B1", "amount")}${inlineCell("C1", "active")}</row>`,
    `<row r="2">${inlineCell("A2", "North")}<c r="B2"><v>10</v></c><c r="C2" t="b"><v>1</v></c></row>`,
    `<row r="3">${inlineCell("A3", "South")}<c r="B3"><v>20.5</v></c><c r="C3" t="b"><v>0</v></c></row>`,
    `<row r="14"><c r="D14" t="e"><f>1/0</f><v>#DIV/0!</v></c></row>`,
  ].join("");

  it("reads a sheet into typed columns and rows", () => {
    expect(parseXlsxTables(xlsx(rowsXml))).toEqual({
      sheets: ["Sales"],
      selectedSheet: "Sales",
      columns: ["region", "amount", "active"],
      rows: [
        { region: "North", amount: 10, active: true },
        { region: "South", amount: 20.5, active: false },
      ],
      formulaErrors: ["Sales!D14: #DIV/0!"],
    });
  });

  it("names the sheet to read and refuses one it does not have", () => {
    expect(parseXlsxTables(xlsx(rowsXml, "Q3"), "Q3").selectedSheet).toBe("Q3");
    expect(() => parseXlsxTables(xlsx(rowsXml), "Q4")).toThrow(ClientError);
  });

  it("reports an error stored as plain text with its coordinate", () => {
    const textError = `<row r="1">${inlineCell("A1", "total")}</row><row r="2">${inlineCell("A2", "#N/A")}</row>`;
    expect(parseXlsxTables(xlsx(textError)).formulaErrors).toEqual(["Sales!A2: #N/A"]);
  });

  it("refuses bytes that are not an XLSX archive", () => {
    expect(() => parseXlsxTables(new TextEncoder().encode("nope"))).toThrow(ClientError);
  });
});

describe("inspectTabularDataset", () => {
  it("infers column types, counts nulls and totals numbers", () => {
    const rows: TabularRow[] = [
      ...ROWS,
      { region: "West", product: null, amount: null, active: null },
    ];
    const report = inspectTabularDataset({ columns: COLUMNS, rows, sheetName: "Sales" });
    expect(report.rowCount).toBe(5);
    expect(report.samples).toHaveLength(5);
    expect(report.columns[0]).toMatchObject({ column: "region", type: "string", nulls: 0 });
    expect(report.columns[2]).toMatchObject({
      column: "amount",
      type: "number",
      nulls: 1,
      distinct: 4,
      min: 5,
      max: 20,
      sum: 50,
      avg: 12.5,
    });
    expect(report.columns[3]).toMatchObject({ column: "active", type: "boolean", nulls: 1 });
    expect(report.report).toContain('Sheet "Sales" · 5 rows × 4 columns');
    expect(report.report).toContain("amount: number");
  });

  it("reports empty and mixed columns and caps the sample", () => {
    const rows = Array.from({ length: 12 }, (_, index) => ({
      value: index === 0 ? "text" : index,
      empty: null,
    }));
    const report = inspectTabularDataset({ columns: ["value", "empty"], rows });
    expect(report.columns[0]?.type).toBe("mixed");
    expect(report.columns[0]?.min).toBeUndefined();
    expect(report.columns[1]?.type).toBe("empty");
    expect(report.samples).toHaveLength(10);
  });
});

describe("queryTabularDataset", () => {
  it("filters with comparison, text and set operators", () => {
    const rows: TabularRow[] = [
      ...ROWS,
      { region: "West", product: null, amount: null, active: null },
    ];
    expect(
      queryTabularDataset(rows, COLUMNS, { where: [{ column: "amount", op: "gt", value: 10 }] })
        .totalRows,
    ).toBe(2);
    expect(
      queryTabularDataset(rows, COLUMNS, {
        where: [{ column: "region", op: "contains", value: "nor" }],
      }).totalRows,
    ).toBe(2);
    expect(
      queryTabularDataset(rows, COLUMNS, {
        where: [{ column: "product", op: "in", value: ["A"] }],
      }).totalRows,
    ).toBe(2);
    expect(
      queryTabularDataset(rows, COLUMNS, { where: [{ column: "amount", op: "is_null" }] }).rows,
    ).toEqual([{ region: "West", product: null, amount: null, active: null }]);
    expect(
      queryTabularDataset(rows, COLUMNS, { where: [{ column: "amount", op: "not_null" }] })
        .totalRows,
    ).toBe(4);
  });

  it("groups and aggregates", () => {
    const result = queryTabularDataset(ROWS, COLUMNS, {
      group_by: ["region"],
      aggregates: [
        { as: "rows", op: "count" },
        { as: "total", op: "sum", column: "amount" },
        { as: "avg_amount", op: "avg", column: "amount" },
        { as: "smallest", op: "min", column: "amount" },
        { as: "largest", op: "max", column: "amount" },
      ],
      sort_by: [{ column: "total", dir: "desc" }],
    });
    expect(result.columns).toEqual([
      "region",
      "rows",
      "total",
      "avg_amount",
      "smallest",
      "largest",
    ]);
    expect(result.rows).toEqual([
      { region: "North", rows: 2, total: 30, avg_amount: 15, smallest: 10, largest: 20 },
      { region: "South", rows: 2, total: 20, avg_amount: 10, smallest: 5, largest: 15 },
    ]);
    expect(result.summary).toMatchObject({ rows: 2, matched: 4, sum_total: 50 });
  });

  it("counts rows per group when no aggregate is named", () => {
    const result = queryTabularDataset(ROWS, COLUMNS, { group_by: ["region", "product"] });
    expect(result.rows[0]).toEqual({ region: "North", product: "A", count: 1 });
    expect(result.columns).toEqual(["region", "product", "count"]);
  });

  it("sorts, limits and reports truncation", () => {
    const result = queryTabularDataset(ROWS, COLUMNS, {
      sort_by: [{ column: "amount", dir: "desc" }],
      limit: 2,
    });
    expect(result.rows.map((row) => row.amount)).toEqual([20, 15]);
    expect(result.totalRows).toBe(4);
    expect(result.truncated).toBe(true);
  });

  it("caps limit at 200 and defaults to 50", () => {
    const many = Array.from({ length: 300 }, (_, index) => ({ id: index, group: "g" }));
    expect(queryTabularDataset(many, ["id", "group"], { limit: 500 }).rows).toHaveLength(200);
    expect(queryTabularDataset(many, ["id", "group"], {}).rows).toHaveLength(50);
  });

  it("selects columns and summarizes numeric totals", () => {
    const result = queryTabularDataset(ROWS, COLUMNS, { select: ["region", "amount"] });
    expect(result.columns).toEqual(["region", "amount"]);
    expect(result.summary).toMatchObject({ rows: 4, sum_amount: 50 });
  });

  it("refuses unknown columns, ops and values", () => {
    expect(() =>
      queryTabularDataset(ROWS, COLUMNS, { where: [{ column: "nope", op: "eq" }] }),
    ).toThrow(ClientError);
    expect(() =>
      queryTabularDataset(ROWS, COLUMNS, {
        where: [{ column: "amount", op: "like" as never, value: 1 }],
      }),
    ).toThrow(ClientError);
    expect(() =>
      queryTabularDataset(ROWS, COLUMNS, { where: [{ column: "product", op: "in", value: "A" }] }),
    ).toThrow(ClientError);
    expect(() => queryTabularDataset(ROWS, COLUMNS, { limit: 0 })).toThrow(ClientError);
  });
});

describe("checkTabularDataset", () => {
  it("passes a clean table", () => {
    expect(checkTabularDataset({ columns: COLUMNS, rows: ROWS })).toEqual({
      ok: true,
      errors: [],
      warnings: [],
    });
  });

  it("reports formula errors, required and numeric columns", () => {
    const rows: TabularRow[] = [
      ...ROWS,
      { region: "West", product: "C", amount: "n/a", active: true },
    ];
    const result = checkTabularDataset(
      { columns: COLUMNS, rows, formulaErrors: ["Sales!D14: #DIV/0!"] },
      { requiredColumns: ["amount", "missing"], numericColumns: ["amount"] },
    );
    expect(result.ok).toBe(false);
    expect(result.errors).toContain("Sales!D14: #DIV/0!");
    expect(result.errors).toContain('Missing required column "missing".');
    expect(result.errors).toContain('Column "amount" is not numeric (row 5: "n/a").');
  });

  it("reports rows whose keys do not match the columns", () => {
    const result = checkTabularDataset({
      columns: ["a", "b"],
      rows: [{ a: 1, b: 2 }, { a: 3 } as TabularRow],
    });
    expect(result.errors).toContain("Row 2 is missing columns: b.");
  });

  it("warns about an empty table", () => {
    expect(checkTabularDataset({ columns: [], rows: [] })).toEqual({
      ok: true,
      errors: [],
      warnings: ["The table has no data rows.", "The table has no columns."],
    });
  });
});

describe("serializeCsv", () => {
  it("quotes what RFC 4180 requires and round-trips through the parser", () => {
    const rows: TabularRow[] = [
      { name: "Acme, Inc.", note: 'said "hello"\nand left', amount: 2.5, flag: true, empty: null },
    ];
    const text = serializeCsv(["name", "note", "amount", "flag", "empty"], rows);
    expect(text).toBe(
      'name,note,amount,flag,empty\r\n"Acme, Inc.","said ""hello""\nand left",2.5,true,\r\n',
    );
    expect(parseCsvText(text).rows).toEqual([
      { name: "Acme, Inc.", note: 'said "hello"\nand left', amount: 2.5, flag: true, empty: null },
    ]);
  });
});

describe("buildPlotSpecFromTable", () => {
  it("builds bar, line, scatter and pie marks", () => {
    expect(
      buildPlotSpecFromTable({
        columns: COLUMNS,
        rows: ROWS,
        chartType: "bar",
        x: "region",
        y: "amount",
        title: "Sales",
      }),
    ).toEqual({
      title: "Sales",
      data: ROWS,
      marks: [{ type: "barY", options: { x: "region", y: "amount" } }],
    });
    expect(
      buildPlotSpecFromTable({
        columns: COLUMNS,
        rows: ROWS,
        chartType: "line",
        x: "region",
        y: "amount",
        series: "product",
      }).marks,
    ).toEqual([{ type: "lineY", options: { x: "region", y: "amount", stroke: "product" } }]);
    expect(
      buildPlotSpecFromTable({
        columns: COLUMNS,
        rows: ROWS,
        chartType: "scatter",
        x: "amount",
        y: "active",
      }).marks,
    ).toEqual([{ type: "dot", options: { x: "amount", y: "active" } }]);
    expect(
      buildPlotSpecFromTable({
        columns: COLUMNS,
        rows: ROWS,
        chartType: "pie",
        x: "product",
        y: "amount",
      }).marks,
    ).toEqual([{ type: "waffleY", options: { x: "product", y: "amount", fill: "product" } }]);
  });

  it("refuses a channel that is not a column", () => {
    expect(() =>
      buildPlotSpecFromTable({
        columns: COLUMNS,
        rows: ROWS,
        chartType: "bar",
        x: "nope",
        y: "amount",
      }),
    ).toThrow(ClientError);
    expect(() =>
      buildPlotSpecFromTable({
        columns: COLUMNS,
        rows: ROWS,
        chartType: "radar" as never,
        x: "region",
        y: "amount",
      }),
    ).toThrow(ClientError);
  });
});
