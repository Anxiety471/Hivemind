package micromark

// micromark-core-commonmark/code-text.js.

// CodeText is the code (text) construct (“ `a` “).
var CodeText = &Construct{
	Name:     "codeText",
	Previous: previousCodeText,
	Resolve:  resolveCodeText,
	Tokenize: tokenizeCodeText,
}

func resolveCodeText(events []Event, c *Context) []Event {
	tailExitIndex := len(events) - 4
	headEnterIndex := 3
	var index int
	enter := -1

	if (events[headEnterIndex].Token.Type == "lineEnding" || events[headEnterIndex].Token.Type == "space") &&
		(events[tailExitIndex].Token.Type == "lineEnding" || events[tailExitIndex].Token.Type == "space") {
		index = headEnterIndex
		for {
			index++
			if index >= tailExitIndex {
				break
			}
			if events[index].Token.Type == "codeTextData" {
				events[headEnterIndex].Token.Type = "codeTextPadding"
				events[tailExitIndex].Token.Type = "codeTextPadding"
				headEnterIndex += 2
				tailExitIndex -= 2
				break
			}
		}
	}

	index = headEnterIndex - 1
	tailExitIndex++

	for {
		index++
		if index > tailExitIndex {
			break
		}
		if enter == -1 {
			if index != tailExitIndex && events[index].Token.Type != "lineEnding" {
				enter = index
			}
		} else if index == tailExitIndex || events[index].Token.Type == "lineEnding" {
			events[enter].Token.Type = "codeTextData"
			if index != enter+2 {
				events[enter].Token.End = events[index-1].Token.End
				events = spliceEvents(c, events, enter+2, index-enter-2, nil)
				tailExitIndex -= index - enter - 2
				index = enter + 2
			}
			enter = -1
		}
	}

	return events
}

func previousCodeText(c *Context, code Code) bool {
	return code != '`' || c.Events[len(c.Events)-1].Token.Type == "characterEscape"
}

func tokenizeCodeText(c *Context, e *Effects, ok State, nok State) State {
	sizeOpen := 0
	size := 0
	var token *Token

	var start, sequenceOpen, between, data, sequenceClose State

	start = func(code Code) State {
		e.Enter("codeText", nil)
		e.Enter("codeTextSequence", nil)
		return sequenceOpen(code)
	}

	sequenceOpen = func(code Code) State {
		if code == '`' {
			e.Consume(code)
			sizeOpen++
			return sequenceOpen
		}
		e.Exit("codeTextSequence")
		return between(code)
	}

	between = func(code Code) State {
		if code == Null {
			return nok(code)
		}
		if code == ' ' {
			e.Enter("space", nil)
			e.Consume(code)
			e.Exit("space")
			return between
		}
		if code == '`' {
			token = e.Enter("codeTextSequence", nil)
			size = 0
			return sequenceClose(code)
		}
		if MarkdownLineEnding(code) {
			e.Enter("lineEnding", nil)
			e.Consume(code)
			e.Exit("lineEnding")
			return between
		}
		e.Enter("codeTextData", nil)
		return data(code)
	}

	data = func(code Code) State {
		if code == Null || code == ' ' || code == '`' || MarkdownLineEnding(code) {
			e.Exit("codeTextData")
			return between(code)
		}
		e.Consume(code)
		return data
	}

	sequenceClose = func(code Code) State {
		if code == '`' {
			e.Consume(code)
			size++
			return sequenceClose
		}
		if size == sizeOpen {
			e.Exit("codeTextSequence")
			e.Exit("codeText")
			return ok(code)
		}
		token.Type = "codeTextData"
		return data(code)
	}

	return start
}
