package micromark

// micromark-core-commonmark/html-text.js.

// HTMLText is the HTML (text) construct (`<a b="c">`, `<!-- d -->`).
var HTMLText = &Construct{Name: "htmlText", Tokenize: tokenizeHTMLText}

func tokenizeHTMLText(c *Context, e *Effects, ok State, nok State) State {
	var marker Code
	index := 0
	var returnState State

	var start, open, declarationOpen, commentOpenInside, comment, commentClose, commentEnd State
	var cdataOpenInside, cdata, cdataClose, cdataEnd, declaration, instruction, instructionClose State
	var tagCloseStart, tagClose, tagCloseBetween, tagOpen, tagOpenBetween State
	var tagOpenAttributeName, tagOpenAttributeNameAfter, tagOpenAttributeValueBefore State
	var tagOpenAttributeValueQuoted, tagOpenAttributeValueUnquoted, tagOpenAttributeValueQuotedAfter State
	var end, lineEndingBefore, lineEndingAfter, lineEndingAfterPrefix State

	start = func(code Code) State {
		e.Enter("htmlText", nil)
		e.Enter("htmlTextData", nil)
		e.Consume(code)
		return open
	}

	open = func(code Code) State {
		if code == '!' {
			e.Consume(code)
			return declarationOpen
		}
		if code == '/' {
			e.Consume(code)
			return tagCloseStart
		}
		if code == '?' {
			e.Consume(code)
			return instruction
		}
		if AsciiAlpha(code) {
			e.Consume(code)
			return tagOpen
		}
		return nok(code)
	}

	declarationOpen = func(code Code) State {
		if code == '-' {
			e.Consume(code)
			return commentOpenInside
		}
		if code == '[' {
			e.Consume(code)
			index = 0
			return cdataOpenInside
		}
		if AsciiAlpha(code) {
			e.Consume(code)
			return declaration
		}
		return nok(code)
	}

	commentOpenInside = func(code Code) State {
		if code == '-' {
			e.Consume(code)
			return commentEnd
		}
		return nok(code)
	}

	comment = func(code Code) State {
		if code == Null {
			return nok(code)
		}
		if code == '-' {
			e.Consume(code)
			return commentClose
		}
		if MarkdownLineEnding(code) {
			returnState = comment
			return lineEndingBefore(code)
		}
		e.Consume(code)
		return comment
	}

	commentClose = func(code Code) State {
		if code == '-' {
			e.Consume(code)
			return commentEnd
		}
		return comment(code)
	}

	commentEnd = func(code Code) State {
		if code == '>' {
			return end(code)
		}
		if code == '-' {
			return commentClose(code)
		}
		return comment(code)
	}

	cdataOpenInside = func(code Code) State {
		const value = "CDATA["
		position := index
		index++
		if position < len(value) && code == Code(value[position]) {
			e.Consume(code)
			if index == len(value) {
				return cdata
			}
			return cdataOpenInside
		}
		return nok(code)
	}

	cdata = func(code Code) State {
		if code == Null {
			return nok(code)
		}
		if code == ']' {
			e.Consume(code)
			return cdataClose
		}
		if MarkdownLineEnding(code) {
			returnState = cdata
			return lineEndingBefore(code)
		}
		e.Consume(code)
		return cdata
	}

	cdataClose = func(code Code) State {
		if code == ']' {
			e.Consume(code)
			return cdataEnd
		}
		return cdata(code)
	}

	cdataEnd = func(code Code) State {
		if code == '>' {
			return end(code)
		}
		if code == ']' {
			e.Consume(code)
			return cdataEnd
		}
		return cdata(code)
	}

	declaration = func(code Code) State {
		if code == Null || code == '>' {
			return end(code)
		}
		if MarkdownLineEnding(code) {
			returnState = declaration
			return lineEndingBefore(code)
		}
		e.Consume(code)
		return declaration
	}

	instruction = func(code Code) State {
		if code == Null {
			return nok(code)
		}
		if code == '?' {
			e.Consume(code)
			return instructionClose
		}
		if MarkdownLineEnding(code) {
			returnState = instruction
			return lineEndingBefore(code)
		}
		e.Consume(code)
		return instruction
	}

	instructionClose = func(code Code) State {
		if code == '>' {
			return end(code)
		}
		return instruction(code)
	}

	tagCloseStart = func(code Code) State {
		if AsciiAlpha(code) {
			e.Consume(code)
			return tagClose
		}
		return nok(code)
	}

	tagClose = func(code Code) State {
		if code == '-' || AsciiAlphanumeric(code) {
			e.Consume(code)
			return tagClose
		}
		return tagCloseBetween(code)
	}

	tagCloseBetween = func(code Code) State {
		if MarkdownLineEnding(code) {
			returnState = tagCloseBetween
			return lineEndingBefore(code)
		}
		if MarkdownSpace(code) {
			e.Consume(code)
			return tagCloseBetween
		}
		return end(code)
	}

	tagOpen = func(code Code) State {
		if code == '-' || AsciiAlphanumeric(code) {
			e.Consume(code)
			return tagOpen
		}
		if code == '/' || code == '>' || MarkdownLineEndingOrSpace(code) {
			return tagOpenBetween(code)
		}
		return nok(code)
	}

	tagOpenBetween = func(code Code) State {
		if code == '/' {
			e.Consume(code)
			return end
		}
		if code == ':' || code == '_' || AsciiAlpha(code) {
			e.Consume(code)
			return tagOpenAttributeName
		}
		if MarkdownLineEnding(code) {
			returnState = tagOpenBetween
			return lineEndingBefore(code)
		}
		if MarkdownSpace(code) {
			e.Consume(code)
			return tagOpenBetween
		}
		return end(code)
	}

	tagOpenAttributeName = func(code Code) State {
		if code == '-' || code == '.' || code == ':' || code == '_' || AsciiAlphanumeric(code) {
			e.Consume(code)
			return tagOpenAttributeName
		}
		return tagOpenAttributeNameAfter(code)
	}

	tagOpenAttributeNameAfter = func(code Code) State {
		if code == '=' {
			e.Consume(code)
			return tagOpenAttributeValueBefore
		}
		if MarkdownLineEnding(code) {
			returnState = tagOpenAttributeNameAfter
			return lineEndingBefore(code)
		}
		if MarkdownSpace(code) {
			e.Consume(code)
			return tagOpenAttributeNameAfter
		}
		return tagOpenBetween(code)
	}

	tagOpenAttributeValueBefore = func(code Code) State {
		if code == Null || code == '<' || code == '=' || code == '>' || code == '`' {
			return nok(code)
		}
		if code == '"' || code == '\'' {
			e.Consume(code)
			marker = code
			return tagOpenAttributeValueQuoted
		}
		if MarkdownLineEnding(code) {
			returnState = tagOpenAttributeValueBefore
			return lineEndingBefore(code)
		}
		if MarkdownSpace(code) {
			e.Consume(code)
			return tagOpenAttributeValueBefore
		}
		e.Consume(code)
		return tagOpenAttributeValueUnquoted
	}

	tagOpenAttributeValueQuoted = func(code Code) State {
		if code == marker {
			e.Consume(code)
			marker = 0
			return tagOpenAttributeValueQuotedAfter
		}
		if code == Null {
			return nok(code)
		}
		if MarkdownLineEnding(code) {
			returnState = tagOpenAttributeValueQuoted
			return lineEndingBefore(code)
		}
		e.Consume(code)
		return tagOpenAttributeValueQuoted
	}

	tagOpenAttributeValueUnquoted = func(code Code) State {
		if code == Null || code == '"' || code == '\'' || code == '<' || code == '=' || code == '`' {
			return nok(code)
		}
		if code == '/' || code == '>' || MarkdownLineEndingOrSpace(code) {
			return tagOpenBetween(code)
		}
		e.Consume(code)
		return tagOpenAttributeValueUnquoted
	}

	tagOpenAttributeValueQuotedAfter = func(code Code) State {
		if code == '/' || code == '>' || MarkdownLineEndingOrSpace(code) {
			return tagOpenBetween(code)
		}
		return nok(code)
	}

	end = func(code Code) State {
		if code == '>' {
			e.Consume(code)
			e.Exit("htmlTextData")
			e.Exit("htmlText")
			return ok
		}
		return nok(code)
	}

	lineEndingBefore = func(code Code) State {
		e.Exit("htmlTextData")
		e.Enter("lineEnding", nil)
		e.Consume(code)
		e.Exit("lineEnding")
		return lineEndingAfter
	}

	lineEndingAfter = func(code Code) State {
		if MarkdownSpace(code) {
			max := 4
			if c.Parser.Constructs.Disabled("codeIndented") {
				max = 0
			}
			return factorySpace(e, lineEndingAfterPrefix, "linePrefix", max)(code)
		}
		return lineEndingAfterPrefix(code)
	}

	lineEndingAfterPrefix = func(code Code) State {
		e.Enter("htmlTextData", nil)
		return returnState(code)
	}

	return start
}
