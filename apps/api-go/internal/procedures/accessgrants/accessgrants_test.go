package accessgrants

import (
	"bytes"
	"encoding/json"
	"os"
	"reflect"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/tsoracle"
)

const tool = "packages/adapters/src/contracts/accessgrants-fixture.ts"

// TestFixturesAreCurrent regenerates the email grammar and the input corpus from TypeScript and
// requires the committed bytes to match.
func TestFixturesAreCurrent(t *testing.T) {
	for _, entry := range []struct {
		args []string
		path string
	}{{nil, "testdata/email.json"}, {[]string{"cases"}, "testdata/input-cases.json"}} {
		out := tsoracle.Generate(t, tool, entry.args...)
		want, err := os.ReadFile(entry.path)
		if err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(out, want) {
			t.Errorf("%s is stale: regenerate it with\n  node_modules/.bin/tsx %s %v > apps/api-go/internal/procedures/accessgrants/%s",
				entry.path, tool, entry.args, entry.path)
		}
	}
}

func roundTrip(t *testing.T, value any) any {
	t.Helper()
	body, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	var out any
	if err := json.Unmarshal(body, &out); err != nil {
		t.Fatal(err)
	}
	if out == nil {
		return []any{}
	}
	return out
}

func issuesOf(failure *orpc.Error) any {
	if failure == nil {
		return []any{}
	}
	return failure.Data.(map[string]any)["issues"]
}

// TestInputRefusalsMatchTheContractSchemas runs every generated raw input through the Go parsers
// and requires the zod issue list TypeScript's own schema gave.
func TestInputRefusalsMatchTheContractSchemas(t *testing.T) {
	body, err := os.ReadFile("testdata/input-cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var groups []struct {
		Procedure string `json:"procedure"`
		Entries   []struct {
			Raw    *string `json:"raw"`
			Issues []any   `json:"issues"`
		} `json:"entries"`
	}
	if err := json.Unmarshal(body, &groups); err != nil {
		t.Fatal(err)
	}
	if len(groups) != 2 {
		t.Fatalf("%d groups", len(groups))
	}
	for _, group := range groups {
		mismatches := 0
		for _, entry := range group.Entries {
			var input orpc.Input
			if entry.Raw != nil {
				input.Raw = json.RawMessage(*entry.Raw)
			}
			var got any
			switch group.Procedure {
			case "accessGrants.create":
				_, issues := parseCreate(input)
				got = roundTrip(t, issues)
			case "accessGrants.revoke":
				_, failure := shared.IDFields(input, "id")
				got = roundTrip(t, issuesOf(failure))
			default:
				t.Fatalf("unknown procedure %s", group.Procedure)
			}
			want := roundTrip(t, entry.Issues)
			if !reflect.DeepEqual(got, want) {
				mismatches++
				if mismatches <= 5 {
					raw := "<none>"
					if entry.Raw != nil {
						raw = *entry.Raw
						if len(raw) > 200 {
							raw = raw[:200] + "..."
						}
					}
					g, _ := json.Marshal(got)
					w, _ := json.Marshal(want)
					t.Errorf("%s %s\n   go: %s\n   ts: %s", group.Procedure, raw, g, w)
				}
			}
		}
		if mismatches > 5 {
			t.Errorf("%s: %d more mismatches", group.Procedure, mismatches-5)
		}
		if len(group.Entries) < 20 {
			t.Errorf("%s: only %d corpus entries", group.Procedure, len(group.Entries))
		}
	}
}

func TestCreateKeepsTheLoweredTrimmedAddress(t *testing.T) {
	input, issues := parseCreate(orpc.Input{Raw: json.RawMessage(`{"email":"  A@Example.COM \u00a0","creditCents":5}`)})
	if issues != nil || input.Email != "a@example.com" || input.CreditCents != 5 || input.FreeMonths != 0 {
		t.Fatalf("%+v %v", input, issues)
	}
	// U+0130 lowers to "i" + U+0307 in JavaScript, which the address grammar refuses; Go's own
	// lowering would have made it a plain "i".
	if _, issues := parseCreate(orpc.Input{Raw: json.RawMessage(`{"email":"\u0130@example.com","creditCents":5}`)}); issues == nil {
		t.Fatal("U+0130 must not pass as an ASCII i")
	}
}
