package micromark

import (
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/jstext"
)

// micromark-util-character: the code predicates every construct branches on.
//
// The regex checks of the TypeScript test one UTF-16 code unit at a time
// (String.fromCharCode(code)), so the tables are over single units and a
// surrogate half is never a letter, a digit or punctuation. tables_gen.go holds
// the data, generated from the installed Node.

// AsciiAlpha is asciiAlpha.
func AsciiAlpha(code Code) bool {
	return code >= 'A' && code <= 'Z' || code >= 'a' && code <= 'z'
}

// AsciiAlphanumeric is asciiAlphanumeric.
func AsciiAlphanumeric(code Code) bool { return AsciiDigit(code) || AsciiAlpha(code) }

// AsciiAtext is asciiAtext (`[#-'*+\--9=?A-Z^-~]`).
func AsciiAtext(code Code) bool { return code >= 0 && code < 128 && asciiAtextTable[code] }

// AsciiControl is asciiControl.
func AsciiControl(code Code) bool {
	return code != Null && (code < 32 || code == 127)
}

// AsciiDigit is asciiDigit.
func AsciiDigit(code Code) bool { return code >= '0' && code <= '9' }

// AsciiHexDigit is asciiHexDigit.
func AsciiHexDigit(code Code) bool {
	return AsciiDigit(code) || code >= 'A' && code <= 'F' || code >= 'a' && code <= 'f'
}

// AsciiPunctuation is asciiPunctuation (`[!-/:-@[-`{-~]`).
func AsciiPunctuation(code Code) bool {
	return code >= 0 && code < 128 && asciiPunctuationTable[code]
}

// MarkdownLineEnding is markdownLineEnding: CR, LF or CRLF.
func MarkdownLineEnding(code Code) bool { return code != Null && code < -2 }

// MarkdownLineEndingOrSpace is markdownLineEndingOrSpace.
func MarkdownLineEndingOrSpace(code Code) bool {
	return code != Null && (code < 0 || code == 32)
}

// MarkdownSpace is markdownSpace: tab, virtual space or a space.
func MarkdownSpace(code Code) bool { return code == Tab || code == VirtualSpace || code == 32 }

// UnicodePunctuation is unicodePunctuation: /\p{P}|\p{S}/u on one code unit.
func UnicodePunctuation(code Code) bool {
	return code >= 0 && code < 0x10000 && unicodePunctuationBits[code>>6]&(1<<uint(code&63)) != 0
}

// UnicodeWhitespace is unicodeWhitespace: /\s/ on one code unit.
func UnicodeWhitespace(code Code) bool {
	return code >= 0 && code < 0x10000 && unicodeWhitespaceBits[code>>6]&(1<<uint(code&63)) != 0
}

// lowerUnits is String.prototype.toLowerCase over code units: jstext.LowerUnits
// is the port the rest of the service already uses.
func lowerUnits(units []uint16) []uint16 { return jstext.LowerUnits(units) }

// upperUnits is String.prototype.toUpperCase over code units: JavaScript's
// toUpperCase is per code unit (unlike lowercase's final sigma), so one table
// entry per unit is exact.
func upperUnits(units []uint16) []uint16 {
	out := make([]uint16, 0, len(units))
	for _, unit := range units {
		if mapped, present := upperTable[unit]; present {
			out = append(out, mapped...)
			continue
		}
		out = append(out, unit)
	}
	return out
}
