package micromark

// create-tokenizer.js: the tokenizer engine every construct runs inside.

import (
	"fmt"
)

// eof is the chunk that ends a stream (JavaScript's literal `null` chunk).
var eof = Chunk{Code: Null}

// Effects is the effects object of create-tokenizer.js: what a construct may do
// to the stream (enter, exit, consume, attempt).
type Effects struct {
	c *Context

	attempt func(target any, ret State, bogus State, interrupt bool, check bool) State
}

// Attempt is effects.attempt. A missing bogus state means "no state": the
// TypeScript passes undefined.
func (e *Effects) Attempt(target any, ret State, bogus ...State) State {
	return e.attempt(target, ret, firstState(bogus), false, false)
}

// Check is effects.check: the construct runs speculatively and its tokens are
// rolled back when it succeeds.
func (e *Effects) Check(target any, ret State, bogus ...State) State {
	return e.attempt(target, ret, firstState(bogus), false, true)
}

// Interrupt is effects.interrupt: the construct runs with `interrupt` set, and
// on success the caller's failure state runs.
func (e *Effects) Interrupt(target any, ret State, bogus ...State) State {
	return e.attempt(target, ret, firstState(bogus), true, true)
}

// firstState is the first state of an optional pair, nil when absent.
func firstState(states []State) State {
	if len(states) == 0 {
		return nil
	}
	return states[0]
}

// Consume is effects.consume.
func (e *Effects) Consume(code Code) { e.c.consume(code) }

// Enter is effects.enter. fields may be nil.
func (e *Effects) Enter(typ string, fields *TokenFields) *Token {
	return e.c.enter(typ, fields)
}

// Exit is effects.exit.
func (e *Effects) Exit(typ string) *Token { return e.c.exit() }

// TokenFields are the fields effects.enter may set on a new token.
type TokenFields struct {
	ContentType string
	Previous    *Token
	Container   bool
	Tokenizer   *Context
}

// tokenizerCost is the budget units one createTokenizer call costs.
const tokenizerCost = 50

