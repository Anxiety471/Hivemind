import { crc32 } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import type { RunContext } from "../assembly/run-context.js";
import type { DocModeTurnObservation } from "../lifecycle/mode-turn-end.js";
import {
  buildModeTurnEndBlocks,
  createModeTurnState,
  recordDocModeTurn,
} from "../lifecycle/mode-turn-end.js";
import type { ToolCall } from "./run-tool-gate.js";
import type { DocModeTurnEvent } from "./run-tools-doc-mode.js";
import { docModeTools, registerDocModeTurnRecorder } from "./run-tools-doc-mode.js";

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const PDF_MIME = "application/pdf";
const MARKDOWN_MIME = "text/markdown";

/** A stored-entry ZIP, written here so a .docx fixture needs no ZIP library. */
function zipStore(files: Record<string, string>): Uint8Array {
  const entries: Buffer[] = [];
  const records: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = Buffer.from(content, "utf8");
    const nameBytes = Buffer.from(name, "utf8");
    const crc = crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(raw.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    entries.push(Buffer.concat([local, nameBytes, raw]));
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(20, 4);
    record.writeUInt16LE(20, 6);
    record.writeUInt16LE(0, 10);
    record.writeUInt32LE(crc, 16);
    record.writeUInt32LE(raw.length, 20);
    record.writeUInt32LE(raw.length, 24);
    record.writeUInt16LE(nameBytes.length, 28);
    record.writeUInt32LE(offset, 42);
    records.push(Buffer.concat([record, nameBytes]));
    offset += entries[entries.length - 1]!.length;
  }
  const central = Buffer.concat(records);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...entries, central, end]));
}

const DOCX_BYTES = zipStore({
  "word/document.xml": [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>',
    "<w:p><w:r><w:t>Quarterly report</w:t></w:r></w:p>",
    "<w:p><w:r><w:t>TODO: numbers</w:t></w:r></w:p>",
    "</w:body></w:document>",
  ].join(""),
});

/** One page of text, so the PDF extractor reads a real document. */
const PDF_BYTES = new TextEncoder().encode(
  [
    "%PDF-1.4",
    "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj",
    "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj",
    "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Resources<</Font<</F1 5 0 R>>>>/Contents 4 0 R>>endobj",
    "4 0 obj<</Length 44>>stream",
    "BT /F1 12 Tf 72 720 Td (Hello export) Tj ET",
    "endstream",
    "endobj",
    "5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj",
    "trailer<</Root 1 0 R/Size 6>>",
    "%%EOF",
  ].join("\n"),
);

const REPORT = [
  "# Quarterly Report",
  "",
  "Revenue grew in every region.",
  "",
  "## Findings",
  "",
  "Old body.",
  "",
  "## Next Steps",
  "",
  "Ship the fix.",
].join("\n");

type FileRow = {
  id: string;
  name: string;
  mimeType: string;
  bytes: Uint8Array;
  version?: number;
  slug?: string | null;
  description?: string | null;
  folderId?: string | null;
};

type TemplateRow = {
  id: string;
  spaceId: string;
  name: string;
  description: string;
  format: string;
  content: string | null;
  sourceArtifactId: string | null;
  variables: unknown;
  rules: unknown;
};

type Verdict = { ok: boolean; errors: string[]; warnings: string[] };

type CtxOptions = {
  sandbox?: boolean;
  files?: FileRow[];
  templates?: TemplateRow[];
  verdict?: Verdict;
};

function makeCall(action: string, args: Record<string, unknown> = {}): ToolCall {
  return {
    name: "doc_mode",
    args: { action, ...args },
    executionId: "exec-1",
    finish: (result: unknown) => result,
  } as unknown as ToolCall;
}

