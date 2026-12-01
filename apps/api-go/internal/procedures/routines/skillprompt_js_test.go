package routines

import (
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/agentskills"
)

// findSkillByName is `name.trim().toLowerCase()` on both sides.
func TestFindSkillLowersAndTrimsLikeJavaScript(t *testing.T) {
	skills := []agentskills.Skill{{Name: "\ufeff\u0130stanbul "}, {Name: "istanbul"}}
	if got := findSkill(skills, " \u0130STANBUL\u00a0"); got != &skills[0] {
		t.Errorf("findSkill matched %v", got)
	}
	// U+0085 is not trimmed by JavaScript, and Go's TrimSpace would trim it.
	if got := findSkill([]agentskills.Skill{{Name: "x"}}, "x\u0085"); got != nil {
		t.Errorf("findSkill trimmed U+0085: %v", got)
	}
}

// \s in ROUTINE_SKILL_LEAD and ROUTINE_SKILL_END is JavaScript's: a no-break space or a BOM leads or
// ends a mention, the next-line character does not.
func TestMentionBoundariesUseJavaScriptSpace(t *testing.T) {
	for _, r := range []rune{'\u00a0', '\ufeff', '\u3000', '\u2028'} {
		if !isLead(r) || !isBoundary(r) {
			t.Errorf("%U is not a lead and boundary", r)
		}
	}
	if isLead('\u0085') || isBoundary('\u0085') {
		t.Error("U+0085 is a lead or boundary")
	}
}
