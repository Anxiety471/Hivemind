package whatwgurl

import (
	"strings"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/jstext"
)

// ZodURLAccepts is `z.string().url().safeParse(value).success` for zod 4.6.7,
// the version packages/contracts pins.
//
// zod trims the input with String.prototype.trim (ECMAScript white space:
// no-break space, the Unicode space separators and BOM, unlike the URL
// parser's C0-or-space trim), then accepts when `URL.canParse(trimmed)`
// succeeds. It does not require a scheme, a host or a special scheme: `mailto:`
// and `foo:` pass; a whitespace-only string, a bare `example.com` and `https://`
// do not. No `.url()` call site in this tree passes hostname, protocol or
// normalize options.
func ZodURLAccepts(value string) bool {
	return CanParse(jstext.Trim(value))
}

// ZodURLValue is what a successful `z.string().url()` parse stores: the
// trimmed input with ASCII tab, LF and CR removed, not the normalized href.
// zod's own stripTabAndNewline rewrites only those three characters because
// the URL parser already deleted them before reading the input; the stored
// value is otherwise the string the caller sent. ok is false when the schema
// rejects it.
func ZodURLValue(value string) (string, bool) {
	trimmed := jstext.Trim(value)
	if !CanParse(trimmed) {
		return "", false
	}
	return StripTabNewline(trimmed), true
}

// StripTabNewline removes every ASCII tab, line feed and carriage return, as
// zod's stripTabAndNewline and the URL parser's preprocessing do.
func StripTabNewline(value string) string {
	if !strings.ContainsAny(value, "\t\n\r") {
		return value
	}
	var out strings.Builder
	out.Grow(len(value))
	for _, r := range value {
		if r != '\t' && r != '\n' && r != '\r' {
			out.WriteRune(r)
		}
	}
	return out.String()
}
