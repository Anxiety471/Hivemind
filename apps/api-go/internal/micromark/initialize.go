package micromark

// micromark/lib/initialize/*: the four initializers (document, flow, content,
// text/string) that start a tokenizer at each layer.

// ContentInitializer is initialize/content.js's content.
var ContentInitializer = &Construct{Tokenize: initializeContent}

// DocumentInitializer is initialize/document.js's document.
var DocumentInitializer = &Construct{Tokenize: initializeDocument}

// FlowInitializer is initialize/flow.js's flow.
var FlowInitializer = &Construct{Tokenize: initializeFlow}

// StringInitializer is initialize/text.js's string.
var StringInitializer = &Construct{Tokenize: initializeFactory("string"), ResolveAll: createResolver(nil)}

// TextInitializer is initialize/text.js's text.
var TextInitializer = &Construct{Tokenize: initializeFactory("text"), ResolveAll: createResolver(resolveAllLineSuffixes)}

// TextResolver is initialize/text.js's resolver, the inside-span resolve-all
// that merges adjacent data tokens.
var TextResolver = &Construct{ResolveAll: createResolver(nil)}

func initializeContent(c *Context, e *Effects, ok State, nok State) State {
	var previous *Token

	var data State
	var lineStart State
	var paragraphInitial State
	var afterContentStartConstruct State
	var contentStart State

	afterContentStartConstruct = func(code Code) State {
		if code == Null {
			e.Consume(code)
			return nil
		}
		e.Enter("lineEnding", nil)
		e.Consume(code)
		e.Exit("lineEnding")
		return factorySpace(e, contentStart, "linePrefix", 0)
	}

	paragraphInitial = func(code Code) State {
		e.Enter("paragraph", nil)
		return lineStart(code)
	}

	lineStart = func(code Code) State {
		token := e.Enter("chunkText", &TokenFields{ContentType: "text", Previous: previous})
		if previous != nil {
			previous.Next = token
		}
		previous = token
		return data(code)
	}

	data = func(code Code) State {
		if code == Null {
			e.Exit("chunkText")
			e.Exit("paragraph")
			e.Consume(code)
			return nil
		}
		if MarkdownLineEnding(code) {
			e.Consume(code)
			e.Exit("chunkText")
			return lineStart
		}
		e.Consume(code)
		return data
	}

	// The attempt is built after the states exist: JavaScript's function
	// declarations hoist, Go's assignments do not.
	contentStart = e.Attempt(c.Parser.Constructs.ContentInitial, afterContentStartConstruct, paragraphInitial)
	return contentStart
}

