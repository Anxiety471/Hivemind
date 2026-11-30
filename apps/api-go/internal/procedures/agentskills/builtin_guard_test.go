package agentskills

import (
	"bytes"
	"os"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/tsoracle"
)

// TestBuiltinSkillsFixtureIsCurrent regenerates testdata/builtin-skills.json from
// BUILTIN_AGENT_SKILLS (packages/adapters/src/tools/builtin-skills.prompt.ts) and requires it to be
// byte-identical, so a skill's description, frontmatter or body cannot change in TypeScript
// without the embedded Go answer being regenerated. The workflow (.github/workflows/api-go.yml)
// installs the workspace, so CI has tsx and fails here when it does not; a local Go-only run
// without an install skips instead.
func TestBuiltinSkillsFixtureIsCurrent(t *testing.T) {
	out := tsoracle.Generate(t, "apps/api-go/tools/builtinskills-fixture.mts")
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
