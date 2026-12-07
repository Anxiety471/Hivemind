package micromark

// micromark-core-commonmark/label-end.js.

// LabelEnd is the label end construct (`]`, and the resource or reference
// after it).
var LabelEnd = &Construct{
	Name:       "labelEnd",
	ResolveAll: resolveAllLabelEnd,
	ResolveTo:  resolveToLabelEnd,
	Tokenize:   tokenizeLabelEnd,
}

var resourceConstruct = &Construct{Tokenize: tokenizeResource}

var referenceFullConstruct = &Construct{Tokenize: tokenizeReferenceFull}

var referenceCollapsedConstruct = &Construct{Tokenize: tokenizeReferenceCollapsed}

func resolveAllLabelEnd(events []Event, c *Context) []Event {
	index := -1
	var newEvents []Event
	for {
		index++
		if index >= len(events) {
			break
		}
		token := events[index].Token
		newEvents = append(newEvents, events[index])
		if token.Type == "labelImage" || token.Type == "labelLink" || token.Type == "labelEnd" {
			// Remove the marker.
			offset := 2
			if token.Type == "labelImage" {
				offset = 4
			}
			token.Type = "data"
			index += offset
		}
	}

	// If the events are equal, we don't have to copy newEvents to events.
	if len(events) != len(newEvents) {
		events = spliceEvents(c, events, 0, len(events), newEvents)
	}
	return events
}

// sliceEvents is Array.prototype.slice over events: negative indexes count
// from the end and out-of-range ones clamp. The result is a copy.
func sliceEvents(events []Event, start int, end int) []Event {
	if start < 0 {
		start = max(len(events)+start, 0)
	}
	if end < 0 {
		end = max(len(events)+end, 0)
	}
	start = min(start, len(events))
	end = min(end, len(events))
	if start >= end {
		return nil
	}
	return copyEvents(events[start:end])
}

func resolveToLabelEnd(events []Event, c *Context) []Event {
	// Finding the opening walks back over the events, and the media group copies
	// everything from the opening on (sliceEvents) and splices it back. The charge is over
	// the whole document rather than from the opening, which is what keeps it independent
	// of where the opening is found: a text with many links costs quadratically in their
	// number (about 500 inline links in 8 KB reach 513 000 of the 600 000 steps, 800 are
	// declined), a deliberate over-charge that sends 40 KB link lists to TypeScript.
	c.Parser.charge(len(events) >> 3)
	index := len(events)
	offset := 0
	open := -1
	close := -1

	// Find an opening.
	for index > 0 {
		index--
		token := events[index].Token
		if open >= 0 {
			// If we see another link, or inactive link label, we've been here before.
			if token.Type == "link" || token.Type == "labelLink" && token.Inactive {
				break
			}

			// Mark other link openings as inactive, as we can't have links in
			// links.
			if events[index].Kind == EnterEvent && token.Type == "labelLink" {
				token.Inactive = true
			}
		} else if close >= 0 {
			if events[index].Kind == EnterEvent && (token.Type == "labelImage" || token.Type == "labelLink") && !token.Balanced {
				open = index
				if token.Type != "labelLink" {
					offset = 2
					break
				}
			}
		} else if token.Type == "labelEnd" {
			close = index
		}
	}
	groupType := "image"
	if events[open].Token.Type == "labelLink" {
		groupType = "link"
	}
	group := &Token{
		Type:  groupType,
		Start: events[open].Token.Start,
		End:   events[len(events)-1].Token.End,
	}
	label := &Token{
		Type:  "label",
		Start: events[open].Token.Start,
		End:   events[close].Token.End,
	}
	text := &Token{
		Type:  "labelText",
		Start: events[open+offset+2].Token.End,
		End:   events[close-2].Token.Start,
	}
	media := []Event{
		{Kind: EnterEvent, Token: group, Context: c},
		{Kind: EnterEvent, Token: label, Context: c},
	}

	// Opening marker.
	media = append(media, sliceEvents(events, open+1, open+offset+3)...)

	// Text open.
	media = append(media, Event{Kind: EnterEvent, Token: text, Context: c})

	// Between.
	media = append(media, resolveAll(c.Parser.Constructs.InsideSpan[Null], sliceEvents(events, open+offset+4, close-3), c)...)

	// Text close, marker close, label close.
	media = append(media,
		Event{Kind: ExitEvent, Token: text, Context: c},
		events[close-2],
		events[close-1],
		Event{Kind: ExitEvent, Token: label, Context: c})

	// Reference, resource, or so.
	media = append(media, sliceEvents(events, close+1, len(events))...)

	// Media close.
	media = append(media, Event{Kind: ExitEvent, Token: group, Context: c})
	return spliceEvents(c, events, open, len(events)-open, media)
}

