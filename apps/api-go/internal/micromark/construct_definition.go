package micromark

// micromark-core-commonmark/definition.js.

// Definition is the definition construct (`[a]: b "c"`).
var Definition = &Construct{Name: "definition", Tokenize: tokenizeDefinition}

var titleBefore = &Construct{Partial: true, Tokenize: tokenizeTitleBefore}

func tokenizeDefinition(c *Context, e *Effects, ok State, nok State) State {
	var identifier string

	var start, before, labelAfter, markerAfter, destinationBefore, destinationAfter, after, afterWhitespace State

	start = func(code Code) State {
		e.Enter("definition", nil)
		return before(code)
	}

	before = func(code Code) State {
		return factoryLabel(c, e, labelAfter, nok, "definitionLabel", "definitionLabelMarker", "definitionLabelString")(code)
	}

	labelAfter = func(code Code) State {
		events := c.EventList()
		units := c.SliceSerialize(events[len(events)-1].Token, false)
		identifier = NormalizeIdentifier(String(units[1 : len(units)-1]))
		if code == ':' {
			e.Enter("definitionMarker", nil)
			e.Consume(code)
			e.Exit("definitionMarker")
			return markerAfter
		}
		return nok(code)
	}

	markerAfter = func(code Code) State {
		if MarkdownLineEndingOrSpace(code) {
			return factoryWhitespace(e, destinationBefore)(code)
		}
		return destinationBefore(code)
	}

	destinationBefore = func(code Code) State {
		return factoryDestination(c, e, destinationAfter, nok, "definitionDestination", "definitionDestinationLiteral", "definitionDestinationLiteralMarker", "definitionDestinationRaw", "definitionDestinationString", 0)(code)
	}

	destinationAfter = func(code Code) State {
		return e.Attempt(titleBefore, after, after)(code)
	}

	after = func(code Code) State {
		if MarkdownSpace(code) {
			return factorySpace(e, afterWhitespace, "whitespace", 0)(code)
		}
		return afterWhitespace(code)
	}

	afterWhitespace = func(code Code) State {
		if code == Null || MarkdownLineEnding(code) {
			e.Exit("definition")
			c.Parser.Defined = append(c.Parser.Defined, identifier)
			return ok(code)
		}
		return nok(code)
	}

	return start
}

func tokenizeTitleBefore(c *Context, e *Effects, ok State, nok State) State {
	var titleBeforeState, beforeMarker, titleAfter, titleAfterOptionalWhitespace State

	titleBeforeState = func(code Code) State {
		if MarkdownLineEndingOrSpace(code) {
			return factoryWhitespace(e, beforeMarker)(code)
		}
		return nok(code)
	}

	beforeMarker = func(code Code) State {
		return factoryTitle(c, e, titleAfter, nok, "definitionTitle", "definitionTitleMarker", "definitionTitleString")(code)
	}

	titleAfter = func(code Code) State {
		if MarkdownSpace(code) {
			return factorySpace(e, titleAfterOptionalWhitespace, "whitespace", 0)(code)
		}
		return titleAfterOptionalWhitespace(code)
	}

	titleAfterOptionalWhitespace = func(code Code) State {
		if code == Null || MarkdownLineEnding(code) {
			return ok(code)
		}
		return nok(code)
	}

	return titleBeforeState
}