function makeCtx(options: CtxOptions = {}) {
  const files = new Map((options.files ?? []).map((file) => [file.id, file]));
  const templates = new Map((options.templates ?? []).map((row) => [row.name, { ...row }]));
  /** Prisma's JSON-null sentinels are SQL NULL in the table, so a read sees null. */
  const storedJson = (value: unknown): unknown =>
    value === null || value === undefined
      ? null
      : typeof value === "object" && String(value).endsWith("JsonNull")
        ? null
        : value;
  const created: Array<Record<string, unknown>> = [];
  const put: Array<{ name: string; mimeType: string; text: string }> = [];
  const runs: string[][] = [];
  const written = new Map<string, Uint8Array>();
  const verdict = options.verdict ?? { ok: true, errors: [], warnings: [] };
  let nextId = 10;

  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ lock: "1" }]),
    artifact: {
      findFirst: vi.fn(
        async ({ where }: { where: { name: { equals: string } } }): Promise<unknown> => {
          const previous = [...files.values()].find(
            (file) => file.name.toLowerCase() === where.name.equals.toLowerCase(),
          );
          if (!previous) return null;
          return { id: previous.id, rootArtifactId: null, version: previous.version ?? 1 };
        },
      ),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        created.push(data);
        return {
          id: `file-${nextId++}`,
          name: data.name,
          mimeType: data.mimeType,
          size: data.size,
          version: data.version,
        };
      }),
    },
  };

  const prisma = {
    artifact: {
      findFirst: vi.fn(async ({ where }: { where: { id: string } }): Promise<unknown> => {
        const file = files.get(where.id);
        if (!file) return null;
        return {
          id: file.id,
          name: file.name,
          slug: file.slug ?? null,
          description: file.description ?? null,
          mimeType: file.mimeType,
          size: file.bytes.byteLength,
          storageKey: `blob-${file.id}`,
          folderId: file.folderId ?? null,
          version: file.version ?? 1,
        };
      }),
    },
    fileFolder: { findFirst: vi.fn().mockResolvedValue({ id: "folder-1" }) },
    docTemplate: {
      findMany: vi.fn(async ({ where }: { where: { spaceId: string } }) =>
        [...templates.values()].filter((row) => row.spaceId === where.spaceId),
      ),
      findUnique: vi.fn(
        async ({ where }: { where: { spaceId_name: { spaceId: string; name: string } } }) => {
          const row = templates.get(where.spaceId_name.name);
          if (!row || row.spaceId !== where.spaceId_name.spaceId) return null;
          return { ...row };
        },
      ),
      count: vi.fn(
        async ({ where }: { where: { spaceId: string } }) =>
          [...templates.values()].filter((row) => row.spaceId === where.spaceId).length,
      ),
      upsert: vi.fn(
        async ({
          where,
          create,
          update,
        }: {
          where: { spaceId_name: { name: string } };
          create: Partial<TemplateRow>;
          update: Partial<TemplateRow>;
        }) => {
          const existing = templates.get(where.spaceId_name.name);
          const merged = existing
            ? { ...existing, ...update }
            : ({ id: `tpl-${templates.size + 1}`, ...create } as TemplateRow);
          const row = {
            ...merged,
            variables: storedJson(merged.variables),
            rules: storedJson(merged.rules),
          } as TemplateRow;
          templates.set(where.spaceId_name.name, row);
          return row;
        },
      ),
      deleteMany: vi.fn(async ({ where }: { where: { name: string } }) => ({
        count: templates.delete(where.name) ? 1 : 0,
      })),
    },
    $transaction: vi.fn(async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)),
  };

  const artifacts = {
    get: vi.fn(async (storageKey: string) => {
      const id = storageKey.replace(/^blob-/, "");
      return files.get(id)?.bytes ?? new Uint8Array();
    }),
    put: vi.fn(async (input: { name: string; mimeType: string; bytes: Uint8Array }) => {
      put.push({
        name: input.name,
        mimeType: input.mimeType,
        text: new TextDecoder().decode(input.bytes),
      });
      return { id: `blob-${input.name}`, hash: "hash" };
    }),
    remove: vi.fn().mockResolvedValue(undefined),
  };

  const sandbox = {
    writeFile: vi.fn(async (_computer: unknown, input: { path: string; content: Uint8Array }) => {
      written.set(input.path, input.content);
    }),
    readFile: vi.fn(async (_computer: unknown, path: string) =>
      path.endsWith(".pdf") ? PDF_BYTES : DOCX_BYTES,
    ),
    execute: vi.fn((_computer: unknown, input: { argv: string[] }) => {
      runs.push(input.argv);
      const stdout =
        input.argv[0] === "docutil" && input.argv[1] === "check"
          ? `${JSON.stringify(verdict)}\n`
          : "";
      return (async function* () {
        if (stdout) yield { type: "stdout", data: stdout };
        yield { type: "exit", code: 0 };
      })();
    }),
  };

  const deps: Record<string, unknown> = {
    prisma,
    artifacts,
    events: { publishSpaceChange: vi.fn() },
  };
  if (options.sandbox !== false) deps.sandbox = sandbox;
  const ctx = {
    run: { id: "run-1", spaceId: "space-1", userId: "user-1" },
    bot: { id: "bot-1", name: "Analyst" },
    thread: { id: "thread-1", groupId: null },
    source: {},
    secrets: [],
    context: { signal: new AbortController().signal },
    computer: { get: vi.fn().mockResolvedValue({ id: "computer-1", kind: "host" }) },
    deps,
  } as unknown as RunContext;
  return { ctx, prisma, artifacts, sandbox, created, put, runs, written, templates };
}

