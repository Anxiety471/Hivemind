package pages

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
)

// A type issue names the value the way zod's parsedType does: a literal that overflows a double
// is Infinity (zod reads it from JSON.parse), a finite number is "number".
func TestTypeIssuesNameNonFiniteNumbers(t *testing.T) {
	for _, test := range []struct {
		name  string
		parse func(orpc.Input) *orpc.Error
		raw   string
		want  string
	}{
		{"list query", func(in orpc.Input) *orpc.Error { _, e := parseList(in); return e }, `{"query":1e400}`, "expected string, received Infinity"},
		{"list botId", func(in orpc.Input) *orpc.Error { _, e := parseList(in); return e }, `{"botId":-1e400}`, "expected string, received -Infinity"},
		{"list finite", func(in orpc.Input) *orpc.Error { _, e := parseList(in); return e }, `{"query":1e300}`, "expected string, received number"},
		{"list root", func(in orpc.Input) *orpc.Error { _, e := parseList(in); return e }, `1e400`, "expected object, received Infinity"},
		{"get pageId", func(in orpc.Input) *orpc.Error { _, e := parseGet(in); return e }, `{"pageId":1e400}`, "expected string, received Infinity"},
		{"get link", func(in orpc.Input) *orpc.Error { _, e := parseGet(in); return e }, `{"pageId":"p","link":-1e400}`, "expected boolean, received -Infinity"},
		{"get root", func(in orpc.Input) *orpc.Error { _, e := parseGet(in); return e }, `-1e400`, "expected object, received -Infinity"},
		{"list nested object", func(in orpc.Input) *orpc.Error { _, e := parseList(in); return e }, `{"query":{"a":1e400}}`, "expected string, received object"},
	} {
		failure := test.parse(orpc.Input{Raw: json.RawMessage(test.raw)})
		if failure == nil {
			t.Errorf("%s: accepted", test.name)
			continue
		}
		body, err := orpc.Marshal(failure.Data)
		if err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(string(body), test.want) {
			t.Errorf("%s: %s lacks %q", test.name, body, test.want)
		}
	}
}

// zod's number issue for an infinite value carries `received` beside the message.
func TestInfiniteNumberIssueCarriesReceived(t *testing.T) {
	for raw, name := range map[string]string{`{"limit":1e400}`: "Infinity", `{"limit":-1e400}`: "-Infinity"} {
		_, failure := parseList(orpc.Input{Raw: json.RawMessage(raw)})
		if failure == nil {
			t.Fatalf("%s accepted", raw)
		}
		body, err := orpc.Marshal(failure.Data)
		if err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(string(body), `"received":"`+name+`"`) {
			t.Errorf("%s: %s lacks received %s", raw, body, name)
		}
	}
}
