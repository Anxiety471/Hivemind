package micromark

// micromark-extension-gfm-autolink-literal: lib/syntax.js.

var gfmWwwPrefix = &Construct{Tokenize: tokenizeWwwPrefix, Partial: true}
var gfmDomain = &Construct{Tokenize: tokenizeDomain, Partial: true}
var gfmPath = &Construct{Tokenize: tokenizePath, Partial: true}
var gfmTrail = &Construct{Tokenize: tokenizeTrail, Partial: true}
var gfmEmailDomainDotTrail = &Construct{Tokenize: tokenizeEmailDomainDotTrail, Partial: true}

var gfmWwwAutolink = &Construct{
	Name:     "wwwAutolink",
	Tokenize: tokenizeWwwAutolink,
	Previous: previousWww,
}

var gfmProtocolAutolink = &Construct{
	Name:     "protocolAutolink",
	Tokenize: tokenizeProtocolAutolink,
	Previous: previousProtocol,
}

var gfmEmailAutolink = &Construct{
	Name:     "emailAutolink",
	Tokenize: tokenizeEmailAutolink,
	Previous: previousEmail,
}

// gfmAutolinkLiteralExtension is gfmAutolinkLiteral().
func gfmAutolinkLiteralExtension() *Extension {
	text := ConstructTable{}

	// Add alphanumerics.
	code := Code('0')
	for code < 123 {
		text[code] = []*Construct{gfmEmailAutolink}
		code++
		if code == 58 {
			code = 65
		} else if code == 91 {
			code = 97
		}
	}
	text['+'] = []*Construct{gfmEmailAutolink}
	text['-'] = []*Construct{gfmEmailAutolink}
	text['.'] = []*Construct{gfmEmailAutolink}
	text['_'] = []*Construct{gfmEmailAutolink}
	text['H'] = []*Construct{gfmEmailAutolink, gfmProtocolAutolink}
	text['h'] = []*Construct{gfmEmailAutolink, gfmProtocolAutolink}
	text['W'] = []*Construct{gfmEmailAutolink, gfmWwwAutolink}
	text['w'] = []*Construct{gfmEmailAutolink, gfmWwwAutolink}

	return &Extension{Text: text}
}

// tokenizeEmailAutolink is the email autolink literal (`contact@example.org`).
func tokenizeEmailAutolink(c *Context, e *Effects, ok State, nok State) State {
	var dot bool
	var data bool

	var start, atext, emailDomain, emailDomainDot, emailDomainAfter State

	start = func(code Code) State {
		if !gfmAtext(code) || !previousEmail(c, c.Previous) || previousUnbalanced(c) {
			return nok(code)
		}
		e.Enter("literalAutolink", nil)
		e.Enter("literalAutolinkEmail", nil)
		return atext(code)
	}

	atext = func(code Code) State {
		if gfmAtext(code) {
			e.Consume(code)
			return atext
		}
		if code == '@' {
			e.Consume(code)
			return emailDomain
		}
		return nok(code)
	}

	// The reference code is a bit overly complex as it handles the `@`, of which
	// there may be just one.
	// Source: <https://github.com/github/cmark-gfm/blob/ef1cfcb/extensions/autolink.c#L318>
	emailDomain = func(code Code) State {
		// Dot followed by alphanumerical (not `-` or `_`).
		if code == '.' {
			return e.Check(gfmEmailDomainDotTrail, emailDomainAfter, emailDomainDot)(code)
		}

		// Alphanumerical, `-`, and `_`.
		if code == '-' || code == '_' || AsciiAlphanumeric(code) {
			data = true
			e.Consume(code)
			return emailDomain
		}

		// To do: `/` if xmpp.

		// Note: normally we'd truncate trailing punctuation from the link.
		// However, email autolink literals cannot contain any of those markers,
		// except for `.`, but that can only occur if it isn't trailing.
		// So we can ignore truncating!
		return emailDomainAfter(code)
	}

	emailDomainDot = func(code Code) State {
		e.Consume(code)
		dot = true
		return emailDomain
	}

	emailDomainAfter = func(code Code) State {
		// Domain must not be empty, must include a dot, and must end in alphabetical.
		// Source: <https://github.com/github/cmark-gfm/blob/ef1cfcb/extensions/autolink.c#L332>.
		if data && dot && AsciiAlpha(c.Previous) {
			e.Exit("literalAutolinkEmail")
			e.Exit("literalAutolink")
			return ok(code)
		}
		return nok(code)
	}

	return start
}

