import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { toolCategory } from "@rakazo/chat-ui/tool-category";
import { formatToolError } from "@rakazo/chat-ui/tool-error";
import type { RankedTool } from "@rakazo/chat-ui/tool-output";
import {
  rankTools,
  splitToolName,
  TOOL_LINE_MAX,
  visibleToolLine,
} from "@rakazo/chat-ui/tool-output";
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
import { Fragment, useId, useState } from "react";
import { formatStepDuration } from "../../lib/chat/checkpoint-graph";
import { StepCategoryIcon } from "./activity/step-icons";
import { DataBody } from "./ModeResultCardData";
import { OutputPreview } from "./ModeResultCardOutput";

/** Tool names a collapsed code receipt names before it counts the rest. */
const HINT_TOOLS = 2;

const STATUS_TONE: Record<Exclude<ModeResultBlock["status"], "ok">, string> = {
  warning: "bg-warning/15 text-warning",
  paused: "bg-warning/15 text-warning",
  truncated: "bg-warning/15 text-warning",
  error: "bg-destructive/15 text-destructive",
};

/**
 * What a code, document or data mode turn ended with: the one receipt a run leaves instead of a
 * transcript of every call, opening what it wrote and folding what is long. A code receipt is a
 * single row that opens on demand; it starts open only when it did not finish cleanly.
 */
