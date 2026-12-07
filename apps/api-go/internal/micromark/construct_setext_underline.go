package micromark

// micromark-core-commonmark/setext-underline.js.

// SetextUnderline is the setext underline construct (`===`, `---` under text).
var SetextUnderline = &Construct{
	Name:      "setextUnderline",
	ResolveTo: resolveToSetextUnderline,
	Tokenize:  tokenizeSetextUnderline,
}

func resolveToSetextUnderline(events []Event, c *Context) []Event {
	index := len(events)
	content := 0
	text := 0
	definition := 0

	for index > 0 {
		index--
		if events[index].Kind == EnterEvent {
			if events[index].Token.Type == "content" {
				content = index
				break
			}
			if events[index].Token.Type == "paragraph" {
				text = index
			}
		} else {
			if events[index].Token.Type == "content" {
				events = spliceEvents(c, events, index, 1, nil)
			}
			if definition == 0 && events[index].Token.Type == "definition" {
				definition = index
			}
		}
	}

	heading := &Token{
		Type:  "setextHeading",
		Start: events[content].Token.Start,
		End:   events[len(events)-1].Token.End,
	}

	events[text].Token.Type = "setextHeadingText"

	if definition != 0 {
		events = spliceEvents(c, events, text, 0, []Event{{Kind: EnterEvent, Token: heading, Context: c}})
		events = spliceEvents(c, events, definition+1, 0, []Event{{Kind: ExitEvent, Token: events[content].Token, Context: c}})
		events[content].Token.End = events[definition].Token.End
	} else {
		events[content].Token = heading
	}

	events = append(events, Event{Kind: ExitEvent, Token: heading, Context: c})
	return events
}

func tokenizeSetextUnderline(c *Context, e *Effects, ok State, nok State) State {
	var marker Code

	var start, before, inside, after State

	start = func(code Code) State {
		events := c.EventList()
		index := len(events)
		paragraph := false
		for index > 0 {
			index--
			typ := events[index].Token.Type
			if typ != "lineEnding" && typ != "linePrefix" && typ != "content" {
				paragraph = typ == "paragraph"
				break
			}
		}
		if !c.Parser.Lazy[c.Now().Line] && (c.Interrupt || paragraph) {
			e.Enter("setextHeadingLine", nil)
			marker = code
			return before(code)
		}
		return nok(code)
	}

	before = func(code Code) State {
		e.Enter("setextHeadingLineSequence", nil)
		return inside(code)
	}

	inside = func(code Code) State {
		if code == marker {
			e.Consume(code)
			return inside
		}
		e.Exit("setextHeadingLineSequence")
		if MarkdownSpace(code) {
			return factorySpace(e, after, "lineSuffix", 0)(code)
		}
		return after(code)
	}

	after = func(code Code) State {
		if code == Null || MarkdownLineEnding(code) {
			e.Exit("setextHeadingLine")
			return ok(code)
		}
		return nok(code)
	}

	return start
}
