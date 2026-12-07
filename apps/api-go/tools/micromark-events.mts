/**
 * The micromark event oracle: reads a corpus of {"name","markdown"} (base64
 * UTF-16LE) lines and writes one line per case with the token stream
 * remark-parse + remark-gfm produces:
 *
 *   {"name":"…","events":[["enter","paragraph",1,1,0,1,1,0],…]}
 *
 * Each event is [kind, tokenType, startLine, startColumn, startOffset, endLine,
 * endColumn, endOffset] plus an optional "contentType" flag on chunk tokens. A
 * diagnostic for the Go tokenizer port (internal/micromark): the mdast and text
 * layers can only be right when this stream matches.
 *
 *   node_modules/.bin/tsx apps/api-go/tools/micromark-events.mts \
 *     --corpus /tmp/corpus.jsonl > /tmp/events.jsonl
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

// pnpm's isolated layout: micromark is not a root dependency, so import the
// installed copy by path.
const pnpm = join(import.meta.dirname, "..", "..", "..", "node_modules", ".pnpm");
function resolvePackage(name: string, file = "index.js"): string {
  const entry = readdirSync(pnpm).filter((candidate) => candidate.startsWith(`${name}@`))[0];
  if (!entry) throw new Error(`${name} is not installed`);
  return join(pnpm, entry, "node_modules", name, file);
}
const { parse, postprocess, preprocess } = (await import(resolvePackage("micromark"))) as typeof import("micromark");
const { gfm } = (await import(resolvePackage("micromark-extension-gfm"))) as typeof import("micromark-extension-gfm");

function option(name: string, fallback: string): string {
  const index = process.argv.indexOf(name);
  if (index !== -1 && process.argv[index + 1] !== undefined) return process.argv[index + 1]!;
  const prefix = `${name}=`;
  const match = process.argv.find((argument) => argument.startsWith(prefix));
  return match ? match.slice(prefix.length) : fallback;
}

function decode(base64: string): string {
  const bytes = Buffer.from(base64, "base64");
  const units = new Array<number>(bytes.length / 2);
  for (let index = 0; index < units.length; index++) {
    units[index] = bytes[index * 2]! | (bytes[index * 2 + 1]! << 8);
  }
  let out = "";
  for (let index = 0; index < units.length; index += 8192) {
    out += String.fromCharCode(...units.slice(index, index + 8192));
  }
  return out;
}

const corpus = option("--corpus", "");
const gfmOn = option("--gfm", "1") !== "0";
const lines: string[] = [];

for (const line of readFileSync(corpus, "utf8").split("\n")) {
  if (!line) continue;
  const entry = JSON.parse(line) as { name: string; markdown: string };
  const value = decode(entry.markdown);
  const parser = parse({ extensions: gfmOn ? [gfm()] : [] });
  const events = postprocess(parser.document().write(preprocess()(value, undefined, true)));
  const out: unknown[] = [];
  for (const event of events) {
    const [kind, token] = event as [string, Record<string, any>];
    const item: unknown[] = [
      kind,
      token.type,
      token.start.line,
      token.start.column,
      token.start.offset,
      token.end.line,
      token.end.column,
      token.end.offset,
    ];
    if (token.contentType) item.push(token.contentType);
    else if (token._container) item.push("container");
    out.push(item);
  }
  lines.push(JSON.stringify({ name: entry.name, events: out }));
}

process.stdout.write(lines.join("\n") + "\n");
