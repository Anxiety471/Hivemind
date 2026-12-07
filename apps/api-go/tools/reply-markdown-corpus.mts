/**
 * Real-world reply shapes for the Go reply preview (internal/procedures/threads/reply.go).
 *
 * A reply to a bot's text quotes the first line of that text as rendered Markdown. This script
 * cuts the repository's own documentation (headings, tables, lists, links, code, HTML) into
 * message-sized texts, the way a bot's answer is sized, and writes each with what the real
 * messageReplyPreview makes of it. The Go test replays every line and requires the same preview.
 *
 *   node_modules/.bin/tsx apps/api-go/tools/reply-markdown-corpus.mts
 *
 * Deterministic: a rerun writes the same file.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { messageReplyPreview } from "../../../packages/core/src/messages/message-quote.js";

const here = dirname(fileURLToPath(import.meta.url));
const docs = join(here, "../../../docs");
const output = join(here, "../internal/procedures/threads/testdata/reply-markdown-docs.jsonl");

const texts: string[] = [];
for (const file of readdirSync(docs).filter((name) => name.endsWith(".md")).sort()) {
  const source = readFileSync(join(docs, file), "utf8");
  // Cut at block boundaries so each text starts with a heading, table, list, fence or paragraph.
  const blocks = source.split(/\n{2,}/);
  const starts = [0, Math.floor(blocks.length / 3), Math.floor((2 * blocks.length) / 3)];
  for (const start of new Set(starts)) {
    let text = "";
    for (let index = start; index < blocks.length; index++) {
      const next = text ? `${text}\n\n${blocks[index]}` : (blocks[index] as string);
      if (next.length > 1200 && text) break;
      text = next;
    }
    if (text.trim()) texts.push(text.slice(0, 2400));
  }
}

const lines = [...new Set(texts)].map((text) => {
  const preview = messageReplyPreview([{ kind: "text", text }], "bot");
  return JSON.stringify({ text, preview: preview.text });
});
writeFileSync(output, `${lines.join("\n")}\n`);
console.log(`wrote ${lines.length} cases to ${output}`);
