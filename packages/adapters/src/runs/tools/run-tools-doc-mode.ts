import { createHash } from "node:crypto";
import type { SandboxProvider } from "@rakazo/adapter-kit";
import { ARTIFACT_DESCRIPTION_MAX_LENGTH, fileContentPath } from "@rakazo/contracts";
import { ClientError, normalizeFileSlug, slugifyFileName, validateDriveName } from "@rakazo/core";
import { extractOfficeDocumentText, isExtractableOfficeMimeType } from "@rakazo/core/documents";
import {
  ensureBotDriveFolder,
  LISTED_ARTIFACT,
  withResolvedArtifactVersion,
  withTransactionRetry,
} from "@rakazo/db";
import { bestEffort, getLogger } from "@rakazo/logging";
import { DOC_MODE } from "../../tools/doc-mode.tool-definition.js";
import type {
  DocCheckResult,
  DocCheckVerdict,
  DocDocumentAction,
  DocExportSource,
  DocExportTarget,
  DocumentCardEntry,
  DocVariables,
  SavedDocument,
} from "../../tools/doc-mode-engine.js";
import {
  checkDocumentContent,
  checkSummary,
  decodeDocumentText,
  defaultDocumentName,
  documentCardEntry,
  documentFormatOfFile,
  exportTargetsFor,
  fillTemplateText,
  inspectDocumentText,
  isTextDocumentFormat,
  mergeDocumentChecks,
  parseDocumentEdits,
  parseDocumentRules,
  parseDocumentVariables,
  parseDocutilVerdict,
  patchDocumentText,
  savedDocumentFields,
  withDocumentExtension,
} from "../../tools/doc-mode-engine.js";
import type { DocTemplate } from "../../tools/doc-templates.js";
import {
  deleteDocTemplate,
  findDocTemplate,
  listDocTemplates,
  parseDocTemplateInput,
  saveDocTemplate,
} from "../../tools/doc-templates.js";
import type { RunContext } from "../assembly/run-context.js";
import { extractPdfText } from "./extract-pdf-text.js";
import type { ToolCall, ToolHandlers } from "./run-tool-gate.js";
import { artifactGroupId } from "./run-tools-files.js";

/** One document-mode call, as the end-of-turn card reads it. */
export type DocModeTurnEvent = {
  action: DocDocumentAction;
  templateName?: string;
  documents: DocumentCardEntry[];
  check?: DocCheckVerdict;
};

export type DocModeTurnRecorder = (event: DocModeTurnEvent) => void;

const turnRecorders = new WeakMap<RunContext, DocModeTurnRecorder>();

/** Hands each finished document-mode action to the caller that renders the turn-end card. */
export function registerDocModeTurnRecorder(ctx: RunContext, recorder: DocModeTurnRecorder): void {
  turnRecorders.set(ctx, recorder);
}

function recordTurnEvent(ctx: RunContext, event: DocModeTurnEvent): void {
  const recorder = turnRecorders.get(ctx);
  if (!recorder) return;
  try {
    recorder(event);
  } catch (error) {
    getLogger().warn("doc mode turn event failed", { error });
  }
}

type DocContext = RunContext;

type DriveRow = {
  id: string;
  name: string;
  slug: string | null;
  description: string | null;
  mimeType: string;
  size: number;
  storageKey: string;
  folderId: string | null;
  version: number;
};

type DriveSource = {
  text: string;
  format: string;
  row: DriveRow;
  pages?: number;
  metadata?: Record<string, number>;
};

/** What one document action hands back: the tool result, and the card event for the turn. */
type ActionOutcome = { result: Record<string, unknown>; event?: DocModeTurnEvent };

const OUTPUT_MAX_BYTES = 50 * 1024 * 1024;
const COMMAND_TIMEOUT_MS = 180_000;
const WORK_DIR_SUFFIX_MAX = 40;

const TEXT_MIME_TYPE: Record<string, string> = {
  markdown: "text/markdown",
  typst: "text/plain",
  html: "text/html",
  text: "text/plain",
};

