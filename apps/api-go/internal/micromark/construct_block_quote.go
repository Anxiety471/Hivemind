package micromark

// micromark-core-commonmark/block-quote.js.

// BlockQuote is the block quote construct.
var BlockQuote = &Construct{
	Exit:     exitBlockQuote,
	Name:     "blockQuote",
	Tokenize: tokenizeBlockQuoteStart,
}

// The continuation refers back to BlockQuote, so it is set here to avoid an
// initialization cycle.
func init() {
	BlockQuote.Continuation = &Construct{Tokenize: tokenizeBlockQuoteContinuation}
}

func tokenizeBlockQuoteStart(c *Context, e *Effects, ok State, nok State) State {
	var start, after State

	start = func(code Code) State {
		if code == '>' {
			state := c.ContainerState
			if !state.Open {
				e.Enter("blockQuote", &TokenFields{Container: true})
				state.Open = true
			}
			e.Enter("blockQuotePrefix", nil)
			e.Enter("blockQuoteMarker", nil)
			e.Consume(code)
			e.Exit("blockQuoteMarker")
			return after
		}
		return nok(code)
	}

	after = func(code Code) State {
		if MarkdownSpace(code) {
			e.Enter("blockQuotePrefixWhitespace", nil)
			e.Consume(code)
			e.Exit("blockQuotePrefixWhitespace")
			e.Exit("blockQuotePrefix")
			return ok
		}
		e.Exit("blockQuotePrefix")
		return ok(code)
	}

	return start
}

func tokenizeBlockQuoteContinuation(c *Context, e *Effects, ok State, nok State) State {
	var contStart, contBefore State

	contStart = func(code Code) State {
		if MarkdownSpace(code) {
			max := 4
			if c.Parser.Constructs.Disabled("codeIndented") {
				max = 0
			}
			return factorySpace(e, contBefore, "linePrefix", max)(code)
		}
		return contBefore(code)
	}

	contBefore = func(code Code) State {
		return e.Attempt(BlockQuote, ok, nok)(code)
	}

	return contStart
}

func exitBlockQuote(c *Context, e *Effects) {
	e.Exit("blockQuote")
}
