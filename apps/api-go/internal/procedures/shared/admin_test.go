package shared

import "testing"

// RAKAZO_ADMIN_EMAILS entries and the account's address are lower-cased with toLowerCase in
// TypeScript (env.ts:309, auth/admins.ts:14). Go's strings.ToLower maps U+0130 (capital I with
// dot above) to a plain "i", JavaScript to "i" + U+0307, so an account whose address merely
// contains U+0130 must not be taken for an admin whose address has an ASCII i.
func TestIsAdminLowersLikeJavaScript(t *testing.T) {
	admins := []string{"admin@example.test"}
	for _, tc := range []struct {
		name     string
		email    string
		verified bool
		want     bool
	}{
		{"exact", "admin@example.test", true, true},
		{"upper case", "ADMIN@Example.TEST", true, true},
		{"unverified", "admin@example.test", false, false},
		{"U+0130 look-alike of an i", "adm\u0130n@example.test", true, false},
		{"i + combining dot is not the look-alike either", "admi\u0307n@example.test", true, false},
		{"other", "someone@example.test", true, false},
	} {
		if got := IsAdmin(admins, tc.email, tc.verified); got != tc.want {
			t.Errorf("%s: IsAdmin(%q) = %v, want %v", tc.name, tc.email, got, tc.want)
		}
	}
	// The admin list itself is lowered the same way: an entry written with U+0130 is the
	// decomposed form, which only the same decomposition in the account's address matches.
	decomposed := []string{"admi\u0307n@example.test"}
	if !IsAdmin(decomposed, "adm\u0130n@example.test", true) {
		t.Error("U+0130 in the address lowers to i + U+0307, which matches that admin entry")
	}
	if IsAdmin(nil, "admin@example.test", true) {
		t.Error("no admins configured")
	}
}