const FORMAT_MIME_TYPE: Record<string, string> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pdf: "application/pdf",
};

const DOCX_TEMPLATE_SCRIPT = `import json
import sys
from docxtpl import DocxTemplate

template, output, values_path = sys.argv[1], sys.argv[2], sys.argv[3]
with open(values_path, encoding="utf-8") as handle:
    values = json.load(handle)
document = DocxTemplate(template)
document.render(values)
document.save(output)
`;

/** A workspace-relative scratch directory, so every write and command maps to one place. */
function workDirFor(executionId: string): string {
  const suffix = executionId.replace(/[^a-zA-Z0-9-]/g, "").slice(0, WORK_DIR_SUFFIX_MAX);
  return `tmp/doc-mode-${suffix || "call"}`;
}

function textArg(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  return typeof value === "string" ? value : "";
}

function sandboxProvider(ctx: DocContext): SandboxProvider {
  if (!ctx.deps.sandbox) {
    throw new ClientError(
      "BAD_REQUEST",
      "Compiling DOCX or PDF needs the bot's Computer. Drafting, patching and checking a text document do not.",
    );
  }
  return ctx.deps.sandbox;
}

/** One command in the bot's Computer, with its output collected and its exit code kept. */
async function runSandboxCommand(
  ctx: DocContext,
  argv: string[],
  cwd: string,
  failOnError = true,
): Promise<{ code: number; stdout: string; stderr: string }> {
  const computer = await ctx.computer.get("tool", DOC_MODE);
  let stdout = "";
  let stderr = "";
  let code = -1;
  for await (const event of ctx.deps.sandbox.execute(
    computer,
    { argv, cwd, timeoutMs: COMMAND_TIMEOUT_MS },
    ctx.context,
  )) {
    if (event.type === "stdout") stdout += event.data;
    else if (event.type === "stderr") stderr += event.data;
    else code = event.code;
  }
  if (failOnError && code !== 0) {
    const detail = stderr.trim().slice(0, 600) || `exit ${code}`;
    throw new ClientError("BAD_REQUEST", `${argv[0]} failed on the Computer: ${detail}`);
  }
  return { code, stdout, stderr };
}

async function writeSandboxFile(
  ctx: DocContext,
  path: string,
  content: string | Uint8Array,
): Promise<void> {
  const computer = await ctx.computer.get("tool", DOC_MODE);
  const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
  await ctx.deps.sandbox.writeFile(computer, { path, content: bytes }, ctx.context);
}

async function readSandboxFile(ctx: DocContext, path: string): Promise<Uint8Array> {
  const computer = await ctx.computer.get("tool", DOC_MODE);
  return ctx.deps.sandbox.readFile(computer, path, ctx.context, { maxBytes: OUTPUT_MAX_BYTES });
}

/** Removes a temp directory the Computer never needs again; the call goes on if it cannot. */
async function removeSandboxDir(ctx: DocContext, dir: string): Promise<void> {
  await bestEffort(
    "doc_mode remove temp dir",
    runSandboxCommand(ctx, ["rm", "-rf", "--", dir], ".", false),
  );
}

async function runDocutilCheck(
  ctx: DocContext,
  path: string,
  cwd: string,
): Promise<DocCheckVerdict> {
  const result = await runSandboxCommand(ctx, ["docutil", "check", path], cwd, false);
  return parseDocutilVerdict(result.stdout);
}

async function findDriveRow(ctx: DocContext, fileId: string): Promise<DriveRow> {
  if (!fileId.trim()) {
    throw new ClientError("BAD_REQUEST", "This call needs the document's file_id.");
  }
  const row = await ctx.deps.prisma.artifact.findFirst({
    where: { id: fileId.trim(), spaceId: ctx.run.spaceId, trashedAt: null, ...LISTED_ARTIFACT },
    select: {
      id: true,
      name: true,
      slug: true,
      description: true,
      mimeType: true,
      size: true,
      storageKey: true,
      folderId: true,
      version: true,
    },
  });
  if (!row) throw new ClientError("NOT_FOUND", "That document is not in this Space's Drive.");
  return row;
}

