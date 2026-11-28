package agentskills

import (
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/tsunions"
)

// TestBuiltinSkillsFixtureIsCurrent regenerates testdata/builtin-skills.json from
// BUILTIN_AGENT_SKILLS (packages/adapters/src/tools/builtin-skills.prompt.ts) and requires it to be
// byte-identical, so a skill's description, frontmatter or body cannot change in TypeScript
// without the embedded Go answer being regenerated. The workflow (.github/workflows/api-go.yml)
// installs the workspace, so CI has tsx and fails here when it does not; a local Go-only run
// without an install skips instead.
func TestBuiltinSkillsFixtureIsCurrent(t *testing.T) {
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
	cmd := exec.Command(tsx, "apps/api-go/tools/builtinskills-fixture.mts")
	cmd.Dir = root
	// CombinedOutput keeps the generator's own message beside the exit status; Output() would
	// report only "exit status 1".
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("regenerate builtin skills: %v\n%s", err, out)
	}
	want, err := os.ReadFile("testdata/builtin-skills.json")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(out, want) {
		t.Fatal("testdata/builtin-skills.json is stale: regenerate it with\n" +
			"  node_modules/.bin/tsx apps/api-go/tools/builtinskills-fixture.mts > apps/api-go/internal/procedures/agentskills/testdata/builtin-skills.json")
	}
	wantSkills := loadBuiltinSkills(want)
	if got := BuiltinNames(); len(got) != len(wantSkills) {
		t.Fatalf("BuiltinNames = %d names, fixture holds %d", len(got), len(wantSkills))
	}
}