// tokenizeWwwAutolink is the `www` autolink literal (`www.example.org`).
func tokenizeWwwAutolink(c *Context, e *Effects, ok State, nok State) State {
	var wwwStart, wwwAfter State

	wwwStart = func(code Code) State {
		if code != 'W' && code != 'w' || !previousWww(c, c.Previous) || previousUnbalanced(c) {
			return nok(code)
		}
		e.Enter("literalAutolink", nil)
		e.Enter("literalAutolinkWww", nil)
		// Note: we *check*, so we can discard the `www.` we parsed.
		// If it worked, we consider it as a part of the domain.
		return e.Check(gfmWwwPrefix, e.Attempt(gfmDomain, e.Attempt(gfmPath, wwwAfter), nok), nok)(code)
	}

	wwwAfter = func(code Code) State {
		e.Exit("literalAutolinkWww")
		e.Exit("literalAutolink")
		return ok(code)
	}

	return wwwStart
}

// tokenizeProtocolAutolink is the protocol autolink literal
// (`https://example.org`).
func tokenizeProtocolAutolink(c *Context, e *Effects, ok State, nok State) State {
	var buffer []byte
	seen := false

	var protocolStart, protocolPrefixInside, protocolSlashesInside, afterProtocol, protocolAfter State

	protocolStart = func(code Code) State {
		if (code == 'H' || code == 'h') && previousProtocol(c, c.Previous) && !previousUnbalanced(c) {
			e.Enter("literalAutolink", nil)
			e.Enter("literalAutolinkHttp", nil)
			buffer = append(buffer, byte(code))
			e.Consume(code)
			return protocolPrefixInside
		}
		return nok(code)
	}

	protocolPrefixInside = func(code Code) State {
		// `5` is size of `https`
		if AsciiAlpha(code) && len(buffer) < 5 {
			buffer = append(buffer, byte(code))
			e.Consume(code)
			return protocolPrefixInside
		}
		if code == ':' {
			protocol := lowerASCII(buffer)
			if protocol == "http" || protocol == "https" {
				e.Consume(code)
				return protocolSlashesInside
			}
		}
		return nok(code)
	}

	protocolSlashesInside = func(code Code) State {
		if code == '/' {
			e.Consume(code)
			if seen {
				return afterProtocol
			}
			seen = true
			return protocolSlashesInside
		}
		return nok(code)
	}

	afterProtocol = func(code Code) State {
		// To do: this is different from `markdown-rs`:
		// https://github.com/wooorm/markdown-rs/blob/b3a921c761309ae00a51fe348d8a43adbc54b518/src/construct/gfm_autolink_literal.rs#L172-L182
		if code == Null || AsciiControl(code) || MarkdownLineEndingOrSpace(code) || UnicodeWhitespace(code) || UnicodePunctuation(code) {
			return nok(code)
		}
		return e.Attempt(gfmDomain, e.Attempt(gfmPath, protocolAfter), nok)(code)
	}

	protocolAfter = func(code Code) State {
		e.Exit("literalAutolinkHttp")
		e.Exit("literalAutolink")
		return ok(code)
	}

	return protocolStart
}

// lowerASCII is toLowerCase over the ASCII letters the protocol buffer holds.
func lowerASCII(buffer []byte) string {
	lowered := make([]byte, len(buffer))
	for index, value := range buffer {
		if value >= 'A' && value <= 'Z' {
			value += 'a' - 'A'
		}
		lowered[index] = value
	}
	return string(lowered)
}

// tokenizeWwwPrefix is the `www.` prefix.
func tokenizeWwwPrefix(c *Context, e *Effects, ok State, nok State) State {
	size := 0

	var wwwPrefixInside, wwwPrefixAfter State

	wwwPrefixInside = func(code Code) State {
		if (code == 'W' || code == 'w') && size < 3 {
			size++
			e.Consume(code)
			return wwwPrefixInside
		}
		if code == '.' && size == 3 {
			e.Consume(code)
			return wwwPrefixAfter
		}
		return nok(code)
	}

	wwwPrefixAfter = func(code Code) State {
		// If there is *anything*, we can link.
		if code == Null {
			return nok(code)
		}
		return ok(code)
	}

	return wwwPrefixInside
}

