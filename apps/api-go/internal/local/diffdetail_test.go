package local

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"strings"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/tsoracle"
)

const schemaTool = "apps/api-go/tools/shadow-schema-fixture.mts"

// TestShadowSchemaIsCurrent regenerates the schema tables from the TypeScript output schemas and
// requires the committed bytes to match: a new field, enum or number must be reviewed into the
// table, and a removed one must leave it.
func TestShadowSchemaIsCurrent(t *testing.T) {
	out := tsoracle.Generate(t, schemaTool)
	want, err := os.ReadFile("shadow_schema.json")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(out, want) {
		t.Errorf("shadow_schema.json is stale: regenerate it with\n  node_modules/.bin/tsx %s > apps/api-go/internal/local/shadow_schema.json", schemaTool)
	}
}

// TestShadowSchemaGrantsOnlyWhatTheSchemasDeclare pins the table's policy: what it must grant, and
// the names whose values are user data or money and must never be granted.
func TestShadowSchemaGrantsOnlyWhatTheSchemasDeclare(t *testing.T) {
	tables := schema()
	for _, name := range []string{"queued", "running", "finished", "failed"} {
		if !tables.enums["status"][name] {
			t.Errorf("status enum lacks %q", name)
		}
	}
	for _, name := range []string{"botName", "name", "email", "title", "note", "url", "message", "values"} {
		if tables.enums[name] != nil || tables.numbers[name] || tables.ids[name] || tables.datetimes[name] {
			t.Errorf("free-text field %q has a printing right", name)
		}
	}
	// Numbers: counts and ordinals yes; money, card fields, contact digits, token counts no.
	for _, name := range []string{"seq", "count", "durationMs", "bytes"} {
		if !tables.numbers[name] {
			t.Errorf("number allowlist lacks %q", name)
		}
	}
	for _, name := range []string{"expMonth", "expYear", "creditCents", "costUsd", "balanceUsd", "monthlyPriceCents", "phone", "postalCode", "cvc", "number", "inputTokens", "limitBytes"} {
		if tables.numbers[name] {
			t.Errorf("%q is on the number allowlist", name)
		}
	}
	for _, name := range []string{"savedSecrets", "toolResult", "toolArguments", "settings", "config", "spec", "values", "metadata"} {
		if !tables.freeform[name] {
			t.Errorf("%q is not free-form in the table", name)
		}
	}
	if !tables.ids["id"] || !tables.ids["runId"] || tables.ids["name"] {
		t.Errorf("id fields = id %v runId %v name %v", tables.ids["id"], tables.ids["runId"], tables.ids["name"])
	}
	// runs.list's updatedAt is declared z.string(), so only the delta is printable for it.
	if tables.datetimes["updatedAt"] || tables.datetimes["createdAt"] || !tables.datetimes["savedAt"] {
		t.Errorf("datetime fields: updatedAt %v createdAt %v savedAt %v", tables.datetimes["updatedAt"], tables.datetimes["createdAt"], tables.datetimes["savedAt"])
	}
	// Identifiers a user or provider supplies are declared properties but never printable ids.
	for _, name := range []string{
		"accountId", "gatewayId", "projectId", "oauthClientId", "loginId", "sessionId", "identityId", "targetId", "actorId",
		"modelId", "enabledModelIds", "visionModelIds", "voiceId", "callId", "connectorId", "channelId", "jobId", "operationId",
		"executionId", "answerId", "serverId", "agentId",
	} {
		if !tables.properties[name] || tables.ids[name] {
			t.Errorf("%q: declared %v, printable id %v (want declared, not printable)", name, tables.properties[name], tables.ids[name])
		}
	}
	for _, name := range []string{"botId", "spaceId", "threadId", "messageId", "userId", "pageId", "skillId"} {
		if !tables.ids[name] {
			t.Errorf("%q is not a printable id", name)
		}
	}
	if tables.properties["SECRET_KEY_charlie"] || tables.properties["ssn"] {
		t.Error("a name no schema declares is in the property table")
	}
}

// TestDiffKeyIsRandom pins the keyed hash's key: 32 bytes, not constant, different every time it
// is made, and the key hashes are made under is the process key.
func TestDiffKeyIsRandom(t *testing.T) {
	if len(diffKey) != 32 {
		t.Fatalf("diff key is %d bytes", len(diffKey))
	}
	if bytes.Equal(diffKey, make([]byte, 32)) || bytes.Count(diffKey, diffKey[:1]) == len(diffKey) {
		t.Error("diff key is constant")
	}
	if bytes.Equal(newDiffKey(), newDiffKey()) || bytes.Equal(newDiffKey(), diffKey) {
		t.Error("newDiffKey repeats")
	}
	if keyedHash(diffKey, "x") == keyedHash(newDiffKey(), "x") {
		t.Error("two keys hash alike")
	}
	if keyedHash([]byte("k"), "x") == keyedHash(diffKey, "x") {
		t.Error("the process key is the constant k")
	}
	_, got, _ := diff(t, `{"json":{"botName":"Alice"}}`, `{"json":{"botName":"Alicf"}}`)
	if got["ts_hash"] != keyedHash(diffKey, "Alice") {
		t.Error("a detail is hashed under a key other than the process key")
	}
}