async function driveBytes(ctx: DocContext, row: DriveRow): Promise<Uint8Array> {
  if (!ctx.deps.artifacts) {
    throw new ClientError("SERVICE_UNAVAILABLE", "Space Drive storage is unavailable right now.");
  }
  return ctx.deps.artifacts.get(row.storageKey, ctx.context);
}

/** The text of a Drive document, extracted when the file is a PDF or an Office document. */
async function driveSource(ctx: DocContext, row: DriveRow): Promise<DriveSource> {
  const format = documentFormatOfFile(row.mimeType, row.name);
  const bytes = await driveBytes(ctx, row);
  if (format === "pdf") {
    const pdf = await extractPdfText(bytes);
    if (!pdf) {
      throw new ClientError(
        "BAD_REQUEST",
        "That PDF has no readable text; render its pages on the Computer to check it by eye.",
      );
    }
    return { text: pdf.text, format, row, pages: pdf.pages };
  }
  if (isExtractableOfficeMimeType(row.mimeType)) {
    const office = extractOfficeDocumentText(bytes, row.mimeType);
    if (!office) {
      throw new ClientError(
        "BAD_REQUEST",
        `That .${format} file is not readable as an OOXML document.`,
      );
    }
    return { text: office.text, format, row, metadata: office.metadata };
  }
  return { text: decodeDocumentText(bytes), format, row };
}

/** The Space Drive folder a document is saved in: the one asked for, or the bot's own. */
async function documentFolder(
  ctx: DocContext,
  explicit: string | undefined,
): Promise<string | null> {
  if (!ctx.deps.artifacts) {
    throw new ClientError("SERVICE_UNAVAILABLE", "Space Drive storage is unavailable right now.");
  }
  if (explicit) {
    const folder = await ctx.deps.prisma.fileFolder.findFirst({
      where: { id: explicit, spaceId: ctx.run.spaceId, trashedAt: null },
      select: { id: true },
    });
    if (!folder) throw new ClientError("NOT_FOUND", "That Drive folder is not in this Space.");
    return folder.id;
  }
  return ensureBotDriveFolder(ctx.deps.prisma, {
    spaceId: ctx.run.spaceId,
    userId: ctx.run.userId,
    botId: ctx.bot.id,
    botName: ctx.bot.name,
  });
}

/** Saves the bytes as the next version of that name in that folder, and signals the Space. */
async function persistDocument(
  ctx: DocContext,
  input: {
    name: string;
    mimeType: string;
    bytes: Uint8Array;
    description?: string;
    slug?: string;
    folderId: string | null;
  },
): Promise<SavedDocument> {
  const { deps, run, bot, context } = ctx;
  if (!deps.artifacts) {
    throw new ClientError("SERVICE_UNAVAILABLE", "Space Drive storage is unavailable right now.");
  }
  let name: string;
  try {
    name = validateDriveName(input.name);
  } catch {
    throw new ClientError("BAD_REQUEST", "That file name cannot be saved in Space Drive.");
  }
  let slug: string;
  try {
    slug = input.slug ? normalizeFileSlug(input.slug) : slugifyFileName(name);
  } catch {
    throw new ClientError("BAD_REQUEST", "That slug is not a valid Drive slug.");
  }
  const description = input.description
    ? input.description.trim().slice(0, ARTIFACT_DESCRIPTION_MAX_LENGTH)
    : null;
  const groupId = await artifactGroupId(ctx);
  const hash = createHash("sha256").update(input.bytes).digest("hex");
  const stored = await deps.artifacts.put(
    { name, mimeType: input.mimeType, bytes: input.bytes },
    context,
  );
  let row: { id: string; name: string; mimeType: string; size: number; version: number };
  try {
    row = await withTransactionRetry(() =>
      withResolvedArtifactVersion(
        deps.prisma,
        { spaceId: run.spaceId, folderId: input.folderId, botId: bot.id, groupId, name },
        (tx, { rootArtifactId, version }) =>
          tx.artifact.create({
            data: {
              spaceId: run.spaceId,
              userId: run.userId,
              botId: bot.id,
              groupId,
              folderId: input.folderId,
              runId: run.id,
              source: "bot",
              name,
              slug,
              description,
              mimeType: input.mimeType,
              size: input.bytes.byteLength,
              hash,
              storageKey: stored.id,
              rootArtifactId,
              version,
            },
          }),
      ),
    );
  } catch (error) {
    await bestEffort("doc_mode cleanup orphan blob", deps.artifacts.remove(stored.id, context));
    throw error;
  }
  await bestEffort(
    "doc_mode space change",
    Promise.resolve(deps.events.publishSpaceChange?.(run.spaceId, "files")),
  );
  return {
    fileId: row.id,
    name: row.name,
    mimeType: row.mimeType,
    size: row.size,
    version: row.version,
    contentUrl: fileContentPath(row.id),
  };
}