// tokenizeDomain is the domain of an autolink literal.
func tokenizeDomain(c *Context, e *Effects, ok State, nok State) State {
	var underscoreInLastSegment bool
	var underscoreInLastLastSegment bool
	var seen bool

	var domainInside, domainAtPunctuation, domainAfter State

	domainInside = func(code Code) State {
		// Check whether this marker, which is a trailing punctuation
		// marker, optionally followed by more trailing markers, and then
		// followed by an end.
		if code == '.' || code == '_' {
			return e.Check(gfmTrail, domainAfter, domainAtPunctuation)(code)
		}

		// GH documents that only alphanumerics (other than `-`, `.`, and `_`) can
		// occur, which sounds like ASCII only, but they also support `www.點看.com`,
		// so that's Unicode.
		// Instead of some new production for Unicode alphanumerics, markdown
		// already has that for Unicode punctuation and whitespace, so use those.
		// Source: <https://github.com/github/cmark-gfm/blob/ef1cfcb/extensions/autolink.c#L12>.
		if code == Null || MarkdownLineEndingOrSpace(code) || UnicodeWhitespace(code) || code != '-' && UnicodePunctuation(code) {
			return domainAfter(code)
		}
		seen = true
		e.Consume(code)
		return domainInside
	}

	domainAtPunctuation = func(code Code) State {
		// There is an underscore in the last segment of the domain
		if code == '_' {
			underscoreInLastSegment = true
		} else {
			// Otherwise, it's a `.`: save the last segment underscore in the
			// penultimate segment slot.
			underscoreInLastLastSegment = underscoreInLastSegment
			underscoreInLastSegment = false
		}
		e.Consume(code)
		return domainInside
	}

	domainAfter = func(code Code) State {
		// Note: that's GH says a dot is needed, but it's not true:
		// <https://github.com/github/cmark-gfm/issues/279>
		if underscoreInLastLastSegment || underscoreInLastSegment || !seen {
			return nok(code)
		}
		return ok(code)
	}

	return domainInside
}

// tokenizePath is the path of an autolink literal.
func tokenizePath(c *Context, e *Effects, ok State, nok State) State {
	sizeOpen := 0
	sizeClose := 0

	var pathInside, pathAtPunctuation State

	pathInside = func(code Code) State {
		if code == '(' {
			sizeOpen++
			e.Consume(code)
			return pathInside
		}

		// To do: `markdown-rs` also needs this.
		// If this is a paren, and there are less closings than openings,
		// we don't check for a trail.
		if code == ')' && sizeClose < sizeOpen {
			return pathAtPunctuation(code)
		}

		// Check whether this trailing punctuation marker is optionally
		// followed by more trailing markers, and then followed
		// by an end.
		if code == '!' || code == '"' || code == '&' || code == '\'' || code == ')' || code == '*' || code == ',' || code == '.' || code == ':' || code == ';' || code == '<' || code == '?' || code == ']' || code == '_' || code == '~' {
			return e.Check(gfmTrail, ok, pathAtPunctuation)(code)
		}
		if code == Null || MarkdownLineEndingOrSpace(code) || UnicodeWhitespace(code) {
			return ok(code)
		}
		e.Consume(code)
		return pathInside
	}

	// In path, at potential trailing punctuation, that was not trailing.
	pathAtPunctuation = func(code Code) State {
		// Count closing parens.
		if code == ')' {
			sizeClose++
		}
		e.Consume(code)
		return pathInside
	}

	return pathInside
}

