package micromark

// micromark-factory-destination.

// factoryDestination is factoryDestination(effects, ok, nok, type, literalType,
// literalMarkerType, rawType, stringType, max): a link destination, enclosed
// (`<a b>`) or raw (`a(b)`), with at most max balanced parens (0: no limit).
func factoryDestination(c *Context, e *Effects, ok State, nok State, typ string, literalType string, literalMarkerType string, rawType string, stringType string, max int) State {
	limit := int(^uint(0) >> 1)
	if max != 0 {
		limit = max
	}
	balance := 0

	var start, enclosedBefore, enclosed, enclosedEscape, raw, rawEscape State

	start = func(code Code) State {
		if code == '<' {
			e.Enter(typ, nil)
			e.Enter(literalType, nil)
			e.Enter(literalMarkerType, nil)
			e.Consume(code)
			e.Exit(literalMarkerType)
			return enclosedBefore
		}
		if code == Null || code == ' ' || code == ')' || AsciiControl(code) {
			return nok(code)
		}
		e.Enter(typ, nil)
		e.Enter(rawType, nil)
		e.Enter(stringType, nil)
		e.Enter("chunkString", &TokenFields{ContentType: "string"})
		return raw(code)
	}

	enclosedBefore = func(code Code) State {
		if code == '>' {
			e.Enter(literalMarkerType, nil)
			e.Consume(code)
			e.Exit(literalMarkerType)
			e.Exit(literalType)
			e.Exit(typ)
			return ok
		}
		e.Enter(stringType, nil)
		e.Enter("chunkString", &TokenFields{ContentType: "string"})
		return enclosed(code)
	}

	enclosed = func(code Code) State {
		if code == '>' {
			e.Exit("chunkString")
			e.Exit(stringType)
			return enclosedBefore(code)
		}
		if code == Null || code == '<' || MarkdownLineEnding(code) {
			return nok(code)
		}
		e.Consume(code)
		if code == '\\' {
			return enclosedEscape
		}
		return enclosed
	}

	enclosedEscape = func(code Code) State {
		if code == '<' || code == '>' || code == '\\' {
			e.Consume(code)
			return enclosed
		}
		return enclosed(code)
	}

	raw = func(code Code) State {
		if balance == 0 && (code == Null || code == ')' || MarkdownLineEndingOrSpace(code)) {
			e.Exit("chunkString")
			e.Exit(stringType)
			e.Exit(rawType)
			e.Exit(typ)
			return ok(code)
		}
		if balance < limit && code == '(' {
			e.Consume(code)
			balance++
			return raw
		}
		if code == ')' {
			e.Consume(code)
			balance--
			return raw
		}
		if code == Null || code == ' ' || code == '(' || AsciiControl(code) {
			return nok(code)
		}
		e.Consume(code)
		if code == '\\' {
			return rawEscape
		}
		return raw
	}

	rawEscape = func(code Code) State {
		if code == '(' || code == ')' || code == '\\' {
			e.Consume(code)
			return raw
		}
		return raw(code)
	}

	return start
}
