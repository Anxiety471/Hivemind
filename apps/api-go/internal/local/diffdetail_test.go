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

const enumsTool = "apps/api-go/tools/shadow-enums-fixture.mts"

// TestShadowEnumsAreCurrent regenerates the enum table from the TypeScript output schemas and
// requires the committed bytes to match: a new enum field must be reviewed into the table, and a
// removed one must leave it.
func TestShadowEnumsAreCurrent(t *testing.T) {
	out := tsoracle.Generate(t, enumsTool)
	want, err := os.ReadFile("shadow_enums.json")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(out, want) {
		t.Errorf("shadow_enums.json is stale: regenerate it with\n  node_modules/.bin/tsx %s > apps/api-go/internal/local/shadow_enums.json", enumsTool)
	}
}

func TestShadowEnumsHoldTheRunStatuses(t *testing.T) {
	statuses := enumValues("status")
	for _, name := range []string{"queued", "running", "finished", "failed"} {
		if !statuses[name] {
			t.Errorf("status enum lacks %q", name)
		}
	}
	if enumValues("botName") != nil || enumValues("name") != nil {
		t.Error("a free-text field is in the enum table")
	}
}

func snapshotOf(t *testing.T, body string) Snapshot {
	t.Helper()
	return Snapshot{Status: 200, Header: http.Header{}, Body: []byte(body)}
}

