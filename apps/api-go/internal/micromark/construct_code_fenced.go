package micromark

// micromark-core-commonmark/code-fenced.js.

// CodeFenced is the fenced code construct (``` and ~~~).
var CodeFenced = &Construct{Concrete: true, Name: "codeFenced", Tokenize: tokenizeCodeFenced}

var nonLazyContinuation = &Construct{Partial: true, Tokenize: tokenizeNonLazyContinuation}

func tokenizeCodeFenced(c *Context, e *Effects, ok State, nok State) State {
	initialPrefix := 0
	sizeOpen := 0
	var marker Code

	var start, beforeSequenceOpen, sequenceOpen, infoBefore, info, metaBefore, meta State
	var atNonLazyBreak, contentBefore, contentStart, beforeContentChunk, contentChunk, after State

	closeStart := &Construct{Partial: true, Tokenize: func(c2 *Context, e *Effects, ok State, nok State) State {
		size := 0

		var startBefore, start, beforeSequenceClose, sequenceClose, sequenceCloseAfter State

		startBefore = func(code Code) State {
			e.Enter("lineEnding", nil)
			e.Consume(code)
			e.Exit("lineEnding")
			return start
		}

		start = func(code Code) State {
			e.Enter("codeFencedFence", nil)
			if MarkdownSpace(code) {
				max := 4
				if c.Parser.Constructs.Disabled("codeIndented") {
					max = 0
				}
				return factorySpace(e, beforeSequenceClose, "linePrefix", max)(code)
			}
			return beforeSequenceClose(code)
		}

		beforeSequenceClose = func(code Code) State {
			if code == marker {
				e.Enter("codeFencedFenceSequence", nil)
				return sequenceClose(code)
			}
			return nok(code)
		}

		sequenceClose = func(code Code) State {
			if code == marker {
				size++
				e.Consume(code)
				return sequenceClose
			}
			if size >= sizeOpen {
				e.Exit("codeFencedFenceSequence")
				if MarkdownSpace(code) {
					return factorySpace(e, sequenceCloseAfter, "whitespace", 0)(code)
				}
				return sequenceCloseAfter(code)
			}
			return nok(code)
		}

		sequenceCloseAfter = func(code Code) State {
			if code == Null || MarkdownLineEnding(code) {
				e.Exit("codeFencedFence")
				return ok(code)
			}
			return nok(code)
		}

		return startBefore
	}}

	start = func(code Code) State {
		return beforeSequenceOpen(code)
	}

	beforeSequenceOpen = func(code Code) State {
		initialPrefix = 0
		if events := c.EventList(); len(events) > 0 {
			tail := events[len(events)-1]
			if tail.Token.Type == "linePrefix" {
				initialPrefix = len(tail.Context.SliceSerialize(tail.Token, true))
			}
		}
		marker = code
		e.Enter("codeFenced", nil)
		e.Enter("codeFencedFence", nil)
		e.Enter("codeFencedFenceSequence", nil)
		return sequenceOpen(code)
	}

	sequenceOpen = func(code Code) State {
		if code == marker {
			sizeOpen++
			e.Consume(code)
			return sequenceOpen
		}
		if sizeOpen < 3 {
			return nok(code)
		}
		e.Exit("codeFencedFenceSequence")
		if MarkdownSpace(code) {
			return factorySpace(e, infoBefore, "whitespace", 0)(code)
		}
		return infoBefore(code)
	}

	infoBefore = func(code Code) State {
		if code == Null || MarkdownLineEnding(code) {
			e.Exit("codeFencedFence")
			if c.Interrupt {
				return ok(code)
			}
			return e.Check(nonLazyContinuation, atNonLazyBreak, after)(code)
		}
		e.Enter("codeFencedFenceInfo", nil)
		e.Enter("chunkString", &TokenFields{ContentType: "string"})
		return info(code)
	}

	info = func(code Code) State {
		if code == Null || MarkdownLineEnding(code) {
			e.Exit("chunkString")
			e.Exit("codeFencedFenceInfo")
			return infoBefore(code)
		}
		if MarkdownSpace(code) {
			e.Exit("chunkString")
			e.Exit("codeFencedFenceInfo")
			return factorySpace(e, metaBefore, "whitespace", 0)(code)
		}
		if code == '`' && code == marker {
			return nok(code)
		}
		e.Consume(code)
		return info
	}

	metaBefore = func(code Code) State {
		if code == Null || MarkdownLineEnding(code) {
			return infoBefore(code)
		}
		e.Enter("codeFencedFenceMeta", nil)
		e.Enter("chunkString", &TokenFields{ContentType: "string"})
		return meta(code)
	}

	meta = func(code Code) State {
		if code == Null || MarkdownLineEnding(code) {
			e.Exit("chunkString")
			e.Exit("codeFencedFenceMeta")
			return infoBefore(code)
		}
		if code == '`' && code == marker {
			return nok(code)
		}
		e.Consume(code)
		return meta
	}

	atNonLazyBreak = func(code Code) State {
		return e.Attempt(closeStart, after, contentBefore)(code)
	}

	contentBefore = func(code Code) State {
		e.Enter("lineEnding", nil)
		e.Consume(code)
		e.Exit("lineEnding")
		return contentStart
	}

	contentStart = func(code Code) State {
		if initialPrefix > 0 && MarkdownSpace(code) {
			return factorySpace(e, beforeContentChunk, "linePrefix", initialPrefix+1)(code)
		}
		return beforeContentChunk(code)
	}

	beforeContentChunk = func(code Code) State {
		if code == Null || MarkdownLineEnding(code) {
			return e.Check(nonLazyContinuation, atNonLazyBreak, after)(code)
		}
		e.Enter("codeFlowValue", nil)
		return contentChunk(code)
	}

	contentChunk = func(code Code) State {
		if code == Null || MarkdownLineEnding(code) {
			e.Exit("codeFlowValue")
			return beforeContentChunk(code)
		}
		e.Consume(code)
		return contentChunk
	}

	after = func(code Code) State {
		e.Exit("codeFenced")
		return ok(code)
	}

	return start
}

func tokenizeNonLazyContinuation(c *Context, e *Effects, ok State, nok State) State {
	var start, lineStart State

	start = func(code Code) State {
		if code == Null {
			return nok(code)
		}
		e.Enter("lineEnding", nil)
		e.Consume(code)
		e.Exit("lineEnding")
		return lineStart
	}

	lineStart = func(code Code) State {
		if c.Parser.Lazy[c.Now().Line] {
			return nok(code)
		}
		return ok(code)
	}

	return start
}
