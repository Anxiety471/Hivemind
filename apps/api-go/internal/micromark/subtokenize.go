package micromark

// micromark-util-subtokenize: expand chunk tokens into their child events.

import "fmt"

// The TypeScript uses a SpliceBuffer for cheap splices. Here eventBuf is a gap
// buffer over one array: indexes stay the array's own, as the algorithm's index
// arithmetic (jumps, positions, look-backs) needs, while a splice only moves the
// gap, so expanding k chunks of an n-event document is linear rather than k*n.

// eventBuf is a gap buffer of events: the logical array is a[:gapStart]
// followed by a[gapEnd:].
type eventBuf struct {
	a        []Event
	gapStart int
	gapEnd   int
}

func (b *eventBuf) len() int { return len(b.a) - (b.gapEnd - b.gapStart) }

// at is events[index]; the pointer is valid until the next splice.
func (b *eventBuf) at(index int) *Event {
	if index < b.gapStart {
		return &b.a[index]
	}
	return &b.a[index+b.gapEnd-b.gapStart]
}

// moveGap puts the gap at logical position position.
func (b *eventBuf) moveGap(position int) {
	switch {
	case position < b.gapStart:
		count := b.gapStart - position
		copy(b.a[b.gapEnd-count:b.gapEnd], b.a[position:b.gapStart])
		b.gapStart = position
		b.gapEnd -= count
	case position > b.gapStart:
		count := position - b.gapStart
		copy(b.a[b.gapStart:], b.a[b.gapEnd:b.gapEnd+count])
		b.gapStart += count
		b.gapEnd += count
	}
}

// splice is splice(events, position, remove, items): items are copied in.
func (b *eventBuf) splice(position int, remove int, items []Event) {
	b.moveGap(position)
	remove = min(remove, len(b.a)-b.gapEnd)
	clear(b.a[b.gapEnd : b.gapEnd+remove])
	b.gapEnd += remove
	if need := len(items); b.gapEnd-b.gapStart < need {
		extra := max(need, len(b.a)/2+16)
		grown := make([]Event, len(b.a)+extra)
		copy(grown, b.a[:b.gapStart])
		newEnd := b.gapEnd + extra
		copy(grown[newEnd:], b.a[b.gapEnd:])
		b.a, b.gapEnd = grown, newEnd
	}
	copy(b.a[b.gapStart:], items)
	b.gapStart += len(items)
}

// flatten is the events as one slice.
func (b *eventBuf) flatten() []Event {
	b.moveGap(b.len())
	return b.a[:b.gapStart]
}

// subtokenize is subtokenize(events): replaces chunk tokens by their child
// events and returns the rewritten stream. done is false while a chunk was
// expanded, so the caller must run again.
func subtokenize(events []Event) (result []Event, done bool) {
	jumps := map[int]int{}
	more := false
	buf := &eventBuf{a: append([]Event(nil), events...)}

	for index := 0; index < buf.len(); index++ {
		for guard := 0; ; guard++ {
			next, present := jumps[index]
			if !present {
				break
			}
			if guard > 1000 {
				panic(fmt.Sprintf("micromark: jump loop at index %d (from %v) jumps=%v", index, next, jumps))
			}
			if next <= index {
				panic(fmt.Sprintf("micromark: backward jump %d -> %d jumps=%v", index, next, jumps))
			}
			index = next
		}
		event := *buf.at(index)
		if index != 0 && event.Token.Type == "chunkFlow" && buf.at(index-1).Token.Type == "listItemPrefix" {
			subevents := event.Token.Tokenizer.Events
			otherIndex := 0
			if otherIndex < len(subevents) && subevents[otherIndex].Token.Type == "lineEndingBlank" {
				otherIndex += 2
			}
			if otherIndex < len(subevents) && subevents[otherIndex].Token.Type == "content" {
				for {
					otherIndex++
					if otherIndex >= len(subevents) || subevents[otherIndex].Token.Type == "content" {
						break
					}
					if subevents[otherIndex].Token.Type == "chunkText" {
						subevents[otherIndex].Token.IsInFirstContentOfListItem = true
						otherIndex++
					}
				}
			}
		}
		if event.Kind == EnterEvent {
			if event.Token.ContentType != "" {
				gaps := subcontent(buf, index)
				for key, value := range gaps {
					jumps[key] = value
				}
				index = jumps[index]
				more = true
			}
		} else if event.Token.Container {
			otherIndex := index
			lineIndex := -1
			for otherIndex > 0 {
				otherIndex--
				otherEvent := *buf.at(otherIndex)
				if otherEvent.Token.Type == "lineEnding" || otherEvent.Token.Type == "lineEndingBlank" {
					if otherEvent.Kind == EnterEvent {
						if lineIndex >= 0 {
							buf.at(lineIndex).Token.Type = "lineEndingBlank"
						}
						otherEvent.Token.Type = "lineEnding"
						lineIndex = otherIndex
					}
				} else if otherEvent.Token.Type == "linePrefix" || otherEvent.Token.Type == "listItemIndent" {
				} else {
					break
				}
			}
			if lineIndex >= 0 {
				event.Token.End = buf.at(lineIndex).Token.Start
				// Move the exit before the line endings it now ends ahead of: a
				// rotation of events[lineIndex..index] of equal length.
				for position := index; position > lineIndex; position-- {
					*buf.at(position) = *buf.at(position - 1)
				}
				*buf.at(lineIndex) = event
			}
		}
	}
	return buf.flatten(), !more
}

