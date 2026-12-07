package micromark

// micromark-core-commonmark/line-ending.js.

// LineEnding is the line ending construct.
var LineEnding = &Construct{Name: "lineEnding", Tokenize: tokenizeLineEnding}

func tokenizeLineEnding(c *Context, e *Effects, ok State, nok State) State {
	var start State

	start = func(code Code) State {
		e.Enter("lineEnding", nil)
		e.Consume(code)
		e.Exit("lineEnding")
		return factorySpace(e, ok, "linePrefix", 0)
	}

	return start
}
