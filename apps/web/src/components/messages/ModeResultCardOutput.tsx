import { useLingui } from "@lingui/react/macro";
import type { DataEntry, ValueView } from "@rakazo/chat-ui/data-view";
import { LIST_PREVIEW_ITEMS, tableCell } from "@rakazo/chat-ui/data-view";
import { useTomlView } from "@rakazo/chat-ui/toml-view";
import type {
  ToolOutputDiffLine,
  ToolOutputSection,
  ToolOutputTable,
} from "@rakazo/chat-ui/tool-output";
import {
  bannerTitle,
  compactTimestampsInMarkdown,
  foldToolOutput,
  formatToolOutput,
  isNumericCell,
  shortenOpaqueId,
  splitTimestamps,
} from "@rakazo/chat-ui/tool-output";
import { ChatMarkdown, useExternalLinkOpener } from "@rakazo/chat-ui/web";
import { CopyTextFallback, cn, useCopyText } from "@rakazo/ui-web";
import { Button } from "@rakazo/ui-web/components/ui/button";
import { Check, ChevronDown, Code, Copy, X } from "lucide-react";
import { Fragment, useState } from "react";

/** Lines of tool output a receipt shows before it offers the rest. */
const INITIAL_LINES = 8;

/**
 * A tool's output as people read it, in a panel whose header names it and holds its controls, so
 * the text runs the panel's full width; long output folds behind a footer that opens it in place.
 */
export function OutputPreview({ label, text }: { label: string; text: string }) {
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
    <div className="mt-3 min-w-0 overflow-hidden rounded-lg border border-border bg-muted/30 first:mt-0">
      <div className="flex h-8 items-center gap-1 border-b border-border pr-1 pl-3 text-label text-muted-foreground">
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {output.exitCode !== undefined ? (
          <span className="mr-1 rounded-md bg-destructive/15 px-1.5 py-0.5 font-mono text-caption text-destructive">
            {t`Exit ${output.exitCode}`}
          </span>
        ) : null}
        {output.formatted ? (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={showRaw ? t`Show formatted` : t`Show raw`}
            aria-pressed={showRaw}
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
      <div className="max-h-80 min-w-0 space-y-1.5 overflow-auto px-3 py-2.5 text-label leading-5 wrap-anywhere text-foreground">
        {shown.map((section, index) => (
          <Fragment key={index}>
            {isAdjacentValue(shown, index) ? <hr aria-hidden className="border-border/60" /> : null}
            <OutputSection section={section} prose={prose} />
          </Fragment>
        ))}
      </div>
      <CopyTextFallback
        open={copyFailed}
        onOpenChange={resetCopy}
        text={copyFailedText}
        label={t`Copy`}
      />
      {folded || cut ? (
        <div className="flex items-center gap-2 border-t border-border px-1.5 py-1">
          <Button
            variant="text"
            size="xs"
            aria-expanded={expanded}
            onClick={() => setExpanded((open) => !open)}
          >
            <ChevronDown
              aria-hidden
              className={cn("transition-transform", expanded && "rotate-180")}
            />
            {expanded ? t`Show less` : t`Show all`}
          </Button>
          {cut && expanded ? (
            <span className="text-label text-muted-foreground">
              {t`Showing ${cut.rows.length} of ${cut.totalRows ?? cut.rows.length} rows`}
            </span>
          ) : null}
        </div>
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
/** Two JSON values in a row are separated by a divider, so one value's rows do not run into the next. */
function isAdjacentValue(sections: readonly ToolOutputSection[], index: number): boolean {
  return index > 0 && sections[index]?.kind === "data" && sections[index - 1]?.kind === "data";
}

function OutputSection({ section, prose }: { section: ToolOutputSection; prose: boolean }) {
  if (section.kind === "table") return <OutputTable table={section} />;
  if (section.kind === "diff") return <DiffLines lines={section.lines} />;
  if (section.kind === "markdown") return <MarkdownSection text={section.text} />;
  if (section.kind === "data") {
    return (
      <>
        <DataBlock view={section.view} />
        {section.partial ? <span className="text-muted-foreground">…</span> : null}
      </>
    );
  }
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
 * a table or markdown takes the body font. Banner lines a script prints between parts
 * (`=== Root ===`) read as small headings over the lines they introduce.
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
  if (!mono) {
    return (
      <div className={className}>
        <TimestampedText text={text} />
      </div>
    );
  }
  const parts = bannerParts(text);
  if (parts.length === 1 && parts[0]?.kind === "lines") {
    return (
      <pre className={cn(className, "font-mono")}>
        <TimestampedText text={text} />
      </pre>
    );
  }
  return (
    <div className="space-y-1">
      {parts.map((part, index) =>
        part.kind === "banner" ? (
          <p
            key={index}
            className="pt-1.5 text-caption font-medium text-muted-foreground first:pt-0"
          >
            {part.title}
          </p>
        ) : (
          <pre key={index} className={cn(className, "font-mono")}>
            <TimestampedText text={part.text} />
          </pre>
        ),
      )}
    </div>
  );
}

type BannerPart = { kind: "banner"; title: string } | { kind: "lines"; text: string };

/** Text cut at its banner lines: each banner's title, then the lines up to the next one. */
function bannerParts(text: string): BannerPart[] {
  const parts: BannerPart[] = [];
  let run: string[] = [];
  const flush = () => {
    const body = run.join("\n").replace(/^\n+|\n+$/g, "");
    if (body !== "") parts.push({ kind: "lines", text: body });
    run = [];
  };
  for (const line of text.split("\n")) {
    const title = bannerTitle(line);
    if (title === undefined) {
      run.push(line);
      continue;
    }
    flush();
    parts.push({ kind: "banner", title });
  }
  flush();
  return parts;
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
          <dd className="min-w-0 wrap-anywhere">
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
      <table className="w-max min-w-full border-collapse text-left leading-5">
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
