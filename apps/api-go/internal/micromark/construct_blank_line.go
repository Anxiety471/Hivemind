package micromark

// micromark-core-commonmark/blank-line.js.

// BlankLine is the blank line construct.
var BlankLine = &Construct{Partial: true, Tokenize: tokenizeBlankLine}

func tokenizeBlankLine(c *Context, e *Effects, ok State, nok State) State {
	var start, after State

	start = func(code Code) State {
		if MarkdownSpace(code) {
			return factorySpace(e, after, "linePrefix", 0)(code)
		}
		return after(code)
	}

	after = func(code Code) State {
		if code == Null || MarkdownLineEnding(code) {
			return ok(code)
		}
		return nok(code)
	}

	return start
}
