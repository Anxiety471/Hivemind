import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { DataEntry, ValueView } from "@rakazo/chat-ui/data-view";
import { LIST_PREVIEW_ITEMS, tableCell } from "@rakazo/chat-ui/data-view";
import { ChatMarkdown, useNativeLinkConfirm } from "@rakazo/chat-ui/native";
import { useTomlView } from "@rakazo/chat-ui/toml-view";
import { STEP_CATEGORY_SYMBOLS, toolCategory } from "@rakazo/chat-ui/tool-category";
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
import type { ModeResultBlock } from "@rakazo/contracts";
import { typeScale } from "@rakazo/ui-tokens";
import { Fragment, useState } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { withAlpha } from "../../lib/appearance/ripple";
import { useMobileTokens, useResolvedAppearance } from "../../lib/native/native";
import { NativeSymbol } from "../native/native-symbol";

/** Column widths for an output table, from its longest cell. */
const CHAR_WIDTH = 7.5;
/** Each level of nesting indents a data key by this much. */
const KEY_INDENT = 12;
const MIN_CELL_WIDTH = 64;
const MAX_CELL_WIDTH = 200;
/** Rows a data-mode preview shows on a phone; the rest stay counted by the footer. */
const PREVIEW_ROWS = 5;
/** Lines of tool output a receipt shows before it offers the rest. */
const PREVIEW_LINES = 8;
/** Tool names a collapsed code receipt names before it counts the rest. */
const HINT_TOOLS = 2;

/**
 * What a code, document or data mode turn ended with, as one card: what ran, what it wrote and
 * the few rows it kept, with everything long folded to a preview. A code receipt is a single row
 * that opens on demand; it starts open only when it did not finish cleanly.
 */
export function ModeResultCard({ block }: { block: ModeResultBlock }) {
  const tokens = useMobileTokens();
  const { t } = useLingui();
  const title = block.title?.trim();
  const label =
    block.mode === "code" ? t`Code receipt` : block.mode === "doc" ? t`Documents` : t`Data`;
  const metrics = modeMetrics(block, t);
  const collapsible = block.mode === "code" && hasCodeBody(block);
  const ranked = rankTools(block.tools ?? [], block.toolCounts);
  const [open, setOpen] = useState(
    () => !collapsible || block.status !== "ok" || Boolean(block.error),
  );
  const header = (
    <>
      {block.mode === "code" ? (
        <NativeSymbol
          ios="terminal"
          android="terminal-outline"
          size={16}
          color={tokens.mutedForeground}
        />
      ) : null}
      <Text numberOfLines={1} style={[styles.title, { color: tokens.foreground }]}>
        {title || label}
      </Text>
      {metrics.length > 0 ? (
        <View style={styles.inline}>
          {metrics.map((metric, index) => (
            <Fragment key={metric}>
              {index > 0 ? <Dot color={tokens.mutedForeground} /> : null}
              <Text numberOfLines={1} style={[styles.meta, { color: tokens.mutedForeground }]}>
                {metric}
              </Text>
            </Fragment>
          ))}
        </View>
      ) : null}
      {collapsible && !open ? (
        <View style={[styles.hint, styles.hintRow]}>
          {metrics.length > 0 ? <Dot color={tokens.mutedForeground} /> : null}
          {ranked.slice(0, HINT_TOOLS).map((tool, index) => (
            <Fragment key={`${index}-${tool.name}`}>
              {index > 0 ? <Dot color={tokens.mutedForeground} /> : null}
              <Text
                numberOfLines={1}
                style={[
                  styles.hintTool,
                  styles.shrink,
                  { color: tokens.mutedForeground, opacity: 0.7 },
                ]}
              >
                <ToolName tool={tool} color={tokens.mutedForeground} />
              </Text>
            </Fragment>
          ))}
          {ranked.length > HINT_TOOLS ? (
            <>
              <Dot color={tokens.mutedForeground} />
              <Text
                numberOfLines={1}
                style={[
                  styles.hintTool,
                  styles.noShrink,
                  { color: tokens.mutedForeground, opacity: 0.7 },
                ]}
              >
                +{ranked.length - HINT_TOOLS}
              </Text>
            </>
          ) : null}
        </View>
      ) : (
        <View style={styles.spacer} />
      )}
      <Status status={block.status} tokens={tokens} />
      {collapsible ? (
        <View style={{ transform: [{ rotate: open ? "180deg" : "0deg" }] }}>
          <NativeSymbol
            ios="chevron.down"
            android="chevron-down"
            size={12}
            color={tokens.mutedForeground}
          />
        </View>
      ) : null}
    </>
  );
  return (
    <View style={[styles.card, { backgroundColor: tokens.card, borderColor: tokens.border }]}>
      {collapsible ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={title || label}
          accessibilityState={{ expanded: open }}
          onPress={() => setOpen((expanded) => !expanded)}
          style={styles.header}
        >
          {header}
        </Pressable>
      ) : (
        <View style={styles.header}>{header}</View>
      )}
      {collapsible && !open ? null : (
        <>
          {block.mode === "code" ? <CodeBody block={block} tokens={tokens} /> : null}
          {block.mode === "doc" ? <DocBody block={block} tokens={tokens} /> : null}
          {block.mode === "data" ? <DataBody block={block} tokens={tokens} /> : null}
        </>
      )}
      {block.error ? <ErrorDetail error={block.error} tokens={tokens} /> : null}
    </View>
  );
}