async function templateArg(
  ctx: DocContext,
  args: Record<string, unknown>,
): Promise<DocTemplate | undefined> {
  const name = textArg(args, "template_name").trim();
  if (!name) return undefined;
  const template = await findDocTemplate(ctx.deps.prisma, ctx.run.spaceId, name);
  if (!template) {
    throw new ClientError(
      "NOT_FOUND",
      `No saved template named "${name}". Call template_list to see the ones this Space has.`,
    );
  }
  return template;
}

async function templateExportSource(
  ctx: DocContext,
  template: DocTemplate,
  variables: DocVariables,
): Promise<DocExportSource> {
  if (template.format === "docx") {
    if (!template.sourceArtifactId) {
      throw new ClientError("BAD_REQUEST", `The template "${template.name}" has no .docx file.`);
    }
    const row = await findDriveRow(ctx, template.sourceArtifactId);
    return { kind: "docx-template", bytes: await driveBytes(ctx, row), variables };
  }
  if (!isTextDocumentFormat(template.format)) {
    throw new ClientError(
      "BAD_REQUEST",
      `The template "${template.name}" is a ${template.format}, which export cannot fill as text.`,
    );
  }
  return {
    kind: "text",
    format: template.format,
    text: fillTemplateText(template.content ?? "", variables).content,
  };
}

async function renderTextExport(
  ctx: DocContext,
  workDir: string,
  source: { format: string; text: string },
  target: DocExportTarget,
): Promise<Uint8Array> {
  const format = source.format;
  if (!isTextDocumentFormat(format)) {
    throw new ClientError(
      "BAD_REQUEST",
      `${format} has no text source to compile; export reads markdown, typst or html.`,
    );
  }
  if (format === "typst" && target === "docx") {
    throw new ClientError(
      "BAD_REQUEST",
      "Typst compiles to PDF. Write the document in markdown or HTML for a DOCX.",
    );
  }
  const extension = format === "typst" ? "typ" : format === "html" ? "html" : "md";
  const input = `${workDir}/source.${extension}`;
  const output = `${workDir}/export.${target}`;
  await writeSandboxFile(ctx, input, source.text);
  if (target === "docx") {
    await runSandboxCommand(ctx, ["pandoc", input, "-o", output], workDir);
  } else if (format === "typst") {
    await runSandboxCommand(ctx, ["typst", "compile", input, output], workDir);
  } else if (format === "html") {
    await runSandboxCommand(ctx, ["docutil", "html2pdf", input, output], workDir);
  } else {
    const html = `${workDir}/export.html`;
    await runSandboxCommand(ctx, ["pandoc", input, "-o", html, "--standalone"], workDir);
    await runSandboxCommand(ctx, ["docutil", "html2pdf", html, output], workDir);
  }
  return readSandboxFile(ctx, output);
}

