package shared

import (
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/jstime"
)

// Base64URL is Buffer.from(value, "base64url"): characters outside both
// alphabets (and padding) are skipped, trailing bits are dropped.
func Base64URL(value string) []byte {
	var out []byte
	var accumulator uint32
	var bits uint
	for index := range len(value) {
		var sextet uint32
		switch character := value[index]; {
		case character >= 'A' && character <= 'Z':
			sextet = uint32(character - 'A')
		case character >= 'a' && character <= 'z':
			sextet = uint32(character-'a') + 26
		case character >= '0' && character <= '9':
			sextet = uint32(character-'0') + 52
		case character == '+' || character == '-':
			sextet = 62
		case character == '/' || character == '_':
			sextet = 63
		default:
			continue
		}
		accumulator = accumulator<<6 | sextet
		bits += 6
		if bits >= 8 {
			bits -= 8
			out = append(out, byte(accumulator>>bits))
			accumulator &= (1 << bits) - 1
		}
	}
	return out
}

// UTF8 is buffer.toString("utf8"): the WHATWG decoder, which writes one U+FFFD for each
// maximal subpart of an ill-formed sequence (strings.ToValidUTF8 writes one per run).
func UTF8(data []byte) string {
	if utf8.Valid(data) {
		return string(data)
	}
	var out strings.Builder
	for index := 0; index < len(data); {
		if r, size := utf8.DecodeRune(data[index:]); r != utf8.RuneError || size > 1 {
			out.Write(data[index : index+size])
			index += size
			continue
		}
		index += maximalSubpart(data[index:])
		out.WriteString("\uFFFD")
	}
	return out.String()
}

// maximalSubpart is the length of the longest prefix of data that could begin a well-formed
// sequence (at least one byte), as the WHATWG decoder consumes it before one replacement.
func maximalSubpart(data []byte) int {
	first := data[0]
	var need int
	lower, upper := byte(0x80), byte(0xBF)
	switch {
	case first >= 0xC2 && first <= 0xDF:
		need = 1
	case first >= 0xE0 && first <= 0xEF:
		need = 2
		if first == 0xE0 {
			lower = 0xA0
		}
		if first == 0xED {
			upper = 0x9F
		}
	case first >= 0xF0 && first <= 0xF4:
		need = 3
		if first == 0xF0 {
			lower = 0x90
		}
		if first == 0xF4 {
			upper = 0x8F
		}
	default:
		return 1
	}
	size := 1
	for ; size <= need && size < len(data); size++ {
		next := data[size]
		if next < lower || next > upper {
			break
		}
		lower, upper = 0x80, 0xBF
	}
	return size
}

// ParseDate is Date.parse for the ISO 8601 forms the server writes; the rules
// live in internal/jstime, which the Drive service also reads cursors with.
func ParseDate(text string) (time.Time, bool) { return jstime.ParseDate(text) }

// ISOString is Date.prototype.toISOString for a UTC instant, including the signed six-digit
// year it writes outside 0000..9999.
func ISOString(at time.Time) string {
	at = at.UTC()
	year := at.Year()
	if year >= 0 && year <= 9999 {
		return at.Format(ISOMillis)
	}
	sign := "+"
	if year < 0 {
		sign, year = "-", -year
	}
	return sign + leftPad(strconv.Itoa(year), 6) + at.Format("-01-02T15:04:05.000Z")
}

func leftPad(text string, width int) string {
	if len(text) >= width {
		return text
	}
	return strings.Repeat("0", width-len(text)) + text
}
