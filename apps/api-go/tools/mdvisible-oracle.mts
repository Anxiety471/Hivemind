/**
 * The TypeScript oracle for the Go port of visibleTextFromMarkdown: reads a
 * corpus of {"name","markdown"} (base64 UTF-16LE) lines and writes
 * {"name","text"} lines with what the real renderer produces.
 *
 *   node_modules/.bin/tsx apps/api-go/tools/mdvisible-oracle.mts \
 *     --corpus apps/api-go/internal/mdvisible/testdata/corpus.jsonl \
 *     > apps/api-go/internal/mdvisible/testdata/expected.jsonl
 *
 * `--mdast <file>` also writes the mdast JSON per case, as a debugging aid (the
 * file is scratch: run the Go side with MDVISIBLE_AST=<file> to compare).
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { visibleTextFromMarkdown } from "../../../packages/core/src/messages/message-quote.js";

// pnpm's isolated layout: these are dependencies of packages/core, not of this
// tool, so import the installed copy by path.
const pnpm = join(import.meta.dirname, "..", "..", "..", "node_modules", ".pnpm");
function resolvePackage(name: string, file = "index.js"): string {
  const entry = readdirSync(pnpm).filter((candidate) => candidate.startsWith(`${name}@`))[0];
  if (!entry) throw new Error(`${name} is not installed`);
  return join(pnpm, entry, "node_modules", name, file);
}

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

function encode(text: string): string {
  const bytes = new Uint8Array(text.length * 2);
  for (let index = 0; index < text.length; index++) {
    const unit = text.charCodeAt(index);
    bytes[index * 2] = unit & 0xff;
    bytes[index * 2 + 1] = unit >> 8;
  }
  return Buffer.from(bytes).toString("base64");
}

const corpus = option("--corpus", "apps/api-go/internal/mdvisible/testdata/corpus.jsonl");
const ast = option("--mdast", "");
const out: string[] = [];
const astLines: string[] = [];

for (const line of readFileSync(corpus, "utf8").split("\n")) {
  if (!line) continue;
  const entry = JSON.parse(line) as { name: string; markdown: string };
  const markdown = decode(entry.markdown);
  out.push(JSON.stringify({ name: entry.name, text: encode(visibleTextFromMarkdown(markdown)) }));
}

if (ast) {
  const { unified } = await import(resolvePackage("unified"));
  const remarkParse = (await import(resolvePackage("remark-parse"))).default;
  const remarkGfm = (await import(resolvePackage("remark-gfm"))).default;
  const parser = unified().use(remarkParse).use(remarkGfm);
  for (const line of readFileSync(corpus, "utf8").split("\n")) {
    if (!line) continue;
    const entry = JSON.parse(line) as { name: string; markdown: string };
    astLines.push(JSON.stringify({ name: entry.name, ast: parser.parse(decode(entry.markdown)) }));
  }
  writeFileSync(ast, astLines.join("\n") + "\n");
}

process.stdout.write(out.join("\n") + "\n");
