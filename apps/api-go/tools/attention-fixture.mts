/**
 * Emits the oracle for the Go ticket DTO's read of tickets.attentionTriage
 * (`internal/procedures/tickets/attention.go`). TypeScript is the oracle: every input is the raw
 * column text, parsed with JSON.parse as Prisma does, then read with readTicketAttentionTriage
 * (packages/db/src/artifacts/board.ts) and serialized with JSON.stringify, so the expected value
 * carries zod's key order, number formatting and its refusal of any shape it does not know.
 *
 * Usage, from the repository root:
 *   node_modules/.bin/tsx apps/api-go/tools/attention-fixture.mts \
 *     > apps/api-go/internal/procedures/tickets/testdata/attention-oracle.json
 */
import { readTicketAttentionTriage } from "../../../packages/db/src/artifacts/board.ts";

const base = {
  verdict: "needs_person",
  category: "credential",
  probabilities: { bot_can_do: 0.1, credential: 0.9 },
  model: "m",
  rubricVersion: "v1",
  ticketUpdatedAt: "2026-11-30T00:00:00.000Z",
  triagedAt: "2026-11-30T00:00:01.000Z",
};
const withField = (patch: Record<string, unknown>) => JSON.stringify({ ...base, ...patch });
const without = (key: string) => {
  const copy: Record<string, unknown> = { ...base };
  delete copy[key];
  return JSON.stringify(copy);
};

const inputs: string[] = [
  "null",
  "{}",
  "[]",
  '"x"',
  "1",
  "true",
  JSON.stringify(base),
  withField({ verdict: "bot_can_proceed", category: "bot_can_do" }),
  withField({ category: "unsure" }),
  withField({ category: "returned" }),
  withField({ category: "payment" }),
  withField({ category: "irreversible" }),
  withField({ category: "preference" }),
  withField({ category: "physical" }),
  withField({ category: "bogus" }),
  withField({ category: null }),
  withField({ verdict: "maybe" }),
  withField({ verdict: 1 }),
  without("verdict"),
  without("category"),
  without("model"),
  without("rubricVersion"),
  without("ticketUpdatedAt"),
  without("triagedAt"),
  without("probabilities"),
  withField({ model: 3 }),
  withField({ model: null }),
  withField({ model: "" }),
  withField({ triagedAt: false }),
  withField({ probabilities: null }),
  withField({ probabilities: {} }),
  withField({ probabilities: [] }),
  withField({ probabilities: "x" }),
  withField({ probabilities: 0.5 }),
  withField({ probabilities: { a: 1.5 } }),
  withField({ probabilities: { a: -0.1 } }),
  withField({ probabilities: { a: "0.5" } }),
  withField({ probabilities: { a: null } }),
  withField({ probabilities: { a: 0, b: 1 } }),
  withField({ probabilities: { z: 0.25, a: 0.75, m: 0.5 } }),
  withField({ probabilities: { b: 0.5, "10": 0.1, a: 0.2, "2": 0.3, "01": 0.4, "4294967295": 0.6, "4294967294": 0.7 } }),
  withField({ probabilities: { a: 1e-7, b: 0.30000000000000004, c: 0.1, d: 0.5e-6, e: 1e-6 } }),
  '{"verdict":"needs_person","category":"credential","probabilities":{"a":0.10,"b":1.0,"c":0e0,"d":1E0},"model":"m","rubricVersion":"v1","ticketUpdatedAt":"t","triagedAt":"t"}',
  withField({ steerCount: 0 }),
  withField({ steerCount: 1, steeredAt: "2026-11-30T00:00:02.000Z" }),
  withField({ steerCount: -1 }),
  withField({ steerCount: 1.5 }),
  withField({ steerCount: "1" }),
  withField({ steerCount: null }),
  withField({ steerCount: true }),
  withField({ steerCount: 9007199254740991 }),
  withField({ steerCount: 9007199254740992 }),
  withField({ steeredAt: null }),
  withField({ steeredAt: 5 }),
  withField({ steeredAt: "x" }),
  '{"verdict":"needs_person","category":"credential","probabilities":null,"model":"m","rubricVersion":"v1","ticketUpdatedAt":"t","triagedAt":"t","steerCount":1.0}',
  '{"verdict":"needs_person","category":"credential","probabilities":null,"model":"m","rubricVersion":"v1","ticketUpdatedAt":"t","triagedAt":"t","steerCount":1e2}',
  withField({ extra: 1, nested: { a: 1 } }),
  withField({ model: "caf\u00e9 \u2028 \ud83d\ude00" }),
  withField({ model: "line\nbreak \"quoted\" back\\slash \u0001" }),
];

const cases = inputs.map((raw) => {
  const result = readTicketAttentionTriage({ id: "t", attentionTriage: JSON.parse(raw) });
  return { raw, want: JSON.stringify(result) };
});
process.stdout.write(`${JSON.stringify(cases, null, 1)}\n`);
