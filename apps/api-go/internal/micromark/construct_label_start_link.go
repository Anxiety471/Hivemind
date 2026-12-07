package micromark

// micromark-core-commonmark/label-start-link.js.

// LabelStartLink is the label (link) start construct.
var LabelStartLink = &Construct{
	Name:       "labelStartLink",
	ResolveAll: LabelEnd.ResolveAll,
	Tokenize:   tokenizeLabelStartLink,
}

func tokenizeLabelStartLink(c *Context, e *Effects, ok State, nok State) State {
	var start, after State

	start = func(code Code) State {
		e.Enter("labelLink", nil)
		e.Enter("labelMarker", nil)
		e.Consume(code)
		e.Exit("labelMarker")
		e.Exit("labelLink")
		return after
	}

	after = func(code Code) State {
		if code == '^' && c.Parser.Constructs.HiddenFootnoteSupport {
			return nok(code)
		}
		return ok(code)
	}

	return start
}
