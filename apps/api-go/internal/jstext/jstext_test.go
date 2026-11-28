package jstext

import "testing"

func TestLower(t *testing.T) {
	cases := []struct{ in, want string }{
		{"ABC", "abc"},
		{"", ""},
		// String.prototype.toLowerCase uses the full case mapping: U+0130 lowers to
		// "i" plus COMBINING DOT ABOVE, not to a lone "i".
		{"İSTANBUL", "i\u0307stanbul"},
		// Final_Sigma: a capital sigma at the end of a word becomes U+03C2.
		{"ΟΔΟΣ", "οδος"},
		{"ΣΣ", "σς"},
		{"ΟΔΟΣΑ", "οδοσα"},
		// Case-ignorable characters after the sigma do not stop it being final.
		{"ΟΔΟΣ.", "οδος."},
	}
	for _, c := range cases {
		if got := Lower(c.in); got != c.want {
			t.Errorf("Lower(%q) = %q, want %q", c.in, got, c.want)
		}
	}
}

func TestCompare(t *testing.T) {
	cases := []struct {
		a, b string
		want int
	}{
		{"", "", 0},
		{"a", "a", 0},
		{"A", "a", -1},              // 0x41 before 0x61
		{"a", "ab", -1},             // prefix sorts first
		{"b", "a", 1},               //
		{"\uFFFF", "\U0001F600", 1}, // UTF-16: FFFF > D83D DE00, though the code point is lower
		{"\uE000", "\U00010000", 1}, // UTF-16: E000 > D800 DC00
		{"\U00010000", "\uE000", -1},
	}
	for _, c := range cases {
		got := Compare(c.a, c.b)
		switch {
		case c.want < 0 && got >= 0, c.want > 0 && got <= 0, c.want == 0 && got != 0:
			t.Errorf("Compare(%q, %q) = %d, want sign %d", c.a, c.b, got, c.want)
		}
	}
}
