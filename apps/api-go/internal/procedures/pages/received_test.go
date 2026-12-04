package pages

import (
	"encoding/json"
	"reflect"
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

// A "length" that overflows a double is Infinity, so a string field given {"length":1e400} passes
// the minimum and fails only a maximum, exactly as zod's ToNumber reads it.
func TestLengthObjectOverflowReadsInfinity(t *testing.T) {
	for _, test := range []struct {
		name  string
		parse func(orpc.Input) *orpc.Error
		raw   string
		want  string
	}{
		{"list botId", func(in orpc.Input) *orpc.Error { _, e := parseList(in); return e }, `{"botId":{"length":1e400}}`,
			`[{"code":"invalid_type","expected":"string","message":"Invalid input: expected string, received object","path":["botId"]}]`},
		{"list query keeps only too_big", func(in orpc.Input) *orpc.Error { _, e := parseList(in); return e }, `{"query":{"length":1e400}}`,
			`[{"code":"invalid_type","expected":"string","message":"Invalid input: expected string, received object","path":["query"]},{"code":"too_big","inclusive":true,"maximum":200,"message":"Too big: expected unknown to be <=200","origin":"unknown","path":["query"]}]`},
		{"get pageId", func(in orpc.Input) *orpc.Error { _, e := parseGet(in); return e }, `{"pageId":{"length":1e400}}`,
			`[{"code":"invalid_type","expected":"string","message":"Invalid input: expected string, received object","path":["pageId"]}]`},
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
		var got, want any
		if err := json.Unmarshal(body, &got); err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal([]byte(`{"issues":`+test.want+`}`), &want); err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(got, want) {
			t.Errorf("%s: %s", test.name, body)
		}
	}
}