func initializeDocument(c *Context, e *Effects, ok State, nok State) State {
	var stack []containerFrame
	continued := 0
	var childFlow *Context
	var childToken *Token
	var lineStartOffset int

	var start State
	var documentContinue State
	var checkNewContainers State
	var thereIsANewContainer State
	var thereIsNoNewContainer State
	var documentContinued State
	var containerContinue State
	var flowStart State
	var flowContinue State
	var exitContainers func(size int)
	var closeFlow func()
	var writeToChild func(token *Token, endOfFile bool)

	containerConstruct := &Construct{Tokenize: tokenizeContainer}

	exitContainers = func(size int) {
		index := len(stack)
		for index > size {
			index--
			entry := stack[index]
			c.ContainerState = entry.state
			entry.construct.Exit(c, e)
		}
		stack = stack[:size]
	}

	closeFlow = func() {
		childFlow.Write([]Chunk{eof})
		childToken = nil
		childFlow = nil
		c.ContainerState.CloseFlow = false
	}

	writeToChild = func(token *Token, endOfFile bool) {
		stream := c.SliceStream(token)
		if endOfFile {
			stream = append(stream, eof)
		}
		token.Previous = childToken
		if childToken != nil {
			childToken.Next = token
		}
		childToken = token
		childFlow.DefineSkip(token.Start)
		childFlow.Write(stream)
		if c.Parser.Lazy[token.Start.Line] {
			// Looking for the open token of this line walks the whole flow back, so a
			// lazy line after n others costs n: quadratic in the lines of a paragraph.
			index := len(childFlow.Events)
			for index > 0 {
				index--
				event := childFlow.Events[index]
				if event.Token.Start.Offset < lineStartOffset &&
					(event.Token.End == (Point{}) || event.Token.End.Offset > lineStartOffset) {
					c.Parser.charge((len(childFlow.Events) - index) >> 2)
					return
				}
			}
			c.Parser.charge(len(childFlow.Events) >> 2)
			indexBeforeExits := len(c.Events)
			indexBeforeFlow := indexBeforeExits
			seen := false
			var point Point
			for indexBeforeFlow > 0 {
				indexBeforeFlow--
				event := c.Events[indexBeforeFlow]
				if event.Kind == ExitEvent && event.Token.Type == "chunkFlow" {
					if seen {
						point = event.Token.End
						break
					}
					seen = true
				}
			}
			exitContainers(continued)
			index = indexBeforeExits
			for index < len(c.Events) {
				c.Events[index].Token.End = point
				index++
			}
			c.Events = spliceEvents(c, c.Events, indexBeforeFlow+1, 0, copyEvents(c.Events[indexBeforeExits:]))
			c.Events = c.Events[:index]
		}
	}

	start = func(code Code) State {
		if continued < len(stack) {
			item := stack[continued]
			c.ContainerState = item.state
			return e.Attempt(item.construct.Continuation, documentContinue, checkNewContainers)(code)
		}
		return checkNewContainers(code)
	}

	documentContinue = func(code Code) State {
		continued++
		if c.ContainerState.CloseFlow {
			c.ContainerState.CloseFlow = false
			if childFlow != nil {
				closeFlow()
			}
			indexBeforeExits := len(c.Events)
			indexBeforeFlow := indexBeforeExits
			var point Point
			for indexBeforeFlow > 0 {
				indexBeforeFlow--
				event := c.Events[indexBeforeFlow]
				if event.Kind == ExitEvent && event.Token.Type == "chunkFlow" {
					point = event.Token.End
					break
				}
			}
			exitContainers(continued)
			index := indexBeforeExits
			for index < len(c.Events) {
				c.Events[index].Token.End = point
				index++
			}
			c.Events = spliceEvents(c, c.Events, indexBeforeFlow+1, 0, copyEvents(c.Events[indexBeforeExits:]))
			c.Events = c.Events[:index]
			return checkNewContainers(code)
		}
		return start(code)
	}

	checkNewContainers = func(code Code) State {
		if continued == len(stack) {
			if childFlow == nil {
				return documentContinued(code)
			}
			if childFlow.CurrentConstruct != nil && childFlow.CurrentConstruct.Concrete {
				return flowStart(code)
			}
			c.Interrupt = childFlow.CurrentConstruct != nil && !childFlow.GfmTableDynamicInterruptHack
		}
		c.ContainerState = &ContainerState{}
		return e.Check(containerConstruct, thereIsANewContainer, thereIsNoNewContainer)(code)
	}

	thereIsANewContainer = func(code Code) State {
		if childFlow != nil {
			closeFlow()
		}
		exitContainers(continued)
		return documentContinued(code)
	}

	thereIsNoNewContainer = func(code Code) State {
		c.Parser.Lazy[c.Now().Line] = continued != len(stack)
		lineStartOffset = c.Now().Offset
		return flowStart(code)
	}

	documentContinued = func(code Code) State {
		c.ContainerState = &ContainerState{}
		return e.Attempt(containerConstruct, containerContinue, flowStart)(code)
	}

	containerContinue = func(code Code) State {
		continued++
		stack = append(stack, containerFrame{construct: c.CurrentConstruct, state: c.ContainerState})
		return documentContinued(code)
	}

	flowStart = func(code Code) State {
		if code == Null {
			if childFlow != nil {
				closeFlow()
			}
			exitContainers(0)
			e.Consume(code)
			return nil
		}
		if childFlow == nil {
			childFlow = c.Parser.Flow(c.Now())
		}
		e.Enter("chunkFlow", &TokenFields{Tokenizer: childFlow, ContentType: "flow", Previous: childToken})
		return flowContinue(code)
	}

	flowContinue = func(code Code) State {
		if code == Null {
			writeToChild(e.Exit("chunkFlow"), true)
			exitContainers(0)
			e.Consume(code)
			return nil
		}
		if MarkdownLineEnding(code) {
			e.Consume(code)
			writeToChild(e.Exit("chunkFlow"), false)
			continued = 0
			c.Interrupt = false
			return start
		}
		e.Consume(code)
		return flowContinue
	}

	return start
}

// containerFrame is one entry of the document tokenizer's container stack: the
// construct and the container state it continues (shared, as the TypeScript's
// stack holds the same object).
type containerFrame struct {
	construct *Construct
	state     *ContainerState
}

func tokenizeContainer(c *Context, e *Effects, ok State, nok State) State {
	limit := 0
	if !c.Parser.Constructs.Disabled("codeIndented") {
		limit = 4
	}
	return factorySpace(e, e.Attempt(c.Parser.Constructs.Document, ok, nok), "linePrefix", limit)
}

func initializeFlow(c *Context, e *Effects, ok State, nok State) State {
	var initial State
	var atBlankEnding State
	var afterConstruct State

	atBlankEnding = func(code Code) State {
		if code == Null {
			e.Consume(code)
			return nil
		}
		e.Enter("lineEndingBlank", nil)
		e.Consume(code)
		e.Exit("lineEndingBlank")
		c.CurrentConstruct = nil
		return initial
	}

	afterConstruct = func(code Code) State {
		if code == Null {
			e.Consume(code)
			return nil
		}
		e.Enter("lineEnding", nil)
		e.Consume(code)
		e.Exit("lineEnding")
		c.CurrentConstruct = nil
		return initial
	}

	initial = e.Attempt(BlankLine, atBlankEnding,
		e.Attempt(c.Parser.Constructs.FlowInitial, afterConstruct,
			factorySpace(e,
				e.Attempt(c.Parser.Constructs.Flow, afterConstruct,
					e.Attempt(ContentConstruct, afterConstruct)), "linePrefix", 0)))
	return initial
}

