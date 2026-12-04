/**
 * Emits the fixtures behind `internal/procedures/accessgrants`: the real
 * `accessGrants.create` and `accessGrants.revoke` input schemas (taken from the app contract) run
 * over a deterministic corpus, recording the exact zod issues. The Go parser must give the same
 * issue array for every raw input, so the email grammar, the trim and lower-casing that precede
 * it, the integer bounds and the "credits or months" refinement are proven rather than copied.
 *
 * The runtime fixture is the email grammar zod applies (`z.email()`'s regular expression, as
 * JavaScript prints it), so the Go side runs the grammar TypeScript ships and never a copy:
 *   node_modules/.bin/tsx packages/adapters/src/contracts/accessgrants-fixture.ts \
 *     > apps/api-go/internal/procedures/accessgrants/testdata/email.json
 *   node_modules/.bin/tsx packages/adapters/src/contracts/accessgrants-fixture.ts cases \
 *     > apps/api-go/internal/procedures/accessgrants/testdata/input-cases.json
 */
import type { CorpusEntry } from "./q-corpus.js";
import { ABSENT, inputSchema, objectCorpus, SCALARS } from "./q-corpus.js";

if (process.argv[2] !== "cases") {
  // The grammar is whatever zod reports for an address it refuses.
  const refused = inputSchema("accessGrants.create").safeParse({ email: "", creditCents: 1 });
  const issue = refused.error.issues.find((found: any) => found.format === "email");
  process.stdout.write(`${JSON.stringify({ emailPattern: issue.pattern })}\n`);
  process.exit(0);
}

const emails = [
  "a@example.com",
  "  A@Example.COM  ",
  "\u00a0a@example.com\u2028",
  "first.last+tag@sub.example.co.uk",
  "a.b.c@example.com",
  ".a@example.com",
  "a.@example.com",
  "a..b@example.com",
  "a@b",
  "a@b.c",
  "a@b.co",
  "a@-b.com",
  "a@b-.com",
  "a@b_c.com",
  "a@bücher.example",
  "a@xn--bcher-kva.example",
  "ü@example.com",
  "a b@example.com",
  "a@exam ple.com",
  "a@example.com\n",
  '"quoted"@example.com',
  "a'b@example.com",
  "a_b-c@example.com",
  "a@@example.com",
  "@example.com",
  "a@",
  "a@.com",
  "a@example..com",
  "a@123.456.789.com",
  "a@example.c0m",
  "a@example.123",
  "K@example.com",
  "İ@example.com",
  "ǅ@example.com",
  "A@EXAMPLE.COM",
  "TEST@Example.Com",
  "",
  "   ",
  "x",
  `${"a".repeat(64)}@${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(55)}.com`,
  `${"a".repeat(240)}@example.com`,
  `${"a".repeat(241)}@example.com`,
  `${"a".repeat(242)}@example.com`,
  `${"a".repeat(243)}@example.com`,
  `  ${"a".repeat(241)}@example.com  `,
  "😀@example.com",
  "a@😀.com",
];
const money = [
  ABSENT,
  ...SCALARS,
  0,
  1,
  99,
  100_000,
  100_001,
  -1,
  1e5,
  2.5e4,
  1e21,
  "5",
  9007199254740991,
  9007199254740992,
  1.0,
];
const months = [ABSENT, ...SCALARS, 0, 1, 12, 13, -1, 6, "3", 1e2];

const entries: Array<{ procedure: string; entries: CorpusEntry[] }> = [];
entries.push({
  procedure: "accessGrants.create",
  entries: objectCorpus(
    "accessGrants.create",
    { email: "a@example.com", creditCents: 500, freeMonths: 0 },
    { email: [ABSENT, ...SCALARS, ...emails], creditCents: money, freeMonths: months },
    {
      seed: 23,
      pairs: 400,
      extra: [
        '{"email":"a@example.com"}',
        '{"email":"a@example.com","creditCents":0,"freeMonths":0}',
        '{"email":"a@example.com","creditCents":0}',
        '{"email":"a@example.com","freeMonths":0}',
        '{"email":"a@example.com","creditCents":1}',
        '{"email":"a@example.com","freeMonths":1}',
        '{"email":"bad","creditCents":0,"freeMonths":0}',
        '{"email":"a@example.com","creditCents":null,"freeMonths":0}',
        '{"email":"a@example.com","creditCents":0,"freeMonths":null}',
        '{"email":"a@example.com","creditCents":-1,"freeMonths":0}',
        '{"email":"a@example.com","creditCents":0.5,"freeMonths":0}',
        '{"email":"a@example.com","creditCents":1e400,"freeMonths":0}',
        '{"email":"\\ud800@example.com","creditCents":1}',
      ],
    },
  ),
});
entries.push({
  procedure: "accessGrants.revoke",
  entries: objectCorpus(
    "accessGrants.revoke",
    { id: "grant-1" },
    { id: [ABSENT, ...SCALARS, "x".repeat(200), "\u0000", " "] },
    { seed: 29, pairs: 20 },
  ),
});

const lines = ["["];
entries.forEach((group, index) => {
  lines.push(` {"procedure": ${JSON.stringify(group.procedure)}, "entries": [`);
  group.entries.forEach((entry, position) => {
    lines.push(`  ${JSON.stringify(entry)}${position < group.entries.length - 1 ? "," : ""}`);
  });
  lines.push(` ]}${index < entries.length - 1 ? "," : ""}`);
});
lines.push("]");
process.stdout.write(`${lines.join("\n")}\n`);
