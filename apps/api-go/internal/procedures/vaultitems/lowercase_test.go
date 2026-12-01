package vaultitems

import "testing"

// A login's field labels are unique by `l.trim().toLowerCase()` (bot-secrets.ts uniqueLabels): U+0130
// lowers to "i" + U+0307, so it is not the label "i", as it would be under Go's own ToLower.
func TestLoginLabelsAreUniqueByJavaScriptLowerCase(t *testing.T) {
	login := func(first, second string) string {
		return `{"fields":[{"label":"` + first + `","value":"a","hidden":false},{"label":"` + second + `","value":"b","hidden":false}]}`
	}
	if _, _, _, ok := decodeLoginPreview(login("\u0130", "i")); !ok {
		t.Error("U+0130 and i were read as one label")
	}
	if _, _, _, ok := decodeLoginPreview(login("Mail", " mail\ufeff")); ok {
		t.Error("Mail and mail were read as two labels")
	}
}

// authenticatorKey matches an otpauth link's parameter names with toLowerCase: a name written with
// U+0130 is not "algorithm", so its value is never read.
func TestAuthenticatorKeyLowersLikeJavaScript(t *testing.T) {
	for _, test := range []struct {
		name string
		key  string
		want bool
	}{
		{"plain", "otpauth://totp/x?secret=JBSWY3DPEHPK3PXP", true},
		{"upper-case names", "OTPAUTH://TOTP/x?SECRET=JBSWY3DPEHPK3PXP&ALGORITHM=SHA256", true},
		{"a name with a dotted capital i is another name", "otpauth://totp/x?secret=JBSWY3DPEHPK3PXP&ALGOR\u0130THM=md5", true},
		{"a bad algorithm", "otpauth://totp/x?secret=JBSWY3DPEHPK3PXP&algorithm=md5", false},
	} {
		if got := validAuthenticatorKey(test.key); got != test.want {
			t.Errorf("%s: validAuthenticatorKey = %v, want %v", test.name, got, test.want)
		}
	}
}