func snapshotOf(body string) Snapshot {
	return Snapshot{Status: 200, Header: http.Header{}, Body: []byte(body)}
}

func diff(t *testing.T, tsBody, goBody string) (string, map[string]any, string) {
	t.Helper()
	equal, reason, detail := CompareDetailed(snapshotOf(tsBody), snapshotOf(goBody))
	if equal {
		t.Fatalf("bodies compared equal: %s vs %s", tsBody, goBody)
	}
	if detail == nil {
		t.Fatalf("no detail for %q", reason)
	}
	text := detail.String()
	var parsed map[string]any
	if err := json.Unmarshal([]byte(text), &parsed); err != nil {
		t.Fatalf("detail is not JSON: %v: %s", err, text)
	}
	return reason, parsed, text
}

const (
	idA = "7d1f2c3e-0a4b-4c5d-8e6f-9a0b1c2d3e4f"
	idB = "11111111-2222-4333-8444-555555555555"
	idC = "cmx5z47a0000abcdefghijklm"
)

func TestTimestampDiffOnADeclaredDatetimeFieldGivesBothValuesAndTheDelta(t *testing.T) {
	reason, got, _ := diff(t,
		`{"json":{"savedAt":"2026-12-02T10:00:00.100Z"}}`,
		`{"json":{"savedAt":"2026-12-02T10:00:00.350Z"}}`)
	if reason != "body differs at json.json.savedAt" {
		t.Errorf("reason = %q", reason)
	}
	if got["kind"] != "timestamp" || got["ts"] != "2026-12-02T10:00:00.100Z" || got["go"] != "2026-12-02T10:00:00.350Z" || got["delta_ms"] != float64(250) {
		t.Errorf("detail = %v", got)
	}
}

// runs.list's updatedAt is declared z.string(), not a datetime: the values are hashed, the delta
// (and the row) are what the race analysis uses.
func TestTimestampOnAnUndeclaredDatetimeGivesTheDeltaAndHashes(t *testing.T) {
	reason, got, text := diff(t,
		fmt.Sprintf(`{"json":{"runs":[{"runId":%q,"updatedAt":"2026-12-02T10:00:00.100Z"}]}}`, idA),
		fmt.Sprintf(`{"json":{"runs":[{"runId":%q,"updatedAt":"2026-12-02T10:00:00.350Z"}]}}`, idA))
	if reason != "body differs at json.json.runs[0].updatedAt" {
		t.Errorf("reason = %q", reason)
	}
	if got["kind"] != "timestamp" || got["delta_ms"] != float64(250) || got["ts"] != nil || got["go"] != nil || got["ts_hash"] == nil {
		t.Errorf("detail = %v", got)
	}
	if strings.Contains(text, "2026-12-02") {
		t.Errorf("a timestamp value was printed: %s", text)
	}
	row := got["row"].(map[string]any)
	if row["index"] != float64(0) || row["ts_id"] != idA || row["go_id"] != idA || row["same"] != true {
		t.Errorf("row = %v", row)
	}
}

func TestTimestampDeltaIsSignedAcrossOffsets(t *testing.T) {
	_, got, _ := diff(t,
		`{"json":{"savedAt":"2026-12-02T10:00:01.000Z"}}`,
		`{"json":{"savedAt":"2026-12-02T18:00:00.000+08:00"}}`)
	if got["delta_ms"] != float64(-1000) {
		t.Errorf("delta_ms = %v, want -1000", got["delta_ms"])
	}
}

func TestLengthDiffGivesLengthsAndRowIds(t *testing.T) {
	reason, got, _ := diff(t,
		fmt.Sprintf(`{"json":{"runs":[{"id":%q},{"id":%q}]}}`, idA, idB),
		fmt.Sprintf(`{"json":{"runs":[{"id":%q},{"id":%q},{"id":%q}]}}`, idC, idA, idB))
	if reason != "body differs at json.json.runs (length)" {
		t.Errorf("reason = %q", reason)
	}
	if got["kind"] != "length" || got["ts_len"] != float64(2) || got["go_len"] != float64(3) {
		t.Errorf("detail = %v", got)
	}
	if fmt.Sprint(got["ts_ids"]) != fmt.Sprint([]any{idA, idB}) || fmt.Sprint(got["go_ids"]) != fmt.Sprint([]any{idC, idA, idB}) {
		t.Errorf("ids = %v / %v", got["ts_ids"], got["go_ids"])
	}
	if got["only_ts"] != nil || fmt.Sprint(got["only_go"]) != fmt.Sprint([]any{idC}) {
		t.Errorf("only_ts = %v only_go = %v", got["only_ts"], got["only_go"])
	}
}

