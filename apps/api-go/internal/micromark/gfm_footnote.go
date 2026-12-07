package micromark

import "strings"

// micromark-extension-gfm-footnote: lib/syntax.js.

var gfmFootnoteIndent = &Construct{Tokenize: tokenizeGfmFootnoteIndent, Partial: true}

var gfmFootnoteDefinition = &Construct{
	Name:     "gfmFootnoteDefinition",
	Tokenize: tokenizeGfmFootnoteDefinitionStart,
	Continuation: &Construct{
		Tokenize: tokenizeGfmFootnoteDefinitionContinuation,
	},
	Exit: gfmFootnoteDefinitionEnd,
}

var gfmFootnoteCall = &Construct{Name: "gfmFootnoteCall", Tokenize: tokenizeGfmFootnoteCall}

var gfmPotentialFootnoteCall = &Construct{
	Name:      "gfmPotentialFootnoteCall",
	Add:       "after",
	Tokenize:  tokenizePotentialGfmFootnoteCall,
	ResolveTo: resolveToPotentialGfmFootnoteCall,
}

// gfmFootnoteExtension is gfmFootnote(). The JavaScript sets no
// `_hiddenFootnoteSupport`: that key comes from the older footnote extension.
func gfmFootnoteExtension() *Extension {
	return &Extension{
		Document: ConstructTable{'[': {gfmFootnoteDefinition}},
		Text: ConstructTable{
			'[': {gfmFootnoteCall},
			']': {gfmPotentialFootnoteCall},
		},
	}
}

func tokenizePotentialGfmFootnoteCall(c *Context, e *Effects, ok State, nok State) State {
	var labelStart *Token

	// Find an opening.
	for index := len(c.Events) - 1; index >= 0; index-- {
		token := c.Events[index].Token
		if token.Type == "labelImage" {
			labelStart = token
			break
		}

		// Exit if we've walked far enough.
		if token.Type == "gfmFootnoteCall" || token.Type == "labelLink" || token.Type == "label" || token.Type == "image" || token.Type == "link" {
			break
		}
	}

	return func(code Code) State {
		if labelStart == nil || !labelStart.Balanced {
			return nok(code)
		}
		id := NormalizeIdentifier(String(c.SliceSerialize(&Token{Start: labelStart.End, End: c.Now()}, false)))
		if !strings.HasPrefix(id, "^") || !gfmIncludes(c.Parser.GfmFootnotes, id[1:]) {
			return nok(code)
		}
		e.Enter("gfmFootnoteCallLabelMarker", nil)
		e.Consume(code)
		e.Exit("gfmFootnoteCallLabelMarker")
		return ok(code)
	}
}

func resolveToPotentialGfmFootnoteCall(events []Event, c *Context) []Event {
	// Find an opening.
	index := len(events) - 1
	for ; index >= 0; index-- {
		if events[index].Token.Type == "labelImage" && events[index].Kind == EnterEvent {
			break
		}
	}
	// Change the `labelImageMarker` to a `data`.
	events[index+1].Token.Type = "data"
	events[index+3].Token.Type = "gfmFootnoteCallLabelMarker"

	last := events[len(events)-1].Token

	// The whole (without `!`):
	call := &Token{
		Type:  "gfmFootnoteCall",
		Start: events[index+3].Token.Start,
		End:   last.End,
	}
	// The `^` marker
	marker := &Token{
		Type:  "gfmFootnoteCallMarker",
		Start: events[index+3].Token.End,
		End:   events[index+3].Token.End,
	}
	// Increment the end 1 character.
	marker.End.Column++
	marker.End.Offset++
	marker.End.BufferIndex++
	str := &Token{
		Type:  "gfmFootnoteCallString",
		Start: marker.End,
		End:   last.Start,
	}
	chunk := &Token{
		Type:        "chunkString",
		ContentType: "string",
		Start:       str.Start,
		End:         str.End,
	}

	replacement := []Event{
		// Take the `labelImageMarker` (now `data`, the `!`)
		events[index+1], events[index+2], {Kind: EnterEvent, Token: call, Context: c},
		// The `[`
		events[index+3], events[index+4],
		// The `^`.
		{Kind: EnterEvent, Token: marker, Context: c}, {Kind: ExitEvent, Token: marker, Context: c},
		// Everything in between.
		{Kind: EnterEvent, Token: str, Context: c}, {Kind: EnterEvent, Token: chunk, Context: c},
		{Kind: ExitEvent, Token: chunk, Context: c}, {Kind: ExitEvent, Token: str, Context: c},
		// The ending (`]`, properly parsed and labelled).
		events[len(events)-2], events[len(events)-1], {Kind: ExitEvent, Token: call, Context: c},
	}
	return spliceEvents(c, events, index, len(events)-index, replacement)
}

