/**
 * Emits the fixture behind the lane Q "constant" procedures
 * (`internal/procedures/constants/testdata/constants.json`): the answers TypeScript gives that do
 * not depend on any request, and the input refusals of the procedures that only ever answer
 * FORBIDDEN.
 *
 * - `sourcePresets` is `capabilities.sourcePresets` (routes/capabilities.ts:119) after the router's
 *   output parse of the real `MCP_SOURCE_PRESETS`; `memoryProviders` is `memory.providers`
 *   (routes/memory.ts:218) the same way over `memoryProviderDescriptors()`. They are generated
 *   because the lists and their prose change with the adapters; no hand copy.
 * - `securityEventTypes` is the enum `security.events` validates `type` against.
 * - `cases` run each always-FORBIDDEN procedure's real input schema (taken from the app contract)
 *   over a deterministic corpus and record the zod issues, so the Go parsers are proven against
 *   TypeScript's refusals, including a present `null` on every optional key.
 *
 * Two outputs, so the runtime fixture the gateway embeds stays small:
 *   node_modules/.bin/tsx packages/adapters/src/contracts/constants-fixture.ts \
 *     > apps/api-go/internal/procedures/constants/testdata/constants.json
 *   node_modules/.bin/tsx packages/adapters/src/contracts/constants-fixture.ts cases \
 *     > apps/api-go/internal/procedures/constants/testdata/constants-cases.json
 */
import { SECURITY_EVENT_TYPES } from "@rakazo/contracts/account/security-events.js";
import { MCP_SOURCE_PRESETS } from "../integrations/installed-connectors.js";
import { memoryProviderDescriptors } from "../memory/memory-provider-factory.js";
import type { CorpusEntry } from "./q-corpus.js";
import { ABSENT, lengthProbes, objectCorpus, outputSchema, SCALARS } from "./q-corpus.js";

const cases: Array<{ procedure: string; entries: CorpusEntry[] }> = [];

cases.push({
  procedure: "deployment.update",
  entries: objectCorpus(
    "deployment.update",
    {},
    {
      signupsEnabled: [ABSENT, ...SCALARS],
      signupAllowlist: [ABSENT, ...SCALARS, ["a@x.test", "b"], ["a", 1], [null], ["a", null, 2]],
      computerHost: [ABSENT, ...SCALARS, "docker", "this-mac", "other", "DOCKER"],
    },
    { seed: 11 },
  ),
});

const updaterPools = {
  repoUrl: [ABSENT, ...SCALARS, ...lengthProbes(400), "https://example.test/repo.git"],
  branch: [ABSENT, ...SCALARS, ...lengthProbes(200), "main"],
};
for (const procedure of ["updater.check", "updater.apply"])
  cases.push({ procedure, entries: objectCorpus(procedure, {}, updaterPools, { seed: 13 }) });

cases.push({
  procedure: "integrationSetup.save",
  entries: objectCorpus(
    "integrationSetup.save",
    { provider: "acme-connect" },
    {
      provider: [ABSENT, ...SCALARS, ...lengthProbes(64), "x".repeat(65), "   "],
      apiKey: [ABSENT, ...SCALARS, " key ", "\u00a0\ufeff key\u2028"],
      region: [ABSENT, ...SCALARS, "us"],
    },
    {
      seed: 17,
      extra: [
        '{"provider":"a","2":1,"1":2,"b":3}',
        '{"provider":"a","__proto__":"x"}',
        '{"provider":"a","__proto__":1}',
        '{"provider":"a","__proto__":{"x":1}}',
        '{"provider":"a","__proto__":null}',
        '{"provider":"a","__proto__":" x "}',
        '{"provider":"a","__proto__":1,"b":2}',
        '{"provider":"a","b":{"__proto__":1}}',
        '{"__proto__":1}',
        '{"provider":"a","constructor":1}',
        // An overflowing literal reads as a non-finite number, which zod names in its message.
        '{"provider":1e400}',
        '{"provider":-1e400}',
        '{"provider":"a","k":1e400}',
        "1e400",
        "-1e400",
        '{"provider":"a","provider":"b"}',
        '{"provider":"a","k":"\\ud800"}',
        // The 16,384-unit bound on a trimmed value, at its edges (kept out of the pools: 16 KB each).
        ...lengthProbes(16384).map((value) => JSON.stringify({ provider: "a", token: value })),
        JSON.stringify({ provider: "a", token: ` ${"x".repeat(16384)} ` }),
      ],
    },
  ),
});

cases.push({
  procedure: "computer.releaseInterrupted",
  entries: objectCorpus(
    "computer.releaseInterrupted",
    { id: "run-1", workersStopped: true },
    {
      id: [ABSENT, ...SCALARS, "x", "  "],
      workersStopped: [ABSENT, true, false, "true", 1, null, [], {}, "", 0],
    },
    { seed: 19 },
  ),
});

cases.push({
  procedure: "security.events",
  entries: objectCorpus(
    "security.events",
    {},
    {
      type: [
        ABSENT,
        ...SCALARS,
        SECURITY_EVENT_TYPES[0],
        SECURITY_EVENT_TYPES.at(-1),
        "auth.sign_up.",
        "AUTH.SIGN_UP",
      ],
      ip: [ABSENT, ...SCALARS, ...lengthProbes(64)],
      userId: [ABSENT, ...SCALARS, ...lengthProbes(128)],
      cursor: [ABSENT, ...SCALARS, ...lengthProbes(128)],
      limit: [ABSENT, ...SCALARS, 0, 1, 100, 499, 500, 501, 1e9, 1.0, -0, "1", "100"],
    },
    { seed: 23, pairs: 250 },
  ),
});

const parsed = (procedure: string, value: unknown) => {
  const result = outputSchema(procedure).safeParse(value);
  if (!result.success)
    throw new Error(`${procedure}: the shipped list fails its own output schema`);
  return JSON.parse(JSON.stringify(result.data));
};

const runtime = {
  source: "apps/api-go/tools/constants-fixture.mts",
  securityEventTypes: [...SECURITY_EVENT_TYPES],
  sourcePresets: parsed("capabilities.sourcePresets", MCP_SOURCE_PRESETS),
  memoryProviders: parsed("memory.providers", memoryProviderDescriptors()),
};

if (process.argv[2] === "cases") {
  const lines = ["["];
  cases.forEach((group, index) => {
    lines.push(` {"procedure": ${JSON.stringify(group.procedure)}, "entries": [`);
    group.entries.forEach((entry, position) => {
      lines.push(`  ${JSON.stringify(entry)}${position < group.entries.length - 1 ? "," : ""}`);
    });
    lines.push(` ]}${index < cases.length - 1 ? "," : ""}`);
  });
  lines.push("]");
  process.stdout.write(`${lines.join("\n")}\n`);
} else {
  const lines = ["{"];
  const entries = Object.entries(runtime);
  entries.forEach(([key, value], index) => {
    lines.push(
      ` ${JSON.stringify(key)}: ${JSON.stringify(value)}${index < entries.length - 1 ? "," : ""}`,
    );
  });
  lines.push("}");
  process.stdout.write(`${lines.join("\n")}\n`);
}
