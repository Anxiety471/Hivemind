package tickets

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/tsunions"
)

type attentionCase struct {
	Raw  string `json:"raw"`
	Want string `json:"want"`
}

// tokens flattens JSON into its ordered tokens, numbers as written: two documents with the same
// tokens have the same keys in the same order and the same values, whatever their escaping.
func tokens(t *testing.T, raw string) []string {
	t.Helper()
	decoder := json.NewDecoder(strings.NewReader(raw))
	decoder.UseNumber()
	var out []string
	for {
		token, err := decoder.Token()
		if err != nil {
			break
		}
		out = append(out, fmt.Sprintf("%T:%v", token, token))
	}
	return out
}

// TestAttentionTriageMatchesTypeScript reads each stored shape the way readTicketAttentionTriage
// does and requires the same output, key order and number formatting included.
func TestAttentionTriageMatchesTypeScript(t *testing.T) {
	raw, err := os.ReadFile("testdata/attention-oracle.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []attentionCase
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	for _, entry := range cases {
		got, err := json.Marshal(readStoredAttentionTriage([]byte(entry.Raw)))
		if err != nil {
			t.Fatalf("%s: marshal: %v", entry.Raw, err)
		}
		if !slices.Equal(tokens(t, string(got)), tokens(t, entry.Want)) {
			t.Errorf("stored %s\n  go  %s\n  ts  %s", entry.Raw, got, entry.Want)
		}
	}
}

// TestTicketDTOEmitsAttentionTriageNull: toTicketDto sets the key on every ticket, null until the
// ticket is triaged (TicketSchema's `.nullable().optional()` leaves absent legal, but TypeScript
// never sends it absent).
func TestTicketDTOEmitsAttentionTriageNull(t *testing.T) {
	encoded, err := json.Marshal(Ticket{})
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Contains(encoded, []byte(`"attentionTriage":null,"pullRequests":`)) {
		t.Fatalf("ticket = %s", encoded)
	}
}

// TestAttentionOracleIsCurrent regenerates the oracle from the TypeScript sources and requires it
// to be byte-identical; CI installs the workspace, a local Go-only run skips.
func TestAttentionOracleIsCurrent(t *testing.T) {
	root, err := tsunions.Root()
	if err != nil {
		t.Fatal(err)
	}
	tsx := filepath.Join(root, "node_modules", ".bin", "tsx")
	if _, err := os.Stat(tsx); err != nil {
		if os.Getenv("CI") == "true" {
			t.Fatalf("tsx is missing at %s under CI: the workflow must install the workspace (%v)", tsx, err)
		}
		t.Skip("tsx is not installed; run pnpm install to check the TypeScript oracle")
	}
	cmd := exec.Command(tsx, "apps/api-go/tools/attention-fixture.mts")
	cmd.Dir = root
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("regenerate oracle: %v", err)
	}
	want, err := os.ReadFile("testdata/attention-oracle.json")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(out, want) {
		t.Fatal("testdata/attention-oracle.json is stale: regenerate it with\n" +
			"  node_modules/.bin/tsx apps/api-go/tools/attention-fixture.mts > apps/api-go/internal/procedures/tickets/testdata/attention-oracle.json")
	}
}
