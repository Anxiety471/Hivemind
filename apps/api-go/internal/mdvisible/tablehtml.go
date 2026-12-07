package mdvisible

// droppedTableHtmlText is packages/contracts/src/text/markdown-text.ts's
// droppedTableHtmlText: the text the web renderer keeps from raw HTML inside a
// table cell. The web and the server share one implementation in TypeScript, so
// this port must answer exactly the same for every input.

import (
	"regexp"
	"strings"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/wtf8"
)

// jsSpaceClass is JavaScript's `\s` as a Go character class: Go's \s is ASCII
// only, and the source regexes are used without the u flag.
const jsSpaceClass = `[\t\n\v\f\r \x{00a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}]`

var (
	// /^<br[\s/>]/i
	brTag = regexp.MustCompile(`(?i)^<br[` + jsSpaceIntrinsic + `/>]`)
	// /^<img(?=[\s/>])((?:[^"'<>]|"[^"]*"|'[^']*')*)/i — Go has no lookahead, so
	// the character after `<img` is checked procedurally in droppedTableHTMLText.
	imgTag = regexp.MustCompile(`(?is)^<img((?:[^"'<>]|"[^"]*"|'[^']*')*)>`)
	// /\s([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
	attribute = regexp.MustCompile(`(?is)` + jsSpaceClass + `([^` + jsSpaceIntrinsic + `"'<>/=]+)(?:` + jsSpaceClass + `*=` + jsSpaceClass + `*(?:"([^"]*)"|'([^']*)'|([^` + jsSpaceIntrinsic + `"'=<>` + "`" + `]+)))?`)

	// /&(#(?:x[\da-f]+|\d+)|amp|apos|gt|lt|nbsp|quot);/gi
	entity = regexp.MustCompile(`(?i)&(#(?:x[\da-f]+|\d+)|amp|apos|gt|lt|nbsp|quot);`)
)

// jsSpace reports whether r is in JavaScript's `\s`.
func jsSpace(r rune) bool {
	switch r {
	case '\t', '\n', '\v', '\f', '\r', ' ', 0x00a0, 0x1680, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff:
		return true
	}
	return r >= 0x2000 && r <= 0x200a
}

// imgTagFollows is the lookahead of /^<img(?=[\s/>])/i.
func imgTagFollows(html string) bool {
	if len(html) < 4 || !strings.EqualFold(html[:4], "<img") {
		return false
	}
	for _, r := range html[4:] {
		return jsSpace(r) || r == '/' || r == '>'
	}
	return false
}

// jsSpaceIntrinsic is the same class without its brackets, for use inside
// another class.
const jsSpaceIntrinsic = `\t\n\v\f\r \x{00a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}`

// droppedTableHTMLText is droppedTableHtmlText.
func droppedTableHTMLText(html string) (string, bool) {
	if brTag.MatchString(html) {
		return " ", true
	}
	if !imgTagFollows(html) {
		return "", false
	}
	image := imgTag.FindStringSubmatch(html)
	if image == nil {
		return "", false
	}
	for _, match := range attribute.FindAllStringSubmatch(image[1], -1) {
		if strings.ToLower(match[1]) != "alt" {
			continue
		}
		value := match[2]
		if match[3] != "" || match[2] == "" {
			if match[3] != "" {
				value = match[3]
			} else if match[4] != "" {
				value = match[4]
			}
		}
		return decodeHTMLEntities(value), true
	}
	return "", false
}

// decodeHTMLEntities is decodeHtmlEntities: the six named entities it knows and
// numeric references, everything else left as written.
func decodeHTMLEntities(value string) string {
	named := map[string]string{
		"amp": "&", "apos": "'", "gt": ">", "lt": "<", "nbsp": "\u00a0", "quot": `"`,
	}
	// String.fromCodePoint(0xD83D) is a lone surrogate, and two of them written
	// as references concatenate into one astral character. Go's string(rune)
	// turns a surrogate into U+FFFD, so a numeric reference is built as UTF-16
	// units and the pieces are joined as units at the end.
	replaced := entity.ReplaceAllStringFunc(value, func(match string) string {
		code := entity.FindStringSubmatch(match)[1]
		if !strings.HasPrefix(code, "#") {
			if text, present := named[strings.ToLower(code)]; present {
				return text
			}
			return match
		}
		hex := len(code) > 1 && (code[1] == 'x' || code[1] == 'X')
		digits := code[1:]
		base := 10
		if hex {
			digits = code[2:]
			base = 16
		}
		point, ok := parseInteger(digits, base)
		if !ok || point <= 0 || point > 0x10FFFF {
			return match
		}
		return wtf8.FromUnits(codePointUnits(point))
	})
	return wtf8.FromUnits(wtf8.Units(replaced))
}

// codePointUnits is String.fromCodePoint(point) as UTF-16 units: one unit for
// any BMP value (a surrogate half included), a pair above U+FFFF.
func codePointUnits(point int) []uint16 {
	if point < 0x10000 {
		return []uint16{uint16(point)}
	}
	point -= 0x10000
	return []uint16{uint16(0xD800 + point>>10), uint16(0xDC00 + point&0x3FF)}
}

// parseInteger is Number.parseInt for a run of digits (leading zeros fine).
func parseInteger(digits string, base int) (int, bool) {
	if digits == "" {
		return 0, false
	}
	value := 0
	for _, digit := range digits {
		var number int
		switch {
		case digit >= '0' && digit <= '9':
			number = int(digit - '0')
		case base == 16 && digit >= 'a' && digit <= 'f':
			number = int(digit-'a') + 10
		case base == 16 && digit >= 'A' && digit <= 'F':
			number = int(digit-'A') + 10
		default:
			return 0, false
		}
		value = value*base + number
		if value > 0x10FFFF {
			return value, true
		}
	}
	return value, true
}
