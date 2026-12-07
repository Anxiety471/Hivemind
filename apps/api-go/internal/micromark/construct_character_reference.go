package micromark

// micromark-core-commonmark/character-reference.js.

// CharacterReference is the character reference construct (`&amp;`, `&#35;`).
var CharacterReference = &Construct{Name: "characterReference", Tokenize: tokenizeCharacterReference}

func tokenizeCharacterReference(c *Context, e *Effects, ok State, nok State) State {
	size := 0
	max := 0
	var test func(code Code) bool
	named := false

	var start, open, numeric, value State

	start = func(code Code) State {
		e.Enter("characterReference", nil)
		e.Enter("characterReferenceMarker", nil)
		e.Consume(code)
		e.Exit("characterReferenceMarker")
		return open
	}

	open = func(code Code) State {
		if code == '#' {
			e.Enter("characterReferenceMarkerNumeric", nil)
			e.Consume(code)
			e.Exit("characterReferenceMarkerNumeric")
			return numeric
		}
		e.Enter("characterReferenceValue", nil)
		max = 31
		test = AsciiAlphanumeric
		named = true
		return value(code)
	}

	numeric = func(code Code) State {
		if code == 'X' || code == 'x' {
			e.Enter("characterReferenceMarkerHexadecimal", nil)
			e.Consume(code)
			e.Exit("characterReferenceMarkerHexadecimal")
			e.Enter("characterReferenceValue", nil)
			max = 6
			test = AsciiHexDigit
			return value
		}
		e.Enter("characterReferenceValue", nil)
		max = 7
		test = AsciiDigit
		return value(code)
	}

	value = func(code Code) State {
		if code == ';' && size != 0 {
			token := e.Exit("characterReferenceValue")
			if named {
				if _, found := DecodeNamedCharacterReference(String(c.SliceSerialize(token, false))); !found {
					return nok(code)
				}
			}
			e.Enter("characterReferenceMarker", nil)
			e.Consume(code)
			e.Exit("characterReferenceMarker")
			e.Exit("characterReference")
			return ok
		}
		if test(code) {
			previous := size
			size++
			if previous < max {
				e.Consume(code)
				return value
			}
		}
		return nok(code)
	}

	return start
}
