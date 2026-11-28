/**
 * The computer side of data mode: writes a styled XLSX with openpyxl, reads its bytes back, and
 * runs docutil check over the same temporary files.
 */
import { randomUUID } from "node:crypto";
import type { ComputerRef, SandboxProvider } from "@rakazo/adapter-kit";
import { ClientError } from "@rakazo/core";
import { parseXlsxTables } from "@rakazo/core/documents/tabular-data";
import { bestEffort } from "@rakazo/logging";
import type { RunContext } from "../assembly/run-context.js";
import type { ToolCall } from "./run-tool-gate.js";

/** The largest table read into memory; office parsing shares the same bound. */
export const SOURCE_MAX_BYTES = 10 * 1024 * 1024;
const SCRIPT_TIMEOUT_MS = 120_000;

export type SheetSpec = {
  name: string;
  columns: string[];
  rows: Array<Record<string, string | number | boolean | null>>;
  formulas: Array<{ cell: string; formula: string }>;
  totalsRow: boolean;
  freezeHeader: boolean;
  currencyColumns: string[];
};

const XLSX_WRITER_SCRIPT = `import json
import sys

from openpyxl import Workbook
from openpyxl.styles import Font
from openpyxl.utils import get_column_letter

CURRENCY_FORMAT = '"$"#,##0.00'
NUMBER_FORMAT = "#,##0.00"


def is_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def number_format(column, values, currency_columns):
    present = [value for value in values if value is not None]
    if present and all(is_number(value) for value in present):
        return CURRENCY_FORMAT if column in currency_columns else NUMBER_FORMAT
    return None


def write_sheet(workbook, sheet):
    worksheet = workbook.create_sheet(title=sheet["name"])
    columns = sheet["columns"]
    rows = sheet.get("rows") or []
    currency_columns = set(sheet.get("currency_columns") or [])
    for index, column in enumerate(columns, start=1):
        worksheet.cell(row=1, column=index, value=column).font = Font(bold=True)
    for offset, row in enumerate(rows, start=2):
        for index, column in enumerate(columns, start=1):
            worksheet.cell(row=offset, column=index, value=row.get(column))
    last_row = len(rows) + 1
    for index, column in enumerate(columns, start=1):
        cell_format = number_format(column, [row.get(column) for row in rows], currency_columns)
        if cell_format is None:
            continue
        for row_number in range(2, last_row + 1):
            worksheet.cell(row=row_number, column=index).number_format = cell_format
    if sheet.get("totals_row") and rows:
        total_row = last_row + 1
        for index, column in enumerate(columns, start=1):
            cell_format = number_format(
                column, [row.get(column) for row in rows], currency_columns
            )
            if cell_format is None:
                if index == 1:
                    worksheet.cell(row=total_row, column=index, value="Total")
                continue
            letter = get_column_letter(index)
            total = worksheet.cell(
                row=total_row, column=index, value=f"=SUM({letter}2:{letter}{last_row})"
            )
            total.number_format = cell_format
    for index, column in enumerate(columns, start=1):
        lengths = [len(str(column))]
        lengths += [len(str(row.get(column))) for row in rows if row.get(column) is not None]
        worksheet.column_dimensions[get_column_letter(index)].width = min(60, max(8, max(lengths) + 2))
    if sheet.get("freeze_header"):
        worksheet.freeze_panes = "A2"
    for formula in sheet.get("formulas") or []:
        worksheet[formula["cell"]] = formula["formula"]


def main():
    spec_path, out_path = sys.argv[1], sys.argv[2]
    with open(spec_path, encoding="utf-8") as handle:
        spec = json.load(handle)
    workbook = Workbook()
    workbook.remove(workbook.active)
    for sheet in spec["sheets"]:
        write_sheet(workbook, sheet)
    workbook.save(out_path)


if __name__ == "__main__":
    main()
`;

type DocutilCheck = { ok: boolean; errors: string[]; warnings: string[] };

function parseDocutilCheck(stdout: string): DocutilCheck | undefined {
  const lines = stdout.trim().split("\n").filter(Boolean);
  const last = lines[lines.length - 1];
  if (!last) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(last);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const record = parsed as Record<string, unknown>;
  const texts = (value: unknown) =>
    Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  return {
    ok: record.ok === true,
    errors: texts(record.errors),
    warnings: texts(record.warnings),
  };
}

async function runSandboxCommand(
  sandbox: SandboxProvider,
  computer: ComputerRef,
  ctx: RunContext,
  argv: string[],
  timeoutMs: number,
): Promise<{ stdout: string; stderr: string; code: number }> {
  let stdout = "";
  let stderr = "";
  let code = -1;
  for await (const event of sandbox.execute(computer, { argv, timeoutMs }, ctx.context)) {
    if (event.type === "stdout") stdout += event.data;
    else if (event.type === "stderr") stderr += event.data;
    else code = event.code;
  }
  return { stdout, stderr, code };
}