// tokenizeTrail calls ok if this *is* the trail, followed by an end, which
// means the entire trail is not part of the link. It calls nok if this *is*
// part of the link.
func tokenizeTrail(c *Context, e *Effects, ok State, nok State) State {
	var trail, trailBracketAfter, trailCharacterReferenceStart, trailCharacterReferenceInside State

	trail = func(code Code) State {
		// Regular trailing punctuation.
		if code == '!' || code == '"' || code == '\'' || code == ')' || code == '*' || code == ',' || code == '.' || code == ':' || code == ';' || code == '?' || code == '_' || code == '~' {
			e.Consume(code)
			return trail
		}

		// `&` followed by one or more alphabeticals and then a `;`, is
		// as a whole considered as trailing punctuation.
		// In all other cases, it is considered as continuation of the URL.
		if code == '&' {
			e.Consume(code)
			return trailCharacterReferenceStart
		}

		// Needed because we allow literals after `[`, as we fix:
		// <https://github.com/github/cmark-gfm/issues/278>.
		// Check that it is not followed by `(` or `[`.
		if code == ']' {
			e.Consume(code)
			return trailBracketAfter
		}
		if
		// `<` is an end.
		code == '<' ||
			// So is whitespace.
			code == Null || MarkdownLineEndingOrSpace(code) || UnicodeWhitespace(code) {
			return ok(code)
		}
		return nok(code)
	}

	// In trail, after `]`.
	//
	// This deviates from `cmark-gfm` to fix a bug.
	// See end of <https://github.com/github/cmark-gfm/issues/278> for more.
	trailBracketAfter = func(code Code) State {
		// Whitespace or something that could start a resource or reference is the end.
		// Switch back to trail otherwise.
		if code == Null || code == '(' || code == '[' || MarkdownLineEndingOrSpace(code) || UnicodeWhitespace(code) {
			return ok(code)
		}
		return trail(code)
	}

	// In character-reference like trail, after `&`.
	trailCharacterReferenceStart = func(code Code) State {
		// When non-alpha, it's not a trail.
		if AsciiAlpha(code) {
			return trailCharacterReferenceInside(code)
		}
		return nok(code)
	}

	// In character-reference like trail.
	trailCharacterReferenceInside = func(code Code) State {
		// Switch back to trail if this is well-formed.
		if code == ';' {
			e.Consume(code)
			return trail
		}
		if AsciiAlpha(code) {
			e.Consume(code)
			return trailCharacterReferenceInside
		}

		// It's not a trail.
		return nok(code)
	}

	return trail
}

// tokenizeEmailDomainDotTrail is the dot in an email domain trail: ok if this
// *is* the trail, followed by an end, nok if this *is* part of the link.
func tokenizeEmailDomainDotTrail(c *Context, e *Effects, ok State, nok State) State {
	var start, after State

	start = func(code Code) State {
		// Must be dot.
		e.Consume(code)
		return after
	}

	after = func(code Code) State {
		// Not a trail if alphanumeric.
		if AsciiAlphanumeric(code) {
			return nok(code)
		}
		return ok(code)
	}

	return start
}

// previousWww: see
// <https://github.com/github/cmark-gfm/blob/ef1cfcb/extensions/autolink.c#L156>.
func previousWww(c *Context, code Code) bool {
	return code == Null || code == '(' || code == '*' || code == '_' || code == '[' || code == ']' || code == '~' || MarkdownLineEndingOrSpace(code)
}

// previousProtocol: see
// <https://github.com/github/cmark-gfm/blob/ef1cfcb/extensions/autolink.c#L214>.
func previousProtocol(c *Context, code Code) bool {
	return !AsciiAlpha(code)
}

func previousEmail(c *Context, code Code) bool {
	// Do not allow a slash “inside” atext.
	// The reference code is a bit weird, but that's what it results in.
	// Source: <https://github.com/github/cmark-gfm/blob/ef1cfcb/extensions/autolink.c#L307>.
	// Other than slash, every preceding character is allowed.
	return !(code == '/' || gfmAtext(code))
}

func gfmAtext(code Code) bool {
	return code == '+' || code == '-' || code == '.' || code == '_' || AsciiAlphanumeric(code)
}

func previousUnbalanced(c *Context) bool {
	events := c.Events
	index := len(events)
	result := false
	// The walk goes back to an unbalanced opener, and finds the same one again
	// for every candidate character after it (`[` then n letters costs n²).
	defer func() { c.Parser.charge((len(events) - index) >> 2) }()
	for index > 0 {
		index--
		token := events[index].Token
		if (token.Type == "labelLink" || token.Type == "labelImage") && !token.Balanced {
			result = true
			break
		}

		// If we've seen this token, and it was marked as not having any unbalanced
		// bracket before it, we can exit.
		if token.GfmAutolinkLiteralWalkedInto {
			result = false
			break
		}
	}
	if len(events) > 0 && !result {
		// Mark the last token as “walked into” w/o finding
		// anything.
		events[len(events)-1].Token.GfmAutolinkLiteralWalkedInto = true
	}
	return result
}
