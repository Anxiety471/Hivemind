import type { ConnectorTool } from "@rakazo/adapter-kit";

export const DATA_MODE = "data_mode";

export const DATA_MODE_ACTIONS = ["inspect", "query", "check", "build_sheet", "chart"] as const;

export type DataModeAction = (typeof DATA_MODE_ACTIONS)[number];

const CELL = {
  description: "Text, a number, a boolean or null. Leave out for an empty cell.",
  type: ["string", "number", "boolean", "null"],
} as const;

const ROW = {
  type: "object",
  description: "One row, keyed by column name.",
  additionalProperties: CELL,
} as const;

const WHERE = {
  type: "object",
  description: "One filter; all filters must match.",
  properties: {
    column: { type: "string", description: "Column to test." },
    op: {
      type: "string",
      enum: ["eq", "neq", "gt", "gte", "lt", "lte", "contains", "in", "is_null", "not_null"],
      description: "Comparison. contains ignores case; in needs an array value.",
    },
    value: {
      description: "Value to compare with, or an array for in. Omit for is_null and not_null.",
    },
  },
  required: ["column", "op"],
  additionalProperties: false,
} as const;

const AGGREGATE = {
  type: "object",
  description: "One aggregate over each group.",
  properties: {
    as: { type: "string", description: "Output column name." },
    op: {
      type: "string",
      enum: ["count", "sum", "avg", "min", "max"],
      description: "Aggregate. count counts rows unless it names a column.",
    },
    column: { type: "string", description: "Column to aggregate; required except for count." },
  },
  required: ["as", "op"],
  additionalProperties: false,
} as const;

const SHEET = {
  type: "object",
  description: "One sheet to write.",
  properties: {
    name: { type: "string", description: "Sheet name, at most 31 characters." },
    columns: {
      type: "array",
      items: { type: "string" },
      description: "Column headers in order.",
    },
    rows: { type: "array", items: ROW, description: "Rows keyed by column name." },
    formulas: {
      type: "array",
      description: "Excel formulas written into named cells, such as D2 =SUM(B2:C2).",
      items: {
        type: "object",
        properties: {
          cell: { type: "string", description: "Cell reference, such as D14." },
          formula: { type: "string", description: "Formula, starting with =." },
        },
        required: ["cell", "formula"],
        additionalProperties: false,
      },
    },
    totals_row: {
      type: "boolean",
      description: "Append a totals row with live =SUM formulas per numeric column.",
    },
    freeze_header: { type: "boolean", description: "Freeze the header row." },
    currency_columns: {
      type: "array",
      items: { type: "string" },
      description: "Columns to format as currency.",
    },
  },
  required: ["name", "columns", "rows"],
  additionalProperties: false,
} as const;

/**
 * The one tool of data mode: it reads a table from Space Drive or inline rows, answers a
 * question about it, checks it, or writes a checked spreadsheet back to Drive.
 */
export const dataModeToolDefinition: ConnectorTool = {
  name: DATA_MODE,
  description: [
    "Work with rows and columns: read a spreadsheet or table, answer a question over it, check it, build a spreadsheet, or chart it.",
    "Use inspect to see what a file holds, query for a filtered or grouped answer, check before delivering, build_sheet to write a CSV or XLSX to Space Drive, and chart for a plot spec.",
    "Pick a source: file_id for a Space Drive CSV, TSV, JSON or XLSX file, or rows for inline data. Read the tool result, then answer in chat with the shape it returned.",
  ].join(" "),
  inputSchema: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: DATA_MODE_ACTIONS,
        description: "What to do with the table.",
      },
      file_id: {
        type: "string",
        description: "Space Drive file id of a CSV, TSV, JSON or XLSX file to read.",
      },
      sheet: {
        type: "string",
        description: "Sheet to read from an XLSX file. Defaults to the first sheet.",
      },
      rows: {
        type: "array",
        items: ROW,
        description: "Inline rows, used when there is no file_id.",
      },
      columns: {
        type: "array",
        items: { type: "string" },
        description: "Column order for inline rows; defaults to the keys of the first row.",
      },
      where: { type: "array", items: WHERE, description: "Filters for query." },
      group_by: {
        type: "array",
        items: { type: "string" },
        description: "Group rows by these columns; each group becomes one row.",
      },
      aggregates: {
        type: "array",
        items: AGGREGATE,
        description: "Aggregates per group for query.",
      },
      select: {
        type: "array",
        items: { type: "string" },
        description: "Columns to return from query, in order.",
      },
      sort_by: {
        type: "array",
        items: {
          type: "object",
          properties: {
            column: { type: "string", description: "Column to sort by." },
            dir: { type: "string", enum: ["asc", "desc"], description: "asc by default." },
          },
          required: ["column"],
          additionalProperties: false,
        },
        description: "Sort order for query.",
      },
      limit: {
        type: "integer",
        minimum: 1,
        maximum: 200,
        description: "Rows to return from query; 50 by default, at most 200.",
      },
      required_columns: {
        type: "array",
        items: { type: "string" },
        description: "Columns the table must have, for check.",
      },
      numeric_columns: {
        type: "array",
        items: { type: "string" },
        description: "Columns whose values must all be numbers, for check.",
      },
      name: { type: "string", description: "File name for build_sheet, without an extension." },
      folder_id: { type: "string", description: "Space Drive folder for build_sheet." },
      description: { type: "string", description: "Short description for the saved file." },
      slug: { type: "string", description: "Stable slug for the saved file." },
      format: {
        type: "string",
        enum: ["xlsx", "csv"],
        description: "File format for build_sheet: XLSX when the computer is available, else CSV.",
      },
      sheets: {
        type: "array",
        items: SHEET,
        description: "Sheets to write with build_sheet.",
      },
      chart_type: {
        type: "string",
        enum: ["bar", "line", "scatter", "pie"],
        description: "Chart to build.",
      },
      x: { type: "string", description: "Column for the x axis." },
      y: { type: "string", description: "Column for the y axis." },
      series: { type: "string", description: "Column that splits the chart into series." },
      title: { type: "string", description: "Chart title." },
    },
    required: ["action"],
    additionalProperties: false,
  },
  readOnly: false,
};