async function renderDocxTemplate(
  ctx: DocContext,
  workDir: string,
  bytes: Uint8Array,
  variables: DocVariables,
  target: DocExportTarget,
): Promise<{ bytes: Uint8Array; warnings: string[] }> {
  const template = `${workDir}/template.docx`;
  const values = `${workDir}/values.json`;
  const rendered = `${workDir}/rendered.docx`;
  const script = `${workDir}/render.py`;
  await writeSandboxFile(ctx, template, bytes);
  await writeSandboxFile(ctx, values, JSON.stringify(variables));
  await writeSandboxFile(ctx, script, DOCX_TEMPLATE_SCRIPT);
  await runSandboxCommand(ctx, ["python3", script, template, rendered, values], workDir);
  if (target === "docx") return { bytes: await readSandboxFile(ctx, rendered), warnings: [] };
  const markdown = `${workDir}/rendered.md`;
  const html = `${workDir}/export.html`;
  const pdf = `${workDir}/export.pdf`;
  await runSandboxCommand(ctx, ["docutil", "to-markdown", rendered, "-o", markdown], workDir);
  await runSandboxCommand(ctx, ["pandoc", markdown, "-o", html, "--standalone"], workDir);
  await runSandboxCommand(ctx, ["docutil", "html2pdf", html, pdf], workDir);
  return {
    bytes: await readSandboxFile(ctx, pdf),
    warnings: [
      "The PDF was re-flowed from the .docx text, so its letterhead and layout differ from the template.",
    ],
  };
}

async function renderExport(
  ctx: DocContext,
  workDir: string,
  source: DocExportSource,
  target: DocExportTarget,
): Promise<{ bytes: Uint8Array; warnings: string[] }> {
  if (source.kind === "docx-template") {
    return renderDocxTemplate(ctx, workDir, source.bytes, source.variables, target);
  }
  return { bytes: await renderTextExport(ctx, workDir, source, target), warnings: [] };
}

async function inspectAction(ctx: DocContext, call: ToolCall): Promise<ActionOutcome> {
  const content = textArg(call.args, "content");
  const source = content.trim()
    ? {
        text: content,
        format: (textArg(call.args, "format") || "markdown").toLowerCase(),
        name: "inline content",
      }
    : await (async () => {
        const row = await findDriveRow(ctx, textArg(call.args, "file_id"));
        const drive = await driveSource(ctx, row);
        return {
          text: drive.text,
          format: drive.format,
          name: row.name,
          fileId: row.id,
          mimeType: row.mimeType,
          ...(drive.pages !== undefined ? { pages: drive.pages } : {}),
          ...(drive.metadata ? { metadata: drive.metadata } : {}),
        };
      })();
  const outline = inspectDocumentText(source.text, source.format);
  return {
    result: { ok: true, name: source.name, format: source.format, ...outline },
    event: {
      action: "inspected",
      documents: [
        {
          ...("fileId" in source && source.fileId ? { fileId: source.fileId } : {}),
          name: source.name,
          ...("mimeType" in source && source.mimeType ? { mimeType: source.mimeType } : {}),
          action: "inspected",
        },
      ],
    },
  };
}

