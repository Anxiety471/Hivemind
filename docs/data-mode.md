# Data mode

> [!NOTE]
> Data mode is a Labs feature. Each account turns it on in **Settings → Labs**, or a
> self-hosted server turns it on for everyone with `DATA_MODE_ENABLED=true` on the API and
> worker. See [Configuration](./self-host-configuration.md).

Data mode answers with rows and numbers rather than prose. A bot inspects a spreadsheet or table,
queries it, checks the formulas, and builds a verified workbook or chart. The bot calls `data_mode`
when a request is a table rather than a paragraph, and carries on in the same run.

## Actions

| Action        | What it does                                                                                             |
| ------------- | -------------------------------------------------------------------------------------------------------- |
| `inspect`     | Lists columns, infers their types, shows sample rows and the row count.                                  |
| `query`       | Filters, groups, aggregates, sorts and limits rows, returning only the columns you need.                 |
| `check`       | Checks a workbook or table for formula errors, missing required columns and non-numeric values.          |
| `build_sheet` | Writes a spreadsheet with live formulas, totals and number or currency formatting, as `.xlsx` or `.csv`. |
| `chart`       | Charts a query or a workbook range.                                                                      |

`query` keeps the work where the data is: filter first, then group, aggregate and sort, and take
only the top rows. That means a table with a hundred thousand rows can answer a question without
being copied into the conversation.

`build_sheet` writes formulas rather than pasted totals, so the workbook still recalculates when
someone edits an input cell. It applies number, currency and date formats, sets column widths, and
freezes the header row.

## Formula and data verification

Data mode checks the data it is about to deliver, not only the code that built it:

- Formula errors are found wherever they appear: `#REF!`, `#DIV/0!`, `#VALUE!`, `#NAME?`, `#N/A`,
  `#NUM!` and `#NULL!`, each reported with its sheet and cell.
- Required columns are checked before rows are read. A column the request depends on must exist:
  missing data is reported, never treated as an empty column.
- Columns that must be numeric are checked for text values, so one stray note in an amount column
  is reported instead of becoming zero in a total.
- Totals are written as live formulas and their results are checked against the rows they sum.

`check` reports the same findings on demand. A workbook with errors is fixed and checked again
before it is delivered; the result card marks anything that still needs attention.

## Turn-end data output

When a Data mode turn ends, the reply carries the answer and a **Data result** card. The card shows
a preview table of the rows with their columns, the row count and how many rows the preview leaves
out, the summary totals for numeric columns, and the formula check's status. A workbook exported as
`.xlsx` or `.csv` appears beside it as a file card with its version.

The preview is compact on purpose: enough rows to see the shape and the totals. When a workbook is
exported, the full rows are in it.

## Composing with Code mode and Document mode

The three modes share a turn when a request has several parts. A monthly report is the usual shape:

1. [Code mode](./code-mode.md) fetches the month's rows from a connected app or saved command and
   keeps only the fields the report needs.
2. Data mode aggregates by region, verifies the totals against the fetched rows, and builds the
   workbook with live formulas and a chart.
3. [Document mode](./document-mode.md) writes the summary and embeds the same numbers in a formatted
   report, exported as DOCX and PDF.

Each step keeps its own check: the query totals match the source rows, the workbook has no formula
errors, and the document passes its QA checks before it is delivered.
