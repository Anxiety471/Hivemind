package memory

import (
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/labs"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/tsunions"
)

// TestSystemPromptFixtureIsCurrent regenerates the previews from TypeScript's renderer and
// requires the embedded fixture to be byte-identical, so a prompt edit cannot leave Go serving
// yesterday's text. The generator enumerates LAB_FEATURES from the contract, so a new lab also
// changes the fixture and fails here until the Go side follows. A local Go-only run without an
// install skips (CI has tsx).
func TestSystemPromptFixtureIsCurrent(t *testing.T) {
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
	cmd := exec.Command(tsx, "apps/api-go/tools/systemprompt-fixture.mts")
	cmd.Dir = root
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("regenerate fixture: %v\n%s", err, out)
	}
	want, err := os.ReadFile("testdata/system-prompt.json")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(out, want) {
		t.Fatal("testdata/system-prompt.json is stale: regenerate it with\n" +
			"  node_modules/.bin/tsx apps/api-go/tools/systemprompt-fixture.mts > apps/api-go/internal/procedures/memory/testdata/system-prompt.json")
	}
}

// subsets returns every subset of labs.Features, in the contract's order.
func subsets() [][]string {
	all := [][]string{{}}
	for _, feature := range labs.Features {
		grown := make([][]string, 0, len(all)*2)
		for _, set := range all {
			grown = append(grown, set)
			grown = append(grown, append(append([]string{}, set...), feature))
		}
		all = grown
	}
	return all
}

// TestPromptPreviewSelectsEveryLabsCombination pins that Go renders every effective feature set
// TypeScript renders, not only the eight it once knew.
func TestPromptPreviewSelectsEveryLabsCombination(t *testing.T) {
	effective := 0
	for _, combo := range subsets() {
		if labs.Has(combo, "codeFirst") && !labs.Has(combo, "code") {
			// The renderer clamps this to the same preview as without codeFirst.
			if PromptPreview(combo) != PromptPreview(without(combo, "codeFirst")) {
				t.Errorf("%v must use the codeFirst clamp", combo)
			}
			continue
		}
		effective += 1
		if PromptPreview(combo) == "" {
			t.Errorf("%v has no preview", combo)
		}
	}
	if want := 3 << (len(labs.Features) - 2); effective != want {
		t.Errorf("effective combinations = %d, want %d", effective, want)
	}
}

func without(values []string, drop string) []string {
	kept := []string{}
	for _, value := range values {
		if value != drop {
			kept = append(kept, value)
		}
	}
	return kept
}

// TestPromptPreviewReflectsEveryPreviewAxis makes the doc/data axes observable: if a lab were
// dropped from the fixture lookup, these would answer the same text.
func TestPromptPreviewReflectsEveryPreviewAxis(t *testing.T) {
	base := PromptPreview(nil)
	for _, feature := range labs.Features {
		if feature == "codeFirst" && !labs.Has(labs.Features, "code") {
			continue
		}
		enabled := []string{feature}
		if feature == "codeFirst" {
			enabled = []string{"code", "codeFirst"}
		}
		if PromptPreview(enabled) == base {
			t.Errorf("the %s lab does not change the preview", feature)
		}
	}
	if PromptPreview([]string{"doc"}) == PromptPreview([]string{"data"}) {
		t.Error("doc and data must select different previews")
	}
}

func TestViewForUsesAccountAndDeploymentLabs(t *testing.T) {
	t.Setenv("RAKAZO_RUN_INSTRUCTIONS_FILE", "")
	account := viewFor([]string{"board"}, nil, "x")
	deployment := viewFor(nil, []string{"board"}, "x")
	if account.BasePromptPreview != deployment.BasePromptPreview {
		t.Error("a deployment board lab must select the same preview as a stored one")
	}
	code := viewFor([]string{"code", "codeFirst"}, nil, "x")
	if code.BasePromptPreview != PromptPreview([]string{"code", "codeFirst"}) {
		t.Error("code and codeFirst labs must select their combination")
	}
	doc := viewFor([]string{"doc"}, nil, "x")
	data := viewFor(nil, []string{"data"}, "x")
	if doc.BasePromptPreview != PromptPreview([]string{"doc"}) || data.BasePromptPreview != PromptPreview([]string{"data"}) {
		t.Error("stored doc and deployment data must select their combinations")
	}
	if account.HasHostAppend || account.Append != "x" {
		t.Error("viewFor must report the addition and no host append without the file")
	}
}
