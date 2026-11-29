import { plural } from "@lingui/core/macro";
import type { useLingui } from "@lingui/react/macro";
import type { ValueView } from "@rakazo/chat-ui/data-view";
import { splitTimestamps } from "@rakazo/chat-ui/tool-output";
import type { ModeResultBlock } from "@rakazo/contracts";

/** A scalar's plain text for a list. */
export function scalarText(view: ValueView): string {
  if (view.type === "number") return view.text;
  if (view.type === "boolean") return view.value ? "yes" : "no";
  if (view.type === "time") return view.full;
  if (view.type === "link") return view.href;
  if (view.type === "empty") return "";
  return view.type === "raw" ? view.text : "";
}

/** A cell's text with its timestamps drawn compact. */
export function displayTimestamps(text: string): string {
  return splitTimestamps(text)
    .map((part) => (typeof part === "string" ? part : part.display))
    .join("");
}

export function actionLabel(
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

export function cellText(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return "";
  return String(value);
}

export function durationText(ms: number | undefined): string {
  if (ms === undefined || ms <= 0) return "";
  if (ms < 1_000) return `${ms}ms`;
  const seconds = ms / 1_000;
  return `${Number.isInteger(seconds) ? seconds : seconds.toFixed(1)}s`;
}

export function modeMetrics(
  block: ModeResultBlock,
  t: ReturnType<typeof useLingui>["t"],
): string[] {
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
