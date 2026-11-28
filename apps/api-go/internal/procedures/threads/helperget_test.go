package threads

import (
	"encoding/json"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
)

func TestParseHelperGetMatchesTheInputSchema(t *testing.T) {
	got, failure := parseHelperGet(orpc.Input{Raw: json.RawMessage(`{"messageId":"m1","extra":1}`)})
	if failure != nil || got != "m1" {
		t.Fatalf("valid input: %q, %v", got, failure)
	}
	for _, raw := range []string{``, `null`, `[]`, `{}`, `{"messageId":""}`, `{"messageId":5}`, `{"messageId":null}`} {
		if _, failure := parseHelperGet(orpc.Input{Raw: json.RawMessage(raw)}); failure == nil || failure.Status != 400 {
			t.Errorf("%s: expected a 400, got %v", raw, failure)
		}
	}
}
