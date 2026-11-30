/**
 * Loads the public-suffix trie exactly as tldts ships it to the API at runtime. Shared by the two
 * publicsuffix fixture generators so both read the same copy.
 *
 * tldts' package.json `main` is dist/cjs/index.js; that build is the es6 sources compiled, and the
 * trie it requires is `dist/cjs/src/data/trie.js`. The arrays are exported unchanged.
 *
 * The lookup in tldts binary-searches djb2 hashes of each node's edges and then verifies the label.
 * That equals a plain label lookup only if every node's edges are sorted by hash and no label
 * repeats within a node; `loadTrie` asserts both, so a tldts release that breaks either makes the
 * generator fail instead of the Go port silently diverging.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

// apps/api-go has no tldts of its own; resolve packages/core's copy, as the API does.
const requireFromCore = createRequire(
  new URL("../../../packages/core/package.json", import.meta.url),
);

export interface Trie {
  tldts: string;
  nodeFlags: number[];
  edgeStart: number[];
  edgeLength: number[];
  edgeChild: number[];
  labelText: string;
  rulesRoot: number;
  exceptionsRoot: number;
}

export function loadTrie(): Trie {
  const main = requireFromCore.resolve("tldts");
  if (path.relative(path.dirname(path.dirname(main)), main) !== path.join("cjs", "index.js")) {
    throw new Error(`tldts main is ${main}, expected dist/cjs/index.js`);
  }
  const pkgDir = path.resolve(path.dirname(main), "../..");
  const pkg = JSON.parse(readFileSync(path.join(pkgDir, "package.json"), "utf8")) as {
    name: string;
    version: string;
  };
  if (pkg.name !== "tldts") throw new Error(`${pkgDir} is not tldts`);
  const data = requireFromCore(path.join(pkgDir, "dist/cjs/src/data/trie.js")) as Record<
    string,
    unknown
  >;
  const trie: Trie = {
    tldts: pkg.version,
    nodeFlags: Array.from(data.nodeFlags as ArrayLike<number>),
    edgeStart: Array.from(data.edgeStart as ArrayLike<number>),
    edgeLength: Array.from(data.edgeLength as ArrayLike<number>),
    edgeChild: Array.from(data.edgeChild as ArrayLike<number>),
    labelText: data.labelText as string,
    rulesRoot: data.rulesRoot as number,
    exceptionsRoot: data.exceptionsRoot as number,
  };
  assertLookupEquivalent(trie);
  return trie;
}

function assertLookupEquivalent(t: Trie): void {
  const nodes = t.nodeFlags.length;
  const edges = t.edgeLength.length;
  if (t.edgeStart.length !== nodes + 1) throw new Error("edgeStart is not nodes+1 long");
  if (t.edgeStart[nodes] !== edges || t.edgeChild.length !== edges) {
    throw new Error("edge arrays disagree on the edge count");
  }
  if (t.edgeLength.reduce((a, b) => a + b, 0) !== t.labelText.length) {
    throw new Error("edge lengths do not tile labelText");
  }
  for (let i = 0; i < t.labelText.length; i += 1) {
    const c = t.labelText.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdfff) {
      const next = t.labelText.charCodeAt(i + 1);
      if (c <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
        i += 1;
        continue;
      }
      throw new Error("labelText holds a lone surrogate; the JSON fixture cannot carry it");
    }
  }
  for (const root of [t.rulesRoot, t.exceptionsRoot]) {
    if (!(root >= 0 && root < nodes)) throw new Error("root out of range");
  }
  let offset = 0;
  for (let node = 0; node < nodes; node += 1) {
    const seen = new Set<string>();
    let previous = -1;
    for (let edge = t.edgeStart[node]; edge < t.edgeStart[node + 1]; edge += 1) {
      const end = offset + t.edgeLength[edge];
      let hash = 5381;
      for (let i = end - 1; i >= offset; i -= 1) {
        hash = (hash * 33) ^ t.labelText.charCodeAt(i);
      }
      hash >>>= 0;
      if (hash < previous) throw new Error(`node ${node}: edges are not sorted by hash`);
      previous = hash;
      const label = t.labelText.slice(offset, end);
      if (seen.has(label)) throw new Error(`node ${node}: duplicate label ${JSON.stringify(label)}`);
      seen.add(label);
      if (t.edgeChild[edge] >= nodes) throw new Error("edgeChild out of range");
      offset = end;
    }
  }
}
