package micromark

// micromark-factory-label.

// factoryLabel is factoryLabel(effects, ok, nok, type, markerType, stringType)
// called with the tokenizer as `this`: a link or definition label (`[a]`).
func factoryLabel(c *Context, e *Effects, ok State, nok State, typ string, markerType string, stringType string) State {
	size := 0
	seen := false

	var start, atBreak, labelInside, labelEscape State

	start = func(code Code) State {
		e.Enter(typ, nil)
		e.Enter(markerType, nil)
		e.Consume(code)
		e.Exit(markerType)
		e.Enter(stringType, nil)
		return atBreak
	}

	atBreak = func(code Code) State {
		if size > 999 || code == Null || code == '[' || code == ']' && !seen ||
			code == '^' && size == 0 && c.Parser.Constructs.HiddenFootnoteSupport {
			return nok(code)
		}
		if code == ']' {
			e.Exit(stringType)
			e.Enter(markerType, nil)
			e.Consume(code)
			e.Exit(markerType)
			e.Exit(typ)
			return ok
		}
		if MarkdownLineEnding(code) {
			e.Enter("lineEnding", nil)
			e.Consume(code)
			e.Exit("lineEnding")
			return atBreak
		}
		e.Enter("chunkString", &TokenFields{ContentType: "string"})
		return labelInside(code)
	}

	labelInside = func(code Code) State {
		if code == Null || code == '[' || code == ']' || MarkdownLineEnding(code) || postIncrement(&size) > 999 {
			e.Exit("chunkString")
			return atBreak(code)
		}
		e.Consume(code)
		if !seen {
			seen = !MarkdownSpace(code)
		}
		if code == '\\' {
			return labelEscape
		}
		return labelInside
	}

	labelEscape = func(code Code) State {
		if code == '[' || code == '\\' || code == ']' {
			e.Consume(code)
			size++
			return labelInside
		}
		return labelInside(code)
	}

	return start
}

// postIncrement is JavaScript's `value++`: the old value, with value bumped.
func postIncrement(value *int) int {
	old := *value
	*value++
	return old
}