func TestRowDiffShowsDifferentRowsAtTheSameIndex(t *testing.T) {
	_, got, _ := diff(t,
		fmt.Sprintf(`{"json":{"runs":[{"id":%q,"botName":"Alice"}]}}`, idA),
		fmt.Sprintf(`{"json":{"runs":[{"id":%q,"botName":"Alice"}]}}`, idB))
	row := got["row"].(map[string]any)
	// A declared id field's id-shaped values are printed.
	if got["path"] != "json.json.runs[0].id" || row["same"] != false || row["ts_id"] != idA || row["go_id"] != idB || got["ts"] != idA || got["go"] != idB {
		t.Errorf("detail = %v", got)
	}
}

// runs.list rows are RunActivityRow: their identity is runId, not id.
func TestRunActivityRowsAreIdentifiedByRunId(t *testing.T) {
	_, got, _ := diff(t,
		fmt.Sprintf(`{"json":{"runs":[{"runId":%q,"botName":"A"},{"runId":%q,"botName":"B"}]}}`, idA, idB),
		fmt.Sprintf(`{"json":{"runs":[{"runId":%q,"botName":"C"},{"runId":%q,"botName":"A"}]}}`, idC, idA))
	row := got["row"].(map[string]any)
	if got["path"] != "json.json.runs[0].botName" || row["ts_id"] != idA || row["go_id"] != idC || row["same"] != false {
		t.Errorf("detail = %v", got)
	}
	_, got, _ = diff(t,
		fmt.Sprintf(`{"json":{"runs":[{"runId":%q}]}}`, idA),
		fmt.Sprintf(`{"json":{"runs":[{"runId":%q},{"runId":%q}]}}`, idB, idA))
	if fmt.Sprint(got["only_go"]) != fmt.Sprint([]any{idB}) || got["only_ts"] != nil {
		t.Errorf("only lists = %v / %v", got["only_ts"], got["only_go"])
	}
}

func TestStringDiffGivesEqualLengthFlagAndKeyedHashes(t *testing.T) {
	_, got, text := diff(t, `{"json":{"botName":"Alice"}}`, `{"json":{"botName":"Alicf"}}`)
	if got["kind"] != "string" || got["same_len"] != true {
		t.Errorf("detail = %v", got)
	}
	tsHash, goHash := got["ts_hash"].(string), got["go_hash"].(string)
	if len(tsHash) != 12 || len(goHash) != 12 || tsHash == goHash {
		t.Errorf("hashes = %q %q", tsHash, goHash)
	}
	if got["ts"] != nil || got["go"] != nil || strings.Contains(text, "Alic") {
		t.Errorf("a free string was printed: %s", text)
	}
	_, got, _ = diff(t, `{"json":{"botName":"Alice"}}`, `{"json":{"botName":"Alice B"}}`)
	if got["same_len"] != false {
		t.Errorf("same_len = %v for strings of different length", got["same_len"])
	}
	// Runes, not bytes: two strings of one rune each are the same length.
	_, got, _ = diff(t, `{"json":{"botName":"é"}}`, `{"json":{"botName":"e"}}`)
	if got["same_len"] != true {
		t.Errorf("same_len = %v for one rune each", got["same_len"])
	}
}

func TestEnumFieldsPrintTheirValuesAndOtherFieldsDoNot(t *testing.T) {
	_, got, _ := diff(t, `{"json":{"status":"running"}}`, `{"json":{"status":"finished"}}`)
	if got["ts"] != "running" || got["go"] != "finished" || got["ts_hash"] != nil || got["go_hash"] != nil {
		t.Errorf("enum diff = %v", got)
	}
	// A value outside the enum is hashed even on an enum field: it is not a schema literal.
	_, got, text := diff(t, `{"json":{"status":"running"}}`, `{"json":{"status":"typed_by_a_user"}}`)
	if got["ts"] != "running" || got["go"] != nil || got["go_hash"] == nil || strings.Contains(text, "typed_by_a_user") {
		t.Errorf("mixed enum diff = %v", got)
	}
	// The same literal on a free-text field is a string: hashed.
	_, got, _ = diff(t, `{"json":{"botName":"running"}}`, `{"json":{"botName":"finished"}}`)
	if got["ts"] != nil || got["ts_hash"] == nil {
		t.Errorf("free field printed an enum-looking value: %v", got)
	}
}

