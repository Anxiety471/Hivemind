package micromark

// micromark-factory-space and micromark-factory-whitespace.

// factorySpace is factorySpace(effects, ok, type, max): a run of spaces (tab,
// virtual space, space), at most max, as a token of type.
func factorySpace(e *Effects, ok State, typ string, max int) State {
	limit := int(^uint(0) >> 1)
	if max > 0 {
		limit = max - 1
	}
	size := 0

	var start State
	var prefix State

	start = func(code Code) State {
		if MarkdownSpace(code) {
			e.Enter(typ, nil)
			return prefix(code)
		}
		return ok(code)
	}

	prefix = func(code Code) State {
		if MarkdownSpace(code) {
			consumed := size
			size++
			if consumed < limit {
				e.Consume(code)
				return prefix
			}
		}
		e.Exit(typ)
		return ok(code)
	}

	return start
}

// factoryWhitespace is factoryWhitespace(effects, ok): line endings and spaces.
func factoryWhitespace(e *Effects, ok State) State {
	seen := false

	var start State

	start = func(code Code) State {
		if MarkdownLineEnding(code) {
			e.Enter("lineEnding", nil)
			e.Consume(code)
			e.Exit("lineEnding")
			seen = true
			return start
		}
		if MarkdownSpace(code) {
			typ := "lineSuffix"
			if seen {
				typ = "linePrefix"
			}
			return factorySpace(e, start, typ, 0)(code)
		}
		return ok(code)
	}

	return start
}
