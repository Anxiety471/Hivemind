package memory

import (
	"encoding/json"
	"reflect"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
)

func TestParseSetRoamerDefaultsAndBounds(t *testing.T) {
	input, failure := parseSetRoamer(orpc.Input{Raw: json.RawMessage(`{"enabled":true}`)})
	if failure != nil || !input.enabled || input.intervalMinutes != defaultRoamerInterval {
		t.Fatalf("default = %+v %v", input, failure)
	}
	input, failure = parseSetRoamer(orpc.Input{Raw: json.RawMessage(`{"enabled":false,"intervalMinutes":15,"extra":1}`)})
	if failure != nil || input.enabled || input.intervalMinutes != 15 {
		t.Fatalf("bounded = %+v %v", input, failure)
	}
	for _, body := range []string{
		`{}`,
		`{"enabled":"yes"}`,
		`{"enabled":true,"intervalMinutes":14}`,
		`{"enabled":true,"intervalMinutes":10081}`,
		`{"enabled":true,"intervalMinutes":15.5}`,
		`null`,
	} {
		if _, failure := parseSetRoamer(orpc.Input{Raw: json.RawMessage(body)}); failure == nil {
			t.Errorf("%s must be refused", body)
		}
	}
}

func TestRoamerFailuresFollowTheReadJsonColumnContract(t *testing.T) {
	kept := parseRoamerFailures([]byte(`[{"kind":"bot","id":"b1","name":"Bot","error":"boom","extra":"drop"}]`))
	want := []any{map[string]any{"kind": "bot", "id": "b1", "name": "Bot", "error": "boom"}}
	if !reflect.DeepEqual(kept, want) {
		t.Fatalf("kept = %#v", kept)
	}
	for _, raw := range []string{
		`null`,
		`{}`,
		`[{"kind":"bogus","id":"b1","name":"Bot","error":"boom"}]`,
		`[{"kind":"bot","id":"b1","name":"Bot"}]`,
	} {
		if got := parseRoamerFailures([]byte(raw)); len(got) != 0 {
			t.Errorf("%s must fall back to []: %#v", raw, got)
		}
	}
	tooMany := make([]any, 51)
	for index := range tooMany {
		tooMany[index] = map[string]any{"kind": "bot", "id": "b", "name": "n", "error": "e"}
	}
	encoded, _ := json.Marshal(tooMany)
	if got := parseRoamerFailures(encoded); len(got) != 0 {
		t.Error("more than 50 failures must fall back to []")
	}
}

func TestRoamerReportStripsAndValidates(t *testing.T) {
	kept := parseRoamerReport([]byte(`[{"kind":"skills","id":"s1","name":"Skills","status":"ok",
		"model":"m","inputHash":"h","changes":[{"command":"memory.write","scope":"user","path":"A.md",
		"action":"write","beforeBytes":0,"afterBytes":12,"created":false,"extra":1}],"checkedAt":"2026-01-02T03:04:05.000Z","junk":true}]`))
	want := []any{map[string]any{
		"kind": "skills", "id": "s1", "name": "Skills", "status": "ok", "model": "m", "inputHash": "h",
		"changes": []any{map[string]any{
			"command": "memory.write", "scope": "user", "path": "A.md", "action": "write",
			"beforeBytes": int64(0), "afterBytes": int64(12), "created": false,
		}},
		"checkedAt": "2026-01-02T03:04:05.000Z",
	}}
	if !reflect.DeepEqual(kept, want) {
		t.Fatalf("kept = %#v", kept)
	}
	for _, raw := range []string{
		`[{"kind":"bot","id":"b","name":"n","status":"ok","error":null,"changes":[],"checkedAt":"x"}]`,
		`[{"kind":"bot","id":"b","name":"n","status":"bogus","changes":[],"checkedAt":"x"}]`,
		`[{"kind":"bot","id":"b","name":"n","status":"ok","changes":[{"scope":"bot","path":"p","action":"a","beforeBytes":-1,"afterBytes":0}],"checkedAt":"x"}]`,
		`[{"kind":"bot","id":"b","name":"n","status":"ok","changes":[{"scope":"bot","path":"p","action":"a","beforeBytes":1.5,"afterBytes":0}],"checkedAt":"x"}]`,
		`[{"kind":"bot","id":"b","name":"n","status":"ok","changes":[],"checkedAt":"x","inputHash":5}]`,
	} {
		if got := parseRoamerReport([]byte(raw)); len(got) != 0 {
			t.Errorf("%s must fall back to []: %#v", raw, got)
		}
	}
}