func TestBooleansAndTypesPrintAndAnUndeclaredKeyIsHashed(t *testing.T) {
	_, got, _ := diff(t, `{"json":{"enabled":true}}`, `{"json":{"enabled":false}}`)
	if got["kind"] != "bool" || got["ts"] != true || got["go"] != false {
		t.Errorf("bool = %v", got)
	}
	_, got, _ = diff(t, `{"json":{"botName":null}}`, `{"json":{"botName":"Alice"}}`)
	if got["kind"] != "type" || got["ts_type"] != "null" || got["go_type"] != "string" {
		t.Errorf("type = %v", got)
	}
}

// P2: a number prints only on a declared allowlisted field; any other number is same_len plus a hash.
func TestNumbersPrintOnlyOnTheAllowlist(t *testing.T) {
	_, got, _ := diff(t, `{"json":{"count":3}}`, `{"json":{"count":4}}`)
	if got["kind"] != "number" || got["ts"] != float64(3) || got["go"] != float64(4) {
		t.Errorf("allowlisted number = %v", got)
	}
	for _, c := range []struct{ name, ts, goValue string }{
		{"expMonth", "11", "12"},
		{"expYear", "2031", "2032"},
		{"creditCents", "123456", "123457"},
		{"costUsd", "1.25", "1.5"},
		{"unknownField", "5550123987", "5550123988"},
	} {
		_, got, text := diff(t, `{"json":{"`+c.name+`":`+c.ts+`}}`, `{"json":{"`+c.name+`":`+c.goValue+`}}`)
		if got["kind"] != "number" || got["ts"] != nil || got["go"] != nil || got["ts_hash"] == nil || got["go_hash"] == nil {
			t.Errorf("%s: detail = %s", c.name, text)
		}
		// No substring check on the text: the keyed hashes are random hex, so a short decimal
		// ("11", "2031") occurs inside one by chance. A raw number would be a numeric JSON value
		// of the detail, and the only one a number diff may carry is none (ts/go are the raw
		// values; same_len is a boolean).
		for field, value := range got {
			if _, isNumber := value.(float64); isNumber && field != "row" {
				t.Errorf("%s: numeric field %q in %s", c.name, field, text)
			}
		}
	}
	_, got, _ = diff(t, `{"json":{"expMonth":9}}`, `{"json":{"expMonth":10}}`)
	if got["same_len"] != false {
		t.Errorf("same_len = %v for 9 vs 10", got["same_len"])
	}
}

func TestKeyDiffNamesDeclaredKeysAndHashesOthers(t *testing.T) {
	reason, got, _ := diff(t, `{"json":{"runs":1,"botName":2}}`, `{"json":{"runs":1,"title":2}}`)
	if reason != "body differs at json.json.botName (missing)" || got["kind"] != "keys" || fmt.Sprint(got["only_ts"]) != "[botName]" || fmt.Sprint(got["only_go"]) != "[title]" {
		t.Errorf("reason = %q detail = %v", reason, got)
	}
	// An identifier-shaped key no schema declares is user data: hashed in the reason and the lists.
	reason, got, text := diff(t, `{"json":{"runs":1,"SECRET_KEY_charlie":2}}`, `{"json":{"runs":1,"OTHER_USER_KEY":2}}`)
	if strings.Contains(reason+text, "SECRET_KEY_charlie") || strings.Contains(reason+text, "OTHER_USER_KEY") {
		t.Errorf("an undeclared key leaked: %q %s", reason, text)
	}
	if !strings.Contains(reason, "[~") || got["only_ts"].([]any)[0].(string)[:2] != "[~" {
		t.Errorf("reason = %q only_ts = %v, want the keys hashed", reason, got["only_ts"])
	}
	// An undeclared container is untrusted: keys beneath it that happen to be schema words are hashed too.
	reason, got, text = diff(t, `{"json":{"labels":{"note":1}}}`, `{"json":{"labels":{"body":1}}}`)
	if leaks(reason, text, "note", "body", "labels") {
		t.Errorf("a key under an undeclared container printed: %q %s", reason, text)
	}
	reason, got, text = diff(t, `{"json":{"labels":{"botName":{"count":1}}}}`, `{"json":{"labels":{"botName":{"count":2}}}}`)
	if leaks(reason, text, "botName", "count") || got["ts"] != nil || got["go"] != nil {
		t.Errorf("a declared name under an undeclared container printed: %q %s", reason, text)
	}
}

