package botsections

import "testing"

// BotSectionSchema: `id: Id` is a nonempty string and `position` a nonnegative integer.
func TestValidateSections(t *testing.T) {
	if failure := ValidateSections([]Section{{ID: "a", Position: 0}, {ID: "b", Position: 7}}); failure != nil {
		t.Fatalf("valid sections = %v", failure)
	}
	if failure := ValidateSections(nil); failure != nil {
		t.Fatalf("no sections = %v", failure)
	}
	for name, sections := range map[string][]Section{
		"empty id":          {{ID: "", Position: 0}},
		"negative position": {{ID: "a", Position: -1}},
		"second is bad":     {{ID: "a"}, {ID: ""}},
	} {
		failure := ValidateSections(sections)
		if failure == nil || failure.Message != "Output validation failed" {
			t.Errorf("%s: ValidateSections = %v", name, failure)
		}
	}
}
