package config

import "testing"

// A nav path with a character JavaScript's \s matches is declined; the next-line character is not one.
func TestSimpleNavPathDeclinesJavaScriptSpace(t *testing.T) {
	for _, declined := range []string{"/a b", "/a\tb", "/a\u00a0b", "/a\ufeffb", "/a\u2028b", "/a\u3000b", "/a\\b"} {
		if simpleNavPath(declined) {
			t.Errorf("simpleNavPath(%q) accepted", declined)
		}
	}
	for _, kept := range []string{"/a/b", "/a\u0085b", "/a\u200bb"} {
		if !simpleNavPath(kept) {
			t.Errorf("simpleNavPath(%q) declined", kept)
		}
	}
}
