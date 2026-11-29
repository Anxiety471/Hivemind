import { useLingui } from "@lingui/react/macro";
import type { ModeResultBlock } from "@rakazo/contracts";
import { Button } from "@rakazo/ui-web/components/ui/button";
import { Check, Table2 } from "lucide-react";
import { useState } from "react";

/** Rows a data-mode preview shows before the card offers the rest. */
const INITIAL_ROWS = 8;

export function DataBody({ block }: { block: ModeResultBlock }) {
  const { t } = useLingui();
  const [showAll, setShowAll] = useState(false);
  const columns = block.columns ?? [];
  const rows = block.rows ?? [];
  const summary = Object.entries(block.summary ?? {});
  const files = block.files ?? [];
  const visible = showAll ? rows : rows.slice(0, INITIAL_ROWS);
  return (
    <>
      {block.sourceName ? (
        <p className="mb-1.5 truncate text-label text-muted-foreground">{block.sourceName}</p>
      ) : null}
      {summary.length > 0 ? (
        <div className="mb-2 flex flex-wrap gap-x-4 gap-y-1">
          {summary.map(([key, value]) => (
            <span key={key} className="flex min-w-0 items-baseline gap-1 text-label">
              <span className="text-muted-foreground">{key}</span>
              <span className="truncate font-medium text-foreground tabular-nums">{value}</span>
            </span>
          ))}
        </div>
      ) : null}
      {columns.length > 0 && rows.length > 0 ? (
        <div className="min-w-0 max-w-full overflow-x-auto rounded-lg border border-border">
          <table className="w-full border-collapse text-left text-label">
            <thead>
              <tr className="border-b border-border bg-muted/50 text-muted-foreground">
                {columns.map((column) => (
                  <th
                    key={column}
                    scope="col"
                    className="max-w-52 truncate px-2 py-1.5 font-medium"
                  >
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visible.map((row, index) => (
                <tr key={`row-${index}`} className="border-b border-border/60 last:border-0">
                  {columns.map((column) => (
                    <td key={column} className="max-w-52 truncate px-2 py-1 text-foreground">
                      {cellText(row[column])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {rows.length > INITIAL_ROWS ? (
        <Button
          variant="text"
          size="xs"
          className="mt-1"
          aria-expanded={showAll}
          onClick={() => setShowAll((all) => !all)}
        >
          {showAll ? t`Show fewer` : t`Show all ${rows.length} preview rows`}
        </Button>
      ) : null}
      {block.totalRows !== undefined && block.totalRows > rows.length ? (
        <p className="mt-1 text-label text-muted-foreground">
          {t`Showing ${rows.length} of ${block.totalRows} rows`}
        </p>
      ) : null}
      {block.formulaCheck ? (
        block.formulaCheck.ok ? (
          <p className="mt-2 inline-flex items-center gap-1 rounded-full bg-success/15 px-2 py-0.5 text-label text-success">
            <Check aria-hidden className="size-3 shrink-0" />
            {t`Formulas pass`}
          </p>
        ) : (
          <ul className="mt-2 space-y-0.5">
            {block.formulaCheck.errors.map((error) => (
              <li key={error} className="text-label wrap-anywhere text-destructive">
                {error}
              </li>
            ))}
          </ul>
        )
      ) : null}
      {files.length > 0 ? (
        <ul className="mt-2 space-y-1">
          {files.map((file) => (
            <li key={file.fileId ?? file.name} className="flex min-w-0 items-baseline gap-2">
              <Table2 aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              {file.contentUrl ? (
                <a
                  href={file.contentUrl}
                  className="min-w-0 truncate text-body-sm underline-offset-2 hover:underline"
                >
                  {file.name}
                </a>
              ) : (
                <span className="min-w-0 truncate text-body-sm">{file.name}</span>
              )}
              {file.version ? (
                <span className="shrink-0 text-label text-muted-foreground">v{file.version}</span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

function cellText(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return "";
  return String(value);
}
