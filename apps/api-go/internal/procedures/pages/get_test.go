package pages

import (
	"encoding/json"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
)

func TestParseGetMatchesTheStrictInputSchema(t *testing.T) {
	valid := []struct {
		name  string
		raw   string
		check func(GetInput) bool
	}{
		{"minimal", `{"pageId":"p1"}`, func(in GetInput) bool {
			return in.PageID == "p1" && !in.HasVersion && !in.HasLink
		}},
		{"full", `{"pageId":"p1","version":2,"link":true}`, func(in GetInput) bool {
			return in.Version == 2 && in.HasVersion && in.Link && in.HasLink
		}},
		{"link false stays present", `{"pageId":"p1","link":false}`, func(in GetInput) bool {
			return in.HasLink && !in.Link
		}},
	}
	for _, test := range valid {
		got, failure := parseGet(orpc.Input{Raw: json.RawMessage(test.raw)})
		if failure != nil {
			t.Errorf("%s: unexpected failure %v", test.name, failure)
			continue
		}
		if !test.check(got) {
			t.Errorf("%s: %+v", test.name, got)
		}
	}
	invalid := []string{
		``,
		`null`,
		`[]`,
		`{}`,
		`{"pageId":""}`,
		`{"pageId":5}`,
		`{"pageId":"p1","version":0}`,
		`{"pageId":"p1","version":-1}`,
		`{"pageId":"p1","version":1.5}`,
		`{"pageId":"p1","version":"1"}`,
		`{"pageId":"p1","link":"yes"}`,
		`{"pageId":"p1","link":null}`,
		`{"pageId":"p1","extra":1}`,
	}
	for _, raw := range invalid {
		if _, failure := parseGet(orpc.Input{Raw: json.RawMessage(raw)}); failure == nil || failure.Status != 400 {
			t.Errorf("%s: expected a 400, got %v", raw, failure)
		}
	}
}
