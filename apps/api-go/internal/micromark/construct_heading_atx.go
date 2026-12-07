package micromark

// micromark-core-commonmark/heading-atx.js.

// HeadingAtx is the heading (atx) construct.
var HeadingAtx = &Construct{Name: "headingAtx", Resolve: resolveHeadingAtx, Tokenize: tokenizeHeadingAtx}

func resolveHeadingAtx(events []Event, c *Context) []Event {
	contentEnd := len(events) - 2
	contentStart := 3

	// Prefix whitespace, part of the opening.
	if events[contentStart].Token.Type == "whitespace" {
		contentStart += 2
	}

	// Suffix whitespace, part of the closing.
	if contentEnd-2 > contentStart && events[contentEnd].Token.Type == "whitespace" {
		contentEnd -= 2
	}
	if events[contentEnd].Token.Type == "atxHeadingSequence" &&
		(contentStart == contentEnd-1 || contentEnd-4 > contentStart && events[contentEnd-2].Token.Type == "whitespace") {
		if contentStart+1 == contentEnd {
			contentEnd -= 2
		} else {
			contentEnd -= 4
		}
	}
	if contentEnd > contentStart {
		content := &Token{
			Type:  "atxHeadingText",
			Start: events[contentStart].Token.Start,
			End:   events[contentEnd].Token.End,
		}
		text := &Token{
			Type:        "chunkText",
			Start:       events[contentStart].Token.Start,
			End:         events[contentEnd].Token.End,
			ContentType: "text",
		}
		events = spliceEvents(c, events, contentStart, contentEnd-contentStart+1, []Event{
			{Kind: EnterEvent, Token: content, Context: c},
			{Kind: EnterEvent, Token: text, Context: c},
			{Kind: ExitEvent, Token: text, Context: c},
			{Kind: ExitEvent, Token: content, Context: c},
		})
	}
	return events
}

func tokenizeHeadingAtx(c *Context, e *Effects, ok State, nok State) State {
	size := 0

	var start, before, sequenceOpen, atBreak, sequenceFurther, data State

	start = func(code Code) State {
		e.Enter("atxHeading", nil)
		return before(code)
	}

	before = func(code Code) State {
		e.Enter("atxHeadingSequence", nil)
		return sequenceOpen(code)
	}

	sequenceOpen = func(code Code) State {
		if code == '#' {
			current := size
			size++
			if current < 6 {
				e.Consume(code)
				return sequenceOpen
			}
		}
		if code == Null || MarkdownLineEndingOrSpace(code) {
			e.Exit("atxHeadingSequence")
			return atBreak(code)
		}
		return nok(code)
	}

	atBreak = func(code Code) State {
		if code == '#' {
			e.Enter("atxHeadingSequence", nil)
			return sequenceFurther(code)
		}
		if code == Null || MarkdownLineEnding(code) {
			e.Exit("atxHeading")
			return ok(code)
		}
		if MarkdownSpace(code) {
			return factorySpace(e, atBreak, "whitespace", 0)(code)
		}
		e.Enter("atxHeadingText", nil)
		return data(code)
	}

	sequenceFurther = func(code Code) State {
		if code == '#' {
			e.Consume(code)
			return sequenceFurther
		}
		e.Exit("atxHeadingSequence")
		return atBreak(code)
	}

	data = func(code Code) State {
		if code == Null || code == '#' || MarkdownLineEndingOrSpace(code) {
			e.Exit("atxHeadingText")
			return atBreak(code)
		}
		e.Consume(code)
		return data
	}

	return start
}
