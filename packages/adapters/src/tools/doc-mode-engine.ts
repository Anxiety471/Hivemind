import { ClientError } from "@rakazo/core";
import { extractOfficeDocumentText } from "@rakazo/core/documents";

/** Tags a template body carries, filled per call and never left in a delivered document. */
const TEMPLATE_TAG_SOURCE = String.raw`\{\{\s*([^{}]+?)\s*\}\}`;
const MAX_REPORTED_FINDINGS = 20;
const PREVIEW_CHARS = 280;

const OFFICE_MIME_BY_FORMAT: Record<string, string> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

/** Placeholder text a delivered document must not keep. */
const PLACEHOLDERS: ReadonlyArray<{ label: string; source: string; flags: string }> = [
  { label: "TODO", source: String.raw`\bTODO\b`, flags: "g" },
  { label: "TBD", source: String.raw`\bTBD\b`, flags: "g" },
  { label: "lorem ipsum", source: String.raw`\blorem ipsum\b`, flags: "gi" },
  { label: "[insert ...]", source: String.raw`\[insert\b[^\]]*\]`, flags: "gi" },
];

const ATTRIBUTION_VERB =
  /\b(?:generated|created|written|drafted|produced|made|powered|assisted|prepared)\b/i;
const AI_TOOL = /\b(?:ai|a\.i\.|claude|chatgpt|openai|gpt(?:-\d[\w.]*)?|gemini|copilot|llm)\b/i;
const AI_GENERATED = /\bai[- ](?:generated|written|drafted|created|assisted)\b/i;
const FOOTER_DATE =
  /\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{2,4}|(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{4})\b/i;
const FOOTER_VERSION = /\bv(?:ersion\s*)?\d+(?:\.\d+)+\b|\bversion\s+\d+\b/i;
const PAGE_MARKER = /\bpage\s+\d+\s+(?:of|\/)\s+\d+\b/i;

export type DocHeading = { level: number; text: string; line: number };

export type DocOutline = {
  headings: DocHeading[];
  tableCount: number;
  wordCount: number;
  charCount: number;
  templateTags: string[];
  preview: string;
};

export type DocEditOp =
  | "replace_section"
  | "insert_after_section"
  | "append_section"
  | "replace_text";

export type DocEdit = {
  op: DocEditOp;
  heading?: string;
  find?: string;
  content: string;
};

export type DocPatchResult = { content: string; appliedCount: number; warnings: string[] };

export type DocFillResult = { content: string; missingTags: string[]; replacedCount: number };

export type DocCheckRules = {
  forbidRunningFooter?: boolean;
  forbidAiAttribution?: boolean;
  forbidPlaceholders?: boolean;
};

export type DocCheckResult = {
  ok: boolean;
  format: string;
  errors: string[];
  warnings: string[];
  stats: { words: number; tables: number; templateTags: number };
};

export type DocVariables = Record<string, string | number | boolean>;

function normalizeFormat(format: string): string {
  const value = format.trim().toLowerCase();
  if (value === "md" || value === "markdown") return "markdown";
  if (value === "typ" || value === "typst") return "typst";
  if (value === "htm" || value === "html") return "html";
  if (value === "txt" || value === "text" || value === "plain") return "text";
  return value;
}

function linesOf(text: string): string[] {
  return text.replace(/\r\n?/g, "\n").split("\n");
}