async function createAction(ctx: DocContext, call: ToolCall): Promise<ActionOutcome> {
  const args = call.args;
  const template = await templateArg(ctx, args);
  if (template?.format === "docx") {
    throw new ClientError(
      "BAD_REQUEST",
      `"${template.name}" is a .docx template: call export with template_name to fill it into a DOCX.`,
    );
  }
  const variables = parseDocumentVariables(args.variables) ?? {};
  const rules = parseDocumentRules(args.rules, template?.rules);
  const format = (textArg(args, "format") || template?.format || "markdown").toLowerCase();
  if (!isTextDocumentFormat(format)) {
    throw new ClientError(
      "BAD_REQUEST",
      "create saves a text document; give format markdown, typst or html, then call export for DOCX or PDF.",
    );
  }
  const filled = template
    ? fillTemplateText(template.content ?? "", variables)
    : { content: textArg(args, "content"), missingTags: [] as string[] };
  if (!filled.content.trim()) {
    throw new ClientError("BAD_REQUEST", "The document has no text: give content or a template.");
  }
  const check =
    args.run_check === false
      ? undefined
      : checkDocumentContent({ text: filled.content, format, rules });
  const extension = format === "markdown" ? "md" : format === "typst" ? "typ" : format;
  const saved = await persistDocument(ctx, {
    name: withDocumentExtension(
      textArg(args, "name") || defaultDocumentName(filled.content, extension, template?.name),
      extension,
    ),
    mimeType: TEXT_MIME_TYPE[format] ?? "text/plain",
    bytes: new TextEncoder().encode(filled.content),
    description: textArg(args, "description") || template?.description || undefined,
    slug: textArg(args, "slug") || undefined,
    folderId: await documentFolder(ctx, textArg(args, "folder_id") || undefined),
  });
  return {
    result: {
      ok: check?.ok ?? true,
      ...savedDocumentFields(saved),
      ...(template ? { templateName: template.name } : {}),
      ...(filled.missingTags.length ? { missingVariables: filled.missingTags } : {}),
      ...(check ? { check: checkSummary(check) } : {}),
    },
    event: {
      action: "created",
      ...(template ? { templateName: template.name } : {}),
      documents: [documentCardEntry(saved, "created")],
      ...(check ? { check: checkSummary(check) } : {}),
    },
  };
}

async function patchAction(ctx: DocContext, call: ToolCall): Promise<ActionOutcome> {
  const args = call.args;
  const row = await findDriveRow(ctx, textArg(args, "file_id"));
  const source = await driveSource(ctx, row);
  if (!isTextDocumentFormat(source.format)) {
    throw new ClientError(
      "BAD_REQUEST",
      `patch edits text. Export a new ${source.format.toUpperCase()} instead.`,
    );
  }
  const patched = patchDocumentText(
    source.text,
    parseDocumentEdits(args.edits),
    parseDocumentVariables(args.variables),
  );
  const check =
    args.run_check === false
      ? undefined
      : checkDocumentContent({
          text: patched.content,
          format: source.format,
          rules: parseDocumentRules(args.rules),
        });
  const saved = await persistDocument(ctx, {
    name: row.name,
    mimeType: row.mimeType,
    bytes: new TextEncoder().encode(patched.content),
    description: row.description ?? undefined,
    slug: row.slug ?? undefined,
    folderId: row.folderId,
  });
  return {
    result: {
      ok: check?.ok ?? true,
      ...savedDocumentFields(saved),
      appliedCount: patched.appliedCount,
      ...(patched.warnings.length ? { warnings: patched.warnings } : {}),
      ...(check ? { check: checkSummary(check) } : {}),
    },
    event: {
      action: "patched",
      documents: [documentCardEntry(saved, "patched")],
      ...(check ? { check: checkSummary(check) } : {}),
    },
  };
}

async function checkAction(ctx: DocContext, call: ToolCall): Promise<ActionOutcome> {
  const args = call.args;
  const rules = parseDocumentRules(args.rules);
  const fileId = textArg(args, "file_id");
  const inline = textArg(args, "content");
  let check: DocCheckResult;
  let document: DocModeTurnEvent["documents"][number];

  if (fileId.trim()) {
    const row = await findDriveRow(ctx, fileId);
    const format = documentFormatOfFile(row.mimeType, row.name);
    const bytes = await driveBytes(ctx, row);
    const text = isTextDocumentFormat(format)
      ? decodeDocumentText(bytes)
      : format === "pdf"
        ? (await extractPdfText(bytes))?.text
        : undefined;
    check = checkDocumentContent({
      ...(text !== undefined ? { text } : {}),
      ...(text === undefined ? { bytes } : {}),
      format,
      rules,
    });
    if (!isTextDocumentFormat(format)) {
      if (ctx.deps.sandbox) {
        const workDir = workDirFor(call.executionId);
        const path = `${workDir}/${row.name}`;
        await writeSandboxFile(ctx, path, bytes);
        check = mergeDocumentChecks(check, await runDocutilCheck(ctx, path, workDir));
        await removeSandboxDir(ctx, workDir);
      } else {
        check = {
          ...check,
          warnings: [
            ...check.warnings,
            "docutil check needs the bot's Computer; this check read only the file's own structure.",
          ],
        };
      }
    }
    document = {
      fileId: row.id,
      name: row.name,
      mimeType: row.mimeType,
      version: row.version,
      size: row.size,
      contentUrl: fileContentPath(row.id),
      action: "checked",
    };
  } else if (inline.trim()) {
    check = checkDocumentContent({
      text: inline,
      format: (textArg(args, "format") || "markdown").toLowerCase(),
      rules,
    });
    document = { name: "inline content", action: "checked" };
  } else {
    throw new ClientError(
      "BAD_REQUEST",
      "check needs the document's content or its Drive file_id.",
    );
  }

  return {
    result: { ...check },
    event: { action: "checked", documents: [document], check: checkSummary(check) },
  };
}

