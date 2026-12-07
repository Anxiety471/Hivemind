package micromark

// micromark-core-commonmark/thematic-break.js.

// ThematicBreak is the thematic break construct (`***`, `---`, `___`).
var ThematicBreak = &Construct{Name: "thematicBreak", Tokenize: tokenizeThematicBreak}

func tokenizeThematicBreak(c *Context, e *Effects, ok State, nok State) State {
	size := 0
	var marker Code

	var start, before, atBreak, sequence State

	start = func(code Code) State {
		e.Enter("thematicBreak", nil)
		return before(code)
	}

	before = func(code Code) State {
		marker = code
		return atBreak(code)
	}

	atBreak = func(code Code) State {
		if code == marker {
			e.Enter("thematicBreakSequence", nil)
			return sequence(code)
		}
		if size >= 3 && (code == Null || MarkdownLineEnding(code)) {
			e.Exit("thematicBreak")
			return ok(code)
		}
		return nok(code)
	}

	sequence = func(code Code) State {
		if code == marker {
			e.Consume(code)
			size++
			return sequence
		}
		e.Exit("thematicBreakSequence")
		if MarkdownSpace(code) {
			return factorySpace(e, atBreak, "whitespace", 0)(code)
		}
		return atBreak(code)
	}

	return start
}
