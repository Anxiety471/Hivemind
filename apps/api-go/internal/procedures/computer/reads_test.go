package computer

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"reflect"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/local"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/tsoracle"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/validate"
)

const (
	wTool    = "apps/api-go/tools/w-fixture.mts"
	wFixture = "testdata/w-computer.json"
)

type wFixtureData struct {
	Preview []struct {
		Computer    bool            `json:"computer"`
		State       *string         `json:"state"`
		ProviderRef *string         `json:"providerRef"`
		RunID       *string         `json:"runId"`
		Answer      string          `json:"answer"`
		Output      json.RawMessage `json:"output"`
		Touched     []string        `json:"touched"`
	} `json:"preview"`
	HomeVersions []struct {
		Kind     string          `json:"kind"`
		Computer bool            `json:"computer"`
		Store    string          `json:"store"`
		Answer   string          `json:"answer"`
		Output   json.RawMessage `json:"output"`
		Touched  []string        `json:"touched"`
	} `json:"homeVersions"`
	Cases []struct {
		Procedure string `json:"procedure"`
		Entries   []struct {
			Raw    *string `json:"raw"`
			Issues []any   `json:"issues"`
		} `json:"entries"`
	} `json:"cases"`
}

func loadWFixture(t *testing.T) (wFixtureData, []byte) {
	t.Helper()
	raw, err := os.ReadFile(wFixture)
	if err != nil {
		t.Fatal(err)
	}
	var data wFixtureData
	if err := json.Unmarshal(raw, &data); err != nil {
		t.Fatal(err)
	}
	return data, raw
}

// The checked-in fixture is what the shipped handlers and schemas do today.
func TestWComputerFixtureIsCurrent(t *testing.T) {
	_, raw := loadWFixture(t)
	if generated := tsoracle.Generate(t, wTool, "computer"); !bytes.Equal(generated, raw) {
		t.Fatalf("%s is stale: regenerate with\n  node_modules/.bin/tsx %s computer > apps/api-go/internal/procedures/computer/%s", wFixture, wTool, wFixture)
	}
}

// computer.preview answers `{image:null}` exactly where the shipped handler does so without
// touching the sandbox, the database or the jobs, over every state and machine reference.
func TestIdlePreviewMatchesTypeScript(t *testing.T) {
	data, _ := loadWFixture(t)
	var idle, live int
	for _, entry := range data.Preview {
		var state, ref *string
		if entry.Computer {
			state, ref = entry.State, entry.ProviderRef
		}
		got := idlePreview(state, ref)
		var want bool
		switch entry.Answer {
		case "returned":
			if compact(t, entry.Output) != `{"image":null}` || len(entry.Touched) != 0 {
				t.Fatalf("%+v: TypeScript answered %s after touching %v", entry, entry.Output, entry.Touched)
			}
			want = true
		case "consulted":
			want = false
		default:
			t.Fatalf("%+v: unexpected answer %q", entry, entry.Answer)
		}
		if got != want {
			t.Errorf("computer=%v state=%v providerRef=%v runId=%v: idle %v, TypeScript %v", entry.Computer, deref(state), deref(ref), deref(entry.RunID), got, want)
		}
		if want {
			idle++
		} else {
			live++
		}
	}
	if idle < 50 || live < 4 {
		t.Errorf("matrix covers %d idle and %d live cases", idle, live)
	}
	if !reflect.DeepEqual(previewIdle, map[string]any{"image": nil}) {
		t.Errorf("previewIdle = %v", previewIdle)
	}
}

func compact(t *testing.T, raw json.RawMessage) string {
	t.Helper()
	var out bytes.Buffer
	if err := json.Compact(&out, raw); err != nil {
		t.Fatal(err)
	}
	return out.String()
}

func deref(value *string) any {
	if value == nil {
		return nil
	}
	return *value
}

// Without object storage every home store is a plain one and the shipped handler answers `[]`
// for every kind of computer; with it the handler lists versions, which Go leaves to it.
func TestHomeVersionsConstantMatchesTypeScript(t *testing.T) {
	data, _ := loadWFixture(t)
	var plain, consulted int
	for _, entry := range data.HomeVersions {
		if entry.Store == "local" {
			plain++
			if entry.Answer != "returned" || compact(t, entry.Output) != "[]" || len(entry.Touched) != 0 {
				t.Errorf("%+v: a plain home store did not answer []", entry)
			}
			continue
		}
		if entry.Answer == "consulted" {
			consulted++
		}
	}
	if plain < 10 || consulted == 0 {
		t.Errorf("fixture has %d plain and %d consulted cases", plain, consulted)
	}
	// The empty answer is the JSON `[]`, never null.
	body, err := json.Marshal([]any{})
	if err != nil || string(body) != "[]" {
		t.Fatalf("empty list marshals to %s (%v)", body, err)
	}
}

// With object storage possibly configured (the zero value, or any config but its absence) the
// request is declined before its input is read or the database is touched (a nil database would
// panic).
func TestHomeVersionsDeclinesWithObjectStorage(t *testing.T) {
	for _, services := range []shared.ServicesConfig{{}, {ComposioAbsent: true, PipedreamAbsent: true}} {
		for _, body := range []string{`{"botId":"b1"}`, `{}`, `null`, ``, `{"botId":""}`} {
			answer, failure := HomeVersions(context.Background(), nil, services,
				db.Actor{}, orpc.Input{Raw: json.RawMessage(body)})
			if failure != local.ErrDecline || answer != nil {
				t.Errorf("%+v %q: (%v, %v)", services, body, answer, failure)
			}
		}
	}
}

// Input refusals are the contract schemas' own zod issues.
func TestWInputRefusalsMatchTheContractSchemas(t *testing.T) {
	data, _ := loadWFixture(t)
	parsers := map[string]func(orpc.Input) []validate.Issue{
		"computer.preview": func(input orpc.Input) []validate.Issue {
			_, issues := previewInput(input)
			return issues
		},
		"computer.homeVersions": func(input orpc.Input) []validate.Issue {
			_, issues := idInput(input, "botId")
			return issues
		},
	}
	if len(data.Cases) != len(parsers) {
		t.Fatalf("fixture has %d procedures, parsers cover %d", len(data.Cases), len(parsers))
	}
	for _, group := range data.Cases {
		parse, ok := parsers[group.Procedure]
		if !ok {
			t.Fatalf("no parser for %s", group.Procedure)
		}
		if len(group.Entries) < 30 {
			t.Errorf("%s: only %d corpus entries", group.Procedure, len(group.Entries))
		}
		mismatches := 0
		for _, entry := range group.Entries {
			var input orpc.Input
			if entry.Raw != nil {
				input.Raw = json.RawMessage(*entry.Raw)
			}
			got, want := roundTrip(t, parse(input)), roundTrip(t, entry.Issues)
			if !reflect.DeepEqual(got, want) {
				mismatches++
				if mismatches <= 5 {
					raw := "<none>"
					if entry.Raw != nil {
						raw = *entry.Raw
					}
					t.Errorf("%s %s\n   go: %v\n   ts: %v", group.Procedure, raw, got, want)
				}
			}
		}
		if mismatches > 5 {
			t.Errorf("%s: %d more mismatches", group.Procedure, mismatches-5)
		}
	}
}

func roundTrip(t *testing.T, value any) any {
	t.Helper()
	if issues, ok := value.([]validate.Issue); ok && issues == nil {
		return []any{}
	}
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
