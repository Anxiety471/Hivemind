package autoreview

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
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/approvalrules"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/tsoracle"
)

const (
	xTool    = "apps/api-go/tools/x-fixture.mts"
	xFixture = "testdata/x-autoreview.json"
)

type fixtureData struct {
	Cases []struct {
		Procedure string `json:"procedure"`
		Entries   []struct {
			Raw    *string `json:"raw"`
			Issues []any   `json:"issues"`
		} `json:"entries"`
	} `json:"cases"`
}

// The checked-in fixture is what the shipped handler and the contract's schema do today. The
// scenarios in it are served by the database-backed test in internal/integration (lanex_test.go).
func TestFixtureIsCurrent(t *testing.T) {
	raw, err := os.ReadFile(xFixture)
	if err != nil {
		t.Fatal(err)
	}
	if generated := tsoracle.Generate(t, xTool); !bytes.Equal(generated, raw) {
		t.Fatalf("%s is stale: regenerate with\n  node_modules/.bin/tsx %s > apps/api-go/internal/procedures/autoreview/%s", xFixture, xTool, xFixture)
	}
}

// Every refusal is the contract's zod issues for settingsScopeInput.optional(), and a call that
// passes the schema is not refused, whatever the schema's corpus holds.
func TestInputRefusalsMatchTheContractSchema(t *testing.T) {
	raw, err := os.ReadFile(xFixture)
	if err != nil {
		t.Fatal(err)
	}
	var data fixtureData
	if err := json.Unmarshal(raw, &data); err != nil {
		t.Fatal(err)
	}
	if len(data.Cases) != 1 || data.Cases[0].Procedure != "autoReview.get" || len(data.Cases[0].Entries) < 30 {
		t.Fatalf("unexpected corpus: %d groups", len(data.Cases))
	}
	known := shared.AutoReviewConfig{Known: true}
	mismatches, refused := 0, 0
	for _, entry := range data.Cases[0].Entries {
		var input orpc.Input
		label := "<none>"
		if entry.Raw != nil {
			input.Raw = json.RawMessage(*entry.Raw)
			label = *entry.Raw
		}
		want := entry.Issues
		if len(want) > 0 {
			refused++
			// A refused call never reaches the database (none is given here).
			_, failure := Get(context.Background(), nil, known, db.Actor{}, input)
			var got any = []any{}
			if failure != nil {
				if failure.Code != "BAD_REQUEST" {
					t.Errorf("%s: %s, want the input refusal", label, failure.Code)
					continue
				}
				got = roundTrip(t, failure.Data.(map[string]any)["issues"])
			}
			if !reflect.DeepEqual(got, roundTrip(t, want)) {
				mismatches++
				if mismatches <= 5 {
					t.Errorf("%s\n   go: %v\n   ts: %v", label, got, roundTrip(t, want))
				}
			}
			continue
		}
		// An accepted input has no refusal; the scope is read the same way without a database.
		if _, failure := approvalrules.ParseScopeInput(input); failure != nil {
			t.Errorf("%s: refused by Go (%v), accepted by the schema", label, failure.Data)
		}
	}
	if refused < 20 {
		t.Errorf("the corpus refuses only %d inputs", refused)
	}
	if mismatches > 5 {
		t.Errorf("%d more mismatches", mismatches-5)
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

// A deployment whose configuration is not filled in, or is not one this port derives, is TypeScript's:
// the call declines before it reads the input or a database (none is given here).
func TestGetDeclinesUnlessTheConfigurationIsKnown(t *testing.T) {
	for _, body := range []string{``, `{}`, `null`, `{"scope":"space"}`, `{"scope":"nope"}`, `[]`} {
		answer, failure := Get(context.Background(), nil, shared.AutoReviewConfig{}, db.Actor{}, orpc.Input{Raw: json.RawMessage(body)})
		if failure != local.ErrDecline || answer != nil {
			t.Errorf("zero configuration, %q: (%v, %v), want a decline", body, answer, failure)
		}
	}
	configured := shared.AutoReviewConfig{CheckerProvider: "openrouter", CheckerModel: "m", CheckerConfigured: true, DeploymentProvider: "openrouter", DeploymentConfigured: true}
	if _, failure := Get(context.Background(), nil, configured, db.Actor{}, orpc.Input{}); failure != local.ErrDecline {
		t.Errorf("a configuration that was never marked known answered: %v", failure)
	}
}

// The settings are answered in the schema's key order: the router returns the parsed output.
func TestSettingsMarshalInSchemaOrder(t *testing.T) {
	body, err := json.Marshal(Settings{Mode: "auto", Enabled: true, CheckerAvailable: false, SkipApprovals: false})
	if err != nil {
		t.Fatal(err)
	}
	if want := `{"mode":"auto","enabled":true,"checkerAvailable":false,"skipApprovals":false}`; string(body) != want {
		t.Fatalf("%s, want %s", body, want)
	}
}
