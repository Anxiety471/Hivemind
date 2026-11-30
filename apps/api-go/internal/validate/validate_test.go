package validate

import (
	"encoding/json"
	"math"
	"reflect"
	"testing"
)

func messages(issues []Issue) []string {
	var out []string
	for _, issue := range issues {
		out = append(out, issue["message"].(string))
	}
	return out
}

func TestObjectKeysFollowJavaScriptOrder(t *testing.T) {
	object, issues := Decode(json.RawMessage(`{"b":1,"2":1,"1":1,"a":1,"b":2}`), nil)
	if issues != nil || !reflect.DeepEqual(object.Keys, []string{"1", "2", "b", "a"}) {
		t.Fatalf("keys = %v %v", object, issues)
	}
	if v, _ := object.Get("b"); v.(json.Number).String() != "2" {
		t.Error("the last duplicate wins")
	}
	if got := object.Unrecognized(nil, "a"); got[0]["message"] != `Unrecognized keys: "1", "2", "b"` {
		t.Errorf("%v", got)
	}
}

func TestDecodeReportsWhatWasSentInsteadOfAnObject(t *testing.T) {
	for raw, want := range map[string]string{
		"":      "Invalid input: expected object, received undefined",
		"null":  "Invalid input: expected object, received null",
		"[]":    "Invalid input: expected object, received array",
		`"x"`:   "Invalid input: expected object, received string",
		"3":     "Invalid input: expected object, received number",
		"false": "Invalid input: expected object, received boolean",
	} {
		_, issues := Decode(json.RawMessage(raw), nil)
		if len(issues) != 1 || issues[0]["message"] != want {
			t.Errorf("%q: %v", raw, issues)
		}
	}
}

func TestStringChecks(t *testing.T) {
	if got, issues := String(Path{"s"}, "  hi \n", StringRules{Trim: true, Min: 1, Max: 2}); issues != nil || got != "hi" {
		t.Errorf("%q %v", got, issues)
	}
	if _, issues := String(Path{"s"}, "  ", StringRules{Trim: true, Min: 1}); !reflect.DeepEqual(messages(issues), []string{"Too small: expected string to have >=1 characters"}) {
		t.Errorf("%v", issues)
	}
	// An empty array has a length too: the type issue is followed by the length issue.
	_, issues := String(Path{"s"}, []any{}, StringRules{Min: 1})
	if !reflect.DeepEqual(messages(issues), []string{"Invalid input: expected string, received array", "Too small: expected array to have >=1 items"}) {
		t.Errorf("%v", messages(issues))
	}
	if _, issues := String(Path{"s"}, 5, StringRules{Min: 1}); len(issues) != 1 {
		t.Errorf("a number has no length: %v", issues)
	}
	if _, issues := String(Path{"s"}, Undefined, StringRules{Min: 1}); messages(issues)[0] != "Invalid input: expected string, received undefined" {
		t.Errorf("%v", issues)
	}
}

func TestIntegerChecks(t *testing.T) {
	rules := NumberRules{Gt: Float(0), Max: Float(100)}
	num := func(s string) any { return json.Number(s) }
	if got, issues := Integer(Path{"n"}, num("5"), rules); issues != nil || got != 5 {
		t.Errorf("%d %v", got, issues)
	}
	if got, issues := Integer(Path{"n"}, num("5.0"), rules); issues != nil || got != 5 {
		t.Errorf("5.0 is an integer: %d %v", got, issues)
	}
	for raw, want := range map[string][]string{
		"0":      {"Too small: expected number to be >0"},
		"101":    {"Too big: expected number to be <=100"},
		"1.5":    {"Invalid input: expected int, received number"},
		"1e400":  {"Invalid input: expected number, received Infinity"},
		"1e300":  {"Too big: expected int to be <=9007199254740991", "Too big: expected number to be <=100"},
		"-1e300": {"Too small: expected int to be >=-9007199254740991", "Too small: expected number to be >0"},
	} {
		_, issues := Integer(Path{"n"}, num(raw), rules)
		if !reflect.DeepEqual(messages(issues), want) {
			t.Errorf("%s: %v", raw, messages(issues))
		}
	}
	if _, issues := Integer(Path{"n"}, "5", rules); messages(issues)[0] != "Invalid input: expected number, received string" {
		t.Errorf("%v", issues)
	}
}

func TestEnum(t *testing.T) {
	if got, issues := Enum(Path{"e"}, "usd", "usd", "eur"); issues != nil || got != "usd" {
		t.Error(issues)
	}
	for _, bad := range []any{"gbp", 5, nil, Undefined, []any{}} {
		_, issues := Enum(Path{"e"}, bad, "usd", "eur")
		if len(issues) != 1 || issues[0]["code"] != "invalid_value" || issues[0]["message"] != `Invalid option: expected one of "usd"|"eur"` {
			t.Errorf("%v: %v", bad, issues)
		}
	}
}