// createTokenizer is createTokenizer(parser, initialize, from).
func createTokenizer(parser *Parser, initialize *Construct, from *Point) *Context {
	// create-tokenizer takes only line, column and offset from `from`: the child
	// tokenizer's own chunk array starts at index 0, so its buffer index must too.
	point := Point{BufferIndex: -1, Index: 0, Line: 1, Column: 1, Offset: 0}
	if from != nil {
		point.Line = from.Line
		if point.Line == 0 {
			point.Line = 1
		}
		point.Column = from.Column
		if point.Column == 0 {
			point.Column = 1
		}
		point.Offset = from.Offset
	}
	columnStart := map[int]int{}
	var resolveAllConstructs []*Construct
	var chunks []Chunk
	var stack []*Token
	var state State
	var consumed bool

	// Building a tokenizer allocates its closures: a document of many small
	// blocks creates thousands, so each counts as work against the budget.
	parser.charge(tokenizerCost)
	c := &Context{Parser: parser, Previous: Null, ContainerState: &ContainerState{}}
	e := &Effects{c: c}

	var main func()
	var step func(code Code)
	var consume func(code Code)
	var enter func(typ string, fields *TokenFields) *Token
	var exit func() *Token
	var addResult func(construct *Construct, from int)
	var accountForPotentialSkip func()

	// store is store(): the state to restore when a construct fails.
	store := func() *saved {
		// The open tokens are copied on every attempt, so a document nested n deep
		// copies n tokens per construct it tries: quadratic overall.
		parser.charge(len(stack) >> 5)
		return &saved{
			point:            point,
			previous:         c.Previous,
			currentConstruct: c.CurrentConstruct,
			eventsLen:        len(c.Events),
			stack:            append([]*Token(nil), stack...),
		}
	}
	restore := func(s *saved) {
		point = s.point
		c.Previous = s.previous
		c.CurrentConstruct = s.currentConstruct
		c.Events = c.Events[:s.eventsLen]
		stack = s.stack
		accountForPotentialSkip()
	}

	consume = func(code Code) {
		if MarkdownLineEnding(code) {
			point.Line++
			point.Column = 1
			if code == CRLF {
				point.Offset += 2
			} else {
				point.Offset++
			}
			accountForPotentialSkip()
		} else if code != Null && code != VirtualSpace {
			// A virtual space is a tab's expansion: the preprocessor already moved
			// the column past it, so consuming it moves nothing.
			point.Column++
			point.Offset++
		}

		if point.BufferIndex < 0 {
			point.Index++
		} else {
			point.BufferIndex++
			if point.Index < len(chunks) && point.BufferIndex == len(chunks[point.Index].Text) {
				point.BufferIndex = -1
				point.Index++
			}
		}

		c.Previous = code
		consumed = true
	}

	enter = func(typ string, fields *TokenFields) *Token {
		token := &Token{Type: typ}
		if fields != nil {
			token.ContentType = fields.ContentType
			token.Previous = fields.Previous
			token.Container = fields.Container
			token.Tokenizer = fields.Tokenizer
		}
		token.Start = c.now()
		c.Events = append(c.Events, Event{Kind: EnterEvent, Token: token, Context: c})
		stack = append(stack, token)
		return token
	}

	exit = func() *Token {
		if len(stack) == 0 {
			panic("micromark: exit with an empty stack")
		}
		token := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		token.End = c.now()
		c.Events = append(c.Events, Event{Kind: ExitEvent, Token: token, Context: c})
		return token
	}

	addResult = func(construct *Construct, from int) {
		if construct.ResolveAll != nil && !containsConstruct(resolveAllConstructs, construct) {
			resolveAllConstructs = append(resolveAllConstructs, construct)
		}
		if construct.Resolve != nil {
			// The resolver gets its own copy of the construct's events, as
			// JavaScript's events.slice(from) does: it may splice them in place.
			c.Events = spliceEvents(c, c.Events, from, len(c.Events)-from, construct.Resolve(copyEvents(c.Events[from:]), c))
		}
		if construct.ResolveTo != nil {
			c.Events = construct.ResolveTo(c.Events, c)
		}
	}

	// constructFactory is constructFactory: the hook effects.attempt/check/
	// interrupt return.
	attemptImpl := func(target any, retState State, bogusState State, interrupt bool, check bool) State {
		var listOfConstructs []*Construct
		constructIndex := 0
		var currentConstruct *Construct
		var info *saved

		var handleListOfConstructs func(list []*Construct) State
		var handleConstruct func(construct *Construct) State
		var ok State
		var nok State

		var table ConstructTable
		switch value := target.(type) {
		case *Construct:
			listOfConstructs = []*Construct{value}
		case []*Construct:
			listOfConstructs = value
		case ConstructTable:
			table = value
		default:
			panic("micromark: attempt with a non-construct")
		}

		handleListOfConstructs = func(list []*Construct) State {
			listOfConstructs = list
			constructIndex = 0
			if len(list) == 0 {
				return bogusState
			}
			return handleConstruct(list[constructIndex])
		}

		handleConstruct = func(construct *Construct) State {
			return func(code Code) State {
				info = store()
				currentConstruct = construct
				if !construct.Partial {
					c.CurrentConstruct = construct
				}
				if construct.Name != "" && c.Parser.Constructs.Disabled(construct.Name) {
					return nok(code)
				}
				this := c
				if interrupt {
					shadow := *c
					shadow.Interrupt = true
					shadow.origin = c
					this = &shadow
				}
				return construct.Tokenize(this, e, ok, nok)(code)
			}
		}

		ok = func(code Code) State {
			consumed = true
			if check {
				restore(info)
			} else {
				addResult(currentConstruct, info.eventsLen)
			}
			return retState
		}

		nok = func(code Code) State {
			consumed = true
			restore(info)
			constructIndex++
			if constructIndex < len(listOfConstructs) {
				return handleConstruct(listOfConstructs[constructIndex])
			}
			if bogusState == nil {
				panic(fmt.Sprintf("micromark: construct %q failed at code %d with no fallback state", currentConstruct.Name, code))
			}
			return bogusState
		}

		if table != nil {
			return func(code Code) State {
				var list []*Construct
				if code != Null {
					if left, present := table[code]; present {
						list = append(list, left...)
					}
					if all, present := table[Null]; present {
						list = append(list, all...)
					}
				}
				return handleListOfConstructs(list)(code)
			}
		}
		return handleListOfConstructs(listOfConstructs)
	}
	e.attempt = attemptImpl

	step = func(code Code) {
		parser.charge(1)
		consumed = false
		if state == nil {
			panic(fmt.Sprintf("micromark: no state at point %+v code %d", point, code))
		}
		state = state(code)
	}

	var lastPoint Point
	spins := 0
	main = func() {
		for point.Index < len(chunks) {
			if point == lastPoint {
				spins++
				if spins > 200 {
					panic(fmt.Sprintf("micromark: main stalled at point %+v, %d chunks", point, len(chunks)))
				}
			} else {
				spins = 0
				lastPoint = point
			}
			chunk := chunks[point.Index]

			if chunk.Text != nil {
				if point.BufferIndex >= len(chunk.Text) {
					point.BufferIndex = -1
					point.Index++
					continue
				}
				chunkIndex := point.Index
				if point.BufferIndex < 0 {
					point.BufferIndex = 0
				}
				for point.Index == chunkIndex && point.BufferIndex < len(chunk.Text) {
					step(Code(chunk.Text[point.BufferIndex]))
				}
			} else {
				step(chunk.Code)
			}
		}
	}

	accountForPotentialSkip = func() {
		if start, present := columnStart[point.Line]; present && point.Column < 2 {
			point.Column = start
			point.Offset += start - 1
		}
	}

	c.now = func() Point { return point }
	c.defineSkip = func(value Point) {
		columnStart[value.Line] = value.Column
		accountForPotentialSkip()
	}
	c.sliceStream = func(token *Token) []Chunk { return sliceChunks(chunks, token) }
	c.sliceSerialize = func(token *Token, expandTabs bool) []uint16 {
		return serializeChunks(sliceChunks(chunks, token), expandTabs)
	}
	c.write = func(slice []Chunk) []Event {
		chunks = pushChunks(chunks, slice)
		main()

		if len(chunks) == 0 || chunks[len(chunks)-1].Text != nil || chunks[len(chunks)-1].Code != Null {
			return nil
		}
		addResult(initialize, 0)

		c.Events = resolveAll(resolveAllConstructs, c.Events, c)
		return c.Events
	}
	c.consume = consume
	c.enter = enter
	c.exit = exit
	c.state = func() State { return state }

	state = initialize.Tokenize(c, e, nil, nil)
	if state == nil {
		panic("micromark: initializer returned no state")
	}
	if initialize.ResolveAll != nil {
		resolveAllConstructs = append(resolveAllConstructs, initialize)
	}
	_ = consumed

	accountForPotentialSkip()
	return c
}

