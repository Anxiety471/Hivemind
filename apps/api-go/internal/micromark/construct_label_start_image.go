package micromark

// micromark-core-commonmark/label-start-image.js.

// LabelStartImage is the label (image) start construct.
var LabelStartImage = &Construct{
	Name:       "labelStartImage",
	ResolveAll: LabelEnd.ResolveAll,
	Tokenize:   tokenizeLabelStartImage,
}

func tokenizeLabelStartImage(c *Context, e *Effects, ok State, nok State) State {
	var start, open, after State

	start = func(code Code) State {
		e.Enter("labelImage", nil)
		e.Enter("labelImageMarker", nil)
		e.Consume(code)
		e.Exit("labelImageMarker")
		return open
	}

	open = func(code Code) State {
		if code == '[' {
			e.Enter("labelMarker", nil)
			e.Consume(code)
			e.Exit("labelMarker")
			e.Exit("labelImage")
			return after
		}
		return nok(code)
	}

	after = func(code Code) State {
		if code == '^' && c.Parser.Constructs.HiddenFootnoteSupport {
			return nok(code)
		}
		return ok(code)
	}

	return start
}
