package mdast

import (
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/micromark"
)

// mdast-util-gfm-autolink-literal 2.0.1, fromMarkdown half.

func gfmAutolinkLiteralFromMarkdown() *extension {
	return &extension{
		transforms: []func(*Node) *Node{transformGfmAutolinkLiterals},
		enter: map[string]handler{
			"literalAutolink":      enterLiteralAutolink,
			"literalAutolinkEmail": enterLiteralAutolinkValue,
			"literalAutolinkHttp":  enterLiteralAutolinkValue,
			"literalAutolinkWww":   enterLiteralAutolinkValue,
		},
		exit: map[string]handler{
			"literalAutolink":      exitLiteralAutolink,
			"literalAutolinkEmail": exitLiteralAutolinkEmail,
			"literalAutolinkHttp":  exitLiteralAutolinkHttp,
			"literalAutolinkWww":   exitLiteralAutolinkWww,
		},
	}
}

func enterLiteralAutolink(c *compiler, token *micromark.Token) {
	c.enter(&Node{Type: "link"}, token)
}

func enterLiteralAutolinkValue(c *compiler, token *micromark.Token) {
	c.config.enter["autolinkProtocol"](c, token)
}

func exitLiteralAutolinkHttp(c *compiler, token *micromark.Token) {
	c.config.exit["autolinkProtocol"](c, token)
}

func exitLiteralAutolinkWww(c *compiler, token *micromark.Token) {
	c.config.exit["data"](c, token)
	c.top().URL = "http://" + micromark.String(c.sliceSerialize(token))
}

func exitLiteralAutolinkEmail(c *compiler, token *micromark.Token) {
	c.config.exit["autolinkEmail"](c, token)
}

func exitLiteralAutolink(c *compiler, token *micromark.Token) { c.exit(token) }

func transformGfmAutolinkLiterals(tree *Node) *Node {
	findAndReplace(tree, []findPair{
		{find: findURLMatch, replace: findURL},
		{find: findEmailMatch, replace: findEmail},
	}, []string{"link", "linkReference"})
	return nil
}

func textUnits(node *Node) []uint16 { return micromark.UnitsOf(node.Value) }

func unitsString(units []uint16) string { return micromark.String(units) }

// isWordUnit is `\w`.
func isWordUnit(unit uint16) bool {
	return unit >= 'a' && unit <= 'z' || unit >= 'A' && unit <= 'Z' || unit >= '0' && unit <= '9' || unit == '_'
}

// isDomainUnit is `[-.\w]`.
func isDomainUnit(unit uint16) bool { return unit == '-' || unit == '.' || isWordUnit(unit) }

// lowerASCII is the unit's case-insensitive (`i` flag, no `u` flag) form: only
// ASCII letters fold.
func lowerASCII(unit uint16) uint16 {
	if unit >= 'A' && unit <= 'Z' {
		return unit + 'a' - 'A'
	}
	return unit
}

// hasFold reports whether input[at:] starts with the lowercase ASCII word,
// ignoring case.
func hasFold(input []uint16, at int, word string) bool {
	if at+len(word) > len(input) {
		return false
	}
	for offset := 0; offset < len(word); offset++ {
		if lowerASCII(input[at+offset]) != uint16(word[offset]) {
			return false
		}
	}
	return true
}

// findURLMatch is the exec of
// /(https?:\/\/|www(?=\.))([-.\w]+)([^ \t\r\n]*)/gi from lastIndex.
func findURLMatch(input []uint16, from int) *regexMatch {
	for at := from; at < len(input); at++ {
		protocolEnd := -1
		switch lowerASCII(input[at]) {
		case 'h':
			if hasFold(input, at, "http") {
				next := at + 4
				if next < len(input) && lowerASCII(input[next]) == 's' {
					next++
				}
				if hasFold(input, next, "://") {
					protocolEnd = next + 3
				}
			}
		case 'w':
			if hasFold(input, at, "www") && at+3 < len(input) && input[at+3] == '.' {
				protocolEnd = at + 3
			}
		}
		if protocolEnd < 0 {
			continue
		}
		domainEnd := protocolEnd
		for domainEnd < len(input) && isDomainUnit(input[domainEnd]) {
			domainEnd++
		}
		if domainEnd == protocolEnd {
			continue
		}
		pathEnd := domainEnd
		for pathEnd < len(input) {
			unit := input[pathEnd]
			if unit == ' ' || unit == '\t' || unit == '\r' || unit == '\n' {
				break
			}
			pathEnd++
		}
		return &regexMatch{
			index: at,
			end:   pathEnd,
			input: input,
			groups: [][2]int{
				{at, pathEnd},
				{at, protocolEnd},
				{protocolEnd, domainEnd},
				{domainEnd, pathEnd},
			},
		}
	}
	return nil
}