// Nothing below a free-form key is trusted: keys that are declared names elsewhere, numbers on the
// allowlist, enum members, booleans, ids and timestamps are all withheld.
func TestFreeFormValuesAreOpaque(t *testing.T) {
	reason, got, text := diff(t,
		`{"json":{"savedSecrets":{"MY_SECRET_PROJECT_KEY":true}}}`,
		`{"json":{"savedSecrets":{"MY_SECRET_PROJECT_KEY":false}}}`)
	if strings.Contains(reason+text, "MY_SECRET_PROJECT_KEY") || got["kind"] != "bool" || got["ts"] != nil || got["go"] != nil {
		t.Errorf("free-form bool: %q %s", reason, text)
	}
	if !strings.Contains(reason, "json.json.savedSecrets.[~") {
		t.Errorf("reason = %q: the declared container prints, its key does not", reason)
	}
	for _, c := range []struct{ ts, goValue string }{
		{`{"json":{"toolResult":{"count":3}}}`, `{"json":{"toolResult":{"count":4}}}`},
		{`{"json":{"toolResult":{"status":"running"}}}`, `{"json":{"toolResult":{"status":"finished"}}}`},
		{`{"json":{"toolResult":{"savedAt":"2026-12-02T10:00:00.100Z"}}}`, `{"json":{"toolResult":{"savedAt":"2026-12-02T10:00:00.350Z"}}}`},
		{`{"json":{"toolResult":{"rows":[{"id":"` + idA + `"}]}}}`, `{"json":{"toolResult":{"rows":[{"id":"` + idB + `"}]}}}`},
		{`{"json":{"settings":{"enabled":true}}}`, `{"json":{"settings":{"enabled":false}}}`},
	} {
		reason, got, text := diff(t, c.ts, c.goValue)
		for _, raw := range []string{"running", "finished", "2026-12-02", idA, idB, `"ts":3`, `"ts":true`} {
			if strings.Contains(reason+text, raw) {
				t.Errorf("%s: %q printed under a free-form key: %q %s", c.ts, raw, reason, text)
			}
		}
		if got["delta_ms"] != nil || got["row"] != nil || got["ts"] != nil || got["go"] != nil {
			t.Errorf("%s: detail = %s", c.ts, text)
		}
	}
	// A key count under a free-form key hashes the keys too.
	_, got, text = diff(t, `{"json":{"toolResult":{"runs":1}}}`, `{"json":{"toolResult":{}}}`)
	if strings.Contains(text, `"runs"`) {
		t.Errorf("a declared name printed as a free-form key: %s", text)
	}
	_ = got
}

// P3: an id prints only on a declared id field, and only when it is shaped like a generated id.
func TestIDsPrintOnlyForDeclaredIDFields(t *testing.T) {
	_, got, text := diff(t,
		`{"json":{"rows":[{"id":"my private note"}]}}`,
		`{"json":{"rows":[{"id":"my private note"},{"id":"another note"}]}}`)
	if strings.Contains(text, "private") || strings.Contains(text, "another") {
		t.Errorf("a non-id string was printed as a row id: %s", text)
	}
	if got["ts_ids"] != nil {
		t.Errorf("ids listed under a free-form value: %v", got["ts_ids"])
	}
	// A declared id field holding user text that is not id-shaped is hashed.
	_, got, text = diff(t,
		`{"json":{"runs":[{"runId":"my private note"}]}}`,
		`{"json":{"runs":[{"runId":"my private note"},{"runId":"another note"}]}}`)
	if strings.Contains(text, "private") || strings.Contains(text, "another") {
		t.Errorf("a non-id-shaped runId was printed: %s", text)
	}
	if ids := got["go_ids"].([]any); len(ids) != 2 || !strings.HasPrefix(ids[0].(string), "~") {
		t.Errorf("go_ids = %v", got["go_ids"])
	}
	// A cuid- or UUID-shaped string on a field that is not a declared id field is hashed.
	for _, shaped := range []string{"cdeltadeltadeltadeltadelta", "deadbeef-dead-beef-dead-beefdeadbeef"} {
		_, got, text = diff(t, `{"json":{"botName":"`+shaped+`"}}`, `{"json":{"botName":"other"}}`)
		if strings.Contains(text, shaped) || got["ts"] != nil {
			t.Errorf("id-shaped text on a free field printed: %s", text)
		}
	}
	// An identifier a user or provider supplies (account, login, session, target ...) is hashed even
	// when it is cuid- or UUID-shaped; a system-minted id field prints.
	for _, field := range []string{"accountId", "gatewayId", "projectId", "oauthClientId", "loginId", "sessionId", "identityId", "targetId", "serverId", "agentId"} {
		for _, shaped := range []string{"c0123456789abcdef0123456789abcd", "deadbeef-dead-beef-dead-beefdeadbeef"} {
			_, got, text = diff(t, `{"json":{"`+field+`":"`+shaped+`"}}`, `{"json":{"`+field+`":"other"}}`)
			if strings.Contains(text, shaped) || got["ts"] != nil || got["ts_hash"] == nil {
				t.Errorf("%s: a user-supplied identifier printed: %s", field, text)
			}
		}
	}
	// A printing id field still needs an id-shaped value: user text there is hashed (the scalar path, not the row id).
	_, got, text = diff(t, `{"json":{"botId":"hunter2 password"}}`, `{"json":{"botId":"hunter3 password"}}`)
	if strings.Contains(text, "hunter") || got["ts"] != nil || got["go"] != nil || got["ts_hash"] == nil {
		t.Errorf("non-id-shaped text on a printing id field: %s", text)
	}
	_, got, text = diff(t, `{"json":{"botId":"`+idA+`"}}`, `{"json":{"botId":"`+idB+`"}}`)
	if got["ts"] != idA || got["go"] != idB {
		t.Errorf("a system-minted id field should print: %s", text)
	}
	// And in a free-form element's id: hashed.
	_, _, text = diff(t,
		`{"json":{"toolResult":[{"id":"cdeltadeltadeltadeltadelta"}]}}`,
		`{"json":{"toolResult":[{"id":"cdeltadeltadeltadeltadelta"},{"id":"cepsilonepsilonepsilonepsilon"}]}}`)
	if strings.Contains(text, "cdelta") || strings.Contains(text, "cepsilon") {
		t.Errorf("an id under a free-form value printed: %s", text)
	}
}

