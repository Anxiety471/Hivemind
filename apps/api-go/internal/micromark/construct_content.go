package micromark

// micromark-core-commonmark/content.js.

// ContentConstruct is the content construct. It has no name because it must
// not be turned off.
var ContentConstruct = &Construct{Resolve: resolveContent, Tokenize: tokenizeContentConstruct}

var continuationConstruct = &Construct{Partial: true, Tokenize: tokenizeContinuation}

// resolveContent: content is transparent, it is parsed right now. That way,
// definitions are also parsed before text in paragraphs.
func resolveContent(events []Event, c *Context) []Event {
	events, _ = subtokenize(events)
	return events
}

func tokenizeContentConstruct(c *Context, e *Effects, ok State, nok State) State {
	var previous *Token

	var chunkStart, chunkInside, contentEnd, contentContinue State

	chunkStart = func(code Code) State {
		e.Enter("content", nil)
		previous = e.Enter("chunkContent", &TokenFields{ContentType: "content"})
		return chunkInside(code)
	}

	chunkInside = func(code Code) State {
		if code == Null {
			return contentEnd(code)
		}
		if MarkdownLineEnding(code) {
			return e.Check(continuationConstruct, contentContinue, contentEnd)(code)
		}
		e.Consume(code)
		return chunkInside
	}

	contentEnd = func(code Code) State {
		e.Exit("chunkContent")
		e.Exit("content")
		return ok(code)
	}

	contentContinue = func(code Code) State {
		e.Consume(code)
		e.Exit("chunkContent")
		previous.Next = e.Enter("chunkContent", &TokenFields{ContentType: "content", Previous: previous})
		previous = previous.Next
		return chunkInside
	}

	return chunkStart
}

func tokenizeContinuation(c *Context, e *Effects, ok State, nok State) State {
	var startLookahead, prefixed State

	startLookahead = func(code Code) State {
		e.Exit("chunkContent")
		e.Enter("lineEnding", nil)
		e.Consume(code)
		e.Exit("lineEnding")
		return factorySpace(e, prefixed, "linePrefix", 0)
	}

	prefixed = func(code Code) State {
		if code == Null || MarkdownLineEnding(code) {
			return nok(code)
		}
		if !c.Parser.Constructs.Disabled("codeIndented") && len(c.Events) > 0 {
			tail := c.Events[len(c.Events)-1]
			if tail.Token.Type == "linePrefix" && len(tail.Context.SliceSerialize(tail.Token, true)) >= 4 {
				return ok(code)
			}
		}
		return e.Interrupt(c.Parser.Constructs.Flow, nok, ok)(code)
	}

	return startLookahead
}
