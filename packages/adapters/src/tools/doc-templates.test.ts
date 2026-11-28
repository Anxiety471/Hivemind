import type { PrismaClient } from "@rakazo/db";
import { JsonColumnMismatchError } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import {
  DOC_TEMPLATE_MAX_CONTENT_CHARS,
  DOC_TEMPLATE_MAX_COUNT,
  deleteDocTemplate,
  findDocTemplate,
  listDocTemplates,
  parseDocTemplateInput,
  saveDocTemplate,
  validateDocTemplateRules,
} from "./doc-templates.js";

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
  updatedByUserId?: string;
};

const VALID = {
  name: "invoice",
  description: "Monthly invoice for a client.",
  format: "markdown",
  content: "# Invoice {{number}}\n\nFor {{client}}.",
};

/** An in-memory stand-in for the doc_templates table, keyed by Space and name. */
function templatePrisma(initial: TemplateRow[] = []) {
  const rows = new Map(initial.map((row) => [`${row.spaceId}\u001f${row.name}`, { ...row }]));
  let nextId = 1;
  const docTemplate = {
    findMany: vi.fn(async ({ where }: { where: { spaceId: string } }) =>
      [...rows.values()].filter((row) => row.spaceId === where.spaceId),
    ),
    findUnique: vi.fn(
      async ({ where }: { where: { spaceId_name: { spaceId: string; name: string } } }) => {
        const row = rows.get(`${where.spaceId_name.spaceId}\u001f${where.spaceId_name.name}`);
        return row ? { ...row } : null;
      },
    ),
    count: vi.fn(
      async ({ where }: { where: { spaceId: string } }) =>
        [...rows.values()].filter((row) => row.spaceId === where.spaceId).length,
    ),
    upsert: vi.fn(
      async ({
        where,
        create,
        update,
      }: {
        where: { spaceId_name: { spaceId: string; name: string } };
        create: Omit<TemplateRow, "id">;
        update: Partial<TemplateRow>;
      }) => {
        const key = `${where.spaceId_name.spaceId}\u001f${where.spaceId_name.name}`;
        const existing = rows.get(key);
        const next = existing
          ? ({ ...existing, ...update } as TemplateRow)
          : ({ id: `tpl-${nextId++}`, ...create } as TemplateRow);
        rows.set(key, next);
        return next;
      },
    ),
    deleteMany: vi.fn(async ({ where }: { where: { spaceId: string; name: string } }) => {
      const key = `${where.spaceId}\u001f${where.name}`;
      return { count: rows.delete(key) ? 1 : 0 };
    }),
  };
  return { prisma: { docTemplate } as unknown as PrismaClient, rows, docTemplate };
}

function row(overrides: Partial<TemplateRow> = {}): TemplateRow {
  return {
    id: "tpl-1",
    spaceId: "space-1",
    name: "invoice",
    description: "Monthly invoice.",
    format: "markdown",
    content: "# Invoice {{number}}",
    sourceArtifactId: null,
    variables: null,
    rules: null,
    ...overrides,
  };
}