func TestDetailIsBounded(t *testing.T) {
	var tsRows, goRows []string
	for i := 0; i < 400; i++ {
		tsRows = append(tsRows, fmt.Sprintf(`{"runId":"%08x-0000-4000-8000-%012x"}`, i, i))
		goRows = append(goRows, fmt.Sprintf(`{"runId":"%08x-0000-4000-8000-%012x"}`, i+400, i))
	}
	_, got, text := diff(t,
		`{"json":{"runs":[`+strings.Join(tsRows, ",")+`]}}`,
		`{"json":{"runs":[`+strings.Join(goRows, ",")+`,{"runId":"x"}]}}`)
	if len(text) > maxDetailBytes {
		t.Errorf("detail is %d bytes, cap %d", len(text), maxDetailBytes)
	}
	if got["ts_len"] != float64(400) || got["go_len"] != float64(401) {
		t.Errorf("lengths lost: %v", got)
	}
	if ids, _ := got["ts_ids"].([]any); len(ids) > maxListedRows {
		t.Errorf("lists not capped: %s", text)
	}
	if ids, _ := got["only_go"].([]any); len(ids) > maxListedOnly || len(ids) == 0 {
		t.Errorf("only_go = %v, want a short non-empty list", ids)
	}

	// A long path (kept to its cap) with full id lists is over the byte cap: the lists shrink, the
	// lengths and the path stay, and the detail says it was cut. Declared names make the path long.
	wrap := func(inner string) string {
		return `{"json":{"runs":[{"runs":[{"runs":[{"runs":[{"runs":[{"runs":[{"runs":[{"runs":` + inner + `}]}]}]}]}]}]}]}}`
	}
	_, got, text = diff(t,
		wrap(`[`+strings.Join(tsRows, ",")+`]`),
		wrap(`[`+strings.Join(goRows, ",")+`,{"runId":"x"}]`))
	if len(text) > maxDetailBytes || got["ts_len"] != float64(400) {
		t.Errorf("long-path detail: %d bytes: %s", len(text), text)
	}
}

// The reason is capped like the detail's path, however deep the body is.
func TestReasonAndPathAreCapped(t *testing.T) {
	const depth = 3000
	deep := func(leaf string) string {
		return strings.Repeat(`{"runs":`, depth) + leaf + strings.Repeat(`}`, depth)
	}
	reason, got, text := diff(t, `{"json":`+deep(`1`)+`}`, `{"json":`+deep(`2`)+`}`)
	if limit := len("body differs at ") + maxPathBytes + len("...") + len(" (length)"); len(reason) > limit {
		t.Errorf("reason is %d bytes, cap %d", len(reason), limit)
	}
	if len(got["path"].(string)) > maxPathBytes+len("...") {
		t.Errorf("path is %d bytes, cap %d", len(got["path"].(string)), maxPathBytes+len("..."))
	}
	if !strings.HasSuffix(got["path"].(string), "...") || len(text) > maxDetailBytes {
		t.Errorf("path = %.40s... (%d bytes), detail %d bytes", got["path"], len(got["path"].(string)), len(text))
	}
	// An index chain and hashed keys are capped too.
	arrays := strings.Repeat(`[`, depth) + `1` + strings.Repeat(`]`, depth)
	other := strings.Repeat(`[`, depth) + `2` + strings.Repeat(`]`, depth)
	reason, _, _ = diff(t, `{"json":`+arrays+`}`, `{"json":`+other+`}`)
	if len(reason) > len("body differs at ")+maxPathBytes+len("...")+len(" (length)") {
		t.Errorf("array reason is %d bytes", len(reason))
	}
}

