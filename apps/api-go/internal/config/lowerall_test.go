package config

import "testing"

// RAKAZO_ADMIN_EMAILS is lower-cased with toLowerCase (env.ts:309): U+0130 becomes "i" + U+0307.
func TestLowerAllLowersLikeJavaScript(t *testing.T) {
	got := lowerAll([]string{"ADMIN@Example.TEST", "adm\u0130n@example.test"})
	if got[0] != "admin@example.test" || got[1] != "admi\u0307n@example.test" {
		t.Fatalf("lowerAll = %q", got)
	}
}

// RAKAZO_ADMIN_EMAILS is split with /[\s,]+/ (env.ts list()): every character JavaScript's \s
// matches separates entries, not only the ASCII blanks.
func TestSplitEnvListSplitsOnJavaScriptWhitespaceAndCommas(t *testing.T) {
	separators := []string{",", " ", "\t", "\n", "\r", "\v", "\f", "\u00a0", "\u1680", "\u2000", "\u2005",
		"\u200a", "\u2028", "\u2029", "\u202f", "\u205f", "\u3000", "\ufeff", " ,\u00a0, "}
	for _, separator := range separators {
		got := splitEnvList("a@x.test" + separator + "b@x.test")
		if len(got) != 2 || got[0] != "a@x.test" || got[1] != "b@x.test" {
			t.Errorf("separator %q: %q", separator, got)
		}
	}
	// \s does not match the zero-width space or the next line character: they stay in an entry.
	for _, kept := range []string{"\u200b", "\u0085", "\u180e"} {
		if got := splitEnvList("a" + kept + "b"); len(got) != 1 {
			t.Errorf("%q split an entry: %q", kept, got)
		}
	}
	if got := splitEnvList(" ,\u3000, "); len(got) != 0 {
		t.Errorf("only separators: %q", got)
	}
	if got := splitEnvList(""); len(got) != 0 {
		t.Errorf("empty: %q", got)
	}
}