func tokenizeLabelEnd(c *Context, e *Effects, ok State, nok State) State {
	index := len(c.Events)
	var labelStart *Token
	var defined bool

	// Find an opening.
	for index > 0 {
		index--
		token := c.Events[index].Token
		if (token.Type == "labelImage" || token.Type == "labelLink") && !token.Balanced {
			labelStart = token
			break
		}
	}
	// The scan walked back over every event since the opener: a run of `]` with
	// no opener walks the whole stream each time.
	c.Parser.charge((len(c.Events) - index) >> 3)

	var start, after, referenceNotFull, labelEndOk, labelEndNok State

	start = func(code Code) State {
		// If there is not an okay opening.
		if labelStart == nil {
			return nok(code)
		}

		// If the corresponding label (link) start is marked as inactive,
		// it means we'd be wrapping a link, like this:
		//
		// > | a [b [c](d) e](f) g.
		//                  ^
		//
		// We can't have that, so it's just balanced brackets.
		if labelStart.Inactive {
			return labelEndNok(code)
		}
		defined = definedIncludes(c, c.normalizeIdentifier(c.SliceSerialize(&Token{Start: labelStart.End, End: c.Now()}, false)))
		e.Enter("labelEnd", nil)
		e.Enter("labelMarker", nil)
		e.Consume(code)
		e.Exit("labelMarker")
		e.Exit("labelEnd")
		return after
	}

	after = func(code Code) State {
		// Resource (`[asd](fgh)`)?
		if code == '(' {
			fallback := labelEndNok
			if defined {
				fallback = labelEndOk
			}
			return e.Attempt(resourceConstruct, labelEndOk, fallback)(code)
		}

		// Full (`[asd][fgh]`) or collapsed (`[asd][]`) reference?
		if code == '[' {
			fallback := labelEndNok
			if defined {
				fallback = referenceNotFull
			}
			return e.Attempt(referenceFullConstruct, labelEndOk, fallback)(code)
		}

		// Shortcut (`[asd]`) reference?
		if defined {
			return labelEndOk(code)
		}
		return labelEndNok(code)
	}

	referenceNotFull = func(code Code) State {
		return e.Attempt(referenceCollapsedConstruct, labelEndOk, labelEndNok)(code)
	}

	labelEndOk = func(code Code) State {
		return ok(code)
	}

	labelEndNok = func(code Code) State {
		labelStart.Balanced = true
		return nok(code)
	}

	return start
}

// definedIncludes is `self.parser.defined.includes(identifier)`.
func definedIncludes(c *Context, identifier string) bool {
	c.Parser.charge(len(c.Parser.Defined) >> 4)
	for _, candidate := range c.Parser.Defined {
		if candidate == identifier {
			return true
		}
	}
	return false
}

func tokenizeResource(c *Context, e *Effects, ok State, nok State) State {
	var resourceStart, resourceBefore, resourceOpen, resourceDestinationAfter, resourceDestinationMissing,
		resourceBetween, resourceTitleAfter, resourceEnd State

	resourceStart = func(code Code) State {
		e.Enter("resource", nil)
		e.Enter("resourceMarker", nil)
		e.Consume(code)
		e.Exit("resourceMarker")
		return resourceBefore
	}

	resourceBefore = func(code Code) State {
		if MarkdownLineEndingOrSpace(code) {
			return factoryWhitespace(e, resourceOpen)(code)
		}
		return resourceOpen(code)
	}

	resourceOpen = func(code Code) State {
		if code == ')' {
			return resourceEnd(code)
		}
		return factoryDestination(c, e, resourceDestinationAfter, resourceDestinationMissing, "resourceDestination",
			"resourceDestinationLiteral", "resourceDestinationLiteralMarker", "resourceDestinationRaw",
			"resourceDestinationString", 32)(code)
	}

	resourceDestinationAfter = func(code Code) State {
		if MarkdownLineEndingOrSpace(code) {
			return factoryWhitespace(e, resourceBetween)(code)
		}
		return resourceEnd(code)
	}

	resourceDestinationMissing = func(code Code) State {
		return nok(code)
	}

	resourceBetween = func(code Code) State {
		if code == '"' || code == '\'' || code == '(' {
			return factoryTitle(c, e, resourceTitleAfter, nok, "resourceTitle", "resourceTitleMarker", "resourceTitleString")(code)
		}
		return resourceEnd(code)
	}

	resourceTitleAfter = func(code Code) State {
		if MarkdownLineEndingOrSpace(code) {
			return factoryWhitespace(e, resourceEnd)(code)
		}
		return resourceEnd(code)
	}

	resourceEnd = func(code Code) State {
		if code == ')' {
			e.Enter("resourceMarker", nil)
			e.Consume(code)
			e.Exit("resourceMarker")
			e.Exit("resource")
			return ok
		}
		return nok(code)
	}

	return resourceStart
}

func tokenizeReferenceFull(c *Context, e *Effects, ok State, nok State) State {
	var referenceFull, referenceFullAfter, referenceFullMissing State

	referenceFull = func(code Code) State {
		return factoryLabel(c, e, referenceFullAfter, referenceFullMissing, "reference", "referenceMarker", "referenceString")(code)
	}

	referenceFullAfter = func(code Code) State {
		tail := c.Events[len(c.Events)-1].Token
		label := c.SliceSerialize(tail, false)
		// slice(1, -1)
		if len(label) >= 2 {
			label = label[1 : len(label)-1]
		} else {
			label = nil
		}
		if definedIncludes(c, c.normalizeIdentifier(label)) {
			return ok(code)
		}
		return nok(code)
	}

	referenceFullMissing = func(code Code) State {
		return nok(code)
	}

	return referenceFull
}

func tokenizeReferenceCollapsed(c *Context, e *Effects, ok State, nok State) State {
	var referenceCollapsedStart, referenceCollapsedOpen State

	referenceCollapsedStart = func(code Code) State {
		// We only attempt a collapsed label if there's a `[`.
		e.Enter("reference", nil)
		e.Enter("referenceMarker", nil)
		e.Consume(code)
		e.Exit("referenceMarker")
		return referenceCollapsedOpen
	}

	referenceCollapsedOpen = func(code Code) State {
		if code == ']' {
			e.Enter("referenceMarker", nil)
			e.Consume(code)
			e.Exit("referenceMarker")
			e.Exit("reference")
			return ok
		}
		return nok(code)
	}

	return referenceCollapsedStart
}
