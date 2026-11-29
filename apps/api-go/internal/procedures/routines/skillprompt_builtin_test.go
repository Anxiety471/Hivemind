package routines

import (
	"context"
	"strings"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/agentskills"
)

// noSpaceSkills is the Space's own skill list for this test: none. ListWithContent then serves the
// built-ins alone, the merge routines.testRun expands against.
type noSpaceSkills struct{}

func (noSpaceSkills) ListSpaceSkills(context.Context, db.Actor) ([]agentskills.Skill, *orpc.Error) {
	return nil, nil
}

// TestSkillExpansionServesTheGeneratedBuiltinContent covers the path routines.testRun takes: the
// procedure reads agentskills.ListWithContent and expands `/Name`, `Use skill: Name` and `@Name`
// against it before the run starts. The catalog is read through ListWithContent, not an accessor,
// so dropping the built-ins from that merge fails here. Their bodies come from the generated
// fixture (tools/builtinskills-fixture.mts), so a forced Documents skill must carry the TypeScript
// description and body — including the aliases frontmatter — and the Computer skill must carry the
// sentence that points PDF/DOCX/XLSX/PPTX work at Documents. A hand-copied body would fail here
// even when the staleness guard was not run.
func TestSkillExpansionServesTheGeneratedBuiltinContent(t *testing.T) {
	catalog, failure := agentskills.ListWithContent(context.Background(), noSpaceSkills{}, db.Actor{})
	if failure != nil {
		t.Fatalf("ListWithContent: %v", failure)
	}
	var documents, computer *agentskills.Skill
	for index := range catalog {
		switch catalog[index].Name {
		case "Documents":
			documents = &catalog[index]
		case "Computer":
			computer = &catalog[index]
		}
	}
	if documents == nil || computer == nil {
		names := make([]string, 0, len(catalog))
		for _, skill := range catalog {
			names = append(names, skill.Name)
		}
		t.Fatalf("catalog = %v, want Documents and Computer", names)
	}
	for _, want := range []string{
		"description: Create, edit, convert, check PDF, DOCX, XLSX, and PPTX reports and files",
		"aliases:\n  - DOCX\n  - PDF\n  - XLSX\n  - PPTX",
		"run docutil check file",
	} {
		if !strings.Contains(documents.Content, want) {
			t.Errorf("Documents content is missing %q", want)
		}
	}
	if !strings.Contains(computer.Content, "For creating, editing, converting, or visually checking PDF, DOCX, XLSX, or PPTX files, call skill_mode({ name: \"Documents\" })") {
		t.Error("Computer content is missing the Documents pointer sentence")
	}

	forced := expandSkillReferencesInPrompt("Use skill: Documents", catalog)
	if !strings.Contains(forced, documents.Content) {
		t.Fatalf("forced Documents expansion does not carry the catalog content:\n%s", forced)
	}
	mentioned := expandSkillReferencesInPrompt("Please use @Computer for this", catalog)
	if !strings.Contains(mentioned, computer.Content) {
		t.Fatalf("@Computer expansion does not carry the catalog content:\n%s", mentioned)
	}
}
