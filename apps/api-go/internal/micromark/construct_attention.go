package micromark

// micromark-core-commonmark/attention.js and micromark-util-classify-character.

// Attention is the attention construct (`*` and `_` runs).
var Attention = &Construct{Name: "attention", ResolveAll: resolveAllAttention, Tokenize: tokenizeAttention}

// classifyCharacter is classifyCharacter: 1 for whitespace (or no code), 2 for
// punctuation, 0 for anything else.
func classifyCharacter(code Code) int {
	if code == Null || MarkdownLineEndingOrSpace(code) || UnicodeWhitespace(code) {
		return 1
	}
	if UnicodePunctuation(code) {
		return 2
	}
	return 0
}

// resolveAllAttention takes all events and resolves attention to emphasis or
// strong.
func resolveAllAttention(events []Event, c *Context) []Event {
	index := -1

	// Walk through all events.
	for {
		index++
		if index >= len(events) {
			break
		}
		// Find a token that can close.
		if events[index].Kind == EnterEvent && events[index].Token.Type == "attentionSequence" && events[index].Token.Close {
			open := index

			// Now walk back to find an opener.
			scanned := open
			for open > 0 {
				open--
				// Find a token that can open the closer.
				if events[open].Kind == ExitEvent && events[open].Token.Type == "attentionSequence" && events[open].Token.Open &&
					// If the markers are the same:
					sameMarker(c, events[open].Token, events[index].Token) {
					openSize := events[open].Token.End.Offset - events[open].Token.Start.Offset
					closeSize := events[index].Token.End.Offset - events[index].Token.Start.Offset

					// If the opening can close or the closing can open,
					// and the close size *is not* a multiple of three,
					// but the sum of the opening and closing size *is* multiple of three,
					// then don't match.
					if (events[open].Token.Close || events[index].Token.Open) && closeSize%3 != 0 && (openSize+closeSize)%3 == 0 {
						continue
					}

					// Number of markers to use from the sequence.
					use := 1
					if openSize > 1 && closeSize > 1 {
						use = 2
					}
					start := events[open].Token.End
					end := events[index].Token.Start
					movePoint(&start, -use)
					movePoint(&end, use)
					sequenceType, textType, groupType := "emphasisSequence", "emphasisText", "emphasis"
					if use > 1 {
						sequenceType, textType, groupType = "strongSequence", "strongText", "strong"
					}
					openingSequence := &Token{Type: sequenceType, Start: start, End: events[open].Token.End}
					closingSequence := &Token{Type: sequenceType, Start: events[index].Token.Start, End: end}
					text := &Token{Type: textType, Start: events[open].Token.End, End: events[index].Token.Start}
					group := &Token{Type: groupType, Start: openingSequence.Start, End: closingSequence.End}
					events[open].Token.End = openingSequence.Start
					events[index].Token.Start = closingSequence.End

					var nextEvents []Event

					// If there are more markers in the opening, add them before.
					if events[open].Token.End.Offset-events[open].Token.Start.Offset != 0 {
						nextEvents = append(nextEvents,
							Event{Kind: EnterEvent, Token: events[open].Token, Context: c},
							Event{Kind: ExitEvent, Token: events[open].Token, Context: c})
					}

					// Opening.
					nextEvents = append(nextEvents,
						Event{Kind: EnterEvent, Token: group, Context: c},
						Event{Kind: EnterEvent, Token: openingSequence, Context: c},
						Event{Kind: ExitEvent, Token: openingSequence, Context: c},
						Event{Kind: EnterEvent, Token: text, Context: c})

					// Between.
					nextEvents = append(nextEvents, resolveAll(c.Parser.Constructs.InsideSpan[Null], copyEvents(events[open+1:index]), c)...)

					// Closing.
					nextEvents = append(nextEvents,
						Event{Kind: ExitEvent, Token: text, Context: c},
						Event{Kind: EnterEvent, Token: closingSequence, Context: c},
						Event{Kind: ExitEvent, Token: closingSequence, Context: c},
						Event{Kind: ExitEvent, Token: group, Context: c})

					// If there are more markers in the closing, add them after.
					offset := 0
					if events[index].Token.End.Offset-events[index].Token.Start.Offset != 0 {
						offset = 2
						nextEvents = append(nextEvents,
							Event{Kind: EnterEvent, Token: events[index].Token, Context: c},
							Event{Kind: ExitEvent, Token: events[index].Token, Context: c})
					}
					c.Parser.charge((index - open) >> 2)
					events = spliceEvents(c, events, open-1, index-open+3, nextEvents)
					index = open + len(nextEvents) - offset - 2
					break
				}
			}
			c.Parser.charge((scanned - open) >> 3)
		}
	}

	// Remove remaining sequences.
	for index = 0; index < len(events); index++ {
		if events[index].Token.Type == "attentionSequence" {
			events[index].Token.Type = "data"
		}
	}
	return events
}

// sameMarker is `sliceSerialize(a).charCodeAt(0) === sliceSerialize(b).charCodeAt(0)`:
// an empty slice is NaN, which never equals anything.
func sameMarker(c *Context, a *Token, b *Token) bool {
	left := c.SliceSerialize(a, false)
	right := c.SliceSerialize(b, false)
	return len(left) > 0 && len(right) > 0 && left[0] == right[0]
}

func copyEvents(events []Event) []Event { return append([]Event(nil), events...) }

func tokenizeAttention(c *Context, e *Effects, ok State, nok State) State {
	attentionMarkers := c.Parser.Constructs.AttentionMarkers
	previous := c.Previous
	before := classifyCharacter(previous)

	var marker Code

	var start, inside State

	includes := func(code Code) bool {
		for _, candidate := range attentionMarkers {
			if candidate == code {
				return true
			}
		}
		return false
	}

	start = func(code Code) State {
		marker = code
		e.Enter("attentionSequence", nil)
		return inside(code)
	}

	inside = func(code Code) State {
		if code == marker {
			e.Consume(code)
			return inside
		}
		token := e.Exit("attentionSequence")

		after := classifyCharacter(code)

		open := after == 0 || after == 2 && before != 0 || includes(code)
		close := before == 0 || before == 2 && after != 0 || includes(previous)
		if marker == '*' {
			token.Open = open
			token.Close = close
		} else {
			token.Open = open && (before != 0 || !close)
			token.Close = close && (after != 0 || !open)
		}
		return ok(code)
	}

	return start
}

// movePoint moves a point a bit. It only works inside lines: it is not
// possible to move past other chunks (replacement characters, tabs, or line
// endings).
func movePoint(point *Point, offset int) {
	point.Column += offset
	point.Offset += offset
	point.BufferIndex += offset
}
