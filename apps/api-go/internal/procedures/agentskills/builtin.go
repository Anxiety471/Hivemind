package agentskills

import (
	_ "embed"
	"encoding/json"
	"fmt"
)

// builtinSkills are BUILTIN_AGENT_SKILLS (packages/adapters/src/tools/builtin-skills.prompt.ts):
// the SKILL.md recipes every Space has. Each content is the exact buildSkillMd output, so the
// bytes are the ones the API returns.
//
// The data is generated from the TypeScript module by tools/builtinskills-fixture.mts and embedded
// from testdata/builtin-skills.json; it is never edited by hand. Regenerate it with
//
//	node_modules/.bin/tsx apps/api-go/tools/builtinskills-fixture.mts > apps/api-go/internal/procedures/agentskills/testdata/builtin-skills.json
//
// TestBuiltinSkillsFixtureIsCurrent regenerates it and fails when the file is stale, so a
// TypeScript change (a wording fix, an alias in the frontmatter, a new body step) cannot leave the
// Go answer behind.
//
//go:embed testdata/builtin-skills.json
var builtinFixture []byte

type builtinSkill struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	Content     string `json:"content"`
}

var builtinSkills = loadBuiltinSkills(builtinFixture)

func loadBuiltinSkills(fixture []byte) []builtinSkill {
	var skills []builtinSkill
	if err := json.Unmarshal(fixture, &skills); err != nil {
		// The fixture is committed and generated; a broken one is a build error, caught by the
		// guard test before it reaches a binary.
		panic(fmt.Sprintf("builtin skills fixture is not valid JSON: %v", err))
	}
	if len(skills) == 0 {
		panic("builtin skills fixture is empty")
	}
	return skills
}

// BuiltinNames lists the names the built-in skills hold; a user skill cannot reuse one.
func BuiltinNames() []string {
	names := make([]string, 0, len(builtinSkills))
	for _, skill := range builtinSkills {
		names = append(names, skill.Name)
	}
	return names
}
