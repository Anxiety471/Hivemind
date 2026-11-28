import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { ModeResultBlock } from "@rakazo/contracts";
import { typeScale } from "@rakazo/ui-tokens";
import { Platform, ScrollView, StyleSheet, Text, View } from "react-native";
import { useMobileTokens } from "../../lib/native/native";

/** Rows a data-mode preview shows on a phone; the rest stay counted by the footer. */
const PREVIEW_ROWS = 5;
/** Lines a code-mode preview shows before it is cut; the full receipt is in the run's thread. */
const PREVIEW_LINES = 6;

/**
 * What a code, document or data mode turn ended with, as one card: what ran, what it wrote and
 * the few rows it kept, with everything long folded to a preview.
 */
export function ModeResultCard({ block }: { block: ModeResultBlock }) {
  const tokens = useMobileTokens();
  const { t } = useLingui();
  const title = block.title?.trim();
  const label =
    block.mode === "code" ? t`Code receipt` : block.mode === "doc" ? t`Documents` : t`Data`;
  const metrics = modeMetrics(block, t);
  const statusLabel =
    block.status === "ok"
      ? t`Done`
      : block.status === "warning"
        ? t`Warnings`
        : block.status === "paused"
          ? t`Paused`
          : block.status === "truncated"
            ? t`Cut short`
            : t`Failed`;
  const statusColor =
    block.status === "ok"
      ? tokens.mutedForeground
      : block.status === "error"
        ? tokens.destructive
        : tokens.warning;
  return (
    <View style={[styles.card, { backgroundColor: tokens.card, borderColor: tokens.border }]}>
      <View style={styles.header}>
        <Text numberOfLines={1} style={[styles.title, { color: tokens.foreground }]}>
          {title || label}
        </Text>
        <Text style={[styles.status, { color: statusColor }]}>{statusLabel}</Text>
      </View>
      {metrics.length > 0 ? (
        <View style={styles.metrics}>
          {metrics.map((metric) => (
            <Text
              key={metric}
              numberOfLines={1}
              style={[styles.meta, { color: tokens.mutedForeground }]}
            >
              {metric}
            </Text>
          ))}
        </View>
      ) : null}
      {block.mode === "code" ? <CodeBody block={block} tokens={tokens} /> : null}
      {block.mode === "doc" ? <DocBody block={block} tokens={tokens} /> : null}
      {block.mode === "data" ? <DataBody block={block} tokens={tokens} /> : null}
      {block.error ? (
        <Text style={[styles.error, { color: tokens.destructive }]}>{block.error}</Text>
      ) : null}
    </View>
  );
}

type Tokens = ReturnType<typeof useMobileTokens>;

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

function CodeBody({ block, tokens }: { block: ModeResultBlock; tokens: Tokens }) {
  const { t } = useLingui();
  const tools = block.tools ?? [];
  const savedCommands = block.savedCommands ?? [];
  const preview = block.returnPreview ?? block.outputPreview;
  if (tools.length === 0 && savedCommands.length === 0 && !preview) return null;
  return (
    <View style={styles.body}>
      {tools.length > 0 ? (
        <View style={styles.chips}>
          {tools.map((tool) => (
            <Text
              key={tool}
              numberOfLines={1}
              style={[
                styles.chip,
                { backgroundColor: tokens.muted, color: tokens.mutedForeground },
              ]}
            >
              {tool}
            </Text>
          ))}
        </View>
      ) : null}
      {savedCommands.length > 0 ? (
        <View style={styles.chips}>
          <Text style={[styles.caption, { color: tokens.mutedForeground }]}>{t`Saved`}</Text>
          {savedCommands.map((command) => (
            <Text
              key={command}
              numberOfLines={1}
              style={[styles.chip, { backgroundColor: tokens.muted, color: tokens.foreground }]}
            >
              {command}
            </Text>
          ))}
        </View>
      ) : null}
      {preview ? (
        <View style={[styles.preview, { backgroundColor: tokens.muted }]}>
          <Text numberOfLines={PREVIEW_LINES} style={[styles.code, { color: tokens.foreground }]}>
            {preview}
          </Text>
        </View>
      ) : null}
    </View>
  );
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
    paddingTop: 12,
  },
  title: { flex: 1, ...typeScale.cardTitle },
  status: { ...typeScale.caption, fontWeight: "500" },
  metrics: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 14,
    paddingTop: 2,
  },
  meta: { ...typeScale.caption },
  body: { paddingHorizontal: 14, paddingBottom: 12, paddingTop: 8, gap: 6 },
  chips: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 },
  chip: {
    maxWidth: "100%",
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
    fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }),
    ...typeScale.footnote,
  },
  caption: { ...typeScale.caption },
  preview: { borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8 },
  code: {
    fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }),
    ...typeScale.footnote,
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
  error: { paddingHorizontal: 14, paddingBottom: 12, ...typeScale.caption },
});