func diff(t *testing.T, tsBody, goBody string) (string, map[string]any, string) {
	t.Helper()
	equal, reason, detail := CompareDetailed(snapshotOf(t, tsBody), snapshotOf(t, goBody))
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

func TestTimestampDiffGivesBothValuesAndTheDelta(t *testing.T) {
	reason, got, _ := diff(t,
		fmt.Sprintf(`{"json":{"runs":[{"id":%q,"updatedAt":"2026-12-02T10:00:00.100Z"}]}}`, idA),
		fmt.Sprintf(`{"json":{"runs":[{"id":%q,"updatedAt":"2026-12-02T10:00:00.350Z"}]}}`, idA))
	if reason != "body differs at json.json.runs[0].updatedAt" {
		t.Errorf("reason = %q", reason)
	}
	if got["kind"] != "timestamp" || got["ts"] != "2026-12-02T10:00:00.100Z" || got["go"] != "2026-12-02T10:00:00.350Z" || got["delta_ms"] != float64(250) {
		t.Errorf("detail = %v", got)
	}
	row := got["row"].(map[string]any)
	if row["index"] != float64(0) || row["ts_id"] != idA || row["go_id"] != idA || row["same"] != true {
		t.Errorf("row = %v", row)
	}
}

func TestTimestampDeltaIsSignedAcrossOffsets(t *testing.T) {
	_, got, _ := diff(t,
		`{"json":{"at":"2026-12-02T10:00:01.000Z"}}`,
		`{"json":{"at":"2026-12-02T18:00:00.000+08:00"}}`)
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
	if got["path"] != "json.json.runs[0].id" || row["same"] != false || row["ts_id"] != idA || row["go_id"] != idB {
		t.Errorf("detail = %v", got)
	}
}

// runs.list rows are RunActivityRow: their identity is runId, not id.
func TestRunActivityRowsAreIdentifiedByRunId(t *testing.T) {
	_, got, _ := diff(t,
		fmt.Sprintf(`{"json":{"runs":[{"runId":%q,"botName":"A","updatedAt":"2026-12-02T10:00:00.100Z"},{"runId":%q,"botName":"B","updatedAt":"2026-12-02T10:00:00.000Z"}]}}`, idA, idB),
		fmt.Sprintf(`{"json":{"runs":[{"runId":%q,"botName":"C","updatedAt":"2026-12-02T10:00:00.200Z"},{"runId":%q,"botName":"A","updatedAt":"2026-12-02T10:00:00.100Z"}]}}`, idC, idA))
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
	if tsHash != keyedHash(diffKey, "Alice") {
		t.Error("the hash is not the process key's keyed hash")
	}
	_, got, _ = diff(t, `{"json":{"botName":"Alice"}}`, `{"json":{"botName":"Alice B"}}`)
	if got["same_len"] != false {
		t.Errorf("same_len = %v for strings of different length", got["same_len"])
	}
}

func TestEnumFieldsPrintTheirValuesAndOtherFieldsDoNot(t *testing.T) {
	_, got, _ := diff(t, `{"json":{"status":"running"}}`, `{"json":{"status":"finished"}}`)
	if got["ts"] != "running" || got["go"] != "finished" || got["ts_hash"] != nil || got["go_hash"] != nil {
		t.Errorf("enum diff = %v", got)
	}
	// A value outside the enum is hashed even on an enum field: it is not a schema literal.
	_, got, text := diff(t, `{"json":{"status":"running"}}`, `{"json":{"status":"typed-by-a-user"}}`)
	if got["ts"] != "running" || got["go"] != nil || got["go_hash"] == nil || strings.Contains(text, "typed-by-a-user") {
		t.Errorf("mixed enum diff = %v", got)
	}
	// The same literal on a free-text field is a string: hashed.
	_, got, _ = diff(t, `{"json":{"botName":"running"}}`, `{"json":{"botName":"finished"}}`)
	if got["ts"] != nil || got["ts_hash"] == nil {
		t.Errorf("free field printed an enum-looking value: %v", got)
	}
}

func TestBooleanNumberAndTypeDiffs(t *testing.T) {
	_, got, _ := diff(t, `{"json":{"archived":true}}`, `{"json":{"archived":false}}`)
	if got["kind"] != "bool" || got["ts"] != true || got["go"] != false {
		t.Errorf("bool = %v", got)
	}
	_, got, _ = diff(t, `{"json":{"count":3}}`, `{"json":{"count":4}}`)
	if got["kind"] != "number" || got["ts"] != float64(3) || got["go"] != float64(4) {
		t.Errorf("number = %v", got)
	}
	_, got, _ = diff(t, `{"json":{"botName":null}}`, `{"json":{"botName":"Alice"}}`)
	if got["kind"] != "type" || got["ts_type"] != "null" || got["go_type"] != "string" {
		t.Errorf("type = %v", got)
	}
}

func TestKeyDiffNamesPlainKeysAndHashesOthers(t *testing.T) {
	reason, got, text := diff(t, `{"json":{"a":1,"b":2}}`, `{"json":{"a":1,"c":2}}`)
	if reason != "body differs at json.json.b (missing)" || got["kind"] != "keys" || fmt.Sprint(got["only_ts"]) != "[b]" || fmt.Sprint(got["only_go"]) != "[c]" {
		t.Errorf("reason = %q detail = %v", reason, got)
	}
	// A record keyed by user text: neither the reason nor the detail may carry the key.
	reason, _, text = diff(t, `{"json":{"labels":{"payroll for ACME":1}}}`, `{"json":{"labels":{"other secret key":1}}}`)
	if strings.Contains(reason+text, "payroll") || strings.Contains(reason+text, "secret key") {
		t.Errorf("a user key leaked: %q %s", reason, text)
	}
	if !strings.Contains(reason, "[~") {
		t.Errorf("reason = %q, want the key hashed", reason)
	}
}

func TestNonIdentifierRowIdIsHashed(t *testing.T) {
	_, got, text := diff(t,
		`{"json":{"rows":[{"id":"my private note"}]}}`,
		`{"json":{"rows":[{"id":"my private note"},{"id":"another note"}]}}`)
	if strings.Contains(text, "private") || strings.Contains(text, "another") {
		t.Errorf("a non-id string was printed as a row id: %s", text)
	}
	if ids := got["go_ids"].([]any); len(ids) != 2 || !strings.HasPrefix(ids[0].(string), "~") {
		t.Errorf("go_ids = %v", got["go_ids"])
	}
}

func TestDetailIsBounded(t *testing.T) {
	var tsRows, goRows []string
	for i := 0; i < 400; i++ {
		tsRows = append(tsRows, fmt.Sprintf(`{"id":"%08x-0000-4000-8000-%012x"}`, i, i))
		goRows = append(goRows, fmt.Sprintf(`{"id":"%08x-0000-4000-8000-%012x"}`, i+400, i))
	}
	_, got, text := diff(t,
		`{"json":{"runs":[`+strings.Join(tsRows, ",")+`]}}`,
		`{"json":{"runs":[`+strings.Join(goRows, ",")+`,{"id":"x"}]}}`)
	if len(text) > maxDetailBytes {
		t.Errorf("detail is %d bytes, cap %d", len(text), maxDetailBytes)
	}
	if got["ts_len"] != float64(400) || got["go_len"] != float64(401) {
		t.Errorf("lengths lost: %v", got)
	}
	// Every list is capped and the path never exceeds its cap.
	if ids, _ := got["ts_ids"].([]any); len(ids) > maxListedRows {
		t.Errorf("lists not capped: %s", text)
	}
	if ids, _ := got["only_go"].([]any); len(ids) > maxListedOnly || len(ids) == 0 {
		t.Errorf("only_go = %v, want a short non-empty list", ids)
	}

	// A long path (kept to its cap) with full id lists is over the byte cap: the lists shrink, the
	// lengths and the path stay, and the detail says it was cut.
	long := strings.Repeat("k", 60)
	wrap := func(inner string) string {
		return `{"json":{"` + long + `":{"` + long + `":{"` + long + `":` + inner + `}}}}`
	}
	_, got, text = diff(t,
		wrap(`[`+strings.Join(tsRows, ",")+`]`),
		wrap(`[`+strings.Join(goRows, ",")+`,{"id":"x"}]`))
	if len(text) > maxDetailBytes || got["truncated"] != true || got["ts_len"] != float64(400) {
		t.Errorf("long-path detail: %d bytes, truncated = %v: %s", len(text), got["truncated"], text)
	}

	// An enormous path still gives a bounded detail (nesting + long identifier keys).
	deepTS, deepGo := `"a"`, `"b"`
	for i := 0; i < 60; i++ {
		key := strings.Repeat("k", 60)
		deepTS, deepGo = `{"`+key+`":`+deepTS+`}`, `{"`+key+`":`+deepGo+`}`
	}
	_, _, text = diff(t, deepTS, deepGo)
	if len(text) > maxDetailBytes {
		t.Errorf("deep detail is %d bytes", len(text))
	}
}

func TestReasonStaysWhatTheJournalScansFor(t *testing.T) {
	for _, c := range []struct{ ts, goBody, want string }{
		{`{"json":{"runs":[]}}`, `{"json":{"runs":[{}]}}`, "body differs at json.json.runs (length)"},
		{`{"json":{"a":{}}}`, `{"json":{"a":{"b":1}}}`, "body differs at json.json.a (key count)"},
		{`{"json":[1]}`, `{"json":{"x":1}}`, "body differs at json.json"},
	} {
		if _, reason := Compare(snapshotOf(t, c.ts), snapshotOf(t, c.goBody)); reason != c.want {
			t.Errorf("reason = %q, want %q", reason, c.want)
		}
	}
	// Equal bodies stay equal, and the walk is deterministic (sorted keys): the same pair always
	// names the same first difference.
	for i := 0; i < 50; i++ {
		_, reason := Compare(snapshotOf(t, `{"json":{"a":1,"b":1,"c":1,"d":1}}`), snapshotOf(t, `{"json":{"a":1,"b":2,"c":2,"d":2}}`))
		if reason != "body differs at json.json.b" {
			t.Fatalf("reason = %q, want json.json.b every time", reason)
		}
	}
	if equal, _ := Compare(snapshotOf(t, `{"json":{"a":[1,{"b":null}]}}`), snapshotOf(t, `{"json":{"a":[1,{"b":null}]}}`)); !equal {
		t.Error("equal bodies compared unequal")
	}
}

// TestNoRawStringValueEverAppearsInTheDetail plants a distinctive user string in every position a
// body can carry one (a value, an object key, a row id, a record entry, an enum field with a
// non-member value) and requires none of them in the reason or the detail, for every pair of kinds.
func TestNoRawStringValueEverAppearsInTheDetail(t *testing.T) {
	secrets := []string{
		"SECRET-NOTE-alpha", "SECRET-NAME-bravo", "SECRET-KEY-charlie", "SECRET-ID-delta",
		"SECRET-ENUMISH-echo", "SECRET-URL-foxtrot", "SECRET-TITLE-golf", "SECRET-TOKEN-hotel",
	}
	pairs := []struct{ ts, goBody string }{
		{`{"json":{"note":"SECRET-NOTE-alpha"}}`, `{"json":{"note":"other"}}`},
		{`{"json":{"note":"other"}}`, `{"json":{"note":"SECRET-NOTE-alpha"}}`},
		{`{"json":{"name":"SECRET-NAME-bravo"}}`, `{"json":{"name":"SECRET-NAME-bravo!"}}`},
		{`{"json":{"labels":{"SECRET-KEY-charlie":1}}}`, `{"json":{"labels":{"x":1}}}`},
		{`{"json":{"labels":{"SECRET-KEY-charlie":1,"a":1}}}`, `{"json":{"labels":{"b":1}}}`},
		{`{"json":{"rows":[{"id":"SECRET-ID-delta"}]}}`, `{"json":{"rows":[{"id":"SECRET-ID-delta"},{"id":"SECRET-ID-delta2"}]}}`},
		{`{"json":{"rows":[{"id":"SECRET-ID-delta","title":"SECRET-TITLE-golf"}]}}`, `{"json":{"rows":[{"id":"SECRET-ID-delta","title":"x"}]}}`},
		{`{"json":{"status":"SECRET-ENUMISH-echo"}}`, `{"json":{"status":"running"}}`},
		{`{"json":{"status":"running"}}`, `{"json":{"status":"SECRET-ENUMISH-echo"}}`},
		{`{"json":{"url":"https://SECRET-URL-foxtrot.example/x"}}`, `{"json":{"url":"https://SECRET-URL-foxtrot.example/y"}}`},
		{`{"json":{"token":"SECRET-TOKEN-hotel"}}`, `{"json":{"token":null}}`},
		{`{"json":{"token":"SECRET-TOKEN-hotel"}}`, `{"json":{"token":5}}`},
		{`{"json":{"token":"SECRET-TOKEN-hotel"}}`, `{"json":["SECRET-TOKEN-hotel"]}`},
		{`{"json":["SECRET-NOTE-alpha"]}`, `{"json":["SECRET-NOTE-alpha","SECRET-NAME-bravo"]}`},
		{`{"json":{"SECRET-KEY-charlie":"SECRET-NOTE-alpha"}}`, `{"json":{"SECRET-KEY-charlie":"SECRET-NAME-bravo"}}`},
		{`{"json":{"a":{"SECRET-KEY-charlie":{"id":"SECRET-ID-delta","t":"SECRET-TITLE-golf"}}}}`, `{"json":{"a":{"SECRET-KEY-charlie":{"id":"SECRET-ID-delta","t":"SECRET-TITLE-golf2"}}}}`},
	}
	for index, pair := range pairs {
		equal, reason, detail := CompareDetailed(snapshotOf(t, pair.ts), snapshotOf(t, pair.goBody))
		if equal {
			t.Fatalf("pair %d compared equal", index)
		}
		line := reason
		if detail != nil {
			line += " " + detail.String()
		}
		for _, secret := range secrets {
			if strings.Contains(line, secret) {
				t.Errorf("pair %d: %q leaked into %s", index, secret, line)
			}
		}
	}
}
