package tickets

import (
	"encoding/json"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/validate"
)

// A decision that is not an object is refused with zod's wording: the received type is zod's
// parsedType (number, boolean, string, array, Infinity), never a Go type name, and the issue
// carries `expected`.
func TestParseNullableDecisionNamesTheReceivedType(t *testing.T) {
	for body, want := range map[string]string{
		`{"decision":1}`:      "number",
		`{"decision":true}`:   "boolean",
		`{"decision":"x"}`:    "string",
		`{"decision":[]}`:     "array",
		`{"decision":1e400}`:  "Infinity",
		`{"decision":-1e400}`: "-Infinity",
	} {
		object, problems := validate.Decode(json.RawMessage(body), nil)
		if problems != nil {
			t.Fatalf("%s: %v", body, problems)
		}
		var found []validate.Issue
		present, decision := parseNullableDecision(object, &found)
		if !present || decision != nil || len(found) != 1 {
			t.Fatalf("%s: present=%v decision=%v issues=%v", body, present, decision, found)
		}
		wantIssue := validate.TypeIssue("object", want, validate.Path{"decision"})
		if got, _ := json.Marshal(found[0]); string(got) != mustJSON(t, wantIssue) {
			t.Errorf("%s: issue %s, want %s", body, got, mustJSON(t, wantIssue))
		}
		if found[0]["expected"] != "object" || found[0]["message"] != "Invalid input: expected object, received "+want {
			t.Errorf("%s: issue %v", body, found[0])
		}
	}
}

func mustJSON(t *testing.T, value any) string {
	t.Helper()
	out, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return string(out)
}
