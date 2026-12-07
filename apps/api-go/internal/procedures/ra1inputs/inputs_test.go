// Package ra1inputs holds the input corpus lane R-A1's parsers are checked against: the real
// contract schemas run over a deterministic corpus by tools/ra1-input-fixture.mts, whose committed
// output the test requires to be current. It has no non-test code.
package ra1inputs

import (
	"bytes"
	"encoding/json"
	"os"
	"reflect"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/account"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/autoreview"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/tsoracle"
)

const (
	tool    = "apps/api-go/tools/ra1-input-fixture.mts"
	fixture = "testdata/inputs.json"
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

// The checked-in corpus is what the shipped contract's schemas do today.
func TestFixtureIsCurrent(t *testing.T) {
	raw, err := os.ReadFile(fixture)
	if err != nil {
		t.Fatal(err)
	}
	if generated := tsoracle.Generate(t, tool); !bytes.Equal(generated, raw) {
		t.Fatalf("%s is stale: regenerate with\n  node_modules/.bin/tsx %s > apps/api-go/internal/procedures/ra1inputs/%s", fixture, tool, fixture)
	}
}

// Every parser refuses exactly the inputs its schema refuses, with the schema's issues.
func TestParsersMatchTheShippedSchemas(t *testing.T) {
	raw, err := os.ReadFile(fixture)
	if err != nil {
		t.Fatal(err)
	}
	var data fixtureData
	if err := json.Unmarshal(raw, &data); err != nil {
		t.Fatal(err)
	}
	parsers := map[string]func(orpc.Input) *orpc.Error{
		"autoReview.set": func(input orpc.Input) *orpc.Error {
			_, failure := autoreview.ParseSet(input)
			return failure
		},
		"preferences.adoptTimezone": func(input orpc.Input) *orpc.Error {
			_, failure := account.ParseAdoptTimezone(input)
			return failure
		},
		"notifications.declineIncomingCall": func(input orpc.Input) *orpc.Error {
			_, failure := account.ParseDeclineIncomingCall(input)
			return failure
		},
	}
	if len(data.Cases) != len(parsers) {
		t.Fatalf("corpus has %d procedures, want %d", len(data.Cases), len(parsers))
	}
	for _, group := range data.Cases {
		parse, ok := parsers[group.Procedure]
		if !ok {
			t.Fatalf("no parser for %s", group.Procedure)
		}
		for _, entry := range group.Entries {
			var input orpc.Input
			label := "<none>"
			if entry.Raw != nil {
				input.Raw = json.RawMessage(*entry.Raw)
				label = *entry.Raw
			}
			failure := parse(input)
			if len(entry.Issues) == 0 {
				if failure != nil {
					t.Errorf("%s %s: refused a valid input: %v", group.Procedure, label, failure)
				}
				continue
			}
			if failure == nil || failure.Code != "BAD_REQUEST" {
				t.Errorf("%s %s: failure = %v, want the input refusal", group.Procedure, label, failure)
				continue
			}
			issues, ok := failure.Data.(map[string]any)["issues"]
			if !ok {
				t.Errorf("%s %s: refusal carries no issues", group.Procedure, label)
				continue
			}
			got, err := roundTrip(issues)
			if err != nil {
				t.Fatal(err)
			}
			want, err := roundTrip(entry.Issues)
			if err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(got, want) {
				t.Errorf("%s %s:\n got %v\nwant %v", group.Procedure, label, got, want)
			}
		}
	}
}

func roundTrip(value any) (any, error) {
	body, err := json.Marshal(value)
	if err != nil {
		return nil, err
	}
	var out any
	err = json.Unmarshal(body, &out)
	return out, err
}
