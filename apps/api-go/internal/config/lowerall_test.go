package config

import "testing"

// RAKAZO_ADMIN_EMAILS is lower-cased with toLowerCase (env.ts:309): U+0130 becomes "i" + U+0307.
func TestLowerAllLowersLikeJavaScript(t *testing.T) {
	got := lowerAll([]string{"ADMIN@Example.TEST", "adm\u0130n@example.test"})
	if got[0] != "admin@example.test" || got[1] != "admi\u0307n@example.test" {
		t.Fatalf("lowerAll = %q", got)
	}
}