async function call(
  ctx: RunContext,
  action: string,
  args: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  return (await docModeTools.doc_mode!(ctx, makeCall(action, args))) as Record<string, unknown>;
}

function markdownFile(id = "file-1", name = "notes.md", version = 1): FileRow {
  return {
    id,
    name,
    mimeType: MARKDOWN_MIME,
    bytes: new TextEncoder().encode(REPORT),
    version,
  };
}

function docxFile(id = "file-docx", name = "memo.docx", version = 1): FileRow {
  return { id, name, mimeType: DOCX_MIME, bytes: DOCX_BYTES, version };
}

function templateRow(overrides: Partial<TemplateRow> = {}): TemplateRow {
  return {
    id: "tpl-1",
    spaceId: "space-1",
    name: "invoice",
    description: "Monthly invoice.",
    format: "markdown",
    content: "# Invoice {{number}}\n\nFor {{client}}.",
    sourceArtifactId: null,
    variables: null,
    rules: null,
    ...overrides,
  };
}

describe("doc mode inspect", () => {
  it("outlines inline content and records the turn event", async () => {
    const { ctx } = makeCtx();
    const events: DocModeTurnObservation[] = [];
    registerDocModeTurnRecorder(ctx, (event) => events.push(event));

    const result = await call(ctx, "inspect", { content: REPORT });

    expect(result).toMatchObject({ ok: true, name: "inline content", format: "markdown" });
    expect(result.headings).toEqual([
      { level: 1, text: "Quarterly Report", line: 1 },
      { level: 2, text: "Findings", line: 5 },
      { level: 2, text: "Next Steps", line: 9 },
    ]);
    expect(result.wordCount).toBeGreaterThan(10);
    expect(events).toEqual([
      { action: "inspected", documents: [{ name: "inline content", action: "inspected" }] },
    ]);
  });

  it("reads a Drive document", async () => {
    const { ctx, prisma } = makeCtx({ files: [markdownFile()] });

    const result = await call(ctx, "inspect", { file_id: "file-1" });

    expect(result).toMatchObject({ ok: true, name: "notes.md", format: "markdown" });
    expect(prisma.artifact.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "file-1", spaceId: "space-1", trashedAt: null }),
      }),
    );
  });

  it("refuses a file that is not in this Space's Drive", async () => {
    const { ctx } = makeCtx();
    expect(await call(ctx, "inspect", { file_id: "missing" })).toEqual({
      error: "That document is not in this Space's Drive.",
    });
    expect(await call(ctx, "inspect", {})).toEqual({
      error: "This call needs the document's file_id.",
    });
  });
});

