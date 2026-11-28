import type { MessageBlock } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import { redactBlocks } from "./run-messages.js";

const secret = "mode-secret-value";

function redacted(block: MessageBlock): MessageBlock | undefined {
  const [redactedBlock] = redactBlocks([block], [secret]);
  return redactedBlock;
}

describe("mode result redaction", () => {
  it("redacts a data result's preview cells, summary and files", () => {
    const block = redacted({
      kind: "mode_result",
      mode: "data",
      title: `Sales for ${secret}`,
      status: "ok",
      sourceName: `sheet ${secret}`,
      columns: ["name", secret],
      rows: [{ name: secret, amount: 2 }],
      totalRows: 1,
      summary: { owner: secret, rows: 1 },
      formulaCheck: { ok: false, errors: [`#VALUE! in ${secret}`] },
      files: [
        {
          name: `${secret}.xlsx`,
          mimeType: "application/vnd.ms-excel",
          contentUrl: `https://files.example.test/${secret}`,
        },
      ],
      error: `failed on ${secret}`,
    });
    expect(JSON.stringify(block)).not.toContain(secret);
    expect(block).toMatchObject({
      status: "ok",
      totalRows: 1,
      rows: [{ amount: 2 }],
      summary: { rows: 1 },
      formulaCheck: { ok: false },
    });
  });

  it("redacts a code result's tools, saved commands and previews", () => {
    const block = redacted({
      kind: "mode_result",
      mode: "code",
      status: "truncated",
      callsCount: 4,
      writesCount: 1,
      tools: ["shell", secret],
      savedCommands: [secret],
      returnPreview: `{"token":"${secret}"}`,
      outputPreview: secret,
      error: `stopped at ${secret}`,
    });
    expect(JSON.stringify(block)).not.toContain(secret);
    expect(block).toMatchObject({ status: "truncated", callsCount: 4, writesCount: 1 });
  });

  it("redacts a document result's files and checks", () => {
    const block = redacted({
      kind: "mode_result",
      mode: "doc",
      status: "warning",
      templateName: `letter ${secret}`,
      documents: [
        {
          name: `${secret}.docx`,
          mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          contentUrl: `https://files.example.test/${secret}`,
          action: "exported",
        },
      ],
      check: { ok: false, errors: [secret], warnings: [`near ${secret}`] },
    });
    expect(JSON.stringify(block)).not.toContain(secret);
    expect(block).toMatchObject({
      status: "warning",
      documents: [{ action: "exported" }],
      check: { ok: false },
    });
  });
});
