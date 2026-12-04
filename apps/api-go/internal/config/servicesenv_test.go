package config

import (
	"bytes"
	"encoding/json"
	"os"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/tsoracle"
)

// wEnvFixture is testdata/w-env.json: what the TypeScript API's own code derives from each
// environment (tools/w-env-fixture.mts).
type wEnvFixture struct {
	Base  map[string]string `json:"base"`
	Cases []struct {
		Name               string            `json:"name"`
		Env                map[string]string `json:"env"`
		Boots              bool              `json:"boots"`
		ObjectStorage      *bool             `json:"objectStorage"`
		ObjectStorageError string            `json:"objectStorageError"`
		Composio           bool              `json:"composio"`
		Pipedream          bool              `json:"pipedream"`
	} `json:"cases"`
}

func loadWEnvFixture(t *testing.T) (wEnvFixture, []byte) {
	t.Helper()
	raw, err := os.ReadFile("testdata/w-env.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture wEnvFixture
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	if len(fixture.Cases) < 100 {
		t.Fatalf("w-env.json has %d cases", len(fixture.Cases))
	}
	return fixture, raw
}

// The checked-in fixture is what TypeScript says today.
func TestServicesEnvFixtureIsCurrent(t *testing.T) {
	_, raw := loadWEnvFixture(t)
	generated := tsoracle.Generate(t, "apps/api-go/tools/w-env-fixture.mts")
	if !bytes.Equal(bytes.TrimSpace(generated), bytes.TrimSpace(raw)) {
		t.Fatal("internal/config/testdata/w-env.json is stale: regenerate with tools/w-env-fixture.mts")
	}
}

// Every flag equals TypeScript's verdict wherever TypeScript starts, case by case. Where the
// object storage settings make TypeScript throw it is not running with them, so the flag only has
// to name the bucket.
func TestServicesEnvMatchesTypeScript(t *testing.T) {
	fixture, _ := loadWEnvFixture(t)
	var set, clear int
	for _, entry := range fixture.Cases {
		t.Run(entry.Name, func(t *testing.T) {
			if !entry.Boots {
				t.Fatalf("fixture case does not boot: add a branch for it")
			}
			env := map[string]string{}
			for name, value := range fixture.Base {
				env[name] = value
			}
			for name, value := range entry.Env {
				env[name] = value
			}
			got := loadServicesEnv(func(name string) (string, bool) {
				value, ok := env[name]
				return value, ok
			})
			if entry.ObjectStorage != nil && got.ObjectStorageConfigured != *entry.ObjectStorage {
				t.Errorf("ObjectStorageConfigured = %v, TypeScript %v", got.ObjectStorageConfigured, *entry.ObjectStorage)
			}
			if entry.ObjectStorage == nil && entry.ObjectStorageError == "" {
				t.Errorf("fixture case has neither a verdict nor an error")
			}
			if got.ComposioConfigured != entry.Composio {
				t.Errorf("ComposioConfigured = %v, TypeScript %v", got.ComposioConfigured, entry.Composio)
			}
			if got.PipedreamConfigured != entry.Pipedream {
				t.Errorf("PipedreamConfigured = %v, TypeScript %v", got.PipedreamConfigured, entry.Pipedream)
			}
			if got.ComposioConfigured || got.PipedreamConfigured || got.ObjectStorageConfigured {
				set++
			} else {
				clear++
			}
		})
	}
	// The corpus must exercise both answers of each flag, or the comparison proves nothing.
	if set == 0 || clear == 0 {
		t.Errorf("corpus reaches only one side: %d set, %d clear", set, clear)
	}
}

// The three flags the Lane W procedures decline on are the three the startup line names, and an
// empty environment sets none of them.
func TestServicesEnvEmptyEnvironmentHasNone(t *testing.T) {
	if got := loadServicesEnv(func(string) (string, bool) { return "", false }); got != (ServicesEnv{}) {
		t.Fatalf("empty environment configures %+v", got)
	}
}