describe("doc mode create", () => {
  it("saves inline markdown under a name from its first heading", async () => {
    const { ctx, created, put } = makeCtx();
    const events: DocModeTurnEvent[] = [];
    registerDocModeTurnRecorder(ctx, (event) => events.push(event));

    const result = await call(ctx, "create", {
      content: "# Weekly Update\n\nAll green.",
      description: "Monday summary.",
    });

    expect(result).toMatchObject({
      ok: true,
      fileId: "file-10",
      name: "weekly update.md",
      mimeType: MARKDOWN_MIME,
      version: 1,
      check: { ok: true, errors: [] },
    });
    expect(put[0]).toMatchObject({
      name: "weekly update.md",
      text: "# Weekly Update\n\nAll green.",
    });
    expect(created[0]).toMatchObject({
      name: "weekly update.md",
      description: "Monday summary.",
      folderId: "folder-1",
      source: "bot",
      version: 1,
    });
    expect(events).toEqual([
      {
        action: "created",
        documents: [
          {
            fileId: "file-10",
            name: "weekly update.md",
            mimeType: MARKDOWN_MIME,
            version: 1,
            size: expect.any(Number),
            contentUrl: expect.stringContaining("file-10"),
            action: "created",
          },
        ],
        check: { ok: true, errors: [], warnings: [] },
      },
    ]);
  });

  it("fills a saved template and reports the tags it had no value for", async () => {
    const { ctx, put } = makeCtx({ templates: [templateRow()] });

    const filled = await call(ctx, "create", {
      template_name: "invoice",
      variables: { number: 7, client: "Acme" },
    });
    expect(filled).toMatchObject({
      ok: true,
      name: "invoice 7.md",
      templateName: "invoice",
      check: { ok: true },
    });
    expect(put[0]?.text).toBe("# Invoice 7\n\nFor Acme.");

    const missing = await call(ctx, "create", {
      template_name: "invoice",
      variables: { client: "Acme" },
    });
    expect(missing.missingVariables).toEqual(["number"]);
    expect(missing.ok).toBe(false);
    expect(missing.check).toMatchObject({ errors: ["unrendered template tag {{number}}"] });
  });

  it("refuses a .docx template body and an unknown template", async () => {
    const { ctx } = makeCtx({
      templates: [templateRow({ format: "docx", content: null, sourceArtifactId: "file-docx" })],
    });
    expect(
      await call(ctx, "create", { template_name: "invoice", variables: { client: "Acme" } }),
    ).toMatchObject({ error: expect.stringMatching(/call export with template_name/) });
    expect(await call(ctx, "create", { template_name: "brief" })).toMatchObject({
      error: expect.stringMatching(/No saved template named "brief"/),
    });
  });

  it("refuses a document with no text", async () => {
    const { ctx } = makeCtx();
    expect(await call(ctx, "create", { content: "   " })).toEqual({
      error: "The document has no text: give content or a template.",
    });
  });
});

describe("doc mode patch", () => {
  it("writes the edited text as the next version of the file", async () => {
    const { ctx, created, put } = makeCtx({ files: [markdownFile("file-1", "notes.md", 3)] });
    const events: DocModeTurnEvent[] = [];
    registerDocModeTurnRecorder(ctx, (event) => events.push(event));

    const result = await call(ctx, "patch", {
      file_id: "file-1",
      edits: [{ op: "append_section", heading: "Risks", content: "One risk." }],
      variables: { owner: "Ada" },
    });

    expect(result).toMatchObject({
      ok: true,
      fileId: "file-10",
      name: "notes.md",
      version: 4,
      appliedCount: 1,
    });
    expect(result.warnings).toBeUndefined();
    expect(put[0]?.text.endsWith("## Risks\n\nOne risk.")).toBe(true);
    expect(created[0]).toMatchObject({ name: "notes.md", version: 4, runId: "run-1" });
    expect(events[0]).toMatchObject({
      action: "patched",
      documents: [{ fileId: "file-10", name: "notes.md", version: 4, action: "patched" }],
    });
  });

  it("reports every edit that changed nothing", async () => {
    const { ctx } = makeCtx({ files: [markdownFile()] });
    const result = await call(ctx, "patch", {
      file_id: "file-1",
      edits: [{ op: "replace_text", find: "Ship the fix.", content: "Ship the fix." }],
    });
    expect(result.warnings).toEqual(["edit 1 (replace_text) changed nothing"]);
  });

  it("refuses to patch a file that is not text", async () => {
    const { ctx } = makeCtx({
      files: [{ id: "file-pdf", name: "report.pdf", mimeType: PDF_MIME, bytes: PDF_BYTES }],
    });
    expect(
      await call(ctx, "patch", {
        file_id: "file-pdf",
        edits: [{ op: "append_section", heading: "Risks", content: "x" }],
      }),
    ).toMatchObject({ error: expect.stringMatching(/patch edits text/) });
  });

  it("keeps the save when the check fails, and says why", async () => {
    const { ctx } = makeCtx({ files: [markdownFile()] });
    const result = await call(ctx, "patch", {
      file_id: "file-1",
      edits: [{ op: "append_section", heading: "Notes", content: "TODO: finish" }],
      rules: { forbidPlaceholders: true },
    });
    expect(result.ok).toBe(false);
    expect(result.check).toMatchObject({ ok: false });
    expect((result.check as { errors: string[] }).errors[0]).toMatch(/TODO/);
  });
});

