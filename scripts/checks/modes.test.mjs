import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function read(relativePath) {
  return readFileSync(path.join(root, relativePath), "utf8");
}

function quotedList(source) {
  return [...source.matchAll(/["']([^"']+)["']/g)].map((match) => match[1]);
}

/** The body of `export const NAME = ...` up to the end of its literal, or the whole file. */
function declaration(source, name) {
  const start = source.search(new RegExp(`\\b${name}\\b`));
  assert.ok(start >= 0, `Missing ${name}`);
  return source.slice(start);
}

test("contracts and the Go API publish the same Labs in the same order", () => {
  const contracts = read("packages/contracts/src/labs.ts");
  const features = quotedList(declaration(contracts, "LAB_FEATURES").split("as const")[0]);
  assert.deepEqual(features, ["board", "code", "codeFirst", "doc", "data"]);

  // The Go API answers `labs` and `labsAvailable` itself, in this order; a feature added on one
  // side alone changes what a client sees depending on which API serves the request.
  // The list lives in the Labs package (labs.Features) since it was lifted out of me.go.
  const go = read("apps/api-go/internal/procedures/labs/labs.go");
  const start = go.search(/\bvar Features\s*=/);
  assert.ok(start >= 0, "Missing Features in the Go Labs package");
  const goFeatures = quotedList(go.slice(start).split("}")[0]);
  assert.deepEqual(goFeatures, features);
});

test("doc_mode and data_mode are offered by the tool selection", () => {
  const bridge = read("packages/adapters/src/tools/builtin-tool-bridge.ts");
  const core = declaration(bridge, "CORE_BUILTIN_TOOL_NAMES").split("]);")[0];
  assert.match(core, /\bDOC_MODE\b/);
  assert.match(core, /\bDATA_MODE\b/);

  const contracts = read("packages/contracts/src/bots/builtin-tools.ts");
  const builtin = declaration(contracts, "BUILTIN_TOOL_NAMES").split("]")[0];
  for (const name of ["doc_mode", "data_mode"]) assert.match(builtin, new RegExp(`"${name}"`));

  // Code first lists both directly: each writes files, so a script's clock and output budget
  // would hide what it produced from the turn's own receipt.
  const selection = read("packages/adapters/src/runs/tools/run-tool-selection.ts");
  const direct = declaration(selection, "CODE_FIRST_DIRECT_TOOLS").split("]);")[0];
  assert.match(direct, /\bDOC_MODE\b/);
  assert.match(direct, /\bDATA_MODE\b/);
});

test("the documentation site publishes the mode guides they link to", () => {
  const docs = read("apps/www/src/docs.ts");
  for (const slug of ["code-mode", "document-mode", "data-mode"]) {
    assert.match(docs, new RegExp(`slug: "${slug}"`));
    assert.ok(existsSync(path.join(root, `docs/${slug}.md`)), `docs/${slug}.md is missing`);
  }
});