// An object's "length" member goes through JS ToNumber before the relational
// comparison, so a string or array length adds only the issues zod adds.
func TestStringLengthOfReadsJSToNumber(t *testing.T) {
	for input, want := range map[string][]string{
		`{"length":"8"}`:                   {"invalid_type"},
		`{"length":"7"}`:                   {"invalid_type", "too_small"},
		`{"length":"600"}`:                 {"invalid_type", "too_big"},
		`{"length":[]}`:                    {"invalid_type", "too_small"},
		`{"length":[8]}`:                   {"invalid_type"},
		`{"length":[600]}`:                 {"invalid_type", "too_big"},
		`{"length":[[8]]}`:                 {"invalid_type"},
		`{"length":[""]}`:                  {"invalid_type", "too_small"},
		`{"length":[8,9]}`:                 {"invalid_type", "too_small", "too_big"},
		`{"length":{}}`:                    {"invalid_type", "too_small", "too_big"},
		`{"length":" 8 "}`:                 {"invalid_type"},
		`{"length":"0x10"}`:                {"invalid_type"},
		`{"length":"8.5"}`:                 {"invalid_type"},
		`{"length":"1e3"}`:                 {"invalid_type", "too_big"},
		`{"length":"Infinity"}`:            {"invalid_type", "too_big"},
		`{"length":null}`:                  {"invalid_type", "too_small"},
		`{"length":true}`:                  {"invalid_type", "too_small"},
		`{"length":1e999}`:                 {"invalid_type", "too_big"},
		`{"length":-1e999}`:                {"invalid_type", "too_small"},
		`{"length":"1e999"}`:               {"invalid_type", "too_big"},
		`{"length":"1e-999"}`:              {"invalid_type", "too_small"},
		`{"length":"0x10000000000000000"}`: {"invalid_type", "too_big"},
		`{"length":"0x"}`:                  {"invalid_type", "too_small", "too_big"},
	} {
		object, issues := Decode([]byte(input), Path{})
		if issues != nil {
			t.Fatalf("%s: %v", input, issues)
		}
		_, found := String(Path{"token"}, object, StringRules{Min: 8, Max: 512})
		var codes []string
		for _, issue := range found {
			codes = append(codes, issue["code"].(string))
		}
		if len(codes) != len(want) {
			t.Fatalf("%s: codes %v, want %v", input, codes, want)
		}
		for index := range want {
			if codes[index] != want[index] {
				t.Fatalf("%s: codes %v, want %v", input, codes, want)
			}
		}
	}
}

// zod's parsedType names a non-finite number by its value, so a string field given 1e400 reports
// "received Infinity", not "received number".
func TestTypeIssueNamesNonFiniteNumbers(t *testing.T) {
	for _, tc := range []struct {
		name  string
		value any
		want  string
	}{
		{"finite", json.Number("1"), "number"},
		{"fraction", json.Number("-1.5e3"), "number"},
		{"overflow", json.Number("1e400"), "Infinity"},
		{"negative overflow", json.Number("-1e400"), "-Infinity"},
		{"underflow is a finite zero", json.Number("1e-400"), "number"},
		{"float infinity", math.Inf(1), "Infinity"},
		{"float negative infinity", math.Inf(-1), "-Infinity"},
		{"float NaN", math.NaN(), "NaN"},
		{"float", 2.5, "number"},
		{"string", "x", "string"},
		{"bool", true, "boolean"},
		{"null", nil, "null"},
		{"array", []any{}, "array"},
	} {
		if got := JSType(tc.value); got != tc.want {
			t.Errorf("%s: JSType = %q, want %q", tc.name, got, tc.want)
		}
	}
	issue := TypeIssue("string", JSType(json.Number("-1e400")), Path{"url"})
	if issue["message"] != "Invalid input: expected string, received -Infinity" {
		t.Errorf("message = %v", issue["message"])
	}
	// Every constructor of a type issue reads the same name: string, boolean, array and object.
	if _, issues := String(Path{"s"}, json.Number("1e400"), StringRules{}); messages(issues)[0] != "Invalid input: expected string, received Infinity" {
		t.Errorf("String: %v", issues)
	}
	if _, issues := Decode(json.RawMessage("-1e400"), nil); messages(issues)[0] != "Invalid input: expected object, received -Infinity" {
		t.Errorf("Decode: %v", issues)
	}
}