describe("doc mode check", () => {
  it("checks inline text without a computer", async () => {
    const { ctx } = makeCtx({ sandbox: false });
    const result = await call(ctx, "check", { content: "Dear {{client}},\n\nTODO: sign." });
    expect(result).toMatchObject({
      ok: false,
      format: "markdown",
      errors: ["unrendered template tag {{client}}"],
      stats: { templateTags: 1 },
    });
    expect((result.warnings as string[])[0]).toMatch(/TODO/);
  });

  it("merges docutil's verdict for a Drive .docx and cleans up", async () => {
    const { ctx, sandbox, runs, written } = makeCtx({
      files: [docxFile()],
      verdict: { ok: false, errors: ["table on page 2 has no data"], warnings: [] },
    });

    const result = await call(ctx, "check", { file_id: "file-docx" });

    expect(result.ok).toBe(false);
    expect(result.errors).toEqual(["table on page 2 has no data"]);
    expect((result.warnings as string[])[0]).toMatch(/TODO/);
    expect(result.stats).toMatchObject({ templateTags: 0 });
    expect(written.get("tmp/doc-mode-exec-1/memo.docx")).toEqual(DOCX_BYTES);
    expect(runs).toEqual([
      ["docutil", "check", "tmp/doc-mode-exec-1/memo.docx"],
      ["rm", "-rf", "--", "tmp/doc-mode-exec-1"],
    ]);
    expect(sandbox.writeFile).toHaveBeenCalledTimes(1);
  });

  it("says what it could not read without a computer", async () => {
    const { ctx } = makeCtx({ sandbox: false, files: [docxFile()] });
    const result = await call(ctx, "check", { file_id: "file-docx" });
    expect(
      (result.warnings as string[]).some((line) => line.includes("needs the bot's Computer")),
    ).toBe(true);
  });

  it("needs a file or its content", async () => {
    const { ctx } = makeCtx();
    expect(await call(ctx, "check", {})).toEqual({
      error: "check needs the document's content or its Drive file_id.",
    });
  });
});