describe("parseDocTemplateInput", () => {
  it("accepts a markdown template with rules and a variables schema", () => {
    expect(
      parseDocTemplateInput({
        ...VALID,
        rules: { forbidPlaceholders: true },
        variables_schema: { type: "object", properties: { client: { type: "string" } } },
      }),
    ).toEqual({
      template: {
        name: "invoice",
        description: "Monthly invoice for a client.",
        format: "markdown",
        content: VALID.content,
        variables: { type: "object", properties: { client: { type: "string" } } },
        rules: { forbidPlaceholders: true },
      },
    });
  });

  it("defaults the format to markdown", () => {
    const parsed = parseDocTemplateInput({ name: "brief", description: "A brief.", content: "x" });
    expect(parsed).toEqual({
      template: { name: "brief", description: "A brief.", format: "markdown", content: "x" },
    });
  });

  it.each(["Invoice", "1invoice", "-invoice", "in voice", "a".repeat(65), ""])(
    "rejects the name %j",
    (name) => {
      expect(parseDocTemplateInput({ ...VALID, name })).toHaveProperty("error");
    },
  );

  it.each([undefined, "", "  ", "x".repeat(301)])("rejects the description %j", (description) => {
    expect(parseDocTemplateInput({ ...VALID, description })).toHaveProperty("error");
  });

  it("rejects a text template with no body or one that is too long", () => {
    expect(parseDocTemplateInput({ ...VALID, content: "  " })).toHaveProperty("error");
    expect(
      parseDocTemplateInput({ ...VALID, content: "a".repeat(DOC_TEMPLATE_MAX_CONTENT_CHARS + 1) }),
    ).toHaveProperty("error");
  });

  it("rejects an unknown format", () => {
    expect(parseDocTemplateInput({ ...VALID, format: "pdf" })).toHaveProperty("error");
  });

  it("takes a .docx template as its Drive file and not as text", () => {
    expect(
      parseDocTemplateInput({
        ...VALID,
        format: "docx",
        content: undefined,
        source_artifact_id: "file-docx",
      }),
    ).toEqual({
      template: {
        name: "invoice",
        description: "Monthly invoice for a client.",
        format: "docx",
        sourceArtifactId: "file-docx",
      },
    });
    expect(parseDocTemplateInput({ ...VALID, format: "docx", content: undefined })).toHaveProperty(
      "error",
    );
    expect(parseDocTemplateInput({ ...VALID, format: "docx" })).toHaveProperty("error");
  });

  it("rejects a source file on a text template", () => {
    expect(parseDocTemplateInput({ ...VALID, source_artifact_id: "file-docx" })).toHaveProperty(
      "error",
    );
  });

  it("rejects unknown or non-boolean rules", () => {
    expect(parseDocTemplateInput({ ...VALID, rules: { forbidFooters: true } })).toHaveProperty(
      "error",
    );
    expect(
      parseDocTemplateInput({ ...VALID, rules: { forbidPlaceholders: "yes" } }),
    ).toHaveProperty("error");
  });

  it("rejects a variables schema that is not an object of schemas", () => {
    expect(parseDocTemplateInput({ ...VALID, variables_schema: ["a"] })).toHaveProperty("error");
    expect(parseDocTemplateInput({ ...VALID, variables_schema: "a" })).toHaveProperty("error");
  });
});

describe("validateDocTemplateRules", () => {
  it("accepts the three rules and nothing else", () => {
    expect(
      validateDocTemplateRules({
        forbidRunningFooter: true,
        forbidAiAttribution: false,
        forbidPlaceholders: true,
      }),
    ).toBeUndefined();
    expect(validateDocTemplateRules(undefined)).toBeUndefined();
  });

  it("names the rule it does not know", () => {
    expect(validateDocTemplateRules({ forbidMargins: true })).toMatch(/forbidMargins/);
    expect(validateDocTemplateRules({ forbidPlaceholders: 1 })).toMatch(/true or false/);
    expect(validateDocTemplateRules([])).toMatch(/object/);
  });
});

