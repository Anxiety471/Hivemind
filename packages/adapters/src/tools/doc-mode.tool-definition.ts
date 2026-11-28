import type { ConnectorTool } from "@rakazo/adapter-kit";

export const DOC_MODE = "doc_mode";

/** Everything one document-mode call can do. One call does one action. */
export const DOC_MODE_ACTIONS = [
  "inspect",
  "create",
  "patch",
  "check",
  "export",
  "template_save",
  "template_list",
  "template_get",
  "template_delete",
] as const;

export type DocModeAction = (typeof DOC_MODE_ACTIONS)[number];

/** The source formats of a document, and the formats export compiles one to. */
export const DOC_MODE_FORMATS = ["markdown", "typst", "html", "docx", "pdf", "docx+pdf"] as const;

export type DocModeFormat = (typeof DOC_MODE_FORMATS)[number];

/**
 * The switch into document mode: the turn drafts, templates, checks or exports a Document in this
 * Space, and ends with a mode_result card.
 */
export const docModeToolDefinition: ConnectorTool = {
  name: DOC_MODE,
  description:
    "Work on a document the user will read or send: draft it, fill a saved template, edit one section, check it, or export it to DOCX or PDF. Documents are saved in Space Drive, so the user opens them there and the turn ends with a card listing them. Inspect a document you did not write before patching it, and leave a call whose check passed: a document with errors or placeholders is not done. Export needs the bot's Computer; writing, patching and checking text do not.",
  inputSchema: {
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: [...DOC_MODE_ACTIONS],
        description:
          "inspect: outline and stats of a document. create: write a new one from content or a template. patch: apply edits to a text document already in Drive. check: QA a document. export: compile to DOCX, PDF or both. template_*: save, list, read or delete a saved template.",
      },
      file_id: {
        type: "string",
        minLength: 1,
        description: "Space Drive file id: the document inspect, patch, check and export read.",
      },
      name: {
        type: "string",
        maxLength: 255,
        description:
          "Filename to save or export as, with or without its extension (default: the template name or the document's first heading). For template_save, template_get and template_delete it is the template name instead.",
      },
      format: {
        type: "string",
        enum: [...DOC_MODE_FORMATS],
        description:
          "For create, the source format of content: markdown (default), typst or html. For export, the target: docx, pdf, or docx+pdf for both in one call; inline content is markdown unless format is a source format. Left out, export picks docx for markdown and docx templates, pdf for typst and html.",
      },
      content: {
        type: "string",
        description:
          "The text of the document for create, check and export, or the template body for template_save. Give this or file_id, not both.",
      },
      folder_id: {
        type: "string",
        minLength: 1,
        description:
          "Space Drive folder to save the new document in; the bot's own folder by default.",
      },
      description: {
        type: "string",
        maxLength: 300,
        description: "One line shown under the file in Space Drive.",
      },
      slug: {
        type: "string",
        maxLength: 64,
        description: "Short Drive slug for the saved file; derived from the name by default.",
      },
      edits: {
        type: "array",
        maxItems: 50,
        description:
          "Ordered edits for patch, applied one after another. replace_section swaps the body under a heading and keeps the heading line; insert_after_section adds text at the end of that section; append_section adds a new section at the end of the document; replace_text swaps every exact occurrence of find.",
        items: {
          type: "object",
          properties: {
            op: {
              type: "string",
              enum: ["replace_section", "insert_after_section", "append_section", "replace_text"],
              description: "Which edit to make.",
            },
            heading: {
              type: "string",
              maxLength: 400,
              description:
                "The heading text to act on, matched case-insensitively without its # or = marks. Required by replace_section and insert_after_section, and the new heading for append_section.",
            },
            find: {
              type: "string",
              maxLength: 2000,
              description: "Exact text to replace. Required by replace_text.",
            },
            content: {
              type: "string",
              description:
                "The replacement text: the new section body, the text to insert or append, or what replaces find. Empty text clears a section or deletes the matched text.",
            },
          },
          required: ["op", "content"],
          additionalProperties: false,
        },
      },
      template_name: {
        type: "string",
        description:
          "A saved template whose body, rules and variables fill this document on create or export.",
      },
      variables: {
        type: "object",
        additionalProperties: true,
        description:
          "Values for the template's {{tags}}, by tag name, as strings, numbers or booleans.",
      },
      rules: {
        type: "object",
        properties: {
          forbidRunningFooter: {
            type: "boolean",
            description: "Fail the check when a running footer repeats the title, version or date.",
          },
          forbidAiAttribution: {
            type: "boolean",
            description: "Fail the check when the text credits an AI tool for the document.",
          },
          forbidPlaceholders: {
            type: "boolean",
            description: "Fail the check on placeholder text such as TODO, TBD or lorem ipsum.",
          },
        },
        additionalProperties: false,
        description: "Stricter output rules for the check, added to the template's own.",
      },
      source_artifact_id: {
        type: "string",
        minLength: 1,
        description:
          "Space Drive .docx file id, when the template being saved is a .docx to fill with variables rather than text.",
      },
      variables_schema: {
        type: "object",
        additionalProperties: true,
        description:
          "JSON Schema for the fields template_save records the template takes, so a later call fills the right tags.",
      },
      run_check: {
        type: "boolean",
        description:
          "Check the document on create, patch and export. Default true; turn it off only for a draft the user asked not to check yet.",
      },
      attach: {
        type: "boolean",
        description:
          "Also attach the saved document to this reply. Saved documents are listed on the end-of-turn card regardless.",
      },
    },
    required: ["action"],
    additionalProperties: false,
  },
  readOnly: false,
};
