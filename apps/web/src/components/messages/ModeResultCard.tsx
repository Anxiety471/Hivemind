import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { ModeResultBlock } from "@rakazo/contracts";
import { cn } from "@rakazo/ui-web";
import { Button } from "@rakazo/ui-web/components/ui/button";
import {
  AlertCircle,
  Bookmark,
  Check,
  ChevronDown,
  FileText,
  Table2,
  Terminal,
} from "lucide-react";
import { useState } from "react";
import { formatStepDuration } from "../../lib/chat/checkpoint-graph";

/** Rows a data-mode preview shows before the card offers the rest. */
const INITIAL_ROWS = 8;
/** Lines a code-mode preview shows before the card offers the rest. */
const INITIAL_LINES = 6;

const STATUS_TONE: Record<ModeResultBlock["status"], string> = {
  ok: "bg-muted text-muted-foreground",
  warning: "bg-warning/15 text-warning",
  paused: "bg-warning/15 text-warning",
  truncated: "bg-warning/15 text-warning",
  error: "bg-destructive/15 text-destructive",
};

/**
 * What a code, document or data mode turn ended with: the one receipt a run leaves instead of a
 * transcript of every call, opening what it wrote and folding what is long.
 */
export function ModeResultCard({ block }: { block: ModeResultBlock }) {
  const { t } = useLingui();
  const label =
    block.mode === "code" ? t`Code receipt` : block.mode === "doc" ? t`Documents` : t`Data`;
  const title = block.title?.trim();
  const metrics = modeMetrics(block, t);
  const Icon = block.mode === "code" ? Terminal : block.mode === "doc" ? FileText : Table2;
  return (
    <div className="rounded-xl border border-border bg-card text-card-foreground">
      <div className="flex items-start gap-2.5 px-3 py-2.5">
        <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-baseline gap-2">
            <span className="truncate text-body-sm font-medium">{title || label}</span>
            {title ? (
              <span className="shrink-0 text-label text-muted-foreground">{label}</span>
            ) : null}
          </div>
          {metrics.length > 0 ? (
            <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-label text-muted-foreground">
              {metrics.map((metric) => (
                <span key={metric} className="min-w-0 truncate">
                  {metric}
                </span>
              ))}
            </p>
          ) : null}
        </div>
        <StatusPill status={block.status} />
      </div>
      {hasBody(block) ? (
        <div className="border-t border-border px-3 py-2.5">
          {block.mode === "code" ? <CodeBody block={block} /> : null}
          {block.mode === "doc" ? <DocBody block={block} /> : null}
          {block.mode === "data" ? <DataBody block={block} /> : null}
          {block.error ? (
            <p className="mt-2 flex items-start gap-1.5 text-caption text-destructive first:mt-0">
              <AlertCircle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              <span className="min-w-0 break-words">{block.error}</span>
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** Whether the card has anything under its header, so an empty mode never draws a blank strip. */
function hasBody(block: ModeResultBlock): boolean {
  if (block.error) return true;
  if (block.mode === "code") {
    return Boolean(
      block.tools?.length ||
        block.savedCommands?.length ||
        block.returnPreview ||
        block.outputPreview,
    );
  }
  if (block.mode === "doc") {
    return Boolean(block.templateName || block.documents?.length || block.check);
  }
  return Boolean(
    block.sourceName ||
      block.columns?.length ||
      block.rows?.length ||
      block.summary ||
      block.formulaCheck ||
      block.files?.length,
  );
}

function StatusPill({ status }: { status: ModeResultBlock["status"] }) {
  const { t } = useLingui();
  const label =
    status === "ok"
      ? t`Done`
      : status === "warning"
        ? t`Warnings`
        : status === "paused"
          ? t`Paused`
          : status === "truncated"
            ? t`Cut short`
            : t`Failed`;
  return (
    <span
      data-testid="mode-status"
      className={cn(
        "inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-caption font-medium",
        STATUS_TONE[status],
      )}
    >
      {label}
    </span>
  );
}

function modeMetrics(block: ModeResultBlock, t: ReturnType<typeof useLingui>["t"]): string[] {
  const parts: string[] = [];
  if (block.mode === "code") {
    parts.push(plural(block.callsCount ?? 0, { one: "# call", other: "# calls" }));
    if (block.writesCount) {
      parts.push(plural(block.writesCount, { one: "# write", other: "# writes" }));
    }
    const duration = formatStepDuration(block.durationMs);
    if (duration) parts.push(duration);
  }
  if (block.mode === "doc") {
    parts.push(plural(block.documents?.length ?? 0, { one: "# file", other: "# files" }));
    if (block.check) {
      parts.push(
        block.check.ok
          ? t`QA passed`
          : plural(block.check.errors.length, { one: "# QA error", other: "# QA errors" }),
      );
    }
  }
  if (block.mode === "data") {
    parts.push(plural(block.totalRows ?? 0, { one: "# row", other: "# rows" }));
    parts.push(plural(block.columns?.length ?? 0, { one: "# column", other: "# columns" }));
    if (block.formulaCheck) {
      parts.push(
        block.formulaCheck.ok
          ? t`Formulas pass`
          : plural(block.formulaCheck.errors.length, {
              one: "# formula error",
              other: "# formula errors",
            }),
      );
    }
  }
  return parts;
}

function CodeBody({ block }: { block: ModeResultBlock }) {
  const { t } = useLingui();
  const tools = block.tools ?? [];
  const savedCommands = block.savedCommands ?? [];
  const returnPreview = block.returnPreview;
  const outputPreview =
    block.outputPreview && block.outputPreview !== returnPreview ? block.outputPreview : undefined;
  const both = Boolean(returnPreview && outputPreview);
  return (
    <>
      {tools.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {tools.map((tool) => (
            <span
              key={tool}
              className="max-w-full truncate rounded-md border border-border bg-background px-1.5 py-0.5 font-mono text-label text-muted-foreground"
            >
              {tool}
            </span>
          ))}
        </div>
      ) : null}
      {savedCommands.length > 0 ? (
        <div className="mt-1.5 flex flex-wrap items-center gap-1">
          <span className="text-label text-muted-foreground">{t`Saved`}</span>
          {savedCommands.map((command) => (
            <span
              key={command}
              className="inline-flex max-w-full items-center gap-1 rounded-md bg-muted px-1.5 py-0.5 font-mono text-label text-foreground"
            >
              <Bookmark aria-hidden className="size-3 shrink-0" />
              <span className="truncate">{command}</span>
            </span>
          ))}
        </div>
      ) : null}
      {returnPreview ? (
        <Preview label={both ? t`Returned` : undefined} text={returnPreview} />
      ) : null}
      {outputPreview ? <Preview label={both ? t`Output` : undefined} text={outputPreview} /> : null}
    </>
  );
}

function Preview({ label, text }: { label?: string; text: string }) {
  const { t } = useLingui();
  const [expanded, setExpanded] = useState(false);
  const lines = text.split("\n");
  const long = lines.length > INITIAL_LINES;
  const shown = long && !expanded ? `${lines.slice(0, INITIAL_LINES).join("\n")}…` : text;
  return (
    <div className={label ? "mt-2" : "mt-2 first:mt-0"}>
      {label ? <p className="mb-1 text-label text-muted-foreground">{label}</p> : null}
      <pre className="max-h-48 overflow-auto rounded-lg bg-muted/50 px-2.5 py-2 font-mono text-label leading-5 break-words whitespace-pre-wrap text-foreground">
        {shown}
      </pre>
      {long ? (
        <Button
          variant="text"
          size="xs"
          className="mt-1"
          aria-expanded={expanded}
          onClick={() => setExpanded((open) => !open)}
        >
          {expanded ? t`Show less` : t`Show all`}
        </Button>
      ) : null}
    </div>
  );
}

function DocBody({ block }: { block: ModeResultBlock }) {
  const { t } = useLingui();
  const documents = block.documents ?? [];
  return (
    <>
      {block.templateName ? (
        <p className="mb-1.5 flex items-center gap-1.5 text-label text-muted-foreground">
          <FileText aria-hidden className="size-3.5 shrink-0" />
          <span className="truncate">{block.templateName}</span>
        </p>
      ) : null}
      {documents.length > 0 ? (
        <ul className="space-y-1">
          {documents.map((document) => {
            const details = [
              actionLabel(document.action, t),
              document.version ? `v${document.version}` : "",
              document.pages ? plural(document.pages, { one: "# page", other: "# pages" }) : "",
            ].filter(Boolean);
            return (
              <li
                key={document.fileId ?? document.name}
                className="flex min-w-0 items-baseline gap-2"
              >
                <FileText aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                {document.contentUrl ? (
                  <a
                    href={document.contentUrl}
                    className="min-w-0 truncate text-body-sm underline-offset-2 hover:underline"
                  >
                    {document.name}
                  </a>
                ) : (
                  <span className="min-w-0 truncate text-body-sm">{document.name}</span>
                )}
                <span className="flex shrink-0 items-center gap-x-1.5 text-label text-muted-foreground">
                  {details.map((detail) => (
                    <span key={detail}>{detail}</span>
                  ))}
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
      {block.check ? <CheckStrip check={block.check} /> : null}
    </>
  );
}

function actionLabel(
  action: NonNullable<ModeResultBlock["documents"]>[number]["action"],
  t: ReturnType<typeof useLingui>["t"],
): string {
  switch (action) {
    case "created":
      return t`Created`;
    case "patched":
      return t`Edited`;
    case "exported":
      return t`Exported`;
    case "inspected":
      return t`Read`;
    case "checked":
      return t`Checked`;
  }
}

function CheckStrip({ check }: { check: NonNullable<ModeResultBlock["check"]> }) {
  const { t } = useLingui();
  const openByDefault = !check.ok || check.warnings.length > 0;
  const [open, setOpen] = useState(openByDefault);
  const issues = [...check.errors, ...check.warnings];
  if (issues.length === 0) {
    return (
      <p className="mt-2 inline-flex items-center gap-1 rounded-full bg-success/15 px-2 py-0.5 text-label text-success">
        <Check aria-hidden className="size-3 shrink-0" />
        {t`QA passed`}
      </p>
    );
  }
  return (
    <div className="mt-2">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((expanded) => !expanded)}
        className="inline-flex items-center gap-1 rounded-full bg-warning/15 px-2 py-0.5 text-label text-warning"
      >
        <AlertCircle aria-hidden className="size-3 shrink-0" />
        {plural(issues.length, { one: "# QA issue", other: "# QA issues" })}
        <ChevronDown
          aria-hidden
          className={cn("size-3 shrink-0 transition-transform", open && "rotate-180")}
        />
      </button>
      {open ? (
        <ul className="mt-1 space-y-0.5">
          {check.errors.map((error) => (
            <li key={error} className="text-label break-words text-destructive">
              {error}
            </li>
          ))}
          {check.warnings.map((warning) => (
            <li key={warning} className="text-label break-words text-warning">
              {warning}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function DataBody({ block }: { block: ModeResultBlock }) {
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
        <div className="overflow-x-auto rounded-lg border border-border">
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
              <li key={error} className="text-label break-words text-destructive">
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
