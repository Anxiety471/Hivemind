package connections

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
	wFixture = "testdata/w-catalog.json"
)

type catalogOutcome struct {
	Managed []string        `json:"managed"`
	Reads   []string        `json:"reads"`
	Answer  string          `json:"answer"`
	Output  json.RawMessage `json:"output"`
	Touched []string        `json:"touched"`
}

type wFixtureData struct {
	Outcomes map[string]catalogOutcome `json:"outcomes"`
	Cases    []struct {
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

// The checked-in fixture is what the shipped handler, registry and schema do today.
func TestWCatalogFixtureIsCurrent(t *testing.T) {
	_, raw := loadWFixture(t)
	if generated := tsoracle.Generate(t, wTool, "catalog"); !bytes.Equal(generated, raw) {
		t.Fatalf("%s is stale: regenerate with\n  node_modules/.bin/tsx %s catalog > apps/api-go/internal/procedures/connections/%s", wFixture, wTool, wFixture)
	}
}

// With no provider row and no credentials, the production registry's two managed providers each
// read their own row and answer `[]`, touching nothing else (no secret store, no connection
// table): the empty list Go answers. With a row they consult the secret store, which Go leaves to
// TypeScript.
func TestCatalogConstantMatchesTypeScript(t *testing.T) {
	data, _ := loadWFixture(t)
	for _, name := range []string{"none", "noneWithQuery", "noneWithComposio", "nonePipedream", "noneUnknownConnector", "noneInstalled"} {
		outcome, ok := data.Outcomes[name]
		if !ok {
			t.Fatalf("fixture has no %s", name)
		}
		var compacted bytes.Buffer
		if err := json.Compact(&compacted, outcome.Output); err != nil {
			t.Fatal(err)
		}
		if outcome.Answer != "returned" || compacted.String() != "[]" || len(outcome.Touched) != 0 {
			t.Errorf("%s: TypeScript answered %s %s after touching %v", name, outcome.Answer, outcome.Output, outcome.Touched)
		}
		if !reflect.DeepEqual(outcome.Managed, []string{"composio", "pipedream"}) {
			t.Errorf("%s: managed providers %v", name, outcome.Managed)
		}
		for _, read := range outcome.Reads {
			if read != "integrationProviderConfig.findUnique:composio" && read != "integrationProviderConfig.findUnique:pipedream" {
				t.Errorf("%s: unexpected database read %s", name, read)
			}
		}
	}
	for _, name := range []string{"composioRow", "pipedreamRow"} {
		if !reflect.DeepEqual(data.Outcomes[name].Touched, []string{"secrets.load", "secrets.load"}) {
			t.Errorf("%s: a stored provider did not consult the secret store: %v", name, data.Outcomes[name].Touched)
		}
	}
	body, err := json.Marshal([]any{})
	if err != nil || string(body) != "[]" {
		t.Fatalf("empty list marshals to %s (%v)", body, err)
	}
}

// A provider that may be configured declines before anything is read (a nil database would
// panic): the zero value is every service possibly present, and each service alone counts.
func TestCatalogDeclinesWithEnvironmentCredentials(t *testing.T) {
	for _, services := range []shared.ServicesConfig{
		{},
		{ComposioAbsent: true},
		{PipedreamAbsent: true},
		{ObjectStorageAbsent: true},
	} {
		for _, body := range []string{`{}`, `{"query":"x","connectorId":"composio"}`, `null`, ``, `{"query":1}`} {
			answer, failure := Catalog(context.Background(), nil, services, db.Actor{}, orpc.Input{Raw: json.RawMessage(body)})
			if failure != local.ErrDecline || answer != nil {
				t.Errorf("%+v %q: (%v, %v)", services, body, answer, failure)
			}
		}
	}
}

func TestCatalogInputRefusalsMatchTheContractSchema(t *testing.T) {
	data, _ := loadWFixture(t)
	if len(data.Cases) != 1 || data.Cases[0].Procedure != "connections.catalog" || len(data.Cases[0].Entries) < 30 {
		t.Fatalf("unexpected corpus: %d groups", len(data.Cases))
	}
	mismatches := 0
	for _, entry := range data.Cases[0].Entries {
		var input orpc.Input
		if entry.Raw != nil {
			input.Raw = json.RawMessage(*entry.Raw)
		}
		got, want := roundTrip(t, catalogInput(input)), roundTrip(t, entry.Issues)
		if !reflect.DeepEqual(got, want) {
			mismatches++
			if mismatches <= 5 {
				raw := "<none>"
				if entry.Raw != nil {
					raw = *entry.Raw
				}
				t.Errorf("%s\n   go: %v\n   ts: %v", raw, got, want)
			}
		}
	}
	if mismatches > 5 {
		t.Errorf("%d more mismatches", mismatches-5)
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