describe("saveDocTemplate", () => {
  it("creates the template and reports it as new", async () => {
    const { prisma, docTemplate } = templatePrisma();
    const parsed = parseDocTemplateInput({ ...VALID, rules: { forbidAiAttribution: true } });
    if ("error" in parsed) throw new Error(parsed.error);
    expect(await saveDocTemplate(prisma, "space-1", parsed.template, "user-1")).toEqual({
      updated: false,
    });
    expect(docTemplate.upsert).toHaveBeenCalledWith({
      where: { spaceId_name: { spaceId: "space-1", name: "invoice" } },
      create: expect.objectContaining({
        spaceId: "space-1",
        name: "invoice",
        updatedByUserId: "user-1",
        rules: { forbidAiAttribution: true },
      }),
      update: expect.objectContaining({ description: "Monthly invoice for a client." }),
    });
  });

  it("replaces a template with the same name and reports it as an update", async () => {
    const { prisma, rows } = templatePrisma([row()]);
    const parsed = parseDocTemplateInput({
      ...VALID,
      description: "New purpose.",
      rules: { forbidPlaceholders: true },
    });
    if ("error" in parsed) throw new Error(parsed.error);
    expect(await saveDocTemplate(prisma, "space-1", parsed.template, "user-2")).toEqual({
      updated: true,
    });
    expect(rows.get("space-1\u001finvoice")).toMatchObject({
      description: "New purpose.",
      updatedByUserId: "user-2",
      rules: { forbidPlaceholders: true },
    });
    expect(rows.size).toBe(1);
  });

  it(`stops at ${DOC_TEMPLATE_MAX_COUNT} templates`, async () => {
    const full = Array.from({ length: DOC_TEMPLATE_MAX_COUNT }, (_, index) =>
      row({ id: `tpl-${index}`, name: `template-${index}` }),
    );
    const { prisma } = templatePrisma(full);
    expect(await saveDocTemplate(prisma, "space-1", row() as never, "user-1")).toEqual({
      error: `There are already ${DOC_TEMPLATE_MAX_COUNT} saved templates; delete one first.`,
    });
  });

  it("still replaces an existing template when the Space is full", async () => {
    const full = Array.from({ length: DOC_TEMPLATE_MAX_COUNT }, (_, index) =>
      row({ id: `tpl-${index}`, name: index === 0 ? "invoice" : `template-${index}` }),
    );
    const { prisma } = templatePrisma(full);
    const parsed = parseDocTemplateInput(VALID);
    if ("error" in parsed) throw new Error(parsed.error);
    expect(await saveDocTemplate(prisma, "space-1", parsed.template, "user-1")).toEqual({
      updated: true,
    });
  });
});

describe("listDocTemplates and findDocTemplate", () => {
  it("lists this Space's templates with their rules and variables", async () => {
    const { prisma } = templatePrisma([
      row({ variables: { type: "object" }, rules: { forbidPlaceholders: true } }),
      row({ id: "tpl-2", name: "brief", format: "typst", content: "= Brief" }),
      row({ id: "tpl-3", spaceId: "space-2", name: "other" }),
    ]);
    const listed = await listDocTemplates(prisma, "space-1");
    expect(listed.map((template) => template.name)).toEqual(["invoice", "brief"]);
    expect(listed[0]).toMatchObject({
      format: "markdown",
      variables: { type: "object" },
      rules: { forbidPlaceholders: true },
    });
    expect(listed[1]?.rules).toBeUndefined();
  });

  it("skips a row whose stored rules do not match instead of failing the list", async () => {
    const { prisma } = templatePrisma([
      row({ rules: { forbidPlaceholders: "yes" } }),
      row({ id: "tpl-2", name: "brief" }),
    ]);
    expect((await listDocTemplates(prisma, "space-1")).map((entry) => entry.name)).toEqual([
      "brief",
    ]);
  });

  it("returns the body when one template is read", async () => {
    const { prisma } = templatePrisma([
      row({ content: "# Invoice {{number}}", rules: { forbidRunningFooter: true } }),
    ]);
    expect(await findDocTemplate(prisma, "space-1", "invoice")).toEqual({
      name: "invoice",
      description: "Monthly invoice.",
      format: "markdown",
      content: "# Invoice {{number}}",
      rules: { forbidRunningFooter: true },
    });
  });

  it("returns nothing for a name this Space does not have", async () => {
    const { prisma } = templatePrisma([row({ spaceId: "space-2" })]);
    expect(await findDocTemplate(prisma, "space-1", "invoice")).toBeUndefined();
  });

  it("refuses to read a row whose variables are not a schema object", async () => {
    const { prisma } = templatePrisma([row({ variables: ["client"] })]);
    await expect(findDocTemplate(prisma, "space-1", "invoice")).rejects.toBeInstanceOf(
      JsonColumnMismatchError,
    );
  });
});

describe("deleteDocTemplate", () => {
  it("deletes this Space's template and reports whether it existed", async () => {
    const { prisma, rows } = templatePrisma([row()]);
    expect(await deleteDocTemplate(prisma, "space-1", "invoice")).toBe(true);
    expect(rows.size).toBe(0);
    expect(await deleteDocTemplate(prisma, "space-1", "invoice")).toBe(false);
  });
});