export function ModeResultCard({ block }: { block: ModeResultBlock }) {
  const { t } = useLingui();
  const bodyId = useId();
  const label =
    block.mode === "code" ? t`Code receipt` : block.mode === "doc" ? t`Documents` : t`Data`;
  const title = block.title?.trim();
  const metrics = modeMetrics(block, t);
  const Icon = block.mode === "code" ? Terminal : block.mode === "doc" ? FileText : Table2;
  const collapsible = block.mode === "code" && hasBody(block);
  const [open, setOpen] = useState(
    () => !collapsible || block.status !== "ok" || Boolean(block.error),
  );
  const header = (
    <>
      <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 truncate text-body-sm font-medium">{title || label}</span>
      {block.mode !== "code" && title ? (
        <span className="shrink-0 text-label text-muted-foreground">{label}</span>
      ) : null}
      {metrics.length > 0 ? (
        <span className="flex shrink-0 items-center gap-x-2 text-label whitespace-nowrap text-muted-foreground">
          {metrics.map((metric, index) => (
            <Fragment key={metric}>
              {index > 0 ? <Dot /> : null}
              <span>{metric}</span>
            </Fragment>
          ))}
        </span>
      ) : null}
      {collapsible && !open ? (
        <>
          {metrics.length > 0 ? <Dot /> : null}
          <ToolHint tools={rankTools(block.tools ?? [], block.toolCounts)} />
        </>
      ) : (
        <span className="flex-1" />
      )}
      <Status status={block.status} />
      {collapsible ? (
        <ChevronDown
          aria-hidden
          className={cn(
            "size-4 shrink-0 text-muted-foreground transition-transform",
            open && "rotate-180",
          )}
        />
      ) : null}
    </>
  );
  return (
    <div className="min-w-0 max-w-full rounded-xl border border-border bg-card text-card-foreground">
      {collapsible ? (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen((expanded) => !expanded)}
          className="flex w-full min-w-0 items-center gap-2 rounded-xl px-3 py-2.5 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {header}
        </button>
      ) : (
        <div className="flex min-w-0 items-center gap-2 px-3 py-2.5">{header}</div>
      )}
      {hasBody(block) && (!collapsible || open) ? (
        <div id={bodyId} className="border-t border-border px-3 py-2.5">
          {block.mode === "code" ? <CodeBody block={block} /> : null}
          {block.mode === "doc" ? <DocBody block={block} /> : null}
          {block.mode === "data" ? <DataBody block={block} /> : null}
          {block.error ? <ErrorDetail error={block.error} /> : null}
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

/** The most-called tools a collapsed receipt names, then how many more it ran. */
function ToolHint({ tools }: { tools: RankedTool[] }) {
  const more = tools.length - HINT_TOOLS;
  return (
    <span className="flex min-w-0 flex-1 items-center gap-x-2 overflow-hidden font-mono text-label text-muted-foreground/70">
      {tools.slice(0, HINT_TOOLS).map((tool, index) => (
        <Fragment key={`${index}-${tool.name}`}>
          {index > 0 ? <Dot /> : null}
          <span className="flex max-w-44 shrink-0 items-center">
            <ToolName tool={tool} />
            {tool.count > 1 ? (
              <span className="shrink-0 text-muted-foreground/60">×{tool.count}</span>
            ) : null}
          </span>
        </Fragment>
      ))}
      {more > 0 ? (
        <>
          <Dot />
          <span className="shrink-0">+{more}</span>
        </>
      ) : null}
    </span>
  );
}

/**
 * A tool's category icon and name; a connected server's tool drops the `mcp__server__` prefix and,
 * where there is room, names its server after it. The tool that failed the script takes the alert
 * icon and the destructive tone instead of its category icon.
 */
function ToolName({
  tool,
  failed = false,
  withSource = false,
}: {
  tool: RankedTool;
  failed?: boolean;
  withSource?: boolean;
}) {
  const { name, source } = splitToolName(tool.name);
  return (
    <span
      title={tool.name}
      className={cn(
        "inline-flex min-w-0 max-w-full items-center gap-1.5 align-middle",
        failed && "text-destructive",
      )}
    >
      {failed ? (
        <AlertCircle aria-hidden className="size-3.5 shrink-0" />
      ) : (
        <StepCategoryIcon
          category={toolCategory(tool.name)}
          className="size-3.5 shrink-0 text-muted-foreground"
        />
      )}
      <span className={cn("min-w-0 truncate", withSource && "max-w-full shrink-0")}>{name}</span>
      {withSource && source ? (
        <span className="min-w-0 truncate font-sans text-caption text-muted-foreground/70">
          {source}
        </span>
      ) : null}
    </span>
  );
}

/** The muted separator between items on one line; a dot drawn as an element, not a glyph. */
function Dot() {
  return <span aria-hidden className="size-0.75 shrink-0 rounded-full bg-muted-foreground/50" />;
}

/** A status pill for anything but a clean finish; a finished receipt gets a quiet check. */
function Status({ status }: { status: ModeResultBlock["status"] }) {
  const { t } = useLingui();
  if (status === "ok") {
    return (
      <span className="inline-flex shrink-0 items-center text-success">
        <Check aria-hidden data-testid="mode-done" className="size-3.5" />
        <span className="sr-only">{t`Done`}</span>
      </span>
    );
  }
  const label =
    status === "warning"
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

/**
 * A failed run's error: the sentences first, in the destructive tone; the call signature it states
 * folded behind a disclosure, and a stack trace kept as code.
 */
function ErrorDetail({ error }: { error: string }) {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const view = formatToolError(error);
  return (
    <div className="mt-2 first:mt-0">
      <p className="flex items-start gap-1.5 text-caption text-destructive">
        <AlertCircle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        <span className="min-w-0 wrap-anywhere">{view.message}</span>
      </p>
      {view.signature ? (
        <div className="mt-1 pl-5">
          <Button
            variant="text"
            size="xs"
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
          >
            {open ? t`Show less` : t`Show all`}
          </Button>
          {open ? (
            <div className="mt-1 min-w-0 space-y-1 font-mono text-caption leading-5 wrap-anywhere text-muted-foreground">
              <pre className="wrap-anywhere whitespace-pre-wrap">{view.signature.join("\n")}</pre>
              {view.hint ? <p className="font-sans">{view.hint}</p> : null}
            </div>
          ) : null}
        </div>
      ) : null}
      {view.trace ? (
        <pre className="mt-1 max-h-40 min-w-0 overflow-auto pl-5 font-mono text-caption leading-5 wrap-anywhere whitespace-pre-wrap text-muted-foreground">
          {view.trace.join("\n")}
        </pre>
      ) : null}
    </div>
  );
}

/**
 * The tools as a ledger: one row per tool, most-called first, each over a quiet bar as long as its
 * share of the busiest tool's calls. The failed tool always stays listed; the rest open in place.
 */
function ToolLine({ tools, failedTool }: { tools: RankedTool[]; failedTool?: string }) {
  const { t } = useLingui();
  const [expanded, setExpanded] = useState(false);
  const shown = visibleToolLine(tools, failedTool, expanded);
  const hidden = tools.length - shown.length;
  const most = Math.max(1, ...tools.map((tool) => tool.count));
  return (
    <div>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(13rem,1fr))] gap-x-3 gap-y-1 font-mono text-label text-foreground">
        {shown.map((tool, index) => {
          const failed = tool.name === failedTool;
          return (
            <li
              key={`${index}-${tool.name}`}
              className="relative flex h-7 min-w-0 items-center gap-2 overflow-hidden rounded-md px-2"
            >
              <span
                aria-hidden
                className={cn(
                  "absolute inset-y-0 left-0 rounded-md",
                  failed ? "bg-destructive/10" : "bg-foreground/6",
                )}
                style={{ width: `${(tool.count / most) * 100}%` }}
              />
              <span className="relative flex min-w-0 flex-1">
                <ToolName tool={tool} failed={failed} withSource />
              </span>
              {tool.count > 1 ? (
                <span className="relative shrink-0 text-muted-foreground tabular-nums">
                  {tool.count}
                </span>
              ) : null}
            </li>
          );
        })}
      </ul>
      {tools.length > TOOL_LINE_MAX ? (
        <Button
          variant="text"
          size="xs"
          className="mt-1"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? t`Show less` : t`Show all`}
          {hidden > 0 ? <span className="text-muted-foreground/70">+{hidden}</span> : null}
        </Button>
      ) : null}
    </div>
  );
}

function CodeBody({ block }: { block: ModeResultBlock }) {
  const { t } = useLingui();
  const tools = rankTools(block.tools ?? [], block.toolCounts);
  const savedCommands = block.savedCommands ?? [];
  const returnPreview = block.returnPreview;
  const outputPreview =
    block.outputPreview && block.outputPreview !== returnPreview ? block.outputPreview : undefined;
  return (
    <>
      {tools.length > 0 ? <ToolLine tools={tools} failedTool={block.failedTool} /> : null}
      {savedCommands.length > 0 ? (
        <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 px-2 text-label text-muted-foreground">
          <span>{t`Saved`}</span>
          {savedCommands.map((command) => (
            <span
              key={command}
              className="inline-flex max-w-full items-center gap-1 font-mono break-all"
            >
              <Bookmark aria-hidden className="size-3 shrink-0" />
              {command}
            </span>
          ))}
        </div>
      ) : null}
      {returnPreview ? <OutputPreview label={t`Returned`} text={returnPreview} /> : null}
      {outputPreview ? <OutputPreview label={t`Output`} text={outputPreview} /> : null}
    </>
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
            <li key={error} className="text-label wrap-anywhere text-destructive">
              {error}
            </li>
          ))}
          {check.warnings.map((warning) => (
            <li key={warning} className="text-label wrap-anywhere text-warning">
              {warning}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
