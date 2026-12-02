package commitchecks

import (
	"bytes"
	"encoding/json"
	"os"
	"reflect"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/tsoracle"
)

const tool = "apps/api-go/tools/commitchecks-fixture.mts"

// TestFixturesAreCurrent regenerates both corpora from TypeScript and requires the committed bytes
// to match.
func TestFixturesAreCurrent(t *testing.T) {
	for _, entry := range []struct{ mode, path string }{
		{"inputs", "testdata/input-cases.json"},
		{"assemble", "testdata/assemble-cases.json"},
	} {
		out := tsoracle.Generate(t, tool, entry.mode)
		want, err := os.ReadFile(entry.path)
		if err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(out, want) {
			t.Errorf("%s is stale: regenerate it with\n  node_modules/.bin/tsx %s %s > apps/api-go/internal/procedures/commitchecks/%s",
				entry.path, tool, entry.mode, entry.path)
		}
	}
}

func roundTrip(t *testing.T, value any) any {
	t.Helper()
	body, err := orpc.Marshal(value)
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

// TestInputRefusalsMatchTheContractSchema runs every generated raw body through Parse and requires
// the zod issue list TypeScript's own schema gave (an empty list for an accepted body).
func TestInputRefusalsMatchTheContractSchema(t *testing.T) {
	body, err := os.ReadFile("testdata/input-cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var entries []struct {
		Raw    *string `json:"raw"`
		Issues []any   `json:"issues"`
	}
	if err := json.Unmarshal(body, &entries); err != nil {
		t.Fatal(err)
	}
	if len(entries) < 500 {
		t.Fatalf("only %d corpus entries", len(entries))
	}
	mismatches, accepted := 0, 0
	for _, entry := range entries {
		var input orpc.Input
		if entry.Raw != nil {
			input.Raw = json.RawMessage(*entry.Raw)
		}
		_, failure := Parse(input)
		var got any = []any{}
		if failure != nil {
			got = failure.Data.(map[string]any)["issues"]
		} else {
			accepted++
		}
		if !reflect.DeepEqual(roundTrip(t, got), roundTrip(t, entry.Issues)) {
			mismatches++
			if mismatches <= 5 {
				raw := "<none>"
				if entry.Raw != nil {
					raw = *entry.Raw
					if len(raw) > 240 {
						raw = raw[:240] + "..."
					}
				}
				g, _ := json.Marshal(got)
				w, _ := json.Marshal(entry.Issues)
				t.Errorf("%s\n   go: %s\n   ts: %s", raw, g, w)
			}
		}
	}
	if mismatches > 5 {
		t.Errorf("%d more mismatches", mismatches-5)
	}
	if accepted < 50 || accepted == len(entries) {
		t.Errorf("the corpus accepted %d of %d bodies; it must hold both outcomes", accepted, len(entries))
	}
}

type fixtureRow struct {
	Repository  string   `json:"repository"`
	HeadSha     string   `json:"headSha"`
	Name        string   `json:"name"`
	State       string   `json:"state"`
	URL         *string  `json:"url"`
	StartedAt   *float64 `json:"startedAt"`
	CompletedAt *float64 `json:"completedAt"`
}

func (r fixtureRow) stored() stored {
	at := func(millis *float64) pgtype.Timestamp {
		if millis == nil {
			return pgtype.Timestamp{}
		}
		return pgtype.Timestamp{Time: time.UnixMilli(int64(*millis)).UTC(), Valid: true}
	}
	return stored{repository: r.Repository, headSHA: r.HeadSha, name: r.Name, state: r.State, url: r.URL,
		startedAt: at(r.StartedAt), completedAt: at(r.CompletedAt)}
}

// TestAssembleMatchesListCommitChecks runs the real listCommitChecks and the contract's output
// schema over scenarios (recorded by TypeScript), and requires the same answer, or the same refusal.
func TestAssembleMatchesListCommitChecks(t *testing.T) {
	body, err := os.ReadFile("testdata/assemble-cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var scenarios []struct {
		Name  string          `json:"name"`
		Input json.RawMessage `json:"input"`
		Heads []struct {
			Repository string `json:"repository"`
			Number     int64  `json:"number"`
			HeadSha    string `json:"headSha"`
		} `json:"heads"`
		Rows    []fixtureRow `json:"rows"`
		Outcome string       `json:"outcome"`
		Result  any          `json:"result"`
	}
	if err := json.Unmarshal(body, &scenarios); err != nil {
		t.Fatal(err)
	}
	if len(scenarios) < 100 {
		t.Fatalf("only %d scenarios", len(scenarios))
	}
	refused, thrown, answered := 0, 0, 0
	for _, scenario := range scenarios {
		// The request parser keeps an unpaired surrogate, which json.Unmarshal would replace.
		input, failure := Parse(orpc.Input{Raw: scenario.Input})
		if failure != nil {
			t.Fatalf("%s: %v", scenario.Name, failure)
		}
		heads := map[PullRequest]string{}
		for _, head := range scenario.Heads {
			pull := PullRequest{head.Repository, head.Number}
			if _, seen := heads[pull]; !seen {
				heads[pull] = head.HeadSha
			}
		}
		var rows []stored
		for _, entry := range scenario.Rows {
			rows = append(rows, entry.stored())
		}
		// The stub only returns the rows a target selects; SQL does the same.
		selected := rows[:0:0]
		for _, entry := range rows {
			for _, commit := range input.Commits {
				if commit.Repository == entry.repository && commit.SHA == entry.headSHA {
					selected = append(selected, entry)
					goto next
				}
			}
			for pull, head := range heads {
				if pull.Repository == entry.repository && head == entry.headSHA {
					for _, asked := range input.PullRequests {
						if asked == pull {
							selected = append(selected, entry)
							goto next
						}
					}
				}
			}
		next:
		}
		result, refusal := assemble(input, heads, selected)
		outcome := "ok"
		if refusal != nil {
			outcome = refusal.Message
		}
		if outcome != scenario.Outcome {
			t.Errorf("%s: %s, TypeScript %s", scenario.Name, outcome, scenario.Outcome)
			continue
		}
		if refusal != nil {
			if outcome == "Internal server error" {
				thrown++
			} else {
				refused++
			}
			continue
		}
		answered++
		if got := roundTrip(t, result); !reflect.DeepEqual(got, scenario.Result) {
			g, _ := json.Marshal(got)
			w, _ := json.Marshal(scenario.Result)
			t.Errorf("%s\n   go: %s\n   ts: %s", scenario.Name, g, w)
		}
	}
	if refused < 10 || thrown < 2 || answered < 40 {
		t.Errorf("the scenarios hold %d refusals, %d thrown errors and %d answers; every outcome needs real coverage", refused, thrown, answered)
	}
}

// TestJSRepositoryIsTheContractRegex pins the hand-written \s walk against the regex's spelling.
func TestJSRepositoryIsTheContractRegex(t *testing.T) {
	for text, want := range map[string]bool{
		"a/b/c": true, "a/b/": false, "a//c": false, "/b/c": false, "a/b/c/d": false, "a/b": false,
		"a/b/c\n": false, "a/b/\u00a0": false, "a/b/\u0085": true, "a/b/\ufeff": false, "a/b/\u200b": true,
		"😀/😀/😀": true, "": false, "///": false,
	} {
		if got := jsRepository(text); got != want {
			t.Errorf("jsRepository(%q) = %v", text, got)
		}
	}
}

// TestInfinityIsOnlyFatalOnASelectedRow pins the reviewer's finding: ±infinity reads as an Invalid
// Date in TypeScript, and toISOString throws only for a row that survives the state filter and is
// selected by a target.
func TestInfinityIsOnlyFatalOnASelectedRow(t *testing.T) {
	input := Input{Commits: []Commit{{Repository: "a/b/c", SHA: "abcdef0"}}}
	for _, stamp := range []pgtype.InfinityModifier{pgtype.Infinity, pgtype.NegativeInfinity} {
		infinite := pgtype.Timestamp{InfinityModifier: stamp, Valid: true}
		for _, field := range []string{"started", "completed"} {
			row := func(state, sha string) stored {
				entry := stored{repository: "a/b/c", headSHA: sha, name: "a", state: state}
				if field == "started" {
					entry.startedAt = infinite
				} else {
					entry.completedAt = infinite
				}
				return entry
			}
			if _, failure := assemble(input, nil, []stored{row("neutral", "abcdef0")}); failure != nil {
				t.Errorf("%v %s: a state outside the enum must not fail: %v", stamp, field, failure)
			}
			if _, failure := assemble(input, nil, []stored{row("passed", "1234567")}); failure != nil {
				t.Errorf("%v %s: an unselected row must not fail: %v", stamp, field, failure)
			}
			if _, failure := assemble(input, nil, []stored{row("passed", "abcdef0")}); failure == nil || failure.Message != "Internal server error" {
				t.Errorf("%v %s: a selected row must fail with the 500: %v", stamp, field, failure)
			}
		}
	}
}
