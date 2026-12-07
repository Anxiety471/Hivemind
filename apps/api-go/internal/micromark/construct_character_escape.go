package micromark

// micromark-core-commonmark/character-escape.js.

// CharacterEscape is the character escape construct (`\*`).
var CharacterEscape = &Construct{Name: "characterEscape", Tokenize: tokenizeCharacterEscape}

func tokenizeCharacterEscape(c *Context, e *Effects, ok State, nok State) State {
	var start, inside State

	start = func(code Code) State {
		e.Enter("characterEscape", nil)
		e.Enter("escapeMarker", nil)
		e.Consume(code)
		e.Exit("escapeMarker")
		return inside
	}

	inside = func(code Code) State {
		if AsciiPunctuation(code) {
			e.Enter("characterEscapeValue", nil)
			e.Consume(code)
			e.Exit("characterEscapeValue")
			e.Exit("characterEscape")
			return ok
		}
		return nok(code)
	}

	return start
}
