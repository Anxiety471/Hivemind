import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { DataEntry, ValueView } from "@rakazo/chat-ui/data-view";
import { LIST_PREVIEW_ITEMS, tableCell } from "@rakazo/chat-ui/data-view";
import { useTomlView } from "@rakazo/chat-ui/toml-view";
import { toolCategory } from "@rakazo/chat-ui/tool-category";
import { formatToolError } from "@rakazo/chat-ui/tool-error";
import type {
  RankedTool,
  ToolOutputDiffLine,
  ToolOutputSection,
  ToolOutputTable,
} from "@rakazo/chat-ui/tool-output";
import {
  compactTimestampsInMarkdown,
  foldToolOutput,
  formatToolOutput,
  isNumericCell,
  rankTools,
  shortenOpaqueId,
  splitTimestamps,
  TOOL_LINE_MAX,
  visibleToolLine,
} from "@rakazo/chat-ui/tool-output";
import { ChatMarkdown, useExternalLinkOpener } from "@rakazo/chat-ui/web";
import type { ModeResultBlock } from "@rakazo/contracts";
import { CopyTextFallback, cn, useCopyText } from "@rakazo/ui-web";
import { Button } from "@rakazo/ui-web/components/ui/button";
import {
  AlertCircle,
  Bookmark,
  Check,
  ChevronDown,
  Code,
  Copy,
  FileText,
  Table2,
  Terminal,
  X,
} from "lucide-react";
import { Fragment, useId, useState } from "react";
import { formatStepDuration } from "../../lib/chat/checkpoint-graph";
import { StepCategoryIcon } from "./activity/step-icons";

