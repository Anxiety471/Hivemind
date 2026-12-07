/**
 * Emits the input corpus behind lane R-A1's parsers: the real `autoReview.set`,
 * `preferences.adoptTimezone` and `notifications.declineIncomingCall` input schemas (taken from the
 * app contract) over a deterministic corpus, recording the exact zod issues. The Go parsers must
 * give the same refusal for every raw input.
 *
 *   node_modules/.bin/tsx apps/api-go/tools/ra1-input-fixture.mts \
 *     > apps/api-go/internal/procedures/ra1/testdata/inputs.json
 */
import { inputSchema, issuesFor } from "../../../packages/adapters/src/contracts/q-corpus.js";

const CORPUS: Record<string, Array<string | null>> = {
  "autoReview.set": [
    null,
    "{}",
    '{"scope":"account"}',
    '{"scope":"space"}',
    '{"scope":"everything"}',
    '{"scope":""}',
    '{"mode":"never"}',
    '{"mode":"auto"}',
    '{"mode":"ask"}',
    '{"mode":"sometimes"}',
    '{"mode":null}',
    '{"mode":1}',
    '{"enabled":true}',
    '{"enabled":false}',
    '{"enabled":"true"}',
    '{"enabled":1}',
    '{"skipApprovals":true}',
    '{"skipApprovals":"no"}',
    '{"mode":"auto","enabled":false,"skipApprovals":true}',
    '{"unknown":1}',
    "[]",
    '"x"',
    "0",
  ],
  "preferences.adoptTimezone": [
    null,
    "{}",
    '{"timezone":"Asia/Tokyo"}',
    '{"timezone":"utc"}',
    '{"timezone":"Etc/GMT+5"}',
    '{"timezone":"No/Such_Zone"}',
    '{"timezone":"+01:00"}',
    '{"timezone":"-05:00"}',
    '{"timezone":""}',
    '{"timezone":" "}',
    '{"timezone":"Pacific/Auckland"}',
    '{"timezone":"america/new_york"}',
    // Names the tz zip holds but Intl refuses, or that only Unicode case folding would match.
    '{"timezone":"Factory"}',
    '{"timezone":"EUROPE/\\u0130STANBUL"}',
    '{"timezone":"Asia/\\u212Aolkata"}',
    '{"timezone":"EUROPE/ISTANBUL"}',
    '{"timezone":"asia/calcutta"}',
    `{"timezone":"${"x".repeat(64)}"}`,
    `{"timezone":"${"x".repeat(65)}"}`,
    '{"timezone":null}',
    '{"timezone":1}',
    '{"timezone":"Asia/Tokyo","extra":1}',
    "[]",
  ],
  "notifications.declineIncomingCall": [
    null,
    "{}",
    '{"callId":"3f1b8a5e-6c2d-4e7f-8a9b-0c1d2e3f4a5b"}',
    '{"callId":"3F1B8A5E-6C2D-4E7F-8A9B-0C1D2E3F4A5B"}',
    '{"callId":"00000000-0000-0000-0000-000000000000"}',
    '{"callId":"3f1b8a5e-6c2d-9e7f-8a9b-0c1d2e3f4a5b"}',
    '{"callId":"not-a-uuid"}',
    '{"callId":""}',
    '{"callId":null}',
    '{"callId":1}',
    "[]",
  ],
};

const cases = Object.entries(CORPUS).map(([procedure, entries]) => {
  const schema = inputSchema(procedure);
  return {
    procedure,
    entries: entries.map((raw) => ({ raw, issues: issuesFor(schema, raw).issues })),
  };
});
process.stdout.write(`${JSON.stringify({ cases }, null, 0)}\n`);
