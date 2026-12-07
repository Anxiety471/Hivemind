package micromark

// micromark-factory-title.

// factoryTitle is factoryTitle(effects, ok, nok, type, markerType, stringType):
// a link or definition title (`"a"`, `'a'`, `(a)`).
func factoryTitle(c *Context, e *Effects, ok State, nok State, typ string, markerType string, stringType string) State {
	var marker Code

	var start, begin, atBreak, inside, escape State

	start = func(code Code) State {
		if code == '"' || code == '\'' || code == '(' {
			e.Enter(typ, nil)
			e.Enter(markerType, nil)
			e.Consume(code)
			e.Exit(markerType)
			if code == '(' {
				marker = ')'
			} else {
				marker = code
			}
			return begin
		}
		return nok(code)
	}

	begin = func(code Code) State {
		if code == marker {
			e.Enter(markerType, nil)
			e.Consume(code)
			e.Exit(markerType)
			e.Exit(typ)
			return ok
		}
		e.Enter(stringType, nil)
		return atBreak(code)
	}

	atBreak = func(code Code) State {
		if code == marker {
			e.Exit(stringType)
			return begin(marker)
		}
		if code == Null {
			return nok(code)
		}
		if MarkdownLineEnding(code) {
			e.Enter("lineEnding", nil)
			e.Consume(code)
			e.Exit("lineEnding")
			return factorySpace(e, atBreak, "linePrefix", 0)
		}
		e.Enter("chunkString", &TokenFields{ContentType: "string"})
		return inside(code)
	}

	inside = func(code Code) State {
		if code == marker || code == Null || MarkdownLineEnding(code) {
			e.Exit("chunkString")
			return atBreak(code)
		}
		e.Consume(code)
		if code == '\\' {
			return escape
		}
		return inside
	}

	escape = func(code Code) State {
		if code == marker || code == '\\' {
			e.Consume(code)
			return inside
		}
		return inside(code)
	}

	return start
}
