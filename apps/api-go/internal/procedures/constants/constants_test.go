package constants

import (
	"bytes"
	"encoding/json"
	"os"
	"reflect"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/tsoracle"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/validate"
)

const tool = "packages/adapters/src/contracts/constants-fixture.ts"

// TestConstantsFixtureIsCurrent regenerates both fixtures from TypeScript and requires the
// committed bytes to match: a new MCP preset, a reworded memory-provider form, a security event
// type or a changed input schema fails here until the Go side follows.
func TestConstantsFixtureIsCurrent(t *testing.T) {
	for _, entry := range []struct {
		args []string
		path string
	}{{nil, "testdata/constants.json"}, {[]string{"cases"}, "testdata/constants-cases.json"}} {
		out := tsoracle.Generate(t, tool, entry.args...)
		want, err := os.ReadFile(entry.path)
		if err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(out, want) {
			t.Errorf("%s is stale: regenerate it with\n  node_modules/.bin/tsx %s %v > apps/api-go/internal/procedures/constants/%s",
				entry.path, tool, entry.args, entry.path)
		}
	}
}

type caseGroup struct {
	Procedure string `json:"procedure"`
	Entries   []struct {
		Raw    *string `json:"raw"`
		Issues []any   `json:"issues"`
	} `json:"entries"`
}

var parsers = map[string]func(orpc.Input) []validate.Issue{
	"deployment.update":           DeploymentUpdate,
	"updater.check":               UpdaterRequest,
	"updater.apply":               UpdaterRequest,
	"integrationSetup.save":       IntegrationProviderConfig,
	"computer.releaseInterrupted": ReleaseInterrupted,
	"security.events":             SecurityEvents,
}

// TestInputRefusalsMatchTheContractSchemas runs every generated raw input through the Go parser
// and requires the zod issue list TypeScript's own schema produced.
func TestInputRefusalsMatchTheContractSchemas(t *testing.T) {
	body, err := os.ReadFile("testdata/constants-cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var groups []caseGroup
	if err := json.Unmarshal(body, &groups); err != nil {
		t.Fatal(err)
	}
	if len(groups) != len(parsers) {
		t.Fatalf("fixture has %d procedures, parsers cover %d", len(groups), len(parsers))
	}
	for _, group := range groups {
		parse, ok := parsers[group.Procedure]
		if !ok {
			t.Fatalf("no Go parser for %s", group.Procedure)
		}
		mismatches := 0
		for _, entry := range group.Entries {
			var input orpc.Input
			if entry.Raw != nil {
				input.Raw = json.RawMessage(*entry.Raw)
			}
			got := roundTrip(t, parse(input))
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
					t.Errorf("%s %s\n   go: %s\n   ts: %s", group.Procedure, raw, mustJSON(t, got), mustJSON(t, want))
				}
			}
		}
		if mismatches > 5 {
			t.Errorf("%s: %d more mismatches", group.Procedure, mismatches-5)
		}
		if len(group.Entries) < 100 {
			t.Errorf("%s: only %d corpus entries", group.Procedure, len(group.Entries))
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

func mustJSON(t *testing.T, value any) string {
	t.Helper()
	body, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return string(body)
}

func TestForbiddenIsTheDefaultOracleError(t *testing.T) {
	_, failure := Forbidden(nil, orpc.Input{})
	if failure == nil || failure.Code != "FORBIDDEN" || failure.Status != 403 || failure.Message != "Forbidden" {
		t.Fatalf("Forbidden = %+v", failure)
	}
	_, failure = Forbidden(ReleaseInterrupted, orpc.Input{Raw: json.RawMessage(`{"id":"a","workersStopped":true}`)})
	if failure == nil || failure.Code != "FORBIDDEN" {
		t.Fatalf("a valid input must reach the handler's FORBIDDEN, got %+v", failure)
	}
	_, failure = Forbidden(ReleaseInterrupted, orpc.Input{Raw: json.RawMessage(`{"id":"a"}`)})
	if failure == nil || failure.Code != "BAD_REQUEST" {
		t.Fatalf("an invalid input must be refused before the handler, got %+v", failure)
	}
}

func TestListsAreServedVerbatim(t *testing.T) {
	presets, _ := SourcePresets()
	providers, _ := MemoryProviders()
	if !bytes.Contains(presets.(json.RawMessage), []byte(`"executor"`)) {
		t.Errorf("source presets = %s", presets)
	}
	if !bytes.Contains(providers.(json.RawMessage), []byte(`"supermemory"`)) {
		t.Errorf("memory providers = %.80s", providers)
	}
}
