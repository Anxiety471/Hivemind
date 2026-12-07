package micromark

// micromark-extension-gfm-strikethrough: lib/syntax.js.

// gfmStrikethrough is the strikethrough construct (`~a~`, `~~a~~`).
var gfmStrikethrough = &Construct{
	Name:       "strikethrough",
	Tokenize:   tokenizeStrikethrough,
	ResolveAll: resolveAllStrikethrough,
}

// gfmStrikethroughExtension is gfmStrikethrough(options) with the default
// options (singleTilde on).
func gfmStrikethroughExtension() *Extension {
	return &Extension{
		Text:             ConstructTable{'~': {gfmStrikethrough}},
		InsideSpan:       ConstructTable{Null: {gfmStrikethrough}},
		AttentionMarkers: []Code{'~'},
	}
}

// resolveAllStrikethrough takes events and resolves strikethrough.
func resolveAllStrikethrough(events []Event, c *Context) []Event {
	index := -1

	// Walk through all events.
	for index++; index < len(events); index++ {
		// Find a token that can close.
		if events[index].Kind == EnterEvent && events[index].Token.Type == "strikethroughSequenceTemporary" && events[index].Token.Close {
			// Now walk back to find an opener.
			for open := index - 1; open >= 0; open-- {
				// Find a token that can open the closer.
				if events[open].Kind == ExitEvent && events[open].Token.Type == "strikethroughSequenceTemporary" && events[open].Token.Open &&
					// If the sizes are the same:
					events[index].Token.End.Offset-events[index].Token.Start.Offset == events[open].Token.End.Offset-events[open].Token.Start.Offset {
					events[index].Token.Type = "strikethroughSequence"
					events[open].Token.Type = "strikethroughSequence"

					strikethrough := &Token{
						Type:  "strikethrough",
						Start: events[open].Token.Start,
						End:   events[index].Token.End,
					}

					text := &Token{
						Type:  "strikethroughText",
						Start: events[open].Token.End,
						End:   events[index].Token.Start,
					}

					// Opening.
					nextEvents := []Event{
						{Kind: EnterEvent, Token: strikethrough, Context: c},
						{Kind: EnterEvent, Token: events[open].Token, Context: c},
						{Kind: ExitEvent, Token: events[open].Token, Context: c},
						{Kind: EnterEvent, Token: text, Context: c},
					}

					if insideSpan, present := c.Parser.Constructs.InsideSpan[Null]; present {
						// Between.
						between := append([]Event(nil), events[open+1:index]...)
						nextEvents = append(nextEvents, resolveAll(insideSpan, between, c)...)
					}

					// Closing.
					nextEvents = append(nextEvents,
						Event{Kind: ExitEvent, Token: text, Context: c},
						Event{Kind: EnterEvent, Token: events[index].Token, Context: c},
						Event{Kind: ExitEvent, Token: events[index].Token, Context: c},
						Event{Kind: ExitEvent, Token: strikethrough, Context: c},
					)

					events = spliceEvents(c, events, open-1, index-open+3, nextEvents)
					index = open + len(nextEvents) - 2
					break
				}
			}
		}
	}

	for index = 0; index < len(events); index++ {
		if events[index].Token.Type == "strikethroughSequenceTemporary" {
			events[index].Token.Type = "data"
		}
	}

	return events
}

func tokenizeStrikethrough(c *Context, e *Effects, ok State, nok State) State {
	previous := c.Previous
	single := true
	size := 0

	var start, more State

	start = func(code Code) State {
		if previous == '~' && c.Events[len(c.Events)-1].Token.Type != "characterEscape" {
			return nok(code)
		}
		e.Enter("strikethroughSequenceTemporary", nil)
		return more(code)
	}

	more = func(code Code) State {
		before := classifyCharacter(previous)
		if code == '~' {
			// If this is the third marker, exit.
			if size > 1 {
				return nok(code)
			}
			e.Consume(code)
			size++
			return more
		}
		if size < 2 && !single {
			return nok(code)
		}
		token := e.Exit("strikethroughSequenceTemporary")
		after := classifyCharacter(code)
		token.Open = after == 0 || after == 2 && before != 0
		token.Close = before == 0 || before == 2 && after != 0
		return ok(code)
	}

	return start
}
