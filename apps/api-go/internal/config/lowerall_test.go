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

// Environment values are trimmed with String.prototype.trim, not strings.TrimSpace: U+FEFF is
// trimmed, U+0085 is kept.
func TestEnvironmentValuesTrimLikeJavaScript(t *testing.T) {
	t.Setenv("WEB_ORIGIN", "\ufeff\u00a0https://web.test\u3000\ufeff")
	t.Setenv("API_URL", "\u0085https://api.test\u0085")
	t.Setenv("DATABASE_URL", "postgres://x@127.0.0.1:1/x")
	t.Setenv("BETTER_AUTH_SECRET", "test-secret-0123456789abcdef0123456789")
	t.Setenv("ENCRYPTION_KEY", "test-encryption-key-0123456789abcdef")
	config, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if config.WebOrigin != "https://web.test" {
		t.Errorf("WebOrigin = %q", config.WebOrigin)
	}
	if config.APIURL != "\u0085https://api.test\u0085" {
		t.Errorf("APIURL = %q: U+0085 is not whitespace to JavaScript", config.APIURL)
	}
}
