package micromark

// micromark-core-commonmark/code-indented.js.

// CodeIndented is the indented code construct.
var CodeIndented = &Construct{Name: "codeIndented", Tokenize: tokenizeCodeIndented}

var furtherStart = &Construct{Partial: true, Tokenize: tokenizeFurtherStart}

// tailIsIndent is `tail && tail[1].type === "linePrefix" &&
// tail[2].sliceSerialize(tail[1], true).length >= 4`.
func tailIsIndent(c *Context) bool {
	events := c.EventList()
	if len(events) == 0 {
		return false
	}
	tail := events[len(events)-1]
	return tail.Token.Type == "linePrefix" && len(tail.Context.SliceSerialize(tail.Token, true)) >= 4
}

func tokenizeCodeIndented(c *Context, e *Effects, ok State, nok State) State {
	var start, afterPrefix, atBreak, inside, after State

	start = func(code Code) State {
		e.Enter("codeIndented", nil)
		return factorySpace(e, afterPrefix, "linePrefix", 4+1)(code)
	}

	afterPrefix = func(code Code) State {
		if tailIsIndent(c) {
			return atBreak(code)
		}
		return nok(code)
	}

	atBreak = func(code Code) State {
		if code == Null {
			return after(code)
		}
		if MarkdownLineEnding(code) {
			return e.Attempt(furtherStart, atBreak, after)(code)
		}
		e.Enter("codeFlowValue", nil)
		return inside(code)
	}

	inside = func(code Code) State {
		if code == Null || MarkdownLineEnding(code) {
			e.Exit("codeFlowValue")
			return atBreak(code)
		}
		e.Consume(code)
		return inside
	}

	after = func(code Code) State {
		e.Exit("codeIndented")
		return ok(code)
	}

	return start
}

func tokenizeFurtherStart(c *Context, e *Effects, ok State, nok State) State {
	var furtherStartState, afterPrefix State

	furtherStartState = func(code Code) State {
		if c.Parser.Lazy[c.Now().Line] {
			return nok(code)
		}
		if MarkdownLineEnding(code) {
			e.Enter("lineEnding", nil)
			e.Consume(code)
			e.Exit("lineEnding")
			return furtherStartState
		}
		return factorySpace(e, afterPrefix, "linePrefix", 4+1)(code)
	}

	afterPrefix = func(code Code) State {
		if tailIsIndent(c) {
			return ok(code)
		}
		if MarkdownLineEnding(code) {
			return furtherStartState(code)
		}
		return nok(code)
	}

	return furtherStartState
}