// pushChunks is micromark-util-chunked's push.
func pushChunks(list []Chunk, items []Chunk) []Chunk {
	// A zero-length text chunk would stall main() (its inner loop cannot run and
	// the index cannot advance), so it is kept out of the stream; a token never
	// starts or ends inside a chunk it does not cover.
	for _, item := range items {
		if item.Text != nil && len(item.Text) == 0 {
			continue
		}
		list = append(list, item)
	}
	return list
}

// saved is store()'s snapshot.
type saved struct {
	point            Point
	previous         Code
	currentConstruct *Construct
	eventsLen        int
	stack            []*Token
}

// containsConstruct is Array.prototype.includes for constructs.
func containsConstruct(list []*Construct, construct *Construct) bool {
	for _, entry := range list {
		if entry == construct {
			return true
		}
	}
	return false
}

// spliceEvents is micromark-util-chunked's splice for events: it edits the list
// in place, as the JavaScript array is, and returns the (possibly regrown)
// list. items must not alias list; callers pass a fresh slice or a copy.
//
// A copy of the whole list per call is quadratic in the number of constructs
// (addResult splices after every construct), so the common cases move only the
// tail.
func spliceEvents(c *Context, list []Event, start int, remove int, items []Event) []Event {
	end := len(list)
	if start < 0 {
		if -start > end {
			start = 0
		} else {
			start = end + start
		}
	} else if start > end {
		start = end
	}
	if remove < 0 {
		remove = 0
	}
	if remove > end-start {
		remove = end - start
	}
	delta := len(items) - remove
	// The tail moves when the length changes: charge it to the parse's budget.
	if delta != 0 {
		c.Parser.charge((end-start)>>8 + len(items)>>4)
	}
	switch {
	case delta == 0:
		copy(list[start:], items)
	case delta < 0:
		copy(list[start:], items)
		copy(list[start+len(items):], list[start+remove:])
		// Drop the stale tail so its tokens can be collected.
		clear(list[end+delta : end])
		list = list[:end+delta]
	default:
		if end+delta > cap(list) {
			grown := make([]Event, end+delta, (end+delta)*2)
			copy(grown, list[:start])
			copy(grown[start:], items)
			copy(grown[start+len(items):], list[start+remove:])
			return grown
		}
		list = list[:end+delta]
		copy(list[start+len(items):], list[start+remove:end])
		copy(list[start:], items)
	}
	return list
}