// subcontent is subcontent(events, eventIndex): tokenize the chunk at
// eventIndex and splice its child events in, returning the index jumps for the
// caller.
func subcontent(events *eventBuf, eventIndex int) map[int]int {
	token := events.at(eventIndex).Token
	context := events.at(eventIndex).Context
	startPosition := eventIndex - 1
	var startPositions []int
	tokenizer := token.Tokenizer
	if tokenizer == nil {
		switch token.ContentType {
		case "text":
			tokenizer = context.Parser.Text(token.Start)
		case "string":
			tokenizer = context.Parser.String(token.Start)
		case "flow":
			tokenizer = context.Parser.Flow(token.Start)
		case "content":
			tokenizer = context.Parser.Content(token.Start)
		default:
			panic("micromark: unknown chunk content type " + token.ContentType)
		}
		if token.ContentTypeTextTrailing {
			tokenizer.ContentTypeTextTrailing = true
		}
	}
	var previous *Token
	current := token
	start := 0
	breaks := []int{start}

	for current != nil {
		for {
			startPosition++
			if startPosition >= events.len() || events.at(startPosition).Token == current {
				break
			}
		}
		startPositions = append(startPositions, startPosition)
		if current.Tokenizer == nil {
			stream := context.SliceStream(current)
			if current.Next == nil {
				stream = append(stream, eof)
			}
			if previous != nil {
				tokenizer.DefineSkip(current.Start)
			}
			if current.IsInFirstContentOfListItem {
				tokenizer.GfmTasklistFirstContentOfListItem = true
			}
			tokenizer.Write(stream)
			if current.IsInFirstContentOfListItem {
				tokenizer.GfmTasklistFirstContentOfListItem = false
			}
		}
		previous = current
		current = current.Next
	}

	// The TypeScript captured tokenizer.events before the writes, but it is the
	// same array; the Go slice may have been reallocated, so read it now.
	childEvents := tokenizer.Events

	current = token
	var index int
	for index = -1; index+1 < len(childEvents); index++ {
		if childEvents[index+1].Kind == ExitEvent && index >= 0 && childEvents[index].Kind == EnterEvent &&
			childEvents[index+1].Token.Type == childEvents[index].Token.Type &&
			childEvents[index+1].Token.Start.Line != childEvents[index+1].Token.End.Line {
			start = index + 1 + 1
			breaks = append(breaks, start)
			current.Tokenizer = nil
			current.Previous = nil
			current = current.Next
		}
	}
	tokenizer.Events = nil
	if current != nil {
		current.Tokenizer = nil
		current.Previous = nil
	} else {
		breaks = breaks[:len(breaks)-1]
	}

	type jumpPair struct{ from, to int }
	var pairs []jumpPair
	for index := len(breaks) - 1; index >= 0; index-- {
		end := len(childEvents)
		if index+1 < len(breaks) {
			end = breaks[index+1]
		}
		slice := childEvents[breaks[index]:end]
		position := startPositions[len(startPositions)-1]
		startPositions = startPositions[:len(startPositions)-1]
		pairs = append(pairs, jumpPair{from: position, to: position + len(slice) - 1})
		events.splice(position, 2, slice)
	}
	for left, right := 0, len(pairs)-1; left < right; left, right = left+1, right-1 {
		pairs[left], pairs[right] = pairs[right], pairs[left]
	}
	gaps := map[int]int{}
	adjust := 0
	for _, pair := range pairs {
		gaps[adjust+pair.from] = adjust + pair.to
		adjust += pair.to - pair.from - 1
	}
	return gaps
}
