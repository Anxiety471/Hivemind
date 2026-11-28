// Package jstext reproduces the JavaScript string operations the ported
// procedures compare or sort with: the full Unicode lowercase mapping and the
// UTF-16 code-unit ordering that `<` uses on strings.
package jstext

import (
	"slices"
	"unicode"
	"unicode/utf16"
)

// Lower is String.prototype.toLowerCase: the full Unicode lowercase mapping,
// which differs from the simple one in two places: U+0130 becomes "i" and a
// combining dot, and a capital sigma at the end of a word becomes the final
// sigma.
func Lower(text string) string {
	runes := []rune(text)
	out := make([]rune, 0, len(runes))
	for index, character := range runes {
		switch {
		case character == 0x130:
			out = append(out, 'i', 0x307)
		case character == 0x3A3:
			if finalSigma(runes, index) {
				out = append(out, 0x3C2)
			} else {
				out = append(out, 0x3C3)
			}
		default:
			out = append(out, unicode.ToLower(character))
		}
	}
	return string(out)
}

// Compare orders two strings by UTF-16 code unit, as JavaScript's relational
// operators do; Go's own comparison orders by code point, which differs once a
// supplementary character meets a BMP character above U+E000.
func Compare(a, b string) int {
	return slices.Compare(utf16.Encode([]rune(a)), utf16.Encode([]rune(b)))
}

// finalSigma is the Final_Sigma condition: a cased letter before (skipping
// case-ignorable characters) and none after.
func finalSigma(runes []rune, index int) bool {
	before := false
	for i := index - 1; i >= 0; i-- {
		if caseIgnorable(runes[i]) {
			continue
		}
		before = cased(runes[i])
		break
	}
	if !before {
		return false
	}
	for i := index + 1; i < len(runes); i++ {
		if caseIgnorable(runes[i]) {
			continue
		}
		return !cased(runes[i])
	}
	return true
}

func cased(r rune) bool {
	return unicode.IsUpper(r) || unicode.IsLower(r) || unicode.IsTitle(r) ||
		unicode.Is(unicode.Other_Lowercase, r) || unicode.Is(unicode.Other_Uppercase, r)
}

// caseIgnorable is Case_Ignorable: nonspacing and enclosing marks, format characters,
// modifier letters and symbols, and the word-boundary punctuation.
func caseIgnorable(r rune) bool {
	if unicode.In(r, unicode.Mn, unicode.Me, unicode.Cf, unicode.Lm, unicode.Sk) {
		return true
	}
	switch r {
	case '\'', '.', ':', 0xB7, 0x387, 0x55F, 0x5F4, 0x2018, 0x2019, 0x2024, 0x2027, 0xFE13, 0xFE52, 0xFE55, 0xFF07, 0xFF0E, 0xFF1A:
		return true
	}
	return false
}
