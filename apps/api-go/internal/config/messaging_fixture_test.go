package config

import (
	"bytes"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/tsunions"
)

// The fixture is what messaging.status reports for a corpus of deployment environments,
// generated from the shipped TypeScript composition by tools/messagingplatforms-fixture.mts.
// Driving the Go composition with it makes TypeScript the oracle for the platform table (a
// platform or credential TS adds is a corpus case Go must answer), the mount rules (trim, named
// bots and projects, dedupes), and the surface rules (open signup, Slack installs). A case whose
// environment TypeScript refuses must be refused here too.
type messagingFixture struct {
	Source string                 `json:"source"`
	Cases  []messagingFixtureCase `json:"cases"`
}

type messagingFixtureCase struct {
	Name                      string            `json:"name"`
	Env                       map[string]string `json:"env"`
	DeploymentModelConfigured bool              `json:"deploymentModelConfigured"`
	Error                     string            `json:"error"`
	Expected                  *messagingReport  `json:"expected"`
}

type messagingReport struct {
	Enabled    bool              `json:"enabled"`
	Providers  []string          `json:"providers"`
	Addresses  map[string]string `json:"addresses"`
	OpenSignup bool              `json:"openSignup"`
	Installs   bool              `json:"installs"`
}

func readMessagingFixture(t *testing.T) messagingFixture {
	t.Helper()
	raw, err := os.ReadFile("testdata/messaging-platforms.json")
	if err != nil {
		t.Fatalf("read fixture: %v", err)
	}
	var fixture messagingFixture
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatalf("decode fixture: %v", err)
	}
	if len(fixture.Cases) == 0 {
		t.Fatal("fixture has no cases")
	}
	return fixture
}

func TestMessagingStatusMatchesTheTypeScriptComposition(t *testing.T) {
	for _, entry := range readMessagingFixture(t).Cases {
		t.Run(entry.Name, func(t *testing.T) {
			status, err := MessagingStatus(entry.Env, entry.DeploymentModelConfigured)
			if entry.Error != "" {
				if err == nil || err.Error() != entry.Error {
					t.Fatalf("error = %v, want %q", err, entry.Error)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			got := messagingReport{
				Enabled: status.Enabled, Providers: status.Providers,
				Addresses: status.Addresses, OpenSignup: status.OpenSignup, Installs: status.Installs,
			}
			if !reflect.DeepEqual(&got, entry.Expected) {
				t.Fatalf("status = %+v, want %+v", got, *entry.Expected)
			}
		})
	}
}

// TestMessagingFixtureIsCurrent regenerates the fixture from the TypeScript composition and
// requires it to be byte-identical, so a platform, credential or rule added in TS cannot pass
// without the Go side following. A local Go-only run without an install skips (CI has tsx).
func TestMessagingFixtureIsCurrent(t *testing.T) {
	root, err := tsunions.Root()
	if err != nil {
		t.Fatal(err)
	}
	tsx := filepath.Join(root, "node_modules", ".bin", "tsx")
	if _, err := os.Stat(tsx); err != nil {
		if os.Getenv("CI") == "true" {
			t.Fatalf("tsx is missing at %s under CI: the workflow must install the workspace so the TypeScript oracle runs (%v)", tsx, err)
		}
		t.Skip("tsx is not installed; run pnpm install to check the TypeScript oracle")
	}
	cmd := exec.Command(tsx, "apps/api-go/tools/messagingplatforms-fixture.mts")
	cmd.Dir = root
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("regenerate fixture: %v\n%s", err, out)
	}
	want, err := os.ReadFile("testdata/messaging-platforms.json")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(out, want) {
		t.Fatal("testdata/messaging-platforms.json is stale: regenerate it with\n" +
			"  node_modules/.bin/tsx apps/api-go/tools/messagingplatforms-fixture.mts > apps/api-go/internal/config/testdata/messaging-platforms.json")
	}
}