describe("doc mode export", () => {
  const markdown = { content: "# Report\n\nHello export." };

  it("compiles markdown to a checked DOCX", async () => {
    const { ctx, runs, put, written } = makeCtx();
    const events: DocModeTurnEvent[] = [];
    registerDocModeTurnRecorder(ctx, (event) => events.push(event));

    const result = await call(ctx, "export", { ...markdown, name: "report" });

    expect(result).toMatchObject({ ok: true });
    expect(result.files).toEqual([
      {
        fileId: "file-10",
        name: "report.docx",
        mimeType: DOCX_MIME,
        version: 1,
        size: DOCX_BYTES.byteLength,
        contentUrl: expect.stringContaining("file-10"),
        format: "docx",
      },
    ]);
    expect(result.check).toMatchObject({ ok: true });
    expect(runs).toEqual([
      ["pandoc", "tmp/doc-mode-exec-1/source.md", "-o", "tmp/doc-mode-exec-1/export.docx"],
      ["docutil", "check", "tmp/doc-mode-exec-1/export.docx"],
      ["rm", "-rf", "--", "tmp/doc-mode-exec-1"],
    ]);
    expect(new TextDecoder().decode(written.get("tmp/doc-mode-exec-1/source.md"))).toBe(
      "# Report\n\nHello export.",
    );
    expect(put[0]).toMatchObject({ name: "report.docx", mimeType: DOCX_MIME });
    expect(events[0]).toMatchObject({
      action: "exported",
      documents: [{ name: "report.docx", action: "exported", mimeType: DOCX_MIME }],
    });
  });

  it("compiles markdown to a PDF with its page count", async () => {
    const { ctx, runs } = makeCtx();

    const result = await call(ctx, "export", { ...markdown, format: "pdf" });

    expect(result).toMatchObject({ ok: true });
    expect(result.files).toEqual([
      expect.objectContaining({
        name: "document.pdf",
        mimeType: PDF_MIME,
        format: "pdf",
        pages: 1,
      }),
    ]);
    expect(runs.slice(0, 2)).toEqual([
      [
        "pandoc",
        "tmp/doc-mode-exec-1/source.md",
        "-o",
        "tmp/doc-mode-exec-1/export.html",
        "--standalone",
      ],
      ["docutil", "html2pdf", "tmp/doc-mode-exec-1/export.html", "tmp/doc-mode-exec-1/export.pdf"],
    ]);
  });

  it("writes both files for docx+pdf", async () => {
    const { ctx, put } = makeCtx();
    const result = await call(ctx, "export", { ...markdown, format: "docx+pdf", name: "brief" });
    expect(result.files).toEqual([
      expect.objectContaining({ name: "brief.docx", format: "docx" }),
      expect.objectContaining({ name: "brief.pdf", format: "pdf" }),
    ]);
    expect(put.map((entry) => entry.name)).toEqual(["brief.docx", "brief.pdf"]);
    expect(result.check).toMatchObject({ ok: true });
  });

  it("fills a saved template into a DOCX", async () => {
    const { ctx, put, written } = makeCtx({ templates: [templateRow()] });
    const events: DocModeTurnEvent[] = [];
    registerDocModeTurnRecorder(ctx, (event) => events.push(event));

    const result = await call(ctx, "export", {
      template_name: "invoice",
      variables: { number: 7, client: "Acme" },
      name: "invoice-7",
    });

    expect(result).toMatchObject({ ok: true });
    expect(new TextDecoder().decode(written.get("tmp/doc-mode-exec-1/source.md"))).toBe(
      "# Invoice 7\n\nFor Acme.",
    );
    expect(put[0]).toMatchObject({ name: "invoice-7.docx", mimeType: DOCX_MIME });
    expect(events[0]).toMatchObject({
      action: "exported",
      templateName: "invoice",
      documents: [{ name: "invoice-7.docx", action: "exported" }],
    });
  });

  it("compiles a Typst source to PDF and refuses a DOCX", async () => {
    const typst: FileRow = {
      id: "file-typ",
      name: "report.typ",
      mimeType: "text/plain",
      bytes: new TextEncoder().encode("= Report\n\nBody."),
    };
    const { ctx, runs } = makeCtx({
      files: [typst],
      templates: [
        templateRow({ name: "letter", format: "typst", content: "= Letter\n\n{{body}}." }),
      ],
    });

    const result = await call(ctx, "export", { file_id: "file-typ" });
    expect(result.files).toEqual([
      expect.objectContaining({ format: "pdf", name: "document.pdf" }),
    ]);
    expect(runs[0]).toEqual([
      "typst",
      "compile",
      "tmp/doc-mode-exec-1/source.typ",
      "tmp/doc-mode-exec-1/export.pdf",
    ]);
    expect(
      await call(ctx, "export", {
        template_name: "letter",
        format: "docx",
        variables: { body: "Hi" },
      }),
    ).toMatchObject({ error: expect.stringMatching(/Typst compiles to PDF/) });
  });

  it("refuses to export without a computer", async () => {
    const { ctx } = makeCtx({ sandbox: false });
    expect(await call(ctx, "export", { ...markdown, format: "docx" })).toEqual({
      error:
        "Compiling DOCX or PDF needs the bot's Computer. Drafting, patching and checking a text document do not.",
    });
  });

  it("refuses a target it cannot compile", async () => {
    const { ctx } = makeCtx();
    expect(await call(ctx, "export", { ...markdown, format: "xlsx" })).toEqual({
      error: "export takes format docx, pdf or docx+pdf.",
    });
  });
});

