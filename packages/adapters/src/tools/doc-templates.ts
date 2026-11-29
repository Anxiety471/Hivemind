import type { PrismaClient } from "@rakazo/db";
import { JsonColumnMismatchError, Prisma, readJsonColumn, reportJsonColumnOnce } from "@rakazo/db";
import { z } from "zod";
import type { DocCheckRules } from "./doc-mode-engine.js";

export const DOC_TEMPLATE_MAX_COUNT = 500;
export const DOC_TEMPLATE_MAX_CONTENT_CHARS = 100_000;
export const DOC_TEMPLATE_DESCRIPTION_MAX_CHARS = 300;
export const DOC_TEMPLATE_NAME_PATTERN = /^[a-z][a-z0-9_-]{0,63}$/;
export const DOC_TEMPLATE_FORMATS = ["markdown", "typst", "html", "docx"] as const;

export type DocTemplateFormat = (typeof DOC_TEMPLATE_FORMATS)[number];

/** Fields a template fills: a JSON Schema object naming each tag and its type. */
const VariablesSchema = z.record(z.string(), z.json()).nullable();

/** Unknown keys are dropped rather than refused, so a rule a newer release adds still reads. */
const RulesSchema = z
  .object({
    forbidRunningFooter: z.boolean().optional(),
    forbidAiAttribution: z.boolean().optional(),
    forbidPlaceholders: z.boolean().optional(),
  })
  .nullable();

const RULE_NAMES = ["forbidRunningFooter", "forbidAiAttribution", "forbidPlaceholders"] as const;

export type DocTemplateVariables = NonNullable<z.infer<typeof VariablesSchema>>;

export interface DocTemplateSummary {
  name: string;
  description: string;
  format: DocTemplateFormat;
  sourceArtifactId?: string;
  variables?: DocTemplateVariables;
  rules?: DocCheckRules;
}

/** A template as a call saves or reads it: its summary plus the body or the file it fills. */
export interface DocTemplate extends DocTemplateSummary {
  content?: string;
}

/** The rules a call sends, checked before they reach the database. */
export function validateDocTemplateRules(rules: unknown): string | undefined {
  if (rules === undefined || rules === null) return undefined;
  if (typeof rules !== "object" || Array.isArray(rules)) {
    return "rules must be an object with the output rules to enforce.";
  }
  for (const [key, value] of Object.entries(rules)) {
    if (!(RULE_NAMES as readonly string[]).includes(key)) {
      return `rules has no "${key}"; it takes ${RULE_NAMES.join(", ")}.`;
    }
    if (typeof value !== "boolean") return `rules.${key} must be true or false.`;
  }
  return undefined;
}

function isFormat(value: string): value is DocTemplateFormat {
  return (DOC_TEMPLATE_FORMATS as readonly string[]).includes(value);
}

/** Checks a model-supplied template; the message goes back to the model as the tool's error. */
export function parseDocTemplateInput(
  args: Record<string, unknown>,
): { template: DocTemplate } | { error: string } {
  const name = typeof args.name === "string" ? args.name.trim() : "";
  if (!DOC_TEMPLATE_NAME_PATTERN.test(name)) {
    return {
      error:
        "template name must start with a lowercase letter and use only lowercase letters, digits, underscores and hyphens (at most 64 characters).",
    };
  }
  const description = typeof args.description === "string" ? args.description.trim() : "";
  if (!description || description.length > DOC_TEMPLATE_DESCRIPTION_MAX_CHARS) {
    return {
      error: `description must say what the template is for, in at most ${DOC_TEMPLATE_DESCRIPTION_MAX_CHARS} characters.`,
    };
  }
  const rawFormat = typeof args.format === "string" ? args.format.trim().toLowerCase() : "markdown";
  if (!isFormat(rawFormat)) {
    return {
      error: `format must be one of ${DOC_TEMPLATE_FORMATS.join(", ")}; a template fills text or a .docx file.`,
    };
  }
  const content = typeof args.content === "string" ? args.content : "";
  const sourceArtifactId =
    typeof args.source_artifact_id === "string" ? args.source_artifact_id.trim() : "";
  if (rawFormat === "docx") {
    if (content.trim()) {
      return {
        error:
          "A .docx template is the file itself: give source_artifact_id and leave content out.",
      };
    }
    if (!sourceArtifactId) {
      return { error: "A .docx template needs the Space Drive .docx file as source_artifact_id." };
    }
  } else {
    if (sourceArtifactId) {
      return {
        error: `A ${rawFormat} template is its content; source_artifact_id is only for .docx templates.`,
      };
    }
    if (!content.trim()) return { error: "A template needs its body as content." };
    if (content.length > DOC_TEMPLATE_MAX_CONTENT_CHARS) {
      return {
        error: `content must be at most ${DOC_TEMPLATE_MAX_CONTENT_CHARS} characters.`,
      };
    }
  }
  const rulesError = validateDocTemplateRules(args.rules);
  if (rulesError) return { error: rulesError };
  const rules = args.rules ? (RulesSchema.parse(args.rules) ?? undefined) : undefined;

  let variables: DocTemplateVariables | undefined;
  if (args.variables_schema !== undefined && args.variables_schema !== null) {
    const parsed = VariablesSchema.safeParse(args.variables_schema);
    if (!parsed.success) {
      return { error: "variables_schema must be a JSON Schema object of the fields to fill." };
    }
    variables = parsed.data ?? undefined;
  }
  return {
    template: {
      name,
      description,
      format: rawFormat,
      ...(rawFormat === "docx" ? { sourceArtifactId } : { content }),
      ...(variables ? { variables } : {}),
      ...(rules ? { rules } : {}),
    },
  };
}