async function exportAction(ctx: DocContext, call: ToolCall): Promise<ActionOutcome> {
  const args = call.args;
  sandboxProvider(ctx);
  const template = await templateArg(ctx, args);
  const variables = parseDocumentVariables(args.variables) ?? {};
  const rules = parseDocumentRules(args.rules, template?.rules);
  const folderId = await documentFolder(ctx, textArg(args, "folder_id") || undefined);
  const workDir = workDirFor(call.executionId);
  const inline = textArg(args, "content");
  // Inline text names its source format when it gives one; any other value is the export target
  // of markdown text, since a document's source format cannot also be `docx+pdf`.
  const asked = textArg(args, "format").trim().toLowerCase();
  const inlineFormat = isTextDocumentFormat(asked) ? asked : "markdown";
  let source: DocExportSource;
  if (template) {
    source = await templateExportSource(ctx, template, variables);
  } else if (inline.trim()) {
    source = {
      kind: "text",
      format: inlineFormat,
      text: fillTemplateText(inline, variables).content,
    };
  } else {
    const fileId = textArg(args, "file_id");
    if (!fileId.trim()) {
      throw new ClientError(
        "BAD_REQUEST",
        "export needs the document's content, its Space Drive file_id, or a template_name.",
      );
    }
    const drive = await driveSource(ctx, await findDriveRow(ctx, fileId));
    if (!isTextDocumentFormat(drive.format)) {
      throw new ClientError(
        "BAD_REQUEST",
        `export compiles text; a ${drive.format} file is already in Space Drive.`,
      );
    }
    source = { kind: "text", format: drive.format, text: drive.text };
  }

  const targets = exportTargetsFor(isTextDocumentFormat(asked) ? "" : asked, source);
  const requested = textArg(args, "name").trim();
  const description = textArg(args, "description") || template?.description || undefined;
  const saved: Array<{ document: SavedDocument; target: DocExportTarget; pages?: number }> = [];
  const warnings: string[] = [];
  const checks: DocCheckResult[] = [];
  for (const target of targets) {
    const rendered = await renderExport(ctx, workDir, source, target);
    warnings.push(...rendered.warnings);
    const pdf = target === "pdf" ? await extractPdfText(rendered.bytes) : null;
    if (args.run_check !== false) {
      const base = checkDocumentContent({
        ...(pdf ? { text: pdf.text } : { bytes: rendered.bytes }),
        format: target,
        rules,
      });
      checks.push(
        mergeDocumentChecks(
          base,
          await runDocutilCheck(ctx, `${workDir}/export.${target}`, workDir),
        ),
      );
    }
    saved.push({
      document: await persistDocument(ctx, {
        name: withDocumentExtension(
          requested || defaultDocumentName("", target, template?.name),
          target,
        ),
        mimeType: FORMAT_MIME_TYPE[target] ?? "application/octet-stream",
        bytes: rendered.bytes,
        description,
        slug: textArg(args, "slug") || undefined,
        folderId,
      }),
      target,
      ...(pdf ? { pages: pdf.pages } : {}),
    });
  }
  await removeSandboxDir(ctx, workDir);

  const merged: DocCheckResult | undefined = checks.length
    ? {
        ok: checks.every((entry) => entry.ok),
        format: checks.map((entry) => entry.format).join("+"),
        errors: [...new Set(checks.flatMap((entry) => entry.errors))],
        warnings: [...new Set([...checks.flatMap((entry) => entry.warnings), ...warnings])],
        stats: {
          words: Math.max(...checks.map((entry) => entry.stats.words)),
          tables: Math.max(...checks.map((entry) => entry.stats.tables)),
          templateTags: Math.max(...checks.map((entry) => entry.stats.templateTags)),
        },
      }
    : undefined;
  return {
    result: {
      ok: merged?.ok ?? true,
      files: saved.map(({ document, target, pages }) => ({
        ...savedDocumentFields(document),
        format: target,
        ...(pages !== undefined ? { pages } : {}),
      })),
      ...(merged ? { check: checkSummary(merged) } : {}),
    },
    event: {
      action: "exported",
      ...(template ? { templateName: template.name } : {}),
      documents: saved.map(({ document, pages }) => documentCardEntry(document, "exported", pages)),
      ...(merged ? { check: checkSummary(merged) } : {}),
    },
  };
}

