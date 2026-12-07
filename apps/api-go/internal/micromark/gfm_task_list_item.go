package micromark

// micromark-extension-gfm-task-list-item: lib/syntax.js.

var tasklistCheck = &Construct{Name: "tasklistCheck", Tokenize: tokenizeTasklistCheck}

// spaceThenNonSpace is the anonymous construct the check runs after `[x]`.
var spaceThenNonSpace = &Construct{Tokenize: tokenizeSpaceThenNonSpace}

func gfmTaskListItemExtension() *Extension {
	return &Extension{Text: ConstructTable{'[': {tasklistCheck}}}
}

func tokenizeTasklistCheck(c *Context, e *Effects, ok State, nok State) State {
	var open, inside, close, after State

	open = func(code Code) State {
		if
		// Exit if there's stuff before.
		c.Previous != Null ||
			// Exit if not in the first content that is the first child of a list
			// item.
			!c.GfmTasklistFirstContentOfListItem {
			return nok(code)
		}
		e.Enter("taskListCheck", nil)
		e.Enter("taskListCheckMarker", nil)
		e.Consume(code)
		e.Exit("taskListCheckMarker")
		return inside
	}

	inside = func(code Code) State {
		// Currently we match how GH works in files.
		// To match how GH works in comments, use `markdownSpace` (`[\t ]`) instead
		// of `markdownLineEndingOrSpace` (`[\t\n\r ]`).
		if MarkdownLineEndingOrSpace(code) {
			e.Enter("taskListCheckValueUnchecked", nil)
			e.Consume(code)
			e.Exit("taskListCheckValueUnchecked")
			return close
		}
		if code == 'X' || code == 'x' {
			e.Enter("taskListCheckValueChecked", nil)
			e.Consume(code)
			e.Exit("taskListCheckValueChecked")
			return close
		}
		return nok(code)
	}

	close = func(code Code) State {
		if code == ']' {
			e.Enter("taskListCheckMarker", nil)
			e.Consume(code)
			e.Exit("taskListCheckMarker")
			e.Exit("taskListCheck")
			return after
		}
		return nok(code)
	}

	after = func(code Code) State {
		// EOL in paragraph means there must be something else after it.
		if MarkdownLineEnding(code) {
			return ok(code)
		}

		// Space or tab?
		// Check what comes after.
		if MarkdownSpace(code) {
			return e.Check(spaceThenNonSpace, ok, nok)(code)
		}

		// EOF, or non-whitespace, both wrong.
		return nok(code)
	}

	return open
}

func tokenizeSpaceThenNonSpace(c *Context, e *Effects, ok State, nok State) State {
	var after State

	after = func(code Code) State {
		// EOF means there was nothing, so bad.
		// EOL means there's content after it, so good.
		// Impossible to have more spaces.
		// Anything else is good.
		if code == Null {
			return nok(code)
		}
		return ok(code)
	}

	return factorySpace(e, after, "whitespace", 0)
}
