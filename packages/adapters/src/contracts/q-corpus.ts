/**
 * Shared by the lane Q fixture generators: runs a procedure's REAL input schema (taken from the
 * app contract, never re-typed) over a deterministic corpus and records the exact zod issues.
 * A Go parser must give the same issue array for every raw input; the Go side compares them
 * with `internal/validate` helpers, so a schema change in TypeScript fails the staleness test.
 *
 * `raw` is the request's JSON text (null: no body, which zod sees as `undefined`). `issues` is
 * what oRPC puts under `data.issues` — the standard-schema issue list the schema returns, which
 * for zod 4 are `result.error.issues` verbatim — or `[]` when the input parses.
 */
import { appContract } from "@rakazo/contracts/rpc/app-contract.js";

export const ABSENT = Symbol("absent");

export type CorpusEntry = { raw: string | null; issues: unknown[]; output?: unknown };

/** The contract's input schema for a dotted procedure name, or undefined when it takes no input. */
export function inputSchema(procedure: string): any {
  let node: any = appContract;
  for (const part of procedure.split(".")) node = node?.[part];
  if (!node?.["~orpc"]) throw new Error(`${procedure} is not in the app contract`);
  return node["~orpc"].inputSchema;
}

export function outputSchema(procedure: string): any {
  let node: any = appContract;
  for (const part of procedure.split(".")) node = node?.[part];
  if (!node?.["~orpc"]) throw new Error(`${procedure} is not in the app contract`);
  return node["~orpc"].outputSchema;
}

/** Parses `raw` as the transport does (JSON), then validates with the schema. */
export function issuesFor(schema: any, raw: string | null): { issues: unknown[]; value?: unknown } {
  const value = raw === null ? undefined : JSON.parse(raw);
  const result = schema.safeParse(value);
  if (result.success) return { issues: [], value: result.data };
  return { issues: JSON.parse(JSON.stringify(result.error.issues)) };
}

function lcg(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

/** The raw bodies that are not an object, plus every probe value placed alone at the root. */
export const ROOT_PROBES: Array<string | null> = [
  null,
  "null",
  "0",
  "1",
  '""',
  '"x"',
  "true",
  "false",
  "[]",
  '["x"]',
  "{}",
  '{"length":1}',
];

/**
 * Object-input corpus: every field is probed with every pool value one at a time against a valid
 * `base`, then a seeded sample of simultaneous mutations, then unknown keys.
 */
export function objectCorpus(
  procedure: string,
  base: Record<string, unknown>,
  pools: Record<string, unknown[]>,
  options: { seed?: number; pairs?: number; extra?: string[] } = {},
): CorpusEntry[] {
  const schema = inputSchema(procedure);
  const raws = new Set<string | null>(ROOT_PROBES);
  const encode = (object: Record<string, unknown>) => {
    const copy: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(object)) if (value !== ABSENT) copy[key] = value;
    return JSON.stringify(copy);
  };
  raws.add(encode(base));
  const fields = Object.keys(pools);
  for (const field of fields) {
    const pool = pools[field] ?? [];
    for (const value of pool) raws.add(encode({ ...base, [field]: value }));
  }
  const next = lcg(options.seed ?? 7);
  for (let index = 0; index < (options.pairs ?? 120); index += 1) {
    const mutated: Record<string, unknown> = { ...base };
    const count = 2 + Math.floor(next() * 3);
    for (let step = 0; step < count; step += 1) {
      const field = fields[Math.floor(next() * fields.length)];
      if (field === undefined) continue;
      const pool = pools[field];
      if (pool === undefined) continue;
      mutated[field] = pool[Math.floor(next() * pool.length)];
    }
    raws.add(encode(mutated));
  }
  raws.add(encode({ ...base, unknownKey: 1 }));
  raws.add(encode(Object.fromEntries(fields.map((field) => [field, ABSENT]))));
  for (const extra of options.extra ?? []) raws.add(extra);
  return [...raws]
    .map((raw) => ({ raw, ...issuesFor(schema, raw) }))
    .map(({ raw, issues }) => ({ raw, issues }));
}

/** Strings straddling a length bound, for `.max(n)` / `.min(n)` probes. */
export function lengthProbes(bound: number): string[] {
  return ["x".repeat(bound - 1), "x".repeat(bound), "x".repeat(bound + 1)];
}

export const SCALARS: unknown[] = [
  null,
  true,
  false,
  0,
  1,
  -1,
  1.5,
  "",
  "a",
  [],
  ["a"],
  [1],
  {},
  { a: 1 },
];