async function templateAction(ctx: DocContext, args: Record<string, unknown>): Promise<unknown> {
  const action = textArg(args, "action");
  const prisma = ctx.deps.prisma;
  if (action === "template_list") {
    return { ok: true, templates: await listDocTemplates(prisma, ctx.run.spaceId) };
  }
  const name = textArg(args, "name").trim();
  if (!name) throw new ClientError("BAD_REQUEST", "This call needs the template's name.");
  if (action === "template_get") {
    const template = await findDocTemplate(prisma, ctx.run.spaceId, name);
    if (!template) throw new ClientError("NOT_FOUND", `No saved template named "${name}".`);
    return { ok: true, template };
  }
  if (action === "template_delete") {
    if (!(await deleteDocTemplate(prisma, ctx.run.spaceId, name))) {
      throw new ClientError("NOT_FOUND", `No saved template named "${name}".`);
    }
    return { ok: true, name, deleted: true };
  }
  const parsed = parseDocTemplateInput(args);
  if ("error" in parsed) throw new ClientError("BAD_REQUEST", parsed.error);
  if (parsed.template.format === "docx") {
    const row = await findDriveRow(ctx, parsed.template.sourceArtifactId ?? "");
    if (documentFormatOfFile(row.mimeType, row.name) !== "docx") {
      throw new ClientError("BAD_REQUEST", "source_artifact_id must be a .docx file.");
    }
  }
  const stored = await saveDocTemplate(prisma, ctx.run.spaceId, parsed.template, ctx.run.userId);
  if ("error" in stored) throw new ClientError("BAD_REQUEST", stored.error);
  return { ok: true, name: parsed.template.name, updated: stored.updated };
}

const DOCUMENT_ACTIONS = {
  create: createAction,
  patch: patchAction,
  check: checkAction,
  export: exportAction,
};

async function runAction(ctx: DocContext, call: ToolCall): Promise<unknown> {
  const action = textArg(call.args, "action");
  if (action.startsWith("template_")) return call.finish(await templateAction(ctx, call.args));
  const handler =
    action === "inspect"
      ? inspectAction
      : DOCUMENT_ACTIONS[action as keyof typeof DOCUMENT_ACTIONS];
  if (handler) {
    const outcome = await handler(ctx, call);
    if (outcome.event) recordTurnEvent(ctx, outcome.event);
    return call.finish(outcome.result);
  }
  throw new ClientError(
    "BAD_REQUEST",
    `"${action || "no action"}" is not a doc_mode action. Use inspect, create, patch, check, export or a template action.`,
  );
}

/** Document mode's one tool: drafting, patching, checking, exporting and templates. */
export const docModeTools: ToolHandlers = {
  async [DOC_MODE](ctx, call) {
    try {
      return await runAction(ctx, call);
    } catch (error) {
      if (error instanceof ClientError) return call.finish({ error: error.message });
      throw error;
    }
  },
};
