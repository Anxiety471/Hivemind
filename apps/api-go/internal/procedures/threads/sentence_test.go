package threads

import (
	"fmt"
	"regexp"
	"strings"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/jstext"
)

// endsSentence is SENTENCE_END_RE = /[.!?]["'”’)\]]*\s*$/ or blank text. The reference pattern is built
// with the white space set jstext owns, and every string over a small alphabet must agree.
func TestEndsSentenceMatchesThePattern(t *testing.T) {
	var space strings.Builder
	for r := rune(0); r < 0x10000; r++ {
		if jstext.IsSpace(r) {
			fmt.Fprintf(&space, `\x{%x}`, r)
		}
	}
	pattern := regexp.MustCompile(`[.!?]["'”’)\]]*[` + space.String() + `]*$`)
	alphabet := []string{".", "!", "?", `"`, "'", "”", ")", "]", " ", "\u00a0", "\ufeff", "\u0085", "a"}
	var visit func(prefix string, depth int)
	visit = func(prefix string, depth int) {
		want := jstext.Trim(prefix) == "" || pattern.MatchString(prefix)
		if got := endsSentence(prefix); got != want {
			t.Fatalf("endsSentence(%q) = %v, want %v", prefix, got, want)
		}
		if depth == 0 {
			return
		}
		for _, next := range alphabet {
			visit(prefix+next, depth-1)
		}
	}
	visit("", 5)
}

// mergeSkillNames keys a name by `trim().toLowerCase()`: U+0130 lowers to "i" + U+0307, so it is its
// own name, and a trimmed "I" is the name "i".
func TestMergeSkillNamesKeysLikeJavaScript(t *testing.T) {
	got := mergeSkillNames([]string{"\u0130", "i", "\ufeffI\ufeff"})
	if len(got) != 2 || got[0] != "\u0130" || got[1] != "i" {
		t.Fatalf("mergeSkillNames = %q", got)
	}
}
