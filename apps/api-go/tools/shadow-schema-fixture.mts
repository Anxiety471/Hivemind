/**
 * Emits the schema tables the gateway's shadow diff detail uses (internal/local/diffdetail.go).
 * The detail prints nothing raw unless a TypeScript OUTPUT schema declares the field and its type;
 * everything else is logged as an equal-length flag and a keyed hash. TypeScript's zod is the
 * oracle: each procedure's output schema is converted with zod's own JSON Schema export and
 * walked, so a new field shows up by regenerating and a stale table fails
 * TestShadowSchemaIsCurrent.
 *
 * Every property name any output schema declares is classified by what ALL its declarations say.
 * A name declared two ways (a string here, a number there) earns no printing right: the table
 * only grants a right the schema grants everywhere the name appears.
 *
 *   properties   every declared property name: only these are printed as object keys. A record
 *                or free-form value's keys are user data and are never in this set unless some
 *                schema also declares the same name.
 *   freeform     names with a declaration that is any/unknown, a record, a catch-all object or an
 *                untyped array: nothing below such a key is trusted, whatever the names under it.
 *   enums        name -> the values an enum / literal declaration allows. A value is printed only
 *                when it is a member.
 *   datetimes    names only ever declared as a datetime string (z.string().datetime()).
 *   ids          names that read as identifiers (id, fooId, fooIds), are only ever declared as
 *                plain strings and are not on ID_DENYLIST (identifiers a user or provider supplies).
 *   numbers      names only ever declared as numbers AND on NUMBER_ALLOWLIST below: the counts,
 *                sequence numbers, versions and sizes whose value a read-race analysis needs.
 *                Money, dates-as-integers, card expiry and contact digits are not on it.
 *
 * Usage, from the repository root:
 *   node_modules/.bin/tsx apps/api-go/tools/shadow-schema-fixture.mts \
 *     > apps/api-go/internal/local/shadow_schema.json
 */
import { appContract } from "../../../packages/contracts/src/rpc/app-contract.ts";

type Node = any;
type Defs = Record<string, Node>;

/**
 * Identifier-named fields that are NOT row ids the system generated: a value the user, a provider
 * or a model supplied (a Cloudflare account / gateway, a project, an OAuth client, a login or OAuth
 * session, an external identity, an audit target / actor, a model slug, a voice, a tool call, a
 * connector, an external chat channel, a job or operation, an imported server or agent). Their schemas are plain strings, so
 * whatever the user typed there is an id-shaped string as far as the walker can tell: these are
 * never in `ids`, and their values are hashed like any other text. Reviewed like NUMBER_ALLOWLIST:
 * a new `fooId` that is not a cuid/UUID the system minted belongs here.
 */
const ID_DENYLIST = [
  "accountId",
  "gatewayId",
  "projectId",
  "oauthClientId",
  "loginId",
  "sessionId",
  "identityId",
  "targetId",
  "actorId",
  "modelId",
  "enabledModelIds",
  "visionModelIds",
  "voiceId",
  "callId",
  "connectorId",
  "channelId",
  "jobId",
  "operationId",
  "executionId",
  "answerId",
  "serverId", // from an imported agent file
  "agentId", // a subagent block / usage row names the agent the model or user gave
];

/**
 * Property names whose number may be printed. Each must be declared number-typed (and nothing
 * else) by the output schemas; the generator fails otherwise, so a rename cannot leave a stale
 * grant. The rule for membership: a count, an ordinal, a size or a version of something the
 * system itself produces, never a quantity the user owns (money, balances, limits they set),
 * never a number a user typed (a phone, a postal code, a card field, free JSON).
 */
const NUMBER_ALLOWLIST = [
  "seq", // event sequence numbers: where in a thread's history a row sits
  "coveredThroughSeq",
  "unreadAfterSeq",
  "count", // counts of rows the system itself tallied
  "totalRows",
  "memberCount",
  "botCount",
  "skillCount",
  "toolCount",
  "versionCount",
  "steerCount",
  "callsCount",
  "writesCount",
  "toolCalls",
  "modelCalls",
  "attempt", // retry bookkeeping
  "attempts",
  "retryAttempt",
  "turn",
  "hop",
  "index", // a position in a list the system built
  "position",
  "durationMs", // how long something the system ran took
  "durationSeconds",
  "bytes", // sizes of stored objects
  "totalBytes",
  "filesChanged",
];

const kinds = new Map<string, Set<string>>();
const enums = new Map<string, Set<string>>();

