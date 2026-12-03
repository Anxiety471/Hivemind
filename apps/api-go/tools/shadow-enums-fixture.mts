/**
 * Emits the enum-field table the gateway's shadow diff detail uses (internal/local/diffdetail.go):
 * for every property name that some procedure's OUTPUT schema declares as an enum or a literal,
 * the set of values it can take. A body diff on such a field may log both values; a field not in
 * the table is a free string and only its length and a keyed hash are logged.
 *
 * TypeScript's zod is the oracle: each procedure's output schema is converted with
 * z.toJSONSchema(io: "output") and walked, so a new enum shows up by regenerating.
 *
 * Usage, from the repository root:
 *   node_modules/.bin/tsx apps/api-go/tools/shadow-enums-fixture.mts \
 *     > apps/api-go/internal/local/shadow_enums.json
 */
import { appContract } from "../../../packages/contracts/src/rpc/app-contract.ts";

type Node = any;

const table = new Map<string, Set<string>>();

function literals(node: Node, defs: Record<string, Node>, seen: Set<Node>): string[] | null {
  // The values an enum-shaped node can take, or null when any branch is free-form.
  if (node === null || typeof node !== "object" || seen.has(node)) return null;
  seen.add(node);
  if (typeof node.$ref === "string") {
    const target = defs[node.$ref.replace(/^#\/\$defs\//, "")];
    return target ? literals(target, defs, seen) : null;
  }
  if (Array.isArray(node.enum)) {
    return node.enum.every((v: unknown) => typeof v === "string") ? node.enum : null;
  }
  if (typeof node.const === "string") return [node.const];
  const branches: Node[] | undefined = node.anyOf ?? node.oneOf;
  if (Array.isArray(branches)) {
    const out: string[] = [];
    let any = false;
    for (const branch of branches) {
      if (branch?.type === "null") continue;
      const values = literals(branch, defs, seen);
      if (values === null) return null;
      out.push(...values);
      any = true;
    }
    return any ? out : null;
  }
  if (node.type === "array" && node.items) return literals(node.items, defs, seen);
  return null;
}

function walk(node: Node, defs: Record<string, Node>, visited: Set<Node>): void {
  if (node === null || typeof node !== "object" || visited.has(node)) return;
  visited.add(node);
  if (typeof node.$ref === "string") {
    const target = defs[node.$ref.replace(/^#\/\$defs\//, "")];
    if (target) walk(target, defs, visited);
    return;
  }
  if (node.properties && typeof node.properties === "object") {
    for (const [key, child] of Object.entries<Node>(node.properties)) {
      const values = literals(child, defs, new Set());
      if (values !== null) {
        let set = table.get(key);
        if (!set) table.set(key, (set = new Set()));
        for (const value of values) set.add(value);
      }
      walk(child, defs, visited);
    }
  }
  for (const key of ["items", "additionalProperties", "not", "if", "then", "else"]) {
    if (node[key] && typeof node[key] === "object") walk(node[key], defs, visited);
  }
  for (const key of ["anyOf", "oneOf", "allOf", "prefixItems"]) {
    if (Array.isArray(node[key])) for (const child of node[key]) walk(child, defs, visited);
  }
}

function procedures(tree: any, path: string[], out: [string, any][]): void {
  if (tree && typeof tree === "object" && "~orpc" in tree) {
    out.push([path.join("."), tree["~orpc"]]);
    return;
  }
  if (tree && typeof tree === "object") {
    for (const [key, child] of Object.entries(tree)) procedures(child, [...path, key], out);
  }
}

const all: [string, any][] = [];
procedures(appContract, [], all);
let walked = 0;
for (const [, meta] of all) {
  const schema = meta.outputSchema;
  // Event-iterator procedures (subscribe) carry no plain output schema and are never compared.
  if (!schema?.["~standard"]?.jsonSchema) continue;
  // zod's own Standard JSON Schema export: the contract's schemas may come from a second zod
  // copy, which the one resolved above cannot convert.
  const json = schema["~standard"].jsonSchema.output({
    target: "draft-2020-12",
    libraryOptions: { unrepresentable: "any", cycles: "ref", reused: "inline" },
  }) as Node;
  walk(json, json.$defs ?? {}, new Set());
  walked++;
}
if (walked < 300) {
  console.error(`only ${walked} output schemas walked; the contract tree changed shape`);
  process.exit(1);
}
const fields: Record<string, string[]> = {};
for (const key of [...table.keys()].sort()) fields[key] = [...table.get(key)!].sort();
process.stdout.write(JSON.stringify({ procedures: walked, fields }, null, 1) + "\n");
