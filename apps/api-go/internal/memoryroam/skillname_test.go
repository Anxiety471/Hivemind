package memoryroam

import "testing"

// A skill name is keyed as findSkillByName and skill-tools key it: `name.trim().toLowerCase()`.
func TestSkillNamesNormalizeLikeJavaScript(t *testing.T) {
	for name, want := range map[string]string{
		"  Daily Standup\ufeff": "daily standup",
		"\u0130":                "i\u0307",
		"\u0085x":               "\u0085x",
		"\u03a3":                "\u03c3",
		"A\u03a3":               "a\u03c2",
	} {
		if got := normalizeSkillName(name); got != want {
			t.Errorf("normalizeSkillName(%q) = %q, want %q", name, got, want)
		}
	}
}