const resolve = (node: Node, defs: Defs): Node | undefined =>
  typeof node?.$ref === "string" ? defs[node.$ref.replace(/^#\/\$defs\//, "")] : node;

/** The values an enum-shaped node can take, or null when any branch is not an enum. */
function literals(node: Node, defs: Defs, seen: Set<Node>): string[] | null {
  if (node === null || typeof node !== "object" || seen.has(node)) return null;
  seen.add(node);
  const target = resolve(node, defs);
  if (target !== node) return target ? literals(target, defs, seen) : null;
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

/** What one declaration says about its value: a set of kinds (a union has several). */
function classify(node: Node, defs: Defs, seen: Set<Node>): Set<string> {
  const out = new Set<string>();
  if (node === true || node === undefined) return out.add("free");
  if (node === null || typeof node !== "object") return out.add("other");
  if (seen.has(node)) return out; // a cycle adds nothing the first visit did not
  seen.add(node);
  const target = resolve(node, defs);
  if (target !== node) return target ? classify(target, defs, seen) : out.add("other");
  if (Object.keys(node).length === 0) return out.add("free"); // z.any() / z.unknown()
  if (Array.isArray(node.enum)) {
    return out.add(node.enum.every((v: unknown) => typeof v === "string") ? "enum" : "other");
  }
  if (node.const !== undefined) return out.add(typeof node.const === "string" ? "enum" : "other");
  for (const key of ["anyOf", "oneOf", "allOf"]) {
    if (Array.isArray(node[key])) {
      for (const branch of node[key]) {
        if (branch?.type === "null") continue;
        for (const kind of classify(branch, defs, new Set(seen))) out.add(kind);
      }
      return out;
    }
  }
  const types: string[] = Array.isArray(node.type) ? node.type : [node.type];
  for (const type of types) {
    switch (type) {
      case "null":
        break;
      case "string":
        out.add(node.format === "date-time" ? "datetime" : "string");
        break;
      case "number":
      case "integer":
        out.add("number");
        break;
      case "boolean":
        out.add("boolean");
        break;
      case "array":
        for (const kind of classify(node.items, defs, new Set(seen))) out.add(kind);
        break;
      case "object": {
        const extra = node.additionalProperties;
        const open = extra === true || (extra !== undefined && extra !== false);
        out.add(node.properties && !open ? "object" : "free");
        break;
      }
      default:
        out.add(type === undefined ? "free" : "other");
    }
  }
  return out;
}

function declare(name: string, child: Node, defs: Defs): void {
  let set = kinds.get(name);
  if (!set) kinds.set(name, (set = new Set()));
  for (const kind of classify(child, defs, new Set())) set.add(kind);
  const values = literals(child, defs, new Set());
  if (values !== null) {
    let members = enums.get(name);
    if (!members) enums.set(name, (members = new Set()));
    for (const value of values) members.add(value);
  }
}

function walk(node: Node, defs: Defs, visited: Set<Node>): void {
  if (node === null || typeof node !== "object" || visited.has(node)) return;
  visited.add(node);
  const target = resolve(node, defs);
  if (target !== node) {
    if (target) walk(target, defs, visited);
    return;
  }
  if (node.properties && typeof node.properties === "object") {
    for (const [key, child] of Object.entries<Node>(node.properties)) {
      declare(key, child, defs);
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
for (const [name, meta] of all) {
  const schema = meta.outputSchema;
  // Event-iterator procedures (subscribe) carry no plain output schema and are never compared.
  if (!schema?.["~standard"]?.jsonSchema) continue;
  // zod's own Standard JSON Schema export: the contract's schemas may come from a second zod
  // copy, which a zod resolved from here could not convert.
  const json = schema["~standard"].jsonSchema.output({
    target: "draft-2020-12",
    libraryOptions: { unrepresentable: "any", cycles: "ref", reused: "inline" },
  }) as Node;
  // Untrusted is carried by key NAMES, and a root has none: a free-form root (a record, an
  // any/unknown, an array of those) would be walked as trusted. None exists today; a new one must
  // be a decision (the detail would need the procedure name), not a silent leak.
  if (classify(json, json.$defs ?? {}, new Set()).has("free")) {
    console.error(`${name}: the output schema's root is free-form; the shadow diff detail cannot withhold it`);
    process.exit(1);
  }
  walk(json, json.$defs ?? {}, new Set());
  walked++;
}
if (walked < 300) {
  console.error(`only ${walked} output schemas walked; the contract tree changed shape`);
  process.exit(1);
}

const only = (name: string, kind: string): boolean => {
  const set = kinds.get(name);
  return set !== undefined && set.size === 1 && set.has(kind);
};
const sorted = (names: Iterable<string>): string[] => [...names].sort();

for (const name of NUMBER_ALLOWLIST) {
  if (!kinds.has(name)) continue; // an allowlisted name no schema declares grants nothing
  if (!only(name, "number")) {
    console.error(`NUMBER_ALLOWLIST: ${name} is not declared as a number only: ${[...kinds.get(name)!]}`);
    process.exit(1);
  }
}

const enumTable: Record<string, string[]> = {};
for (const name of sorted(enums.keys())) enumTable[name] = sorted(enums.get(name)!);
const ids = sorted(kinds.keys()).filter((name) => /^(id|[a-z][A-Za-z0-9]*Ids?)$/.test(name) && only(name, "string") && !ID_DENYLIST.includes(name));
const out = {
  procedures: walked,
  properties: sorted(kinds.keys()),
  freeform: sorted([...kinds.keys()].filter((name) => kinds.get(name)!.has("free"))),
  datetimes: sorted([...kinds.keys()].filter((name) => only(name, "datetime"))),
  ids,
  numbers: sorted(NUMBER_ALLOWLIST.filter((name) => only(name, "number"))),
  enums: enumTable,
};
process.stdout.write(JSON.stringify(out, null, 1) + "\n");
