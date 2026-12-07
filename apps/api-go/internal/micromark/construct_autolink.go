package micromark

// micromark-core-commonmark/autolink.js.

// Autolink is the autolink construct (`<https://example.com>`, `<a@b.c>`).
var Autolink = &Construct{Name: "autolink", Tokenize: tokenizeAutolink}

func tokenizeAutolink(c *Context, e *Effects, ok State, nok State) State {
	size := 0

	var start, open, schemeOrEmailAtext, schemeInsideOrEmailAtext, urlInside State
	var emailAtext, emailAtSignOrDot, emailLabel, emailValue State

	start = func(code Code) State {
		e.Enter("autolink", nil)
		e.Enter("autolinkMarker", nil)
		e.Consume(code)
		e.Exit("autolinkMarker")
		e.Enter("autolinkProtocol", nil)
		return open
	}

	open = func(code Code) State {
		if AsciiAlpha(code) {
			e.Consume(code)
			return schemeOrEmailAtext
		}
		if code == '@' {
			return nok(code)
		}
		return emailAtext(code)
	}

	schemeOrEmailAtext = func(code Code) State {
		if code == '+' || code == '-' || code == '.' || AsciiAlphanumeric(code) {
			size = 1
			return schemeInsideOrEmailAtext(code)
		}
		return emailAtext(code)
	}

	schemeInsideOrEmailAtext = func(code Code) State {
		if code == ':' {
			e.Consume(code)
			size = 0
			return urlInside
		}
		if code == '+' || code == '-' || code == '.' || AsciiAlphanumeric(code) {
			previous := size
			size++
			if previous < 32 {
				e.Consume(code)
				return schemeInsideOrEmailAtext
			}
		}
		size = 0
		return emailAtext(code)
	}

	urlInside = func(code Code) State {
		if code == '>' {
			e.Exit("autolinkProtocol")
			e.Enter("autolinkMarker", nil)
			e.Consume(code)
			e.Exit("autolinkMarker")
			e.Exit("autolink")
			return ok
		}
		if code == Null || code == ' ' || code == '<' || AsciiControl(code) {
			return nok(code)
		}
		e.Consume(code)
		return urlInside
	}

	emailAtext = func(code Code) State {
		if code == '@' {
			e.Consume(code)
			return emailAtSignOrDot
		}
		if AsciiAtext(code) {
			e.Consume(code)
			return emailAtext
		}
		return nok(code)
	}

	emailAtSignOrDot = func(code Code) State {
		if AsciiAlphanumeric(code) {
			return emailLabel(code)
		}
		return nok(code)
	}

	emailLabel = func(code Code) State {
		if code == '.' {
			e.Consume(code)
			size = 0
			return emailAtSignOrDot
		}
		if code == '>' {
			e.Exit("autolinkProtocol").Type = "autolinkEmail"
			e.Enter("autolinkMarker", nil)
			e.Consume(code)
			e.Exit("autolinkMarker")
			e.Exit("autolink")
			return ok
		}
		return emailValue(code)
	}

	emailValue = func(code Code) State {
		if code == '-' || AsciiAlphanumeric(code) {
			previous := size
			size++
			if previous < 63 {
				next := emailLabel
				if code == '-' {
					next = emailValue
				}
				e.Consume(code)
				return next
			}
		}
		return nok(code)
	}

	return start
}