func tokenizeGfmFootnoteCall(c *Context, e *Effects, ok State, nok State) State {
	size := 0
	var data bool

	var start, callStart, callData, callEscape State

	// Note: the implementation of `markdown-rs` is different, because it houses
	// core *and* extensions in one project.
	// Therefore, it can include footnote logic inside `label-end`.
	// We can't do that, but luckily, we can parse footnotes in a simpler way than
	// needed for labels.

	start = func(code Code) State {
		e.Enter("gfmFootnoteCall", nil)
		e.Enter("gfmFootnoteCallLabelMarker", nil)
		e.Consume(code)
		e.Exit("gfmFootnoteCallLabelMarker")
		return callStart
	}

	callStart = func(code Code) State {
		if code != '^' {
			return nok(code)
		}
		e.Enter("gfmFootnoteCallMarker", nil)
		e.Consume(code)
		e.Exit("gfmFootnoteCallMarker")
		e.Enter("gfmFootnoteCallString", nil)
		e.Enter("chunkString", &TokenFields{ContentType: "string"})
		return callData
	}

	callData = func(code Code) State {
		if
		// Too long.
		size > 999 ||
			// Closing brace with nothing.
			code == ']' && !data ||
			// Space or tab is not supported by GFM for some reason.
			// `\n` and `[` not being supported makes sense.
			code == Null || code == '[' || MarkdownLineEndingOrSpace(code) {
			return nok(code)
		}
		if code == ']' {
			e.Exit("chunkString")
			token := e.Exit("gfmFootnoteCallString")
			if !gfmIncludes(c.Parser.GfmFootnotes, NormalizeIdentifier(String(c.SliceSerialize(token, false)))) {
				return nok(code)
			}
			e.Enter("gfmFootnoteCallLabelMarker", nil)
			e.Consume(code)
			e.Exit("gfmFootnoteCallLabelMarker")
			e.Exit("gfmFootnoteCall")
			return ok
		}
		if !MarkdownLineEndingOrSpace(code) {
			data = true
		}
		size++
		e.Consume(code)
		if code == '\\' {
			return callEscape
		}
		return callData
	}

	callEscape = func(code Code) State {
		if code == '[' || code == '\\' || code == ']' {
			e.Consume(code)
			size++
			return callData
		}
		return callData(code)
	}

	return start
}

func tokenizeGfmFootnoteDefinitionStart(c *Context, e *Effects, ok State, nok State) State {
	var identifier string
	size := 0
	var data bool

	var start, labelAtMarker, labelInside, labelEscape, labelAfter, whitespaceAfter State

	start = func(code Code) State {
		e.Enter("gfmFootnoteDefinition", &TokenFields{Container: true})
		e.Enter("gfmFootnoteDefinitionLabel", nil)
		e.Enter("gfmFootnoteDefinitionLabelMarker", nil)
		e.Consume(code)
		e.Exit("gfmFootnoteDefinitionLabelMarker")
		return labelAtMarker
	}

	labelAtMarker = func(code Code) State {
		if code == '^' {
			e.Enter("gfmFootnoteDefinitionMarker", nil)
			e.Consume(code)
			e.Exit("gfmFootnoteDefinitionMarker")
			e.Enter("gfmFootnoteDefinitionLabelString", nil)
			e.Enter("chunkString", &TokenFields{ContentType: "string"})
			return labelInside
		}
		return nok(code)
	}

	// `cmark-gfm` prevents whitespace from occurring in footnote definition
	// labels.
	labelInside = func(code Code) State {
		if
		// Too long.
		size > 999 ||
			// Closing brace with nothing.
			code == ']' && !data ||
			// Space or tab is not supported by GFM for some reason.
			// `\n` and `[` not being supported makes sense.
			code == Null || code == '[' || MarkdownLineEndingOrSpace(code) {
			return nok(code)
		}
		if code == ']' {
			e.Exit("chunkString")
			token := e.Exit("gfmFootnoteDefinitionLabelString")
			identifier = NormalizeIdentifier(String(c.SliceSerialize(token, false)))
			e.Enter("gfmFootnoteDefinitionLabelMarker", nil)
			e.Consume(code)
			e.Exit("gfmFootnoteDefinitionLabelMarker")
			e.Exit("gfmFootnoteDefinitionLabel")
			return labelAfter
		}
		if !MarkdownLineEndingOrSpace(code) {
			data = true
		}
		size++
		e.Consume(code)
		if code == '\\' {
			return labelEscape
		}
		return labelInside
	}

	// `cmark-gfm` currently does not support escaped brackets:
	// <https://github.com/github/cmark-gfm/issues/240>
	labelEscape = func(code Code) State {
		if code == '[' || code == '\\' || code == ']' {
			e.Consume(code)
			size++
			return labelInside
		}
		return labelInside(code)
	}

	labelAfter = func(code Code) State {
		if code == ':' {
			e.Enter("definitionMarker", nil)
			e.Consume(code)
			e.Exit("definitionMarker")
			if !gfmIncludes(c.Parser.GfmFootnotes, identifier) {
				c.Parser.GfmFootnotes = append(c.Parser.GfmFootnotes, identifier)
			}

			// Any whitespace after the marker is eaten, forming indented code
			// is not possible.
			// No space is also fine, just like a block quote marker.
			return factorySpace(e, whitespaceAfter, "gfmFootnoteDefinitionWhitespace", 0)
		}
		return nok(code)
	}

	whitespaceAfter = func(code Code) State {
		// `markdown-rs` has a wrapping token for the prefix that is closed here.
		return ok(code)
	}

	return start
}

func tokenizeGfmFootnoteDefinitionContinuation(c *Context, e *Effects, ok State, nok State) State {
	// Start of footnote definition continuation.
	//
	// Either a blank line, which is okay, or an indented thing.
	return e.Check(BlankLine, ok, e.Attempt(gfmFootnoteIndent, ok, nok))
}

func gfmFootnoteDefinitionEnd(c *Context, e *Effects) {
	e.Exit("gfmFootnoteDefinition")
}

func tokenizeGfmFootnoteIndent(c *Context, e *Effects, ok State, nok State) State {
	var afterPrefix State

	afterPrefix = func(code Code) State {
		if len(c.Events) > 0 {
			tail := c.Events[len(c.Events)-1]
			if tail.Token.Type == "gfmFootnoteDefinitionIndent" && len(tail.Context.SliceSerialize(tail.Token, true)) == 4 {
				return ok(code)
			}
		}
		return nok(code)
	}

	return factorySpace(e, afterPrefix, "gfmFootnoteDefinitionIndent", 4+1)
}
