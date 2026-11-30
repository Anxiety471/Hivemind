package needsyou_test

import (
	"bytes"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/needsyou"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/tickets"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/tsunions"
)

type oracleOp struct {
	Op                  string         `json:"op"`
	Name                string         `json:"name"`
	Payload             map[string]any `json:"payload"`
	AvailableAtOffsetMs *int64         `json:"availableAtOffsetMs"`
	ReplaceKey          *string        `json:"replaceKey"`
	MaxAttempts         *int           `json:"maxAttempts"`
	QueueName           *string        `json:"queueName"`
	Key                 string         `json:"key"`
}

type OracleCase struct {
	Name        string          `json:"name"`
	Status      string          `json:"status"`
	Title       string          `json:"title"`
	Description *string         `json:"description"`
	Decision    json.RawMessage `json:"decision"`
	Ops         []oracleOp      `json:"ops"`
}

type oracle struct {
	Now      int64 `json:"now"`
	Mentions []struct {
		Text string `json:"text"`
		Want bool   `json:"want"`
	} `json:"mentions"`
	Candidates []OracleCase `json:"candidates"`
}

func loadOracle(t *testing.T) oracle {
	t.Helper()
	raw, err := os.ReadFile("testdata/needsyou-oracle.json")
	if err != nil {
		t.Fatal(err)
	}
	var value oracle
	if err := json.Unmarshal(raw, &value); err != nil {
		t.Fatal(err)
	}
	return value
}

// TestTextMentionsUserMatchesTypeScript runs textMentionsUser's own answers over the corpus.
func TestTextMentionsUserMatchesTypeScript(t *testing.T) {
	for _, entry := range loadOracle(t).Mentions {
		if got := needsyou.TextMentionsUser(entry.Text); got != entry.Want {
			t.Errorf("TextMentionsUser(%q) = %v, TypeScript says %v", entry.Text, got, entry.Want)
		}
	}
}

// PendingDecision is hasPendingTicketDecision over the stored column, as the ticket writes read it.
func PendingDecision(raw json.RawMessage) bool {
	if string(raw) == "null" {
		return false
	}
	decision := tickets.ReadStoredDecision(raw)
	return decision != nil && decision.Answer == ""
}

// TestCandidateMatchesBackup proves IsCandidate agrees with whether syncNeedsYouBackup enqueues.
func TestCandidateMatchesBackup(t *testing.T) {
	for _, entry := range loadOracle(t).Candidates {
		got := needsyou.IsCandidate(needsyou.Ticket{
			ID: "ticket-1", SpaceID: "space-1", Status: entry.Status, Title: entry.Title,
			Description: entry.Description, PendingDecision: PendingDecision(entry.Decision),
		})
		if want := entry.Ops[0].Op == "enqueue"; got != want {
			t.Errorf("%s: IsCandidate = %v, TypeScript enqueues = %v", entry.Name, got, want)
		}
	}
}

// TestOracleIsCurrent regenerates the oracle from the TypeScript sources and requires it to be
// byte-identical; the workflow installs the workspace, so CI runs it and a local Go-only run skips.
func TestOracleIsCurrent(t *testing.T) {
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
	cmd := exec.Command(tsx, "apps/api-go/tools/needsyou-fixture.mts")
	cmd.Dir = root
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("regenerate oracle: %v\n%s", err, out)
	}
	want, err := os.ReadFile("testdata/needsyou-oracle.json")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(out, want) {
		t.Fatal("testdata/needsyou-oracle.json is stale: regenerate it with\n" +
			"  node_modules/.bin/tsx apps/api-go/tools/needsyou-fixture.mts > apps/api-go/internal/needsyou/testdata/needsyou-oracle.json")
	}
}
