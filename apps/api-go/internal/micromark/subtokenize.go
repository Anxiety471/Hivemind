package micromark

// micromark-util-subtokenize: expand chunk tokens into their child events.

import "fmt"

//
// The TypeScript uses a SpliceBuffer for cheap splices; slices are cheap enough
// here (a message is at most MAX_QUOTABLE_SOURCE_LENGTH units) and the index
// arithmetic of the algorithm is easier to keep exact on one array.

// subtokenize is subtokenize(events): replaces chunk tokens by their child
// events and returns the rewritten stream. done is false while a chunk was
// expanded, so the caller must run again.
func subtokenize(events []Event) (result []Event, done bool) {
	jumps := map[int]int{}
	more := false
	events = append([]Event(nil), events...)

	for index := 0; index < len(events); index++ {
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
		event := events[index]
		if index != 0 && event.Token.Type == "chunkFlow" && events[index-1].Token.Type == "listItemPrefix" {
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
				var gaps map[int]int
				events, gaps = subcontent(events, index)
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
				otherEvent := events[otherIndex]
				if otherEvent.Token.Type == "lineEnding" || otherEvent.Token.Type == "lineEndingBlank" {
					if otherEvent.Kind == EnterEvent {
						if lineIndex >= 0 {
							events[lineIndex].Token.Type = "lineEndingBlank"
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
				event.Token.End = events[lineIndex].Token.Start
				parameters := make([]Event, 0, index-lineIndex+1)
				parameters = append(parameters, event)
				parameters = append(parameters, events[lineIndex:index]...)
				events = spliceEvents(events, lineIndex, index-lineIndex+1, parameters)
			}
		}
	}
	return events, !more
}

// subcontent is subcontent(events, eventIndex): tokenize the chunk at
// eventIndex and splice its child events in, returning the rewritten stream and
// the index jumps for the caller.
func subcontent(events []Event, eventIndex int) ([]Event, map[int]int) {
	token := events[eventIndex].Token
	context := events[eventIndex].Context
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
			if startPosition >= len(events) || events[startPosition].Token == current {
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
		events = spliceEvents(events, position, 2, slice)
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
	return events, gaps
}
