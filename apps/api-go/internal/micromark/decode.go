package micromark

// micromark-util-decode-string, micromark-util-decode-numeric-character-relation
// and micromark-util-normalize-identifier, plus the named character reference
// lookup the characterReference construct needs.

import (
	"strconv"
	"strings"
)

// DecodeNamedCharacterReference is decodeNamedCharacterReference: the named
// entity's text, or false ("" and false) when the name is unknown.
func DecodeNamedCharacterReference(value string) (string, bool) {
	text, present := namedEntities[value]
	return text, present
}

// DecodeNumericCharacterReference is decodeNumericCharacterReference.
func DecodeNumericCharacterReference(value string, base int) []uint16 {
	code, err := strconv.ParseInt(value, base, 64)
	if err != nil {
		// Number.parseInt stops at the first invalid digit; the construct only
		// calls this with valid digits, so a total failure is a long value.
		code = 0
	}
	number := int(code)
	if number < 9 || number == 11 || number > 13 && number < 32 ||
		number > 126 && number < 160 ||
		number > 55295 && number < 57344 ||
		number > 64975 && number < 65008 ||
		number&65535 == 65535 || number&65535 == 65534 ||
		number > 1114111 {
		return []uint16{0xFFFD}
	}
	if number > 0xFFFF {
		number -= 0x10000
		return []uint16{uint16(number>>10&0x3FF) | 0xD800, uint16(number&0x3FF) | 0xDC00}
	}
	return []uint16{uint16(number)}
}

// decodeStringParts is micromark-util-decode-string's regex:
// /\\([!-/:-@[-`{-~])|&(#(?:\d{1,7}|x[\da-f]{1,6})|[\da-z]{1,31});/gi
//
// It is decoded by hand rather than with a Go regexp so the `i` flag and the
// exact ASCII classes match.
func decodeString(value string) string {
	units := UnitsOf(value)
	var out strings.Builder
	for index := 0; index < len(units); index++ {
		unit := units[index]
		if unit == '\\' && index+1 < len(units) && units[index+1] < 128 &&
			asciiPunctuationTable[units[index+1]] {
			out.WriteRune(rune(units[index+1]))
			index++
			continue
		}
		if unit == '&' {
			if end, text, ok := matchReference(units, index+1); ok {
				out.WriteString(text)
				index = end - 1
				continue
			}
		}
		out.WriteString(String(units[index : index+1]))
	}
	return out.String()
}

// matchReference matches the character-reference alternative at units[start:]:
// `#(?:\d{1,7}|x[\da-f]{1,6})|[\da-z]{1,31}` followed by `;`, case-insensitively.
func matchReference(units []uint16, start int) (int, string, bool) {
	index := start
	if index < len(units) && units[index] == '#' {
		index++
		hex := false
		if index < len(units) && (units[index] == 'x' || units[index] == 'X') {
			hex = true
			index++
		}
		digits := 0
		limit := 7
		if hex {
			limit = 6
		}
		for index < len(units) && digits < limit {
			unit := units[index]
			valid := unit >= '0' && unit <= '9'
			if hex {
				valid = valid || unit >= 'a' && unit <= 'f' || unit >= 'A' && unit <= 'F'
			}
			if !valid {
				break
			}
			index++
			digits++
		}
		if digits == 0 || index >= len(units) || units[index] != ';' {
			return 0, "", false
		}
		digitsText := String(units[start+1+boolInt(hex) : index])
		base := 10
		if hex {
			base = 16
		}
		return index + 1, String(DecodeNumericCharacterReference(digitsText, base)), true
	}
	count := 0
	for index < len(units) && count < 31 {
		unit := units[index]
		valid := unit >= 'a' && unit <= 'z' || unit >= 'A' && unit <= 'Z' || unit >= '0' && unit <= '9'
		if !valid {
			break
		}
		index++
		count++
	}
	if count == 0 || index >= len(units) || units[index] != ';' {
		return 0, "", false
	}
	name := String(units[start:index])
	if text, present := namedEntities[name]; present {
		return index + 1, text, true
	}
	return 0, "", false
}

func boolInt(value bool) int {
	if value {
		return 1
	}
	return 0
}

// DecodeString is decodeString, exported for the mdast builder.
func DecodeString(value string) string { return decodeString(value) }

// DecodeStringUnits is decodeString over code units, keeping lone surrogates.
func DecodeStringUnits(units []uint16) []uint16 { return UnitsOf(decodeString(String(units))) }

// normalizeIdentifier is NormalizeIdentifier of a label, charged to the parse: it
// upper-cases and re-encodes every unit, and a label is normalized once per
// closing bracket it contains, so `[[[[a]]]]` is quadratic.
func (c *Context) normalizeIdentifier(label []uint16) string {
	c.Parser.charge(len(label) >> 1)
	return NormalizeIdentifier(String(label))
}

// NormalizeIdentifier is normalizeIdentifier.
func NormalizeIdentifier(value string) string {
	units := UnitsOf(value)
	var collapsed []uint16
	pendingSpace := false
	for _, unit := range units {
		if unit == '\t' || unit == '\n' || unit == '\r' || unit == ' ' {
			if len(collapsed) > 0 {
				pendingSpace = true
			}
			continue
		}
		if pendingSpace {
			collapsed = append(collapsed, ' ')
			pendingSpace = false
		}
		collapsed = append(collapsed, unit)
	}
	return String(upperUnits(lowerUnits(collapsed)))
}
