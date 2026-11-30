// Package jstext reproduces the JavaScript string operations the ported procedures compare, sort
// or trim with: the full Unicode lowercase mapping, the UTF-16 code-unit ordering that `<` uses on
// strings, and String.prototype.trim.
package jstext

import (
	"slices"
	"strings"
	"unicode"
	"unicode/utf16"
	"unicode/utf8"
)

// Lower is String.prototype.toLowerCase of a Go string (UTF-8, lone surrogates as WTF-8). Go's
// strings.ToLower differs from it for U+0130 and a final capital sigma, so every comparison that
// TypeScript makes on a lowered string must come through here.
func Lower(text string) string { return String(LowerUnits(Units(text))) }

// Compare orders two strings by UTF-16 code unit, as JavaScript's relational
// operators do; Go's own comparison orders by code point, which differs once a
// supplementary character meets a BMP character above U+E000.
func Compare(a, b string) int {
	return slices.Compare(utf16.Encode([]rune(a)), utf16.Encode([]rune(b)))
}

// Units is the UTF-16 of a Go string: UTF-8, plus WTF-8 lone surrogates as their own unit.
func Units(s string) []uint16 {
	out := make([]uint16, 0, len(s))
	for i := 0; i < len(s); {
		b := s[i]
		if b < utf8.RuneSelf {
			out = append(out, uint16(b))
			i++
			continue
		}
		if b == 0xED && i+2 < len(s) && s[i+1] >= 0xA0 && s[i+1] <= 0xBF && s[i+2]&0xC0 == 0x80 {
			out = append(out, uint16(0xD000|int(s[i+1]&0x3F)<<6|int(s[i+2]&0x3F)))
			i += 3
			continue
		}
		r, size := utf8.DecodeRuneInString(s[i:])
		out = utf16.AppendRune(out, r)
		i += size
	}
	return out
}

// String is the inverse of Units: valid pairs become UTF-8, lone surrogates WTF-8.
func String(u []uint16) string {
	out := make([]byte, 0, len(u))
	for i := 0; i < len(u); i++ {
		c := rune(u[i])
		switch {
		case c < utf8.RuneSelf:
			out = append(out, byte(c))
		case c >= 0xD800 && c <= 0xDBFF && i+1 < len(u) && u[i+1] >= 0xDC00 && u[i+1] <= 0xDFFF:
			out = utf8.AppendRune(out, utf16.DecodeRune(c, rune(u[i+1])))
			i++
		case c >= 0xD800 && c <= 0xDFFF:
			out = append(out, 0xE0|byte(c>>12), 0x80|byte(c>>6)&0x3F, 0x80|byte(c)&0x3F)
		default:
			out = utf8.AppendRune(out, c)
		}
	}
	return string(out)
}

// LowerUnits is String.prototype.toLowerCase of UTF-16 text: the full (locale-independent) Unicode lower-casing of
// each code point, which differs from Go's simple mapping in U+0130 (to "i" + U+0307) and in the
// context-sensitive capital sigma (U+03A3), which is final-form U+03C2 at the end of a word.
func LowerUnits(u []uint16) []uint16 {
	needs := false
	for _, c := range u {
		if c >= 'A' && c <= 'Z' || c >= utf8.RuneSelf {
			needs = true
			break
		}
	}
	if !needs {
		return u
	}
	out := make([]uint16, 0, len(u)+1)
	for i := 0; i < len(u); i++ {
		c := rune(u[i])
		if c >= 0xD800 && c <= 0xDBFF && i+1 < len(u) && u[i+1] >= 0xDC00 && u[i+1] <= 0xDFFF {
			c = utf16.DecodeRune(c, rune(u[i+1]))
			i++
		} else if c >= 0xD800 && c <= 0xDFFF {
			out = append(out, uint16(c)) // lone surrogate: unchanged
			continue
		}
		switch c {
		case 0x130:
			out = append(out, 'i', 0x307)
		case 0x3A3:
			if finalSigma(u, i) {
				out = append(out, 0x3C2)
			} else {
				out = append(out, 0x3C3)
			}
		default:
			out = utf16.AppendRune(out, unicode.ToLower(c))
		}
	}
	return out
}

// finalSigma is Unicode's Final_Sigma context for the capital sigma that ends at u[i]: a cased
// letter before it (skipping case-ignorable characters) and none after.
func finalSigma(u []uint16, i int) bool {
	before := false
	for j := i - 1; j >= 0; {
		c, size := runeBefore(u, j+1)
		j -= size
		if isCaseIgnorable(c) {
			continue
		}
		before = isCased(c)
		break
	}
	if !before {
		return false
	}
	for j := i + 1; j < len(u); {
		c, size := runeAt(u, j)
		j += size
		if isCaseIgnorable(c) {
			continue
		}
		return !isCased(c)
	}
	return true
}

func runeAt(u []uint16, i int) (rune, int) {
	if c := rune(u[i]); c >= 0xD800 && c <= 0xDBFF && i+1 < len(u) && u[i+1] >= 0xDC00 && u[i+1] <= 0xDFFF {
		return utf16.DecodeRune(c, rune(u[i+1])), 2
	}
	return rune(u[i]), 1
}

// runeBefore is the code point ending just before u[end].
func runeBefore(u []uint16, end int) (rune, int) {
	if end >= 2 {
		if hi, lo := rune(u[end-2]), rune(u[end-1]); hi >= 0xD800 && hi <= 0xDBFF && lo >= 0xDC00 && lo <= 0xDFFF {
			return utf16.DecodeRune(hi, lo), 2
		}
	}
	return rune(u[end-1]), 1
}

// isCased is the Unicode Cased property: Lowercase, Uppercase or titlecase letters.
func isCased(c rune) bool {
	return unicode.IsUpper(c) || unicode.IsLower(c) || unicode.IsTitle(c) ||
		unicode.Is(unicode.Other_Lowercase, c) || unicode.Is(unicode.Other_Uppercase, c)
}

// isCaseIgnorable is the Unicode Case_Ignorable property: Mn, Me, Cf, Lm, Sk, and the word-break
// MidLetter, MidNumLet and Single_Quote characters.
func isCaseIgnorable(c rune) bool {
	switch c {
	case '\'', '.', ':', 0xB7, 0x387, 0x55F, 0x5F4, 0x2018, 0x2019, 0x2024, 0x2027,
		0xFE13, 0xFE52, 0xFE55, 0xFF07, 0xFF0E, 0xFF1A:
		return true
	}
	return unicode.In(c, unicode.Mn, unicode.Me, unicode.Cf, unicode.Lm, unicode.Sk)
}

// IsSpace is what the regular expression class \s matches, and what trim removes: ECMAScript
// WhiteSpace and LineTerminator.
func IsSpace(r rune) bool {
	switch r {
	case '\t', '\n', '\v', '\f', '\r', ' ', 0xa0, 0x1680, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff:
		return true
	}
	return r >= 0x2000 && r <= 0x200a
}

// Trim is String.prototype.trim. strings.TrimSpace differs: it trims U+0085, which JavaScript
// keeps, and keeps U+FEFF, which JavaScript trims.
func Trim(text string) string { return strings.TrimFunc(text, IsSpace) }