func TestReasonStaysWhatTheJournalScansFor(t *testing.T) {
	for _, c := range []struct{ ts, goBody, want string }{
		{`{"json":{"runs":[]}}`, `{"json":{"runs":[{}]}}`, "body differs at json.json.runs (length)"},
		{`{"json":{"settings":{}}}`, `{"json":{"settings":{"b":1}}}`, "body differs at json.json.settings (key count)"},
		{`{"json":[1]}`, `{"json":{"x":1}}`, "body differs at json.json"},
	} {
		if _, reason, _ := CompareDetailed(snapshotOf(c.ts), snapshotOf(c.goBody)); reason != c.want {
			t.Errorf("reason = %q, want %q", reason, c.want)
		}
	}
	// The walk is deterministic (sorted keys): the same pair always names the same first difference.
	for i := 0; i < 50; i++ {
		_, reason, _ := CompareDetailed(snapshotOf(`{"json":{"runs":1,"status":"a","title":"1","url":"1"}}`), snapshotOf(`{"json":{"runs":1,"status":"b","title":"2","url":"2"}}`))
		if reason != "body differs at json.json.status" {
			t.Fatalf("reason = %q, want json.json.status every time", reason)
		}
	}
	for _, body := range []string{`{"json":{"a":[1,{"b":null}]}}`, `{"json":null}`, `{"json":{}}`} {
		if equal, reason, detail := CompareDetailed(snapshotOf(body), snapshotOf(body)); !equal || reason != "" || detail != nil {
			t.Errorf("equal bodies: %v %q %v", equal, reason, detail)
		}
	}
}