type DocTemplateRow = {
  id: string;
  name: string;
  description: string;
  format: string;
  content: string | null;
  sourceArtifactId: string | null;
  variables: unknown;
  rules: unknown;
};

function rowFormat(format: string): DocTemplateFormat {
  return isFormat(format) ? format : "markdown";
}

function summaryOf(row: DocTemplateRow): DocTemplateSummary {
  const rules = readJsonColumn(
    RulesSchema,
    row.rules,
    { table: "doc_templates", column: "rules", id: row.id },
    "reject",
  );
  const variables = readJsonColumn(
    VariablesSchema,
    row.variables,
    { table: "doc_templates", column: "variables", id: row.id },
    "reject",
  );
  return {
    name: row.name,
    description: row.description,
    format: rowFormat(row.format),
    ...(row.sourceArtifactId ? { sourceArtifactId: row.sourceArtifactId } : {}),
    ...(variables && Object.keys(variables).length ? { variables } : {}),
    ...(rules && Object.keys(rules).length ? { rules } : {}),
  };
}

export async function listDocTemplates(
  prisma: PrismaClient,
  spaceId: string,
): Promise<DocTemplateSummary[]> {
  const rows = await prisma.docTemplate.findMany({
    where: { spaceId },
    select: {
      id: true,
      name: true,
      description: true,
      format: true,
      content: true,
      sourceArtifactId: true,
      variables: true,
      rules: true,
    },
    orderBy: { name: "asc" },
    take: DOC_TEMPLATE_MAX_COUNT,
  });
  const templates: DocTemplateSummary[] = [];
  for (const row of rows) {
    try {
      templates.push(summaryOf(row));
    } catch (error) {
      if (!(error instanceof JsonColumnMismatchError)) throw error;
      reportJsonColumnOnce("Skipped a doc template whose stored fields do not match", error.row);
    }
  }
  return templates;
}

export async function findDocTemplate(
  prisma: PrismaClient,
  spaceId: string,
  name: string,
): Promise<DocTemplate | undefined> {
  const row = await prisma.docTemplate.findUnique({
    where: { spaceId_name: { spaceId, name } },
    select: {
      id: true,
      name: true,
      description: true,
      format: true,
      content: true,
      sourceArtifactId: true,
      variables: true,
      rules: true,
    },
  });
  if (!row) return undefined;
  return { ...summaryOf(row), ...(row.content ? { content: row.content } : {}) };
}

/** Creates the template or replaces the one with that name in this Space. */
export async function saveDocTemplate(
  prisma: PrismaClient,
  spaceId: string,
  template: DocTemplate,
  userId: string,
): Promise<{ updated: boolean } | { error: string }> {
  const existing = await prisma.docTemplate.findUnique({
    where: { spaceId_name: { spaceId, name: template.name } },
    select: { id: true },
  });
  if (
    !existing &&
    (await prisma.docTemplate.count({ where: { spaceId } })) >= DOC_TEMPLATE_MAX_COUNT
  ) {
    return {
      error: `There are already ${DOC_TEMPLATE_MAX_COUNT} saved templates; delete one first.`,
    };
  }
  const data = {
    description: template.description,
    format: template.format,
    content: template.content ?? null,
    sourceArtifactId: template.sourceArtifactId ?? null,
    rules: template.rules ?? Prisma.JsonNull,
    updatedByUserId: userId,
  };
  await prisma.docTemplate.upsert({
    where: { spaceId_name: { spaceId, name: template.name } },
    create: {
      spaceId,
      name: template.name,
      ...data,
      variables: template.variables ?? Prisma.JsonNull,
    },
    update: {
      ...data,
      variables: template.variables ?? Prisma.JsonNull,
    },
  });
  return { updated: Boolean(existing) };
}

export async function deleteDocTemplate(
  prisma: PrismaClient,
  spaceId: string,
  name: string,
): Promise<boolean> {
  const { count } = await prisma.docTemplate.deleteMany({ where: { spaceId, name } });
  return count > 0;
}
