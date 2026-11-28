package memory

import (
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/tsunions"
)

// TestSystemPromptFixtureIsCurrent regenerates the previews from TypeScript's renderer and
// requires the embedded fixture to be byte-identical, so a prompt edit cannot leave Go serving
// yesterday's text. A local Go-only run without an install skips (CI has tsx).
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

func TestPromptPreviewSelectsTheLabsCombination(t *testing.T) {
	for _, combo := range [][3]bool{{false, false, false}, {false, false, true}, {false, true, false},
		{false, true, true}, {true, false, false}, {true, false, true}, {true, true, false}, {true, true, true}} {
		if PromptPreview(combo[0], combo[1], combo[2]) == "" {
			t.Errorf("%v has no preview", combo)
		}
	}
	// codeFirst only applies with code mode, as the renderer clamps it.
	if PromptPreview(false, false, true) != PromptPreview(false, false, false) {
		t.Error("codeFirst without code mode must use the same preview")
	}
	if PromptPreview(false, true, true) == PromptPreview(false, true, false) {
		t.Error("codeFirst with code mode must change the preview")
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
	if code.BasePromptPreview != PromptPreview(false, true, true) {
		t.Error("code and codeFirst labs must select their combination")
	}
	if account.HasHostAppend || account.Append != "x" {
		t.Error("viewFor must report the addition and no host append without the file")
	}
}