// TestNoRawUserTextEverAppearsInTheLine plants user text in every shape that used to slip through
// an identifier/number/id/timestamp-shaped filter, in every position a body carries it (a value, an
// object key, a row id, a record entry, an array element, free JSON), and requires none of it in
// the reason or the detail.
func TestNoRawUserTextEverAppearsInTheLine(t *testing.T) {
	secrets := []string{
		"SECRET_VALUE_alpha", "SECRET_KEY_charlie", "SECRET_NAME_bravo", "SECRET_TITLE_golf",
		"SECRET-NOTE-india", "SECRET-ENUMISH-echo",
		"5550123987", "5550123988", "123456789", "4111111111111111",
		"cdeltadeltadeltadeltadelta", "cepsilonepsilonepsilonepsilon",
		"deadbeef-dead-beef-dead-beefdeadbeef", "feedface-feed-face-feed-facefeedface",
		"2031-04-05T06:07:08Z", "2031-04-05T06:07:09Z",
		"hunter2Password", "alice_smith_balance",
	}
	pairs := [][2]string{
		// identifier-shaped values
		{`{"json":{"note":"SECRET_VALUE_alpha"}}`, `{"json":{"note":"other"}}`},
		{`{"json":{"botName":"SECRET_NAME_bravo"}}`, `{"json":{"botName":"SECRET_NAME_bravo!"}}`},
		{`{"json":{"title":"SECRET_TITLE_golf"}}`, `{"json":{"title":null}}`},
		{`{"json":{"status":"SECRET-ENUMISH-echo"}}`, `{"json":{"status":"running"}}`},
		{`{"json":{"status":"running"}}`, `{"json":{"status":"SECRET-ENUMISH-echo"}}`},
		{`{"json":{"url":"https://SECRET-NOTE-india.example/x"}}`, `{"json":{"url":"https://SECRET-NOTE-india.example/y"}}`},
		// identifier-shaped keys: undeclared, under free-form, in key sets, as the only difference
		{`{"json":{"runs":1,"SECRET_KEY_charlie":2}}`, `{"json":{"runs":1}}`},
		{`{"json":{"runs":1,"SECRET_KEY_charlie":2}}`, `{"json":{"runs":1,"hunter2Password":2}}`},
		{`{"json":{"SECRET_KEY_charlie":"SECRET_VALUE_alpha"}}`, `{"json":{"SECRET_KEY_charlie":"SECRET_NAME_bravo"}}`},
		{`{"json":{"savedSecrets":{"SECRET_KEY_charlie":true}}}`, `{"json":{"savedSecrets":{"SECRET_KEY_charlie":false}}}`},
		{`{"json":{"savedSecrets":{"SECRET_KEY_charlie":true,"hunter2Password":1}}}`, `{"json":{"savedSecrets":{"x":true}}}`},
		{`{"json":{"settings":{"SECRET_KEY_charlie":"SECRET_VALUE_alpha"}}}`, `{"json":{"settings":{}}}`},
		{`{"json":{"toolResult":{"alice_smith_balance":1}}}`, `{"json":{"toolResult":{"hunter2Password":1}}}`},
		{`{"json":{"toolResult":{"a":{"SECRET_KEY_charlie":{"id":"cdeltadeltadeltadeltadelta","t":"SECRET_VALUE_alpha"}}}}}`, `{"json":{"toolResult":{"a":{"SECRET_KEY_charlie":{"id":"cdeltadeltadeltadeltadelta","t":"SECRET_NAME_bravo"}}}}}`},
		// numbers: not on the allowlist, in free JSON, card and contact fields
		{`{"json":{"expMonth":5550123987}}`, `{"json":{"expMonth":5550123988}}`},
		{`{"json":{"creditCents":123456789}}`, `{"json":{"creditCents":4111111111111111}}`},
		{`{"json":{"toolResult":{"ssn":123456789}}}`, `{"json":{"toolResult":{"ssn":5550123987}}}`},
		{`{"json":{"toolResult":{"count":123456789}}}`, `{"json":{"toolResult":{"count":5550123987}}}`},
		{`{"json":{"phone":5550123987}}`, `{"json":{"phone":5550123988}}`},
		{`{"json":{"values":[5550123987,123456789]}}`, `{"json":{"values":[5550123988]}}`},
		// cuid / UUID-shaped user text: undeclared fields, free-form ids, row-id fields of free elements
		{`{"json":{"botName":"cdeltadeltadeltadeltadelta"}}`, `{"json":{"botName":"cepsilonepsilonepsilonepsilon"}}`},
		{`{"json":{"note":"deadbeef-dead-beef-dead-beefdeadbeef"}}`, `{"json":{"note":"feedface-feed-face-feed-facefeedface"}}`},
		{`{"json":{"toolResult":[{"id":"cdeltadeltadeltadeltadelta"}]}}`, `{"json":{"toolResult":[{"id":"cdeltadeltadeltadeltadelta"},{"id":"cepsilonepsilonepsilonepsilon"}]}}`},
		{`{"json":{"rows":[{"id":"deadbeef-dead-beef-dead-beefdeadbeef","runId":"cdeltadeltadeltadeltadelta"}]}}`, `{"json":{"rows":[{"id":"feedface-feed-face-feed-facefeedface"}]}}`},
		// (a declared runId that is id-shaped is the one id that prints, by design: it is the row identity)
		{`{"json":{"runs":[{"runId":"cmx5z47a0000abcdefghijklm","botName":"SECRET_NAME_bravo"}]}}`, `{"json":{"runs":[{"runId":"cmx5z47a0000abcdefghijklm","botName":"x"}]}}`},
		// timestamp-shaped text: undeclared field, free-form
		{`{"json":{"note":"2031-04-05T06:07:08Z"}}`, `{"json":{"note":"2031-04-05T06:07:09Z"}}`},
		{`{"json":{"toolResult":{"at":"2031-04-05T06:07:08Z"}}}`, `{"json":{"toolResult":{"at":"2031-04-05T06:07:09Z"}}}`},
		{`{"json":{"updatedAt":"2031-04-05T06:07:08Z"}}`, `{"json":{"updatedAt":"2031-04-05T06:07:09Z"}}`},
		// other shapes
		{`{"json":{"token":"SECRET_VALUE_alpha"}}`, `{"json":{"token":null}}`},
		{`{"json":{"token":"SECRET_VALUE_alpha"}}`, `{"json":{"token":5550123987}}`},
		{`{"json":{"token":"SECRET_VALUE_alpha"}}`, `{"json":["SECRET_VALUE_alpha"]}`},
		{`{"json":["SECRET_VALUE_alpha"]}`, `{"json":["SECRET_VALUE_alpha","SECRET_NAME_bravo"]}`},
		{`{"json":{"names":["SECRET_NAME_bravo","SECRET_TITLE_golf"]}}`, `{"json":{"names":["SECRET_NAME_bravo","x"]}}`},
	}
	for index, pair := range pairs {
		equal, reason, detail := CompareDetailed(snapshotOf(pair[0]), snapshotOf(pair[1]))
		if equal {
			t.Fatalf("pair %d compared equal", index)
		}
		line := reason
		if detail != nil {
			line += " " + detail.String()
		}
		for _, secret := range secrets {
			if strings.Contains(line, secret) {
				t.Errorf("pair %d (%s | %s): %q leaked into %s", index, pair[0], pair[1], secret, line)
			}
		}
	}
}

// leaks reports whether a word appears as a key or path segment (".word" in the reason, a quoted
// "word" or ".word" in the detail). Bare substrings would match the English of the reason itself
// ("body differs") and the hex of the keyed hashes.
func leaks(reason, text string, words ...string) bool {
	for _, word := range words {
		for _, needle := range []string{"." + word, `"` + word + `"`} {
			if strings.Contains(reason, needle) || strings.Contains(text, needle) {
				return true
			}
		}
	}
	return false
}