function countWords(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

export function templateTagsOf(text: string): string[] {
  const tags = new Set<string>();
  for (const match of text.matchAll(new RegExp(TEMPLATE_TAG_SOURCE, "g"))) {
    const tag = match[1]?.trim();
    if (tag) tags.add(tag);
  }
  return [...tags];
}

/** Every `#` or `=` heading with its 1-based line, so a caller can point at a section. */
export function documentHeadings(text: string): DocHeading[] {
  const headings: DocHeading[] = [];
  linesOf(text).forEach((raw, index) => {
    const line = raw.replace(/\s+$/, "");
    const atx = /^(#{1,6})\s+(.+?)(?:\s+#+)?$/.exec(line);
    if (atx) {
      headings.push({ level: (atx[1] ?? "").length, text: (atx[2] ?? "").trim(), line: index + 1 });
      return;
    }
    const typst = /^(=+)\s+(.+)$/.exec(line);
    if (typst && !line.includes(":")) {
      headings.push({
        level: (typst[1] ?? "").length,
        text: (typst[2] ?? "").trim(),
        line: index + 1,
      });
    }
  });
  return headings;
}

/** Markdown pipe tables and their fenced equivalents in HTML and Typst sources. */
function delimiterRow(line: string): boolean {
  if (!line.includes("|")) return false;
  return /^[\s|:-]+$/.test(line) && /-{3,}/.test(line);
}

function tableRows(lines: string[], delimiterIndex: number): string[][] {
  const rows: string[][] = [];
  for (let index = delimiterIndex + 1; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (!line.trim().startsWith("|")) break;
    rows.push(cellsOf(line));
  }
  return rows;
}

function cellsOf(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

/** Tables the source format writes: HTML elements, Typst calls, or markdown pipe tables. */
export function countDocumentTables(text: string, format = "markdown"): number {
  const normalized = normalizeFormat(format);
  if (normalized === "html") return (text.match(/<table\b/gi) ?? []).length;
  if (normalized === "typst") return (text.match(/#table\s*\(/g) ?? []).length;
  return linesOf(text).filter((line) => delimiterRow(line)).length;
}

export function inspectDocumentText(source: string, format: string): DocOutline {
  const text = source.replace(/\r\n?/g, "\n");
  const collapsed = text.replace(/\s+/g, " ").trim();
  return {
    headings: documentHeadings(text),
    tableCount: countDocumentTables(text, format),
    wordCount: countWords(text),
    charCount: text.length,
    templateTags: templateTagsOf(text),
    preview:
      collapsed.length > PREVIEW_CHARS
        ? `${collapsed.slice(0, PREVIEW_CHARS).trimEnd()}…`
        : collapsed,
  };
}

function normalizeHeading(text: string): string {
  return text
    .trim()
    .replace(/^#{1,6}\s+/, "")
    .replace(/^=+\s+/, "")
    .replace(/\s+#+$/, "")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

type SectionStart = { index: number; level: number };

function findSection(lines: string[], heading: string): SectionStart {
  const wanted = normalizeHeading(heading);
  if (!wanted) {
    throw new ClientError("BAD_REQUEST", "Each section edit needs the heading it acts on.");
  }
  const matches = documentHeadings(lines.join("\n")).filter(
    (candidate) => normalizeHeading(candidate.text) === wanted,
  );
  const first = matches[0];
  if (!first) {
    throw new ClientError(
      "BAD_REQUEST",
      `No heading named "${heading}". Call inspect to see the headings this document has.`,
    );
  }
  return { index: first.line - 1, level: first.level };
}

/** The line index one past the end of a section: the next heading of that level or higher. */
function sectionEnd(lines: string[], start: SectionStart): number {
  for (let index = start.index + 1; index < lines.length; index += 1) {
    const heading = /^(#{1,6}|=+)\s+/.exec(lines[index] ?? "");
    if (heading && (heading[1] ?? "").length <= start.level) return index;
  }
  return lines.length;
}

function bodyLines(content: string): string[] {
  const lines = linesOf(content);
  while (lines.length > 0 && (lines[lines.length - 1] ?? "").trim() === "") lines.pop();
  const first = lines.findIndex((line) => line.trim() !== "");
  return first === -1 ? [] : lines.slice(first);
}

/** The mark a new section uses: the document's shallowest heading level, as `#`s or `=`s. */
function sectionMarker(lines: string[]): string {
  const typst =
    !lines.some((line) => /^#{1,6}\s+/.test(line)) && lines.some((line) => /^=+\s+/.test(line));
  const existing = documentHeadings(lines.join("\n"));
  const shallowest = existing.length ? Math.min(...existing.map((item) => item.level)) : 0;
  const level = shallowest === 0 ? 1 : Math.min(6, Math.max(2, shallowest + 1));
  return typst ? "=".repeat(level) : "#".repeat(level);
}

function applyEdit(text: string, edit: DocEdit): string {
  if (typeof edit?.content !== "string") {
    throw new ClientError("BAD_REQUEST", "Every edit needs its content as a string.");
  }
  const lines = linesOf(text);
  switch (edit.op) {
    case "replace_section": {
      const start = findSection(lines, edit.heading ?? "");
      const end = sectionEnd(lines, start);
      const body = bodyLines(edit.content);
      const replacement = body.length ? ["", ...body] : [];
      const tail = end < lines.length ? [""] : [];
      return [
        ...lines.slice(0, start.index + 1),
        ...replacement,
        ...tail,
        ...lines.slice(end),
      ].join("\n");
    }
    case "insert_after_section": {
      const start = findSection(lines, edit.heading ?? "");
      const end = sectionEnd(lines, start);
      const body = bodyLines(edit.content);
      const before = lines.slice(0, end);
      while (before.length > 0 && (before[before.length - 1] ?? "").trim() === "") before.pop();
      if (!body.length) return before.join("\n");
      const tail = end < lines.length ? [""] : [];
      return [...before, "", ...body, ...tail, ...lines.slice(end)].join("\n");
    }
    case "append_section": {
      const body = bodyLines(edit.content);
      const heading = (edit.heading ?? "").trim();
      const block = heading
        ? [`${sectionMarker(lines)} ${heading}`, ...(body.length ? ["", ...body] : [])]
        : body;
      if (!block.length) return text;
      const existing = [...lines];
      while (existing.length > 0 && (existing[existing.length - 1] ?? "").trim() === "")
        existing.pop();
      return [...existing, "", ...block].join("\n");
    }
    case "replace_text": {
      const find = edit.find ?? "";
      if (!find) {
        throw new ClientError("BAD_REQUEST", "replace_text needs the exact text to find.");
      }
      if (!text.includes(find)) {
        const shown = find.length > 80 ? `${find.slice(0, 80)}…` : find;
        throw new ClientError(
          "BAD_REQUEST",
          `The text to replace is not in the document: "${shown}". Call inspect and copy it exactly.`,
        );
      }
      return text.split(find).join(edit.content);
    }
    default:
      throw new ClientError(
        "BAD_REQUEST",
        `Unknown edit op "${String((edit as { op?: unknown }).op)}". Use replace_section, insert_after_section, append_section or replace_text.`,
      );
  }
}

/**
 * Applies edits to a document in order and fills `{{tags}}` afterwards, so an edit can match a tag
 * that a variable replaces. A `replace_text` or section that is not in the document refuses the
 * whole patch instead of writing a document with one edit missing.
 */
export function patchDocumentText(
  source: string,
  edits: readonly DocEdit[],
  variables?: DocVariables,
): DocPatchResult {
  let content = source.replace(/\r\n?/g, "\n");
  const warnings: string[] = [];
  let appliedCount = 0;
  for (const edit of edits) {
    const before = content;
    content = applyEdit(content, edit);
    if (content === before) {
      warnings.push(`edit ${appliedCount + 1} (${edit.op}) changed nothing`);
    }
    appliedCount += 1;
  }
  if (variables) {
    const filled = fillTemplateText(content, variables);
    content = filled.content;
    if (filled.missingTags.length) {
      warnings.push(`no value for {{${filled.missingTags.join("}}, {{")}}}`);
    }
  }
  return { content, appliedCount, warnings };
}

/** Fills `{{key}}` and `{{ key }}` and names every tag the variables do not cover. */
export function fillTemplateText(template: string, variables: DocVariables): DocFillResult {
  const missing: string[] = [];
  let replacedCount = 0;
  const content = template.replace(new RegExp(TEMPLATE_TAG_SOURCE, "g"), (match, raw: string) => {
    const key = raw.trim();
    if (!Object.hasOwn(variables, key)) {
      if (!missing.includes(key)) missing.push(key);
      return match;
    }
    const value = variables[key];
    if (value === undefined || value === null) {
      if (!missing.includes(key)) missing.push(key);
      return match;
    }
    replacedCount += 1;
    return String(value);
  });
  return { content, missingTags: missing, replacedCount };
}

function pushBounded(list: string[], message: string): void {
  if (list.length < MAX_REPORTED_FINDINGS) list.push(message);
}

function uniqueMatchOffsets(text: string, pattern: RegExp): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(pattern)) {
    const value = match[0].trim();
    if (value) found.add(value);
  }
  return [...found];
}

function emptyTables(text: string): number {
  const lines = linesOf(text);
  let empty = 0;
  lines.forEach((line, index) => {
    if (!delimiterRow(line)) return;
    const rows = tableRows(lines, index);
    if (rows.length === 0) return;
    if (rows.every((row) => row.every((cell) => cell === ""))) empty += 1;
  });
  return empty;
}

function runningFooter(text: string): string[] {
  const lines = linesOf(text).map((line) => line.trim());
  const counts = new Map<string, number>();
  for (const line of lines) {
    if (!line) continue;
    counts.set(line, (counts.get(line) ?? 0) + 1);
  }
  const findings: string[] = [];
  for (const line of new Set(lines)) {
    if (!line || !FOOTER_DATE.test(line)) continue;
    const repeated = (counts.get(line) ?? 0) >= 3;
    const stamped = FOOTER_VERSION.test(line) || PAGE_MARKER.test(line);
    if (repeated || stamped) {
      findings.push(`running footer carries a date: "${line.slice(0, 120)}"`);
    }
  }
  return findings;
}

function aiAttribution(text: string): string[] {
  const findings: string[] = [];
  for (const line of linesOf(text)) {
    if (!line.trim()) continue;
    const phrase = AI_GENERATED.exec(line);
    const attributed = ATTRIBUTION_VERB.test(line) && AI_TOOL.test(line);
    if (phrase || attributed) {
      findings.push(`AI attribution text: "${line.trim().slice(0, 120)}"`);
    }
  }
  return findings;
}

type ResolvedText = { text: string | null; error?: string; warning?: string };

function resolveCheckText(input: {
  text?: string;
  bytes?: Uint8Array;
  format: string;
}): ResolvedText {
  if (typeof input.text === "string" && input.text.trim()) return { text: input.text };
  const format = normalizeFormat(input.format);
  const bytes = input.bytes;
  if (!bytes || bytes.byteLength === 0) {
    return { text: null, error: "There is nothing to check: give the document's content or file." };
  }
  const officeMime = OFFICE_MIME_BY_FORMAT[format];
  if (officeMime) {
    const extracted = extractOfficeDocumentText(bytes, officeMime);
    if (!extracted) {
      return { text: null, error: `The .${format} file is not readable as an OOXML document.` };
    }
    return { text: extracted.text };
  }
  if (format === "pdf") {
    return {
      text: null,
      warning: "PDF text is read with the computer's document tools, not here.",
    };
  }
  return { text: new TextDecoder("utf-8", { fatal: false }).decode(bytes) };
}

/**
 * QA for a document: template tags, placeholders, empty tables, and the optional rules for a
 * running footer, AI attribution and placeholders. Binary OOXML is read here so a corrupt file
 * fails without a computer; PDF text needs the caller's extractor.
 */
export function checkDocumentContent(input: {
  text?: string;
  bytes?: Uint8Array;
  format: string;
  rules?: DocCheckRules;
}): DocCheckResult {
  const format = normalizeFormat(input.format);
  const errors: string[] = [];
  const warnings: string[] = [];
  const resolved = resolveCheckText(input);
  if (resolved.error) errors.push(resolved.error);
  if (resolved.warning) warnings.push(resolved.warning);
  const text = resolved.text ?? "";
  const rules = input.rules ?? {};

  const tags = templateTagsOf(text);
  for (const tag of tags.slice(0, MAX_REPORTED_FINDINGS)) {
    errors.push(`unrendered template tag {{${tag}}}`);
  }
  if (tags.length > MAX_REPORTED_FINDINGS) {
    errors.push(`and ${tags.length - MAX_REPORTED_FINDINGS} more template tags`);
  }

  const placeholderFindings = PLACEHOLDERS.flatMap((placeholder) =>
    uniqueMatchOffsets(text, new RegExp(placeholder.source, placeholder.flags)).map(
      (match) => `placeholder text (${placeholder.label}): "${match.slice(0, 80)}"`,
    ),
  );
  for (const finding of placeholderFindings) {
    pushBounded(rules.forbidPlaceholders ? errors : warnings, finding);
  }

  if (text) {
    const empty = emptyTables(text);
    if (empty > 0) {
      errors.push(`${empty} table${empty === 1 ? " has" : "s have"} no filled cells`);
    }
  }
  if (rules.forbidRunningFooter) {
    for (const finding of runningFooter(text)) pushBounded(errors, finding);
  }
  if (rules.forbidAiAttribution) {
    for (const finding of aiAttribution(text)) pushBounded(errors, finding);
  }

  return {
    ok: errors.length === 0,
    format,
    errors,
    warnings,
    stats: {
      words: countWords(text),
      tables: countDocumentTables(text, format),
      templateTags: tags.length,
    },
  };
}

/** What export compiles: text in one of the source formats, or a .docx template to fill. */
export type DocExportSource =
  | { kind: "text"; format: string; text: string }
  | { kind: "docx-template"; bytes: Uint8Array; variables: DocVariables };

export type DocExportTarget = "docx" | "pdf";

/** A check's verdict as the turn card and the tool result carry it. */
export type DocCheckVerdict = { ok: boolean; errors: string[]; warnings: string[] };

const EXTENSION_FORMAT: Record<string, string> = {
  md: "markdown",
  markdown: "markdown",
  typ: "typst",
  typst: "typst",
  html: "html",
  htm: "html",
  txt: "text",
  docx: "docx",
  xlsx: "xlsx",
  pptx: "pptx",
  pdf: "pdf",
};

export function documentExtensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : "";
}

/** The format a Drive file is written in, from its MIME type and, failing that, its extension. */
export function documentFormatOfFile(mimeType: string, name: string): string {
  const mime = mimeType.toLowerCase();
  if (mime === "application/pdf") return "pdf";
  if (mime === "text/markdown") return "markdown";
  if (mime === "text/html") return "html";
  for (const [format, formatMime] of Object.entries(OFFICE_MIME_BY_FORMAT)) {
    if (mime === formatMime) return format;
  }
  return EXTENSION_FORMAT[documentExtensionOf(name)] ?? "text";
}

export function isTextDocumentFormat(format: string): boolean {
  const normalized = normalizeFormat(format);
  return (
    normalized === "markdown" ||
    normalized === "typst" ||
    normalized === "html" ||
    normalized === "text"
  );
}

export function decodeDocumentText(bytes: Uint8Array): string {
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

export function withDocumentExtension(name: string, extension: string): string {
  const trimmed = name.trim().replace(/\.[a-z0-9]+$/i, "");
  return `${trimmed || "document"}.${extension}`;
}

/** The default filename: the document's first heading, or the template it came from. */
export function defaultDocumentName(
  text: string,
  extension: string,
  templateName?: string,
): string {
  const heading = text.match(/^\s*(?:#{1,6}|=+)\s+(.+)$/m)?.[1]?.trim();
  const stem = (heading || templateName || "document")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .slice(0, 80)
    .trim();
  return `${stem || "document"}.${extension}`;
}

/** Tag values a call sends: strings, numbers and booleans, keyed by tag name. */
export function parseDocumentVariables(raw: unknown): DocVariables | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new ClientError("BAD_REQUEST", "variables must be an object of tag values.");
  }
  const variables: DocVariables = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      variables[key] = value;
    }
  }
  return variables;
}

/** A call's rules over the template's own: it can add a rule, never relax one. */
export function parseDocumentRules(raw: unknown, base?: DocCheckRules): DocCheckRules {
  const rules: DocCheckRules = { ...base };
  if (raw === undefined || raw === null) return rules;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new ClientError("BAD_REQUEST", "rules must be an object of output rules.");
  }
  const source = raw as Record<string, unknown>;
  for (const key of ["forbidRunningFooter", "forbidAiAttribution", "forbidPlaceholders"] as const) {
    const value = source[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== "boolean") {
      throw new ClientError("BAD_REQUEST", `rules.${key} must be true or false.`);
    }
    rules[key] = value;
  }
  return rules;
}

export function parseDocumentEdits(raw: unknown): DocEdit[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new ClientError("BAD_REQUEST", "edits must be an array.");
  return raw.map((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new ClientError("BAD_REQUEST", `edits[${index}] must be an object.`);
    }
    const edit = entry as Record<string, unknown>;
    const op = edit.op;
    if (
      op !== "replace_section" &&
      op !== "insert_after_section" &&
      op !== "append_section" &&
      op !== "replace_text"
    ) {
      throw new ClientError(
        "BAD_REQUEST",
        `edits[${index}].op must be replace_section, insert_after_section, append_section or replace_text.`,
      );
    }
    return {
      op,
      ...(typeof edit.heading === "string" ? { heading: edit.heading } : {}),
      ...(typeof edit.find === "string" ? { find: edit.find } : {}),
      content: typeof edit.content === "string" ? edit.content : "",
    };
  });
}

/** What export compiles to: both files for `docx+pdf`, otherwise the default for the source. */
export function exportTargetsFor(format: string, source: DocExportSource): DocExportTarget[] {
  const requested = format.trim().toLowerCase();
  if (!requested) {
    const from = source.kind === "docx-template" ? "docx" : source.format;
    return [from === "typst" || from === "html" ? "pdf" : "docx"];
  }
  if (requested === "docx+pdf") return ["docx", "pdf"];
  if (requested === "docx" || requested === "pdf") return [requested];
  throw new ClientError("BAD_REQUEST", "export takes format docx, pdf or docx+pdf.");
}

/** The last JSON line `docutil check` prints, read as a verdict. */
export function parseDocutilVerdict(output: string): DocCheckVerdict {
  const line = output.trim().split("\n").filter(Boolean).pop() ?? "";
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return {
      ok: false,
      errors: [`docutil check printed no verdict: ${line.slice(0, 200)}`],
      warnings: [],
    };
  }
  if (!parsed || typeof parsed !== "object") {
    return { ok: false, errors: ["docutil check printed no verdict."], warnings: [] };
  }
  const verdict = parsed as { ok?: unknown; errors?: unknown; warnings?: unknown };
  const strings = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  return {
    ok: verdict.ok === true,
    errors: strings(verdict.errors),
    warnings: strings(verdict.warnings),
  };
}

/** Keeps a structural check that ran without the Computer beside the one docutil answered. */
export function mergeDocumentChecks(
  base: DocCheckResult,
  supplement?: DocCheckVerdict,
): DocCheckResult {
  if (!supplement) return base;
  const errors = [...new Set([...base.errors, ...supplement.errors])];
  const warnings = [...new Set([...base.warnings, ...supplement.warnings])];
  return { ...base, ok: errors.length === 0, errors, warnings };
}

/** What one document-mode call did to one document, as the end-of-turn card reads it. */
export type DocDocumentAction = "created" | "patched" | "exported" | "inspected" | "checked";

/** A file a call saved in Space Drive, as the tool result and the card name it. */
export type SavedDocument = {
  fileId: string;
  name: string;
  mimeType: string;
  size: number;
  version: number;
  contentUrl: string;
};

/** One document on the end-of-turn card. */
export type DocumentCardEntry = {
  fileId?: string;
  name: string;
  mimeType?: string;
  version?: number;
  pages?: number;
  size?: number;
  contentUrl?: string;
  action: DocDocumentAction;
};

export function checkSummary(check: DocCheckResult): DocCheckVerdict {
  return { ok: check.ok, errors: check.errors, warnings: check.warnings };
}

export function savedDocumentFields(saved: SavedDocument) {
  return {
    fileId: saved.fileId,
    name: saved.name,
    mimeType: saved.mimeType,
    version: saved.version,
    size: saved.size,
    contentUrl: saved.contentUrl,
  };
}

export function documentCardEntry(
  saved: SavedDocument,
  action: DocDocumentAction,
  pages?: number,
): DocumentCardEntry {
  return { ...savedDocumentFields(saved), ...(pages !== undefined ? { pages } : {}), action };
}