type Tokens = ReturnType<typeof useMobileTokens>;

function hasCodeBody(block: ModeResultBlock): boolean {
  return Boolean(
    block.tools?.length ||
      block.savedCommands?.length ||
      block.returnPreview ||
      block.outputPreview,
  );
}

/** The muted separator between items on one line; a dot drawn as a view, not a glyph. */
function Dot({ color }: { color: string }) {
  return <View accessible={false} style={[styles.dot, { backgroundColor: color }]} />;
}

function Status({ status, tokens }: { status: ModeResultBlock["status"]; tokens: Tokens }) {
  const { t } = useLingui();
  if (status === "ok") {
    return (
      <View accessibilityLabel={t`Done`} accessibilityRole="image">
        <NativeSymbol ios="checkmark" android="checkmark" size={12} color={tokens.success} />
      </View>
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
  const color = status === "error" ? tokens.destructive : tokens.warning;
  return <Text style={[styles.status, { color }]}>{label}</Text>;
}

function modeMetrics(block: ModeResultBlock, t: ReturnType<typeof useLingui>["t"]): string[] {
  const parts: string[] = [];
  if (block.mode === "code") {
    parts.push(plural(block.callsCount ?? 0, { one: "# call", other: "# calls" }));
    if (block.writesCount) {
      parts.push(plural(block.writesCount, { one: "# write", other: "# writes" }));
    }
    const duration = durationText(block.durationMs);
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
function ErrorDetail({ error, tokens }: { error: string; tokens: Tokens }) {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const view = formatToolError(error);
  return (
    <View style={styles.errorBlock}>
      <Text style={[styles.error, { color: tokens.destructive }]}>{view.message}</Text>
      {view.signature ? (
        <>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: open }}
            onPress={() => setOpen((value) => !value)}
            hitSlop={8}
          >
            <Text style={[styles.caption, { color: tokens.foreground }]}>
              {open ? t`Show less` : t`Show all`}
            </Text>
          </Pressable>
          {open ? (
            <View style={styles.errorDetail}>
              <Text style={[styles.code, { color: tokens.mutedForeground }]}>
                {view.signature.join("\n")}
              </Text>
              {view.hint ? (
                <Text style={[styles.caption, { color: tokens.mutedForeground }]}>{view.hint}</Text>
              ) : null}
            </View>
          ) : null}
        </>
      ) : null}
      {view.trace ? (
        <View style={styles.errorDetail}>
          <Text style={[styles.code, { color: tokens.mutedForeground }]}>
            {view.trace.join("\n")}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

/**
 * The tool line: the top tools by count, the failed tool always among them, and a control that
 * shows the rest in place.
 */
function ToolLine({
  tools,
  failedTool,
  tokens,
}: {
  tools: RankedTool[];
  failedTool?: string;
  tokens: Tokens;
}) {
  const { t } = useLingui();
  const [expanded, setExpanded] = useState(false);
  const shown = visibleToolLine(tools, failedTool, expanded);
  const hidden = tools.length - shown.length;
  return (
    <View style={[styles.hint, styles.inset]}>
      {shown.map((tool, index) => (
        <Fragment key={`${index}-${tool.name}`}>
          {index > 0 ? <Dot color={tokens.mutedForeground} /> : null}
          <Text style={[styles.hintTool, { color: tokens.mutedForeground }]}>
            <ToolName
              tool={tool}
              color={tokens.mutedForeground}
              failed={tool.name === failedTool}
            />
          </Text>
        </Fragment>
      ))}
      {tools.length > TOOL_LINE_MAX ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={() => setExpanded((value) => !value)}
          hitSlop={8}
        >
          <Text style={[styles.caption, { color: tokens.foreground }]}>
            {expanded ? t`Show less` : t`Show all`}
            {hidden > 0 ? <Text style={{ color: tokens.mutedForeground }}> +{hidden}</Text> : null}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function CodeBody({ block, tokens }: { block: ModeResultBlock; tokens: Tokens }) {
  const { t } = useLingui();
  const tools = rankTools(block.tools ?? [], block.toolCounts);
  const savedCommands = block.savedCommands ?? [];
  const returnPreview = block.returnPreview;
  const outputPreview =
    block.outputPreview && block.outputPreview !== returnPreview ? block.outputPreview : undefined;
  const both = Boolean(returnPreview && outputPreview);
  if (!hasCodeBody(block)) return null;
  return (
    <View style={styles.body}>
      {tools.length > 0 ? (
        <ToolLine tools={tools} failedTool={block.failedTool} tokens={tokens} />
      ) : null}
      {savedCommands.length > 0 ? (
        <View style={[styles.chips, styles.inset]}>
          <Text style={[styles.caption, { color: tokens.mutedForeground }]}>{t`Saved`}</Text>
          {savedCommands.map((command) => (
            <View key={command} style={styles.savedCommand}>
              <NativeSymbol
                ios="bookmark"
                android="bookmark-outline"
                size={11}
                color={tokens.mutedForeground}
              />
              <Text style={[styles.code, { color: tokens.mutedForeground }]}>{command}</Text>
            </View>
          ))}
        </View>
      ) : null}
      {returnPreview ? (
        <OutputPreview
          label={both ? t`Returned` : undefined}
          text={returnPreview}
          tokens={tokens}
        />
      ) : null}
      {outputPreview ? (
        <OutputPreview label={both ? t`Output` : undefined} text={outputPreview} tokens={tokens} />
      ) : null}
    </View>
  );
}

/** A tool's output as people read it; long output folds to a few lines and scrolls inside. */
/** A tool's name, with its call count when it was called more than once. */
/** A tool's category symbol, name and call count when it was called more than once. */
/**
 * A tool's category symbol, name and call count when it was called more than once. The tool that
 * failed the script takes the alert symbol and the destructive tone.
 */
function ToolName({
  tool,
  color,
  failed = false,
}: {
  tool: RankedTool;
  color: string;
  failed?: boolean;
}) {
  const tokens = useMobileTokens();
  const symbol = STEP_CATEGORY_SYMBOLS[toolCategory(tool.name)];
  const tone = failed ? tokens.destructive : color;
  return (
    <>
      {failed ? (
        <NativeSymbol
          ios="exclamationmark.circle"
          android="alert-circle-outline"
          size={12}
          color={tone}
        />
      ) : (
        <NativeSymbol ios={symbol.ios} android={symbol.android as never} size={12} color={color} />
      )}
      <Text style={{ color: tone }}> {tool.name}</Text>
      {tool.count > 1 ? <Text style={{ color: tone, opacity: 0.6 }}> ×{tool.count}</Text> : null}
    </>
  );
}

function OutputPreview({ label, text, tokens }: { label?: string; text: string; tokens: Tokens }) {
  const { t } = useLingui();
  const [expanded, setExpanded] = useState(false);
  const [raw, setRaw] = useState(false);
  const output = formatToolOutput(text);
  if (output.sections.length === 0) return null;
  // The raw view is the text as written, one section, so folding stays the same.
  const showRaw = raw && output.formatted;
  const whole: ToolOutputSection[] = showRaw
    ? [{ kind: "text", text, tone: "normal" }]
    : output.sections;
  const folded = foldToolOutput(whole, PREVIEW_LINES);
  // Text beside tables, markdown or data is prose; a text-only output is terminal output.
  const prose = !showRaw && output.sections.some((section) => section.kind !== "text");
  const shown = expanded ? whole : folded.sections;
  const cut = output.sections.find(
    (section): section is ToolOutputTable =>
      section.kind === "table" && section.totalRows !== undefined,
  );
  return (
    <View style={styles.preview}>
      {label ? (
        <Text style={[styles.caption, { color: tokens.mutedForeground }]}>{label}</Text>
      ) : null}
      <View style={[styles.previewBox, { backgroundColor: tokens.muted }]}>
        {output.exitCode !== undefined ? (
          <Text style={[styles.exit, { color: tokens.destructive }]}>
            {t`Exit ${output.exitCode}`}
          </Text>
        ) : null}
        <ScrollView style={styles.previewScroll} nestedScrollEnabled>
          {shown.map((section, index) => (
            <OutputSection key={index} section={section} tokens={tokens} prose={prose} />
          ))}
        </ScrollView>
      </View>
      {output.formatted ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={showRaw ? t`Show formatted` : t`Show raw`}
          onPress={() => setRaw((value) => !value)}
          hitSlop={8}
          style={styles.rawToggle}
        >
          <NativeSymbol
            ios="chevron.left.forwardslash.chevron.right"
            android="code-slash-outline"
            size={12}
            color={tokens.mutedForeground}
          />
        </Pressable>
      ) : null}
      {cut && expanded ? (
        <Text style={[styles.caption, { color: tokens.mutedForeground }]}>
          {t`Showing ${cut.rows.length} of ${cut.totalRows ?? cut.rows.length} rows`}
        </Text>
      ) : null}
      {folded.folded || cut ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={() => setExpanded((open) => !open)}
          hitSlop={8}
        >
          <Text style={[styles.caption, { color: tokens.foreground }]}>
            {expanded ? t`Show less` : t`Show all`}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** Markdown, a diff, a table, a data view, TOML or plain text, as one section of the panel. */
function OutputSection({
  section,
  tokens,
  prose,
}: {
  section: ToolOutputSection;
  tokens: Tokens;
  prose: boolean;
}) {
  if (section.kind === "table") return <OutputTable table={section} tokens={tokens} />;
  if (section.kind === "diff") return <DiffLines lines={section.lines} tokens={tokens} />;
  if (section.kind === "markdown") return <MarkdownSection text={section.text} tokens={tokens} />;
  if (section.kind === "data") return <DataBlock view={section.view} tokens={tokens} />;
  if (section.kind === "toml") return <TomlSection text={section.text} tokens={tokens} />;
  if (section.kind === "values") {
    return (
      <View style={styles.values}>
        {section.items.map((item, index) => (
          <Fragment key={index}>
            {index > 0 ? (
              <View style={[styles.divider, { backgroundColor: tokens.border }]} />
            ) : null}
            <DataBlock view={item} tokens={tokens} />
          </Fragment>
        ))}
      </View>
    );
  }
  if (section.kind === "labeled") {
    return (
      <View style={styles.dataRows}>
        {section.entries.map((entry, index) => (
          <View key={index} style={styles.dataRow}>
            <Text numberOfLines={1} style={[styles.dataLabel, { color: tokens.mutedForeground }]}>
              {entry.label}
            </Text>
            <View style={styles.dataValue}>
              <DataBlock view={entry.view} tokens={tokens} />
            </View>
          </View>
        ))}
      </View>
    );
  }
  const color = section.tone === "error" ? tokens.destructive : tokens.foreground;
  return (
    <Text style={[prose && section.tone === "normal" ? styles.value : styles.code, { color }]}>
      <TimestampedText text={section.text} />
    </Text>
  );
}

/** Text with each ISO timestamp drawn compact; a phone shows no hover, so the full value is raw. */
function TimestampedText({ text }: { text: string }) {
  const { i18n } = useLingui();
  return (
    <>
      {splitTimestamps(text, new Date(), i18n.locale).map((part) =>
        typeof part === "string" ? part : part.display,
      )}
    </>
  );
}

/** Markdown drawn by the same renderer as a chat reply, with the app's palette and scheme. */
function MarkdownSection({ text, tokens }: { text: string; tokens: Tokens }) {
  const { i18n } = useLingui();
  const colorScheme = useResolvedAppearance();
  const source = compactTimestampsInMarkdown(text, new Date(), i18n.locale);
  return (
    <ChatMarkdown palette={tokens} colorScheme={colorScheme}>
      {source}
    </ChatMarkdown>
  );
}

/** TOML drawn as a view once its parser loads; the text stays until then and on any failure. */
function TomlSection({ text, tokens }: { text: string; tokens: Tokens }) {
  const view = useTomlView(text);
  if (!view) {
    return (
      <Text style={[styles.code, { color: tokens.foreground }]}>
        <TimestampedText text={text} />
      </Text>
    );
  }
  return <DataBlock view={view} tokens={tokens} />;
}

/** A unified diff: added and removed lines tinted, hunk and file headers muted. */
function DiffLines({ lines, tokens }: { lines: ToolOutputDiffLine[]; tokens: Tokens }) {
  return (
    <View>
      {lines.map((line, index) => (
        <Text
          key={index}
          style={[
            styles.code,
            styles.diffLine,
            {
              backgroundColor:
                line.kind === "add"
                  ? withAlpha(tokens.success, 0.15)
                  : line.kind === "remove"
                    ? withAlpha(tokens.destructive, 0.15)
                    : undefined,
              color:
                line.kind === "hunk" || line.kind === "meta"
                  ? tokens.mutedForeground
                  : tokens.foreground,
            },
          ]}
        >
          {line.text || " "}
        </Text>
      ))}
    </View>
  );
}

/** A parsed value: groups as labelled rows, a list inline, a table as a grid, scalars as text. */
function DataBlock({ view, tokens }: { view: ValueView; tokens: Tokens }) {
  if (view.type === "group") return <DataRows entries={view.entries} tokens={tokens} />;
  return <DataText view={view} tokens={tokens} />;
}

/**
 * A group's entries. Nesting indents only the key, inside a label column of one fixed width, so
 * every value starts at the same x however deep it sits.
 */
function DataRows({
  entries,
  tokens,
  depth = 0,
}: {
  entries: DataEntry[];
  tokens: Tokens;
  depth?: number;
}) {
  const indent = { paddingLeft: depth * KEY_INDENT };
  return (
    <View style={styles.dataRows}>
      {entries.map((entry) =>
        entry.value.type === "group" ? (
          <View key={entry.key} style={[styles.dataGroup, { borderColor: tokens.border }]}>
            <Text
              style={[styles.caption, styles.dataLabel, indent, { color: tokens.mutedForeground }]}
            >
              {entry.label}
            </Text>
            <DataRows entries={entry.value.entries} tokens={tokens} depth={depth + 1} />
          </View>
        ) : (
          <View key={entry.key} style={styles.dataRow}>
            <Text
              numberOfLines={1}
              style={[styles.dataLabel, indent, { color: tokens.mutedForeground }]}
            >
              {entry.label}
            </Text>
            <View style={styles.dataValue}>
              <DataText view={entry.value} tokens={tokens} />
            </View>
          </View>
        ),
      )}
    </View>
  );
}

function DataText({ view, tokens }: { view: ValueView; tokens: Tokens }) {
  const { t } = useLingui();
  const openLink = useNativeLinkConfirm();
  switch (view.type) {
    case "empty":
      return <Text style={[styles.value, { color: tokens.mutedForeground }]}>—</Text>;
    case "boolean":
      return view.value ? (
        <View accessibilityLabel={t`Yes`} accessibilityRole="image">
          <NativeSymbol ios="checkmark" android="checkmark" size={13} color={tokens.success} />
        </View>
      ) : (
        <View accessibilityLabel={t`No`} accessibilityRole="image">
          <NativeSymbol ios="xmark" android="close" size={13} color={tokens.mutedForeground} />
        </View>
      );
    case "number":
      return <Text style={[styles.value, { color: tokens.foreground }]}>{view.text}</Text>;
    case "bytes":
      return <Text style={[styles.value, { color: tokens.foreground }]}>{view.text}</Text>;
    case "time":
      return (
        <Text style={[styles.value, { color: tokens.foreground }]}>
          <TimestampedText text={view.full} />
        </Text>
      );
    case "link":
      return (
        <Text
          accessibilityRole="link"
          onPress={() => openLink(view.href)}
          style={[styles.value, styles.link, { color: tokens.foreground }]}
        >
          {view.href}
        </Text>
      );
    case "text": {
      const short = shortenOpaqueId(view.text);
      return (
        <Text style={[styles.value, { color: tokens.foreground }]}>
          {short ?? <TimestampedText text={view.text} />}
        </Text>
      );
    }
    case "list":
      if (view.items.length === 0) {
        return <Text style={[styles.value, { color: tokens.mutedForeground }]}>—</Text>;
      }
      return <ScalarList items={view.items} tokens={tokens} />;
    case "table":
      return <OutputTable table={view.table} tokens={tokens} />;
    case "group":
      return <DataRows entries={view.entries} tokens={tokens} />;
    case "raw":
      return <Text style={[styles.code, { color: tokens.mutedForeground }]}>{view.text}</Text>;
  }
}

/** A list of plain values; a long one shows its first items behind a Show all control. */
function ScalarList({ items, tokens }: { items: ValueView[]; tokens: Tokens }) {
  const { t } = useLingui();
  const [expanded, setExpanded] = useState(false);
  const shown = expanded ? items : items.slice(0, LIST_PREVIEW_ITEMS);
  return (
    <View>
      <Text style={[styles.value, { color: tokens.foreground }]}>
        {shown.map((item) => (item.type === "text" ? item.text : scalarText(item))).join(", ")}
      </Text>
      {items.length > LIST_PREVIEW_ITEMS ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={() => setExpanded((value) => !value)}
          hitSlop={8}
        >
          <Text style={[styles.caption, { color: tokens.foreground }]}>
            {expanded ? t`Show less` : t`Show all`}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** A scalar's plain text for a list. */
function scalarText(view: ValueView): string {
  if (view.type === "number") return view.text;
  if (view.type === "boolean") return view.value ? "yes" : "no";
  if (view.type === "time") return view.full;
  if (view.type === "link") return view.href;
  if (view.type === "empty") return "";
  return view.type === "raw" ? view.text : "";
}

/** Rows of tool output as a grid that scrolls sideways; id-like cells shortened, numbers right. */
function OutputTable({ table, tokens }: { table: ToolOutputTable; tokens: Tokens }) {
  const named = table.columns.some((name) => name !== "");
  const cells = table.rows.map((row) =>
    row.map((cell, column) => {
      const size = tableCell(table, column, cell);
      return shortenOpaqueId(size.text) ?? displayTimestamps(size.text);
    }),
  );
  const widths = table.columns.map((name, column) => {
    const longest = Math.max(name.length, ...cells.map((row) => (row[column] ?? "").length));
    return Math.min(MAX_CELL_WIDTH, Math.max(MIN_CELL_WIDTH, longest * CHAR_WIDTH + 16));
  });
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} nestedScrollEnabled>
      <View>
        {named ? (
          <View style={styles.tableRow}>
            {table.columns.map((name, column) => (
              <Text
                key={column}
                numberOfLines={1}
                style={[
                  styles.cell,
                  styles.code,
                  styles.headCell,
                  {
                    width: widths[column],
                    color: tokens.mutedForeground,
                    borderColor: tokens.border,
                  },
                  column === 0 && styles.firstCell,
                ]}
              >
                {name}
              </Text>
            ))}
          </View>
        ) : null}
        {cells.map((row, rowIndex) => (
          <View key={rowIndex} style={styles.tableRow}>
            {row.map((cell, column) => (
              <Text
                key={column}
                numberOfLines={2}
                style={[
                  styles.cell,
                  styles.code,
                  {
                    width: widths[column],
                    color: tokens.foreground,
                    borderColor: tokens.border,
                  },
                  isNumericCell(cell) && styles.numeric,
                  column === 0 && styles.firstCell,
                ]}
              >
                {cell}
              </Text>
            ))}
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

/** A cell's text with its timestamps drawn compact. */
function displayTimestamps(text: string): string {
  return splitTimestamps(text)
    .map((part) => (typeof part === "string" ? part : part.display))
    .join("");
}

function DocBody({ block, tokens }: { block: ModeResultBlock; tokens: Tokens }) {
  const { t } = useLingui();
  const documents = block.documents ?? [];
  const check = block.check;
  if (documents.length === 0 && !block.templateName && !check) return null;
  return (
    <View style={styles.body}>
      {block.templateName ? (
        <Text numberOfLines={1} style={[styles.caption, { color: tokens.mutedForeground }]}>
          {block.templateName}
        </Text>
      ) : null}
      {documents.map((document) => {
        const details = [
          actionLabel(document.action, t),
          document.version ? `v${document.version}` : "",
          document.pages ? plural(document.pages, { one: "# page", other: "# pages" }) : "",
        ].filter(Boolean);
        return (
          <View key={document.fileId ?? document.name} style={styles.docRow}>
            <Text numberOfLines={1} style={[styles.docName, { color: tokens.foreground }]}>
              {document.name}
            </Text>
            <View style={styles.docMeta}>
              {details.map((detail) => (
                <Text
                  key={detail}
                  numberOfLines={1}
                  style={[styles.caption, { color: tokens.mutedForeground }]}
                >
                  {detail}
                </Text>
              ))}
            </View>
          </View>
        );
      })}
      {check ? (
        check.ok && check.warnings.length === 0 ? (
          <Text style={[styles.caption, { color: tokens.success }]}>{t`QA passed`}</Text>
        ) : (
          <View style={styles.issues}>
            {check.errors.map((error) => (
              <Text key={error} style={[styles.caption, { color: tokens.destructive }]}>
                {error}
              </Text>
            ))}
            {check.warnings.map((warning) => (
              <Text key={warning} style={[styles.caption, { color: tokens.warning }]}>
                {warning}
              </Text>
            ))}
          </View>
        )
      ) : null}
    </View>
  );
}

function DataBody({ block, tokens }: { block: ModeResultBlock; tokens: Tokens }) {
  const { t } = useLingui();
  const columns = block.columns ?? [];
  const rows = (block.rows ?? []).slice(0, PREVIEW_ROWS);
  const summary = Object.entries(block.summary ?? {});
  const files = block.files ?? [];
  if (
    columns.length === 0 &&
    rows.length === 0 &&
    summary.length === 0 &&
    !block.sourceName &&
    !block.formulaCheck &&
    files.length === 0
  ) {
    return null;
  }
  return (
    <View style={styles.body}>
      {block.sourceName ? (
        <Text numberOfLines={1} style={[styles.caption, { color: tokens.mutedForeground }]}>
          {block.sourceName}
        </Text>
      ) : null}
      {summary.length > 0 ? (
        <View style={styles.chips}>
          {summary.map(([key, value]) => (
            <Text key={key} style={[styles.caption, { color: tokens.mutedForeground }]}>
              {key} <Text style={{ color: tokens.foreground }}>{value}</Text>
            </Text>
          ))}
        </View>
      ) : null}
      {columns.length > 0 && rows.length > 0 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          <View>
            <View style={styles.tableRow}>
              {columns.map((column) => (
                <Text
                  key={column}
                  numberOfLines={1}
                  style={[
                    styles.cell,
                    styles.headCell,
                    { borderColor: tokens.border, color: tokens.mutedForeground },
                  ]}
                >
                  {column}
                </Text>
              ))}
            </View>
            {rows.map((row, index) => (
              <View key={`row-${index}`} style={styles.tableRow}>
                {columns.map((column) => (
                  <Text
                    key={column}
                    numberOfLines={1}
                    style={[styles.cell, { borderColor: tokens.border, color: tokens.foreground }]}
                  >
                    {cellText(row[column])}
                  </Text>
                ))}
              </View>
            ))}
          </View>
        </ScrollView>
      ) : null}
      {block.totalRows !== undefined && block.totalRows > rows.length ? (
        <Text style={[styles.caption, { color: tokens.mutedForeground }]}>
          {t`Showing ${rows.length} of ${block.totalRows} rows`}
        </Text>
      ) : null}
      {block.formulaCheck ? (
        block.formulaCheck.ok ? (
          <Text style={[styles.caption, { color: tokens.success }]}>{t`Formulas pass`}</Text>
        ) : (
          <View style={styles.issues}>
            {block.formulaCheck.errors.map((error) => (
              <Text key={error} style={[styles.caption, { color: tokens.destructive }]}>
                {error}
              </Text>
            ))}
          </View>
        )
      ) : null}
      {files.map((file) => (
        <Text
          key={file.fileId ?? file.name}
          numberOfLines={1}
          style={[styles.docName, { color: tokens.foreground }]}
        >
          {file.name}
        </Text>
      ))}
    </View>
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

function cellText(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return "";
  return String(value);
}

function durationText(ms: number | undefined): string {
  if (ms === undefined || ms <= 0) return "";
  if (ms < 1_000) return `${ms}ms`;
  const seconds = ms / 1_000;
  return `${Number.isInteger(seconds) ? seconds : seconds.toFixed(1)}s`;
}

const styles = StyleSheet.create({
  card: { width: "100%", borderRadius: 16, borderWidth: StyleSheet.hairlineWidth },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  title: { flexShrink: 1, ...typeScale.cardTitle },
  meta: { flexShrink: 0, ...typeScale.caption },
  inline: { flexDirection: "row", flexShrink: 0, alignItems: "center", gap: 8 },
  hint: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
  },
  hintRow: { flexWrap: "nowrap", overflow: "hidden" },
  shrink: { flexShrink: 1, minWidth: 0 },
  noShrink: { flexShrink: 0 },
  hintTool: {
    fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }),
    ...typeScale.caption,
  },
  dot: { width: 3, height: 3, borderRadius: 1.5, opacity: 0.5 },
  inset: { paddingHorizontal: 10 },
  firstCell: { paddingLeft: 0 },
  numeric: { textAlign: "right", fontVariant: ["tabular-nums"] },
  spacer: { flex: 1 },
  status: { ...typeScale.caption, fontWeight: "500" },
  body: { paddingHorizontal: 14, paddingBottom: 12, paddingTop: 2, gap: 8 },
  chips: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  savedCommand: { flexDirection: "row", alignItems: "center", gap: 4 },
  caption: { ...typeScale.caption },
  code: {
    fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }),
    ...typeScale.footnote,
  },
  preview: { gap: 4 },
  rawToggle: { alignSelf: "flex-end", padding: 4 },
  diffLine: { paddingHorizontal: 6, paddingVertical: 1 },
  dataRows: { gap: 4 },
  values: { gap: 8 },
  divider: { height: StyleSheet.hairlineWidth },
  dataGroup: { gap: 2, borderLeftWidth: StyleSheet.hairlineWidth },
  dataRow: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  dataLabel: { width: 112, flexShrink: 0, ...typeScale.caption },
  dataValue: { flex: 1, minWidth: 0 },
  value: { ...typeScale.secondary },
  link: { textDecorationLine: "underline" },
  previewBox: { borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8, gap: 4 },
  previewScroll: { maxHeight: 240 },
  exit: {
    fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }),
    ...typeScale.caption,
  },
  docRow: { gap: 1 },
  docMeta: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 },
  docName: { ...typeScale.secondary },
  issues: { gap: 2 },
  tableRow: { flexDirection: "row" },
  cell: {
    width: 116,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 6,
    paddingVertical: 5,
    ...typeScale.caption,
  },
  headCell: { fontWeight: "500" },
  error: { ...typeScale.caption },
  errorBlock: { paddingHorizontal: 14, paddingBottom: 12, gap: 4 },
  errorDetail: { paddingLeft: 4, gap: 2 },
});