// sliceChunks is sliceChunks(chunks, token).
func sliceChunks(chunks []Chunk, token *Token) []Chunk {
	startIndex := token.Start.Index
	startBufferIndex := token.Start.BufferIndex
	endIndex := token.End.Index
	endBufferIndex := token.End.BufferIndex

	if startIndex == endIndex {
		return []Chunk{sliceChunk(chunks[startIndex], startBufferIndex, endBufferIndex)}
	}

	view := append([]Chunk(nil), chunks[startIndex:endIndex]...)
	if startBufferIndex > -1 {
		head := view[0]
		if head.Text != nil {
			view[0] = Chunk{Text: head.Text[startBufferIndex:]}
		} else {
			view = view[1:]
		}
	}
	if endBufferIndex > 0 {
		view = append(view, sliceChunk(chunks[endIndex], 0, endBufferIndex))
	}
	return view
}

// sliceChunk is one chunk's [start, end) window.
func sliceChunk(chunk Chunk, start int, end int) Chunk {
	if chunk.Text == nil {
		return chunk
	}
	return Chunk{Text: chunk.Text[start:end]}
}

// serializeChunks is serializeChunks(chunks, expandTabs).
func serializeChunks(chunks []Chunk, expandTabs bool) []uint16 {
	var result []uint16
	atTab := false
	for _, chunk := range chunks {
		switch {
		case chunk.Text != nil:
			result = append(result, chunk.Text...)
		case chunk.Code == CR:
			result = append(result, '\r')
		case chunk.Code == LF:
			result = append(result, '\n')
		case chunk.Code == CRLF:
			result = append(result, '\r', '\n')
		case chunk.Code == Tab:
			if expandTabs {
				result = append(result, ' ')
			} else {
				result = append(result, '\t')
			}
		case chunk.Code == VirtualSpace:
			if !expandTabs && atTab {
				continue
			}
			result = append(result, ' ')
		default:
			result = append(result, uint16(chunk.Code))
		}
		atTab = chunk.Text == nil && chunk.Code == Tab
	}
	return result
}
