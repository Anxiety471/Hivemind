package micromark

// micromark-core-commonmark/hard-break-escape.js.

// HardBreakEscape is the hard break (escape) construct (a backslash at the end
// of a line).
var HardBreakEscape = &Construct{Name: "hardBreakEscape", Tokenize: tokenizeHardBreakEscape}

func tokenizeHardBreakEscape(c *Context, e *Effects, ok State, nok State) State {
	var start, after State

	start = func(code Code) State {
		e.Enter("hardBreakEscape", nil)
		e.Consume(code)
		return after
	}

	after = func(code Code) State {
		if MarkdownLineEnding(code) {
			e.Exit("hardBreakEscape")
			return ok(code)
		}
		return nok(code)
	}

	return start
}