async function writeSandboxFile(
  sandbox: SandboxProvider,
  computer: ComputerRef,
  ctx: RunContext,
  path: string,
  content: Uint8Array,
): Promise<void> {
  await sandbox.writeFile(computer, { path, content }, ctx.context);
}

/** Runs docutil check on XLSX bytes through one temporary file, then removes it. */
export async function docutilCheck(
  ctx: RunContext,
  computer: ComputerRef,
  bytes: Uint8Array,
): Promise<DocutilCheck | undefined> {
  const sandbox = ctx.deps.sandbox;
  if (!sandbox) return undefined;
  const path = `/tmp/data-mode-${randomUUID()}.xlsx`;
  try {
    await writeSandboxFile(sandbox, computer, ctx, path, bytes);
    const result = await runSandboxCommand(
      sandbox,
      computer,
      ctx,
      ["docutil", "check", path],
      SCRIPT_TIMEOUT_MS,
    );
    const parsed = parseDocutilCheck(result.stdout);
    if (!parsed) {
      return {
        ok: false,
        errors: [],
        warnings: [`docutil check did not answer: ${result.stderr.trim().slice(0, 300)}`],
      };
    }
    return parsed;
  } finally {
    await bestEffort(
      "data_mode docutil cleanup",
      runSandboxCommand(sandbox, computer, ctx, ["rm", "-f", path], 10_000),
    );
  }
}

export function isSpreadsheetError(message: string): string | undefined {
  const prefix = "spreadsheet error: ";
  return message.startsWith(prefix) ? message.slice(prefix.length) : undefined;
}

export async function generateXlsx(
  ctx: RunContext,
  call: ToolCall,
  sheets: SheetSpec[],
): Promise<{ bytes: Uint8Array; formulaErrors: string[] }> {
  const sandbox = ctx.deps.sandbox;
  if (!sandbox) {
    throw new ClientError(
      "BAD_REQUEST",
      "XLSX needs the bot computer. Ask for format csv instead, or leave format out and it falls back to CSV.",
      "sandbox_unavailable",
    );
  }
  const computer = await ctx.computer.get("tool", call.name);
  const id = randomUUID();
  const specPath = `/tmp/data-mode-${id}.json`;
  const scriptPath = `/tmp/data-mode-${id}.py`;
  const outPath = `/tmp/data-mode-${id}.xlsx`;
  const spec = {
    sheets: sheets.map((sheet) => ({
      name: sheet.name,
      columns: sheet.columns,
      rows: sheet.rows,
      formulas: sheet.formulas,
      totals_row: sheet.totalsRow,
      freeze_header: sheet.freezeHeader,
      currency_columns: sheet.currencyColumns,
    })),
  };
  try {
    await writeSandboxFile(
      sandbox,
      computer,
      ctx,
      specPath,
      new TextEncoder().encode(JSON.stringify(spec)),
    );
    await writeSandboxFile(
      sandbox,
      computer,
      ctx,
      scriptPath,
      new TextEncoder().encode(XLSX_WRITER_SCRIPT),
    );
    const written = await runSandboxCommand(
      sandbox,
      computer,
      ctx,
      ["python3", scriptPath, specPath, outPath],
      SCRIPT_TIMEOUT_MS,
    );
    if (written.code !== 0) {
      throw new ClientError(
        "BAD_REQUEST",
        `The computer could not write the spreadsheet: ${written.stderr.trim().slice(-500) || `python3 exited with status ${written.code}`}.`,
        "spreadsheet_write_failed",
      );
    }
    const bytes = await sandbox.readFile(computer, outPath, ctx.context, {
      maxBytes: SOURCE_MAX_BYTES,
    });
    if (bytes.byteLength === 0) {
      throw new ClientError(
        "BAD_REQUEST",
        "The computer wrote an empty spreadsheet.",
        "spreadsheet_write_failed",
      );
    }
    const parsed = parseXlsxTables(bytes);
    const formulaErrors = [...parsed.formulaErrors];
    const checked = await runSandboxCommand(
      sandbox,
      computer,
      ctx,
      ["docutil", "check", outPath],
      SCRIPT_TIMEOUT_MS,
    );
    const docutil = parseDocutilCheck(checked.stdout);
    if (docutil) {
      for (const message of docutil.errors) {
        const formulaError = isSpreadsheetError(message);
        if (formulaError && !formulaErrors.includes(formulaError)) formulaErrors.push(formulaError);
      }
    }
    return { bytes, formulaErrors };
  } finally {
    await bestEffort(
      "data_mode xlsx cleanup",
      runSandboxCommand(
        sandbox,
        computer,
        ctx,
        ["rm", "-f", specPath, scriptPath, outPath],
        10_000,
      ),
    );
  }
}