describe("doc mode templates", () => {
  it("saves, lists, reads, replaces and deletes a template", async () => {
    const { ctx } = makeCtx();
    const save = {
      name: "brief",
      description: "A short brief.",
      content: "# Brief\n\nFor {{owner}}.",
      rules: { forbidAiAttribution: true },
    };

    expect(await call(ctx, "template_save", save)).toEqual({
      ok: true,
      name: "brief",
      updated: false,
    });
    expect(await call(ctx, "template_save", { ...save, description: "New purpose." })).toEqual({
      ok: true,
      name: "brief",
      updated: true,
    });
    expect(await call(ctx, "template_get", { name: "brief" })).toEqual({
      ok: true,
      template: {
        name: "brief",
        description: "New purpose.",
        format: "markdown",
        content: "# Brief\n\nFor {{owner}}.",
        rules: { forbidAiAttribution: true },
      },
    });
    expect(await call(ctx, "template_list", {})).toEqual({
      ok: true,
      templates: [
        {
          name: "brief",
          description: "New purpose.",
          format: "markdown",
          rules: { forbidAiAttribution: true },
        },
      ],
    });
    expect(await call(ctx, "template_delete", { name: "brief" })).toEqual({
      ok: true,
      name: "brief",
      deleted: true,
    });
    expect(await call(ctx, "template_get", { name: "brief" })).toEqual({
      error: 'No saved template named "brief".',
    });
    expect(await call(ctx, "template_delete", { name: "brief" })).toEqual({
      error: 'No saved template named "brief".',
    });
  });

  it("saves a .docx template as its Drive file", async () => {
    const { ctx, templates } = makeCtx({ files: [docxFile()] });
    expect(
      await call(ctx, "template_save", {
        name: "memo",
        description: "Memo to fill.",
        format: "docx",
        source_artifact_id: "file-docx",
      }),
    ).toEqual({ ok: true, name: "memo", updated: false });
    expect(templates.get("memo")).toMatchObject({
      format: "docx",
      content: null,
      sourceArtifactId: "file-docx",
    });
  });

  it("refuses a template file that is not a .docx", async () => {
    const { ctx } = makeCtx({ files: [markdownFile()] });
    expect(
      await call(ctx, "template_save", {
        name: "memo",
        description: "Memo to fill.",
        format: "docx",
        source_artifact_id: "file-1",
      }),
    ).toEqual({ error: "source_artifact_id must be a .docx file." });
  });

  it("sends the validation message back to the model", async () => {
    const { ctx } = makeCtx();
    expect(
      await call(ctx, "template_save", { name: "Brief", description: "x", content: "y" }),
    ).toMatchObject({ error: expect.stringMatching(/lowercase letter/) });
    expect(await call(ctx, "template_save", {})).toEqual({
      error: "This call needs the template's name.",
    });
  });

  it("lists an empty Space as no templates", async () => {
    const { ctx } = makeCtx();
    expect(await call(ctx, "template_list", {})).toEqual({ ok: true, templates: [] });
  });
});

describe("doc mode turn recorder", () => {
  it("feeds the turn's receipt and the card for the file it wrote", async () => {
    const { ctx } = makeCtx();
    const state = createModeTurnState();
    // Wired exactly as createRunContext does, so this covers the handler's event to the turn end.
    registerDocModeTurnRecorder(ctx, (event) => recordDocModeTurn(state, event));

    await call(ctx, "create", { content: "# Weekly Update\n\nAll green." });

    const blocks = buildModeTurnEndBlocks(state, []);
    expect(blocks[0]).toMatchObject({
      kind: "mode_result",
      mode: "doc",
      status: "ok",
      title: "weekly update.md",
      documents: [expect.objectContaining({ name: "weekly update.md", action: "created" })],
    });
    expect(blocks[1]).toMatchObject({
      kind: "file",
      artifactId: "file-10",
      mimeType: MARKDOWN_MIME,
      name: "weekly update.md",
    });
  });

  it("keeps the call's result when the recorder throws", async () => {
    const { ctx } = makeCtx();
    registerDocModeTurnRecorder(ctx, () => {
      throw new Error("card render failed");
    });
    expect(await call(ctx, "inspect", { content: REPORT })).toMatchObject({ ok: true });
  });

  it("records nothing when no recorder is registered", async () => {
    const { ctx } = makeCtx();
    expect(await call(ctx, "inspect", { content: REPORT })).toMatchObject({ ok: true });
  });

  it("refuses an action it does not know", async () => {
    const { ctx } = makeCtx();
    expect(await call(ctx, "rename")).toEqual({
      error:
        '"rename" is not a doc_mode action. Use inspect, create, patch, check, export or a template action.',
    });
  });
});