func initializeFactory(field string) func(c *Context, e *Effects, ok State, nok State) State {
	return func(c *Context, e *Effects, ok State, nok State) State {
		constructs := c.Parser.Constructs.String
		if field == "text" {
			constructs = c.Parser.Constructs.Text
		}
		var text State
		var start State
		var notText State
		var data State

		start = func(code Code) State {
			if atBreak(c, constructs, code) {
				return text(code)
			}
			return notText(code)
		}

		notText = func(code Code) State {
			if code == Null {
				e.Consume(code)
				return nil
			}
			e.Enter("data", nil)
			e.Consume(code)
			return data
		}

		data = func(code Code) State {
			if atBreak(c, constructs, code) {
				e.Exit("data")
				return text(code)
			}
			e.Consume(code)
			return data
		}

		text = e.Attempt(constructs, start, notText)
		return start
	}
}

// atBreak is initialize/text.js's atBreak.
func atBreak(c *Context, constructs ConstructTable, code Code) bool {
	if code == Null {
		return true
	}
	list := constructs[code]
	for _, item := range list {
		if item.Previous == nil || item.Previous(c, c.Previous) {
			return true
		}
	}
	return false
}

// createResolver is initialize/text.js's createResolver.
func createResolver(extraResolver func(events []Event, c *Context) []Event) func(events []Event, c *Context) []Event {
	return func(events []Event, c *Context) []Event {
		// Adjacent data tokens merge into the first one. The TypeScript splices
		// each run out of the array; compacting in one pass gives the same
		// events without moving the tail once per run.
		write := 0
		for index := 0; index < len(events); {
			if events[index].Token.Type == "data" {
				enter := index
				run := index + 2
				for run < len(events) && events[run].Token.Type == "data" {
					run++
				}
				if run != enter+2 {
					events[enter].Token.End = events[run-1].Token.End
				}
				events[write] = events[enter]
				events[write+1] = events[enter+1]
				write += 2
				index = run
				continue
			}
			events[write] = events[index]
			write++
			index++
		}
		clear(events[write:])
		events = events[:write]
		if extraResolver != nil {
			return extraResolver(events, c)
		}
		return events
	}
}

// resolveAllLineSuffixes is initialize/text.js's resolveAllLineSuffixes: a
// trailing run of spaces in a line becomes a lineSuffix (or hardBreakTrailing).
func resolveAllLineSuffixes(events []Event, c *Context) []Event {
	eventIndex := 0
	for eventIndex++; eventIndex <= len(events); eventIndex++ {
		if (eventIndex == len(events) || events[eventIndex].Token.Type == "lineEnding") &&
			events[eventIndex-1].Token.Type == "data" {
			data := events[eventIndex-1].Token
			chunks := c.SliceStream(data)
			index := len(chunks)
			bufferIndex := -1
			size := 0
			tabs := false

			for index > 0 {
				index--
				chunk := chunks[index]
				if chunk.Text != nil {
					bufferIndex = len(chunk.Text)
					for bufferIndex > 0 && chunk.Text[bufferIndex-1] == ' ' {
						size++
						bufferIndex--
					}
					if bufferIndex != 0 {
						break
					}
					bufferIndex = -1
				} else if chunk.Code == Tab {
					tabs = true
					size++
				} else if chunk.Code == VirtualSpace {
				} else {
					index++
					break
				}
			}

			if c.ContentTypeTextTrailing && eventIndex == len(events) {
				size = 0
			}

			if size != 0 {
				tokenType := "hardBreakTrailing"
				if eventIndex == len(events) || tabs || size < 2 {
					tokenType = "lineSuffix"
				}
				startIndex := index
				startBufferIndex := bufferIndex
				if startIndex == 0 {
					startBufferIndex += data.Start.BufferIndex
				}
				token := &Token{
					Type: tokenType,
					Start: Point{
						BufferIndex: startBufferIndex,
						Index:       data.Start.Index + index,
						Line:        data.End.Line,
						Column:      data.End.Column - size,
						Offset:      data.End.Offset - size,
					},
					End: data.End,
				}
				data.End = token.Start
				if data.Start.Offset == data.End.Offset {
					data.Type = token.Type
					data.Start = token.Start
					data.End = token.End
				} else {
					events = spliceEvents(c, events, eventIndex, 0, []Event{
						{Kind: EnterEvent, Token: token, Context: c},
						{Kind: ExitEvent, Token: token, Context: c},
					})
					eventIndex += 2
				}
			}
			eventIndex++
		}
	}
	return events
}