// findEmailMatch is the exec of
// /(?<=^|\s|\p{P}|\p{S})([-.\w+]+)@([-\w]+(?:\.[-\w]+)+)/gu from lastIndex,
// without the lookbehind: findEmail's previous() check is at least as strict
// (it also needs the previous code unit itself to be whitespace or punctuation,
// which a lone surrogate half never is), and a rejected position resumes at the
// next one exactly as a failed lookbehind does.
func findEmailMatch(input []uint16, from int) *regexMatch {
	for at := from; at < len(input); at++ {
		atextEnd := at
		for atextEnd < len(input) && (isDomainUnit(input[atextEnd]) || input[atextEnd] == '+') {
			atextEnd++
		}
		if atextEnd == at {
			continue
		}
		// Every start inside this run ends at the same `@`, so one failure
		// settles them all.
		if atextEnd >= len(input) || input[atextEnd] != '@' {
			at = atextEnd - 1
			continue
		}
		labelStart := atextEnd + 1
		cursor := labelStart
		for cursor < len(input) && (input[cursor] == '-' || isWordUnit(input[cursor])) {
			cursor++
		}
		if cursor == labelStart {
			at = atextEnd - 1
			continue
		}
		labelEnd := -1
		for cursor < len(input) && input[cursor] == '.' {
			part := cursor + 1
			partEnd := part
			for partEnd < len(input) && (input[partEnd] == '-' || isWordUnit(input[partEnd])) {
				partEnd++
			}
			if partEnd == part {
				break
			}
			labelEnd = partEnd
			cursor = partEnd
		}
		if labelEnd < 0 {
			at = atextEnd - 1
			continue
		}
		return &regexMatch{
			index: at,
			end:   labelEnd,
			input: input,
			groups: [][2]int{
				{at, labelEnd},
				{at, atextEnd},
				{labelStart, labelEnd},
			},
		}
	}
	return nil
}

func findURL(m *regexMatch) ([]*Node, bool) {
	prefix := ""
	protocol := m.group(1)
	domain := m.group(2)
	path := m.group(3)

	// Not an expected previous character.
	if !previous(m, false) {
		return nil, false
	}

	// Treat `www` as part of the domain.
	if len(protocol) > 0 && lowerASCII(protocol[0]) == 'w' {
		domain = concatUnits(protocol, domain)
		protocol = nil
		prefix = "http://"
	}

	if !isCorrectDomain(domain) {
		return nil, false
	}

	url, trail := splitURL(concatUnits(domain, path))

	if len(url) == 0 {
		return nil, false
	}

	result := &Node{
		Type:     "link",
		URL:      prefix + unitsString(protocol) + unitsString(url),
		Children: []*Node{{Type: "text", Value: unitsString(protocol) + unitsString(url)}},
	}

	if len(trail) > 0 {
		return []*Node{result, {Type: "text", Value: unitsString(trail)}}, true
	}

	return []*Node{result}, true
}

func findEmail(m *regexMatch) ([]*Node, bool) {
	atext := m.group(1)
	label := m.group(2)

	// Not an expected previous character, or the label ends in a not allowed
	// character.
	if !previous(m, true) || endsWithDashDigitOrUnderscore(label) {
		return nil, false
	}

	value := unitsString(atext) + "@" + unitsString(label)
	return []*Node{{
		Type:     "link",
		URL:      "mailto:" + value,
		Children: []*Node{{Type: "text", Value: value}},
	}}, true
}

// endsWithDashDigitOrUnderscore is /[-\d_]$/.test(label).
func endsWithDashDigitOrUnderscore(label []uint16) bool {
	if len(label) == 0 {
		return false
	}
	last := label[len(label)-1]
	return last == '-' || last == '_' || last >= '0' && last <= '9'
}

func concatUnits(a, b []uint16) []uint16 {
	out := make([]uint16, 0, len(a)+len(b))
	out = append(out, a...)
	return append(out, b...)
}

func isCorrectDomain(domain []uint16) bool {
	var parts [][]uint16
	start := 0
	for index, unit := range domain {
		if unit == '.' {
			parts = append(parts, domain[start:index])
			start = index + 1
		}
	}
	parts = append(parts, domain[start:])

	if len(parts) < 2 {
		return false
	}
	return correctPart(parts[len(parts)-1]) && correctPart(parts[len(parts)-2])
}

// correctPart is the negation of
// `part && (/_/.test(part) || !/[a-zA-Z\d]/.test(part))`.
func correctPart(part []uint16) bool {
	if len(part) == 0 {
		return true
	}
	alphanumeric := false
	for _, unit := range part {
		if unit == '_' {
			return false
		}
		if unit >= 'a' && unit <= 'z' || unit >= 'A' && unit <= 'Z' || unit >= '0' && unit <= '9' {
			alphanumeric = true
		}
	}
	return alphanumeric
}

// splitURL is splitUrl: the URL and its trailing punctuation.
func splitURL(url []uint16) (kept, trail []uint16) {
	// /[!"&'),.:;<>?\]}]+$/
	trailStart := len(url)
	for trailStart > 0 && isTrailUnit(url[trailStart-1]) {
		trailStart--
	}
	if trailStart == len(url) {
		return url, nil
	}

	kept = url[:trailStart]
	trail = url[trailStart:]
	closingParenIndex := indexUnit(trail, ')')
	openingParens := countUnit(kept, '(')
	closingParens := countUnit(kept, ')')

	for closingParenIndex != -1 && openingParens > closingParens {
		kept = url[:len(kept)+closingParenIndex+1]
		trail = trail[closingParenIndex+1:]
		closingParenIndex = indexUnit(trail, ')')
		closingParens++
	}

	return kept, trail
}

func isTrailUnit(unit uint16) bool {
	switch unit {
	case '!', '"', '&', '\'', ')', ',', '.', ':', ';', '<', '>', '?', ']', '}':
		return true
	}
	return false
}

func indexUnit(units []uint16, unit uint16) int {
	for index, candidate := range units {
		if candidate == unit {
			return index
		}
	}
	return -1
}

func countUnit(units []uint16, unit uint16) int {
	count := 0
	for _, candidate := range units {
		if candidate == unit {
			count++
		}
	}
	return count
}

func previous(m *regexMatch, email bool) bool {
	if m.index == 0 {
		return true
	}
	code := micromark.Code(m.input[m.index-1])
	return (micromark.UnicodeWhitespace(code) || micromark.UnicodePunctuation(code)) &&
		// If it's an email, the previous character should not be a slash.
		(!email || code != 47)
}