/** Rows a data-mode preview shows before the card offers the rest. */
const INITIAL_ROWS = 8;
/** Lines of tool output a receipt shows before it offers the rest. */
const INITIAL_LINES = 8;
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
    <span className="flex min-w-0 flex-1 items-center gap-x-2 font-mono text-label text-muted-foreground/70">
      {tools.slice(0, HINT_TOOLS).map((tool, index) => (
        <Fragment key={`${index}-${tool.name}`}>
          {index > 0 ? <Dot /> : null}
          <span className="min-w-0 truncate">
            <ToolName tool={tool} />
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
 * A tool's category icon, name and call count when it was called more than once. The tool that
 * failed the script takes the alert icon and the destructive tone instead of its category icon.
 */
function ToolName({ tool, failed = false }: { tool: RankedTool; failed?: boolean }) {
  return (
    <span
      className={cn(
        "inline-flex max-w-full items-center gap-1 align-middle",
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
      <span className="min-w-0 truncate">{tool.name}</span>
      {tool.count > 1 ? (
        <span className="shrink-0 text-muted-foreground/60">×{tool.count}</span>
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
              <pre className="whitespace-pre-wrap">{view.signature.join("\n")}</pre>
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
 * The tool line: the top tools by count, the failed tool always among them, and a control that
 * shows the rest in place.
 */
function ToolLine({ tools, failedTool }: { tools: RankedTool[]; failedTool?: string }) {
  const { t } = useLingui();
  const [expanded, setExpanded] = useState(false);
  const shown = visibleToolLine(tools, failedTool, expanded);
  const hidden = tools.length - shown.length;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-2.5 font-mono text-label text-muted-foreground">
      {shown.map((tool, index) => (
        <Fragment key={`${index}-${tool.name}`}>
          {index > 0 ? <Dot /> : null}
          <span className="break-all">
            <ToolName tool={tool} failed={tool.name === failedTool} />
          </span>
        </Fragment>
      ))}
      {tools.length > TOOL_LINE_MAX ? (
        <Button
          variant="text"
          size="xs"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          className="font-sans"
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
  const both = Boolean(returnPreview && outputPreview);
  return (
    <>
      {tools.length > 0 ? <ToolLine tools={tools} failedTool={block.failedTool} /> : null}
      {savedCommands.length > 0 ? (
        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 px-2.5 text-label text-muted-foreground">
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
      {returnPreview ? (
        <OutputPreview label={both ? t`Returned` : undefined} text={returnPreview} />
      ) : null}
      {outputPreview ? (
        <OutputPreview label={both ? t`Output` : undefined} text={outputPreview} />
      ) : null}
    </>
  );
}

/** A tool's output as people read it, with a copy of the original text and long output folded. */
function OutputPreview({ label, text }: { label?: string; text: string }) {
  const { t } = useLingui();
  const [expanded, setExpanded] = useState(false);
  const [raw, setRaw] = useState(false);
  const [copied, copy, copyFailed, resetCopy, copyFailedText] = useCopyText();
  const output = formatToolOutput(text);
  if (output.sections.length === 0) return null;
  // The raw view is the text as written, one section, so folding and the copy stay the same.
  const showRaw = raw && output.formatted;
  const whole: ToolOutputSection[] = showRaw
    ? [{ kind: "text", text, tone: "normal" }]
    : output.sections;
  const { sections, folded } = foldToolOutput(whole, INITIAL_LINES);
  // Text beside tables, markdown or data is prose; a text-only output is terminal output.
  const prose = !showRaw && output.sections.some((section) => section.kind !== "text");
  const shown = expanded ? whole : sections;
  const cut = cutRows(output.sections);
  return (
    <div className={label ? "mt-2" : "mt-2 first:mt-0"}>
      {label ? <p className="mb-1 text-label text-muted-foreground">{label}</p> : null}
      <div className="relative min-w-0 rounded-lg bg-muted/50">
        <div className="max-h-64 min-w-0 space-y-1.5 overflow-auto py-2 pr-16 pl-2.5 text-label leading-5 text-foreground">
          {shown.map((section, index) => (
            <OutputSection key={index} section={section} prose={prose} />
          ))}
        </div>
        <div className="absolute top-1.5 right-1.5 flex items-center gap-1">
          {output.exitCode !== undefined ? (
            <span className="rounded-md bg-destructive/15 px-1.5 py-0.5 font-mono text-caption text-destructive">
              {t`Exit ${output.exitCode}`}
            </span>
          ) : null}
          {output.formatted ? (
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={showRaw ? t`Show formatted` : t`Show raw`}
              title={showRaw ? t`Show formatted` : t`Show raw`}
              className="text-muted-foreground"
              onClick={() => setRaw((value) => !value)}
            >
              <Code aria-hidden />
            </Button>
          ) : null}
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={t`Copy`}
            title={t`Copy`}
            className="text-muted-foreground"
            onClick={() => void copy(text)}
          >
            {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
          </Button>
        </div>
      </div>
      <CopyTextFallback
        open={copyFailed}
        onOpenChange={resetCopy}
        text={copyFailedText}
        label={t`Copy`}
      />
      {cut && expanded ? (
        <p className="mt-1 text-label text-muted-foreground">
          {t`Showing ${cut.rows.length} of ${cut.totalRows ?? cut.rows.length} rows`}
        </p>
      ) : null}
      {folded || cut ? (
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

/** The first table that was cut to its row cap, if any. */
function cutRows(sections: ToolOutputSection[]): ToolOutputTable | undefined {
  return sections.find(
    (section): section is ToolOutputTable =>
      section.kind === "table" && section.totalRows !== undefined,
  );
}

/** Markdown, a diff, a table, a data view, TOML or plain text, as one section of the panel. */
function OutputSection({ section, prose }: { section: ToolOutputSection; prose: boolean }) {
  if (section.kind === "table") return <OutputTable table={section} />;
  if (section.kind === "diff") return <DiffLines lines={section.lines} />;
  if (section.kind === "markdown") return <MarkdownSection text={section.text} />;
  if (section.kind === "data") return <DataBlock view={section.view} />;
  if (section.kind === "toml") return <TomlSection text={section.text} />;
  if (section.kind === "labeled") return <LabeledEntries entries={section.entries} />;
  if (section.kind === "values") {
    return (
      <div className="space-y-2">
        {section.items.map((item, index) => (
          <Fragment key={index}>
            {index > 0 ? <hr aria-hidden className="border-border/60" /> : null}
            <DataBlock view={item} />
          </Fragment>
        ))}
      </div>
    );
  }
  return <TextSection text={section.text} tone={section.tone} prose={prose} />;
}

/**
 * Plain output as written, with its timestamps drawn compact. Terminal text stays mono; prose beside
 * a table or markdown takes the body font.
 */
function TextSection({
  text,
  tone,
  prose = false,
}: {
  text: string;
  tone: "normal" | "error";
  prose?: boolean;
}) {
  const mono = tone === "error" || !prose;
  const className = cn(
    "wrap-anywhere whitespace-pre-wrap",
    tone === "error" ? "text-destructive" : "text-foreground",
  );
  const body = <TimestampedText text={text} />;
  return mono ? (
    <pre className={cn(className, "font-mono")}>{body}</pre>
  ) : (
    <div className={className}>{body}</div>
  );
}

/** Text with each ISO timestamp drawn compact and its full value kept in the element. */
function TimestampedText({ text }: { text: string }) {
  const { i18n } = useLingui();
  const now = new Date();
  return (
    <>
      {splitTimestamps(text, now, i18n.locale).map((part, index) =>
        typeof part === "string" ? (
          <Fragment key={index}>{part}</Fragment>
        ) : (
          <time key={index} dateTime={part.full} title={part.full}>
            {part.display}
          </time>
        ),
      )}
    </>
  );
}

/**
 * Markdown from a tool or bot, drawn by the same renderer as a chat reply: raw HTML is not drawn,
 * remote images wait for a tap, and links ask first. Compacted to fit the receipt.
 */
function MarkdownSection({ text }: { text: string }) {
  const { i18n } = useLingui();
  const source = compactTimestampsInMarkdown(text, new Date(), i18n.locale);
  return (
    <div className="text-label leading-5 [&_h1]:text-body-sm [&_h1]:font-semibold [&_h2]:text-body-sm [&_h2]:font-semibold [&_h3]:text-label [&_h3]:font-semibold [&_p]:my-1 [&_li]:my-0.5 [&_pre]:text-caption [&_ul]:my-1 [&_ol]:my-1 ">
      <ChatMarkdown>{source}</ChatMarkdown>
    </div>
  );
}

/** Labelled JSON lines: each label beside its value, as a key and its value. */
function LabeledEntries({ entries }: { entries: { label: string; view: ValueView }[] }) {
  return (
    <dl className="space-y-1">
      {entries.map((entry, index) => (
        <div key={index} className="grid grid-cols-[minmax(0,8rem)_minmax(0,1fr)] gap-x-3">
          <dt className="min-w-0 truncate text-muted-foreground">{entry.label}</dt>
          <dd className="min-w-0">
            <LabeledValue view={entry.view} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** A group of plain values reads inline (`Ok ✓`); anything nested keeps its own rows. */
function LabeledValue({ view }: { view: ValueView }) {
  if (
    view.type === "group" &&
    view.entries.every((entry) => entry.value.type !== "group" && entry.value.type !== "table")
  ) {
    return (
      <span className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
        {view.entries.map((entry) => (
          <span key={entry.key} className="inline-flex items-baseline gap-1.5">
            <span className="text-muted-foreground" title={entry.key}>
              {entry.label}
            </span>
            <ValueText view={entry.value} />
          </span>
        ))}
      </span>
    );
  }
  return <DataBlock view={view} />;
}

/** TOML drawn as a view once its parser loads; the text stays until then and on any failure. */
function TomlSection({ text }: { text: string }) {
  const view = useTomlView(text);
  if (!view) return <TextSection text={text} tone="normal" />;
  return <DataBlock view={view} />;
}

/** A unified diff: added and removed lines tinted, hunk and file headers muted. */
function DiffLines({ lines }: { lines: ToolOutputDiffLine[] }) {
  return (
    <div className="min-w-0 max-w-full overflow-x-auto font-mono">
      {lines.map((line, index) => (
        <div
          key={index}
          className={cn("-mx-2.5 px-2.5 wrap-anywhere whitespace-pre-wrap", DIFF_TONE[line.kind])}
        >
          {line.text || " "}
        </div>
      ))}
    </div>
  );
}

const DIFF_TONE: Record<ToolOutputDiffLine["kind"], string> = {
  add: "bg-success/15 text-foreground",
  remove: "bg-destructive/15 text-foreground",
  hunk: "text-muted-foreground",
  meta: "text-muted-foreground",
  context: "text-foreground",
};

/** A parsed value: groups as labelled rows, a list inline, a table as a grid, scalars as text. */
function DataBlock({ view }: { view: ValueView }) {
  if (view.type === "group") return <ValueRows entries={view.entries} />;
  return <ValueText view={view} />;
}

/**
 * A group's entries. The value column sits at one x on every depth: nesting indents only the key,
 * so a deep value lines up with a shallow one.
 */
function ValueRows({ entries, depth = 0 }: { entries: DataEntry[]; depth?: number }) {
  const indent = { paddingLeft: `${depth * 0.75}rem` };
  return (
    <dl className="space-y-1">
      {entries.map((entry) =>
        entry.value.type === "group" ? (
          <div key={entry.key} className="relative">
            {/* The group's rule is drawn beside it, so it takes no width and values stay aligned. */}
            <span aria-hidden className="absolute top-1 bottom-1 left-0 w-px bg-border" />
            <dt className="text-muted-foreground" style={indent} title={entry.key}>
              {entry.label}
            </dt>
            <dd className="min-w-0">
              <ValueRows entries={entry.value.entries} depth={depth + 1} />
            </dd>
          </div>
        ) : (
          <div key={entry.key} className="grid grid-cols-[minmax(0,8rem)_minmax(0,1fr)] gap-x-3">
            <dt className="min-w-0 truncate text-muted-foreground" style={indent} title={entry.key}>
              {entry.label}
            </dt>
            <dd className="min-w-0 wrap-anywhere">
              <ValueText view={entry.value} />
            </dd>
          </div>
        ),
      )}
    </dl>
  );
}

/** A list of plain values, comma separated; a long one shows its first items behind "Show all". */
function ScalarList({ items }: { items: ValueView[] }) {
  const { t } = useLingui();
  const [expanded, setExpanded] = useState(false);
  const shown = expanded ? items : items.slice(0, LIST_PREVIEW_ITEMS);
  return (
    <span className="inline">
      {shown.map((item, index) => (
        <Fragment key={index}>
          {index > 0 ? ", " : null}
          <ValueText view={item} />
        </Fragment>
      ))}
      {items.length > LIST_PREVIEW_ITEMS ? (
        <Button
          variant="text"
          size="xs"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          className="ml-1.5 align-baseline"
        >
          {expanded ? t`Show less` : t`Show all`}
        </Button>
      ) : null}
    </span>
  );
}

function ValueText({ view }: { view: ValueView }) {
  const { t } = useLingui();
  switch (view.type) {
    case "empty":
      return <span className="text-muted-foreground">—</span>;
    case "boolean":
      return view.value ? (
        <Check aria-label={t`Yes`} className="size-3.5 text-success" />
      ) : (
        <X aria-label={t`No`} className="size-3.5 text-muted-foreground" />
      );
    case "number":
      return <span className="tabular-nums">{view.text}</span>;
    case "bytes":
      return (
        <span className="tabular-nums" title={String(view.bytes)}>
          {view.text}
        </span>
      );
    case "time":
      return <TimestampedText text={view.full} />;
    case "link":
      return <LinkValue href={view.href} />;
    case "text": {
      const short = shortenOpaqueId(view.text);
      return short ? (
        <span className="font-mono" title={view.text}>
          {short}
        </span>
      ) : (
        <TimestampedText text={view.text} />
      );
    }
    case "list":
      if (view.items.length === 0) return <span className="text-muted-foreground">—</span>;
      return <ScalarList items={view.items} />;
    case "table":
      return <OutputTable table={view.table} />;
    case "group":
      return <ValueRows entries={view.entries} />;
    case "raw":
      return <code className="font-mono break-all text-muted-foreground">{view.text}</code>;
  }
}

/** A link in data, opened through the same prompt as a link in a reply. */
function LinkValue({ href }: { href: string }) {
  const { open, dialog } = useExternalLinkOpener();
  return (
    <>
      <a
        href={href}
        className="break-all underline-offset-2 hover:underline"
        onClick={(event) => {
          event.preventDefault();
          open(href);
        }}
      >
        {href}
      </a>
      {dialog}
    </>
  );
}

/** Rows of tool output as a compact grid: id-like cells shortened, numbers right-aligned. */
function OutputTable({ table }: { table: ToolOutputTable }) {
  const named = table.columns.some((name) => name !== "");
  return (
    <div className="min-w-0 max-w-full overflow-x-auto">
      <table className="w-full border-collapse text-left leading-5">
        {named ? (
          <thead>
            <tr>
              {table.columns.map((name, index) => (
                <th
                  key={index}
                  scope="col"
                  className={cn(
                    "px-2 pb-1 text-caption font-normal whitespace-nowrap text-muted-foreground",
                    index === 0 && "pl-0",
                  )}
                >
                  {name}
                </th>
              ))}
            </tr>
          </thead>
        ) : null}
        <tbody>
          {table.rows.map((row, rowIndex) => (
            <tr key={rowIndex} className="border-b border-border/60 last:border-0">
              {row.map((cell, index) => {
                const size = tableCell(table, index, cell);
                const short = shortenOpaqueId(size.text);
                const exact = size.exact ?? (short ? cell : undefined);
                return (
                  <td
                    key={index}
                    title={exact}
                    className={cn(
                      "max-w-72 px-2 py-0.5 align-top wrap-anywhere",
                      index === 0 && "pl-0",
                      (isNumericCell(cell) || size.exact !== undefined) &&
                        "text-right tabular-nums",
                    )}
                  >
                    {short ? short : <TimestampedText text={size.text} />}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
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
