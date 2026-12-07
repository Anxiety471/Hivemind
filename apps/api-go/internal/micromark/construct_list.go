package micromark

// micromark-core-commonmark/list.js.

// List is the list construct.
var List = &Construct{
	Exit:     tokenizeListEnd,
	Name:     "list",
	Tokenize: tokenizeListStart,
}

// The continuation refers back to List, so it is set here to avoid an
// initialization cycle.
func init() {
	List.Continuation = &Construct{Tokenize: tokenizeListContinuation}
}

var listItemPrefixWhitespaceConstruct = &Construct{Partial: true, Tokenize: tokenizeListItemPrefixWhitespace}

var indentConstruct = &Construct{Partial: true, Tokenize: tokenizeIndent}

func tokenizeListStart(c *Context, e *Effects, ok State, nok State) State {
	initialSize := 0
	if len(c.Events) > 0 {
		tail := c.Events[len(c.Events)-1]
		if tail.Token.Type == "linePrefix" {
			initialSize = len(tail.Context.SliceSerialize(tail.Token, true))
		}
	}
	size := 0

	var start, inside, atMarker, onBlank, otherPrefix, endOfPrefix State

	start = func(code Code) State {
		kind := c.ContainerState.Type
		if kind == "" {
			if code == '*' || code == '+' || code == '-' {
				kind = "listUnordered"
			} else {
				kind = "listOrdered"
			}
		}
		var valid bool
		if kind == "listUnordered" {
			valid = c.ContainerState.Marker == 0 || code == c.ContainerState.Marker
		} else {
			valid = AsciiDigit(code)
		}
		if valid {
			if c.ContainerState.Type == "" {
				c.ContainerState.Type = kind
				e.Enter(kind, &TokenFields{Container: true})
			}
			if kind == "listUnordered" {
				e.Enter("listItemPrefix", nil)
				if code == '*' || code == '-' {
					return e.Check(ThematicBreak, nok, atMarker)(code)
				}
				return atMarker(code)
			}
			if !c.Interrupt || code == '1' {
				e.Enter("listItemPrefix", nil)
				e.Enter("listItemValue", nil)
				return inside(code)
			}
		}
		return nok(code)
	}

	inside = func(code Code) State {
		if AsciiDigit(code) {
			size++
			if size < 10 {
				e.Consume(code)
				return inside
			}
		}
		var markerOk bool
		if c.ContainerState.Marker != 0 {
			markerOk = code == c.ContainerState.Marker
		} else {
			markerOk = code == ')' || code == '.'
		}
		if (!c.Interrupt || size < 2) && markerOk {
			e.Exit("listItemValue")
			return atMarker(code)
		}
		return nok(code)
	}

	atMarker = func(code Code) State {
		e.Enter("listItemMarker", nil)
		e.Consume(code)
		e.Exit("listItemMarker")
		if c.ContainerState.Marker == 0 {
			c.ContainerState.Marker = code
		}
		blank := onBlank
		if c.Interrupt {
			// Can't be empty when interrupting.
			blank = nok
		}
		return e.Check(BlankLine, blank, e.Attempt(listItemPrefixWhitespaceConstruct, endOfPrefix, otherPrefix))
	}

	onBlank = func(code Code) State {
		c.ContainerState.InitialBlankLine = true
		initialSize++
		return endOfPrefix(code)
	}

	otherPrefix = func(code Code) State {
		if MarkdownSpace(code) {
			e.Enter("listItemPrefixWhitespace", nil)
			e.Consume(code)
			e.Exit("listItemPrefixWhitespace")
			return endOfPrefix
		}
		return nok(code)
	}

	endOfPrefix = func(code Code) State {
		c.ContainerState.Size = initialSize + len(c.SliceSerialize(e.Exit("listItemPrefix"), true))
		return ok(code)
	}

	return start
}

func tokenizeListContinuation(c *Context, e *Effects, ok State, nok State) State {
	c.ContainerState.CloseFlow = false

	var onBlank, notBlank, notInCurrentItem State

	onBlank = func(code Code) State {
		c.ContainerState.FurtherBlankLines = c.ContainerState.FurtherBlankLines || c.ContainerState.InitialBlankLine

		// We have a blank line.
		// Still, try to consume at most the items size.
		return factorySpace(e, ok, "listItemIndent", c.ContainerState.Size+1)(code)
	}

	notBlank = func(code Code) State {
		if c.ContainerState.FurtherBlankLines || !MarkdownSpace(code) {
			c.ContainerState.FurtherBlankLines = false
			c.ContainerState.InitialBlankLine = false
			return notInCurrentItem(code)
		}
		c.ContainerState.FurtherBlankLines = false
		c.ContainerState.InitialBlankLine = false
		return e.Attempt(indentConstruct, ok, notInCurrentItem)(code)
	}

	notInCurrentItem = func(code Code) State {
		// While we do continue, we signal that the flow should be closed.
		c.ContainerState.CloseFlow = true
		// As we're closing flow, we're no longer interrupting.
		c.Interrupt = false
		max := 4
		if c.Parser.Constructs.Disabled("codeIndented") {
			max = 0
		}
		return factorySpace(e, e.Attempt(List, ok, nok), "linePrefix", max)(code)
	}

	return e.Check(BlankLine, onBlank, notBlank)
}

func tokenizeIndent(c *Context, e *Effects, ok State, nok State) State {
	var afterPrefix State

	afterPrefix = func(code Code) State {
		if len(c.Events) > 0 {
			tail := c.Events[len(c.Events)-1]
			if tail.Token.Type == "listItemIndent" && len(tail.Context.SliceSerialize(tail.Token, true)) == c.ContainerState.Size {
				return ok(code)
			}
		}
		return nok(code)
	}

	return factorySpace(e, afterPrefix, "listItemIndent", c.ContainerState.Size+1)
}

func tokenizeListEnd(c *Context, e *Effects) {
	e.Exit(c.ContainerState.Type)
}

func tokenizeListItemPrefixWhitespace(c *Context, e *Effects, ok State, nok State) State {
	var afterPrefix State

	afterPrefix = func(code Code) State {
		if !MarkdownSpace(code) && len(c.Events) > 0 && c.Events[len(c.Events)-1].Token.Type == "listItemPrefixWhitespace" {
			return ok(code)
		}
		return nok(code)
	}

	max := 4 + 1
	if c.Parser.Constructs.Disabled("codeIndented") {
		max = 0
	}
	return factorySpace(e, afterPrefix, "listItemPrefixWhitespace", max)
}
