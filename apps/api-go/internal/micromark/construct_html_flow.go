package micromark

import "strings"

// micromark-core-commonmark/html-flow.js.

// HTMLFlow is the HTML (flow) construct.
var HTMLFlow = &Construct{
	Concrete:  true,
	Name:      "htmlFlow",
	ResolveTo: resolveToHTMLFlow,
	Tokenize:  tokenizeHTMLFlow,
}

var blankLineBefore = &Construct{Partial: true, Tokenize: tokenizeBlankLineBefore}

var nonLazyContinuationStart = &Construct{Partial: true, Tokenize: tokenizeNonLazyContinuationStart}

func resolveToHTMLFlow(events []Event, c *Context) []Event {
	index := len(events)
	for index > 0 {
		index--
		if events[index].Kind == EnterEvent && events[index].Token.Type == "htmlFlow" {
			break
		}
	}

	if index > 1 && events[index-2].Token.Type == "linePrefix" {
		events[index].Token.Start = events[index-2].Token.Start
		events[index+1].Token.Start = events[index-2].Token.Start
		events = spliceEvents(c, events, index-2, 2, nil)
	}
	return events
}

func tokenizeHTMLFlow(c *Context, e *Effects, ok State, nok State) State {
	marker := 0
	closingTag := false
	buffer := ""
	index := 0
	var markerB Code

	var start, before, open, declarationOpen, commentOpenInside, cdataOpenInside State
	var tagCloseStart, tagName, basicSelfClosing, completeClosingTagAfter State
	var completeAttributeNameBefore, completeAttributeName, completeAttributeNameAfter State
	var completeAttributeValueBefore, completeAttributeValueQuoted, completeAttributeValueUnquoted State
	var completeAttributeValueQuotedAfter, completeEnd, completeAfter State
	var continuation, continuationStart, continuationStartNonLazy, continuationBefore State
	var continuationCommentInside, continuationRawTagOpen, continuationRawEndTag State
	var continuationCdataInside, continuationDeclarationInside, continuationClose, continuationAfter State

	start = func(code Code) State {
		return before(code)
	}

	before = func(code Code) State {
		e.Enter("htmlFlow", nil)
		e.Enter("htmlFlowData", nil)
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
			closingTag = true
			return tagCloseStart
		}
		if code == '?' {
			e.Consume(code)
			marker = 3
			if c.Interrupt {
				return ok
			}
			return continuationDeclarationInside
		}
		if AsciiAlpha(code) {
			e.Consume(code)
			buffer = string(rune(code))
			return tagName
		}
		return nok(code)
	}

	declarationOpen = func(code Code) State {
		if code == '-' {
			e.Consume(code)
			marker = 2
			return commentOpenInside
		}
		if code == '[' {
			e.Consume(code)
			marker = 5
			index = 0
			return cdataOpenInside
		}
		if AsciiAlpha(code) {
			e.Consume(code)
			marker = 4
			if c.Interrupt {
				return ok
			}
			return continuationDeclarationInside
		}
		return nok(code)
	}

	commentOpenInside = func(code Code) State {
		if code == '-' {
			e.Consume(code)
			if c.Interrupt {
				return ok
			}
			return continuationDeclarationInside
		}
		return nok(code)
	}

	cdataOpenInside = func(code Code) State {
		const value = "CDATA["
		position := index
		index++
		if position < len(value) && code == Code(value[position]) {
			e.Consume(code)
			if index == len(value) {
				if c.Interrupt {
					return ok
				}
				return continuation
			}
			return cdataOpenInside
		}
		return nok(code)
	}

	tagCloseStart = func(code Code) State {
		if AsciiAlpha(code) {
			e.Consume(code)
			buffer = string(rune(code))
			return tagName
		}
		return nok(code)
	}

	tagName = func(code Code) State {
		if code == Null || code == '/' || code == '>' || MarkdownLineEndingOrSpace(code) {
			slash := code == '/'
			name := strings.ToLower(buffer)
			if !slash && !closingTag && includesName(htmlRawNames, name) {
				marker = 1
				if c.Interrupt {
					return ok(code)
				}
				return continuation(code)
			}
			if includesName(htmlBlockNames, strings.ToLower(buffer)) {
				marker = 6
				if slash {
					e.Consume(code)
					return basicSelfClosing
				}
				if c.Interrupt {
					return ok(code)
				}
				return continuation(code)
			}
			marker = 7
			if c.Interrupt && !c.Parser.Lazy[c.Now().Line] {
				return nok(code)
			}
			if closingTag {
				return completeClosingTagAfter(code)
			}
			return completeAttributeNameBefore(code)
		}
		if code == '-' || AsciiAlphanumeric(code) {
			e.Consume(code)
			buffer += string(rune(code))
			return tagName
		}
		return nok(code)
	}

	basicSelfClosing = func(code Code) State {
		if code == '>' {
			e.Consume(code)
			if c.Interrupt {
				return ok
			}
			return continuation
		}
		return nok(code)
	}

	completeClosingTagAfter = func(code Code) State {
		if MarkdownSpace(code) {
			e.Consume(code)
			return completeClosingTagAfter
		}
		return completeEnd(code)
	}

	completeAttributeNameBefore = func(code Code) State {
		if code == '/' {
			e.Consume(code)
			return completeEnd
		}
		if code == ':' || code == '_' || AsciiAlpha(code) {
			e.Consume(code)
			return completeAttributeName
		}
		if MarkdownSpace(code) {
			e.Consume(code)
			return completeAttributeNameBefore
		}
		return completeEnd(code)
	}

	completeAttributeName = func(code Code) State {
		if code == '-' || code == '.' || code == ':' || code == '_' || AsciiAlphanumeric(code) {
			e.Consume(code)
			return completeAttributeName
		}
		return completeAttributeNameAfter(code)
	}

	completeAttributeNameAfter = func(code Code) State {
		if code == '=' {
			e.Consume(code)
			return completeAttributeValueBefore
		}
		if MarkdownSpace(code) {
			e.Consume(code)
			return completeAttributeNameAfter
		}
		return completeAttributeNameBefore(code)
	}

	completeAttributeValueBefore = func(code Code) State {
		if code == Null || code == '<' || code == '=' || code == '>' || code == '`' {
			return nok(code)
		}
		if code == '"' || code == '\'' {
			e.Consume(code)
			markerB = code
			return completeAttributeValueQuoted
		}
		if MarkdownSpace(code) {
			e.Consume(code)
			return completeAttributeValueBefore
		}
		return completeAttributeValueUnquoted(code)
	}

	completeAttributeValueQuoted = func(code Code) State {
		if code == markerB {
			e.Consume(code)
			markerB = Null
			return completeAttributeValueQuotedAfter
		}
		if code == Null || MarkdownLineEnding(code) {
			return nok(code)
		}
		e.Consume(code)
		return completeAttributeValueQuoted
	}

	completeAttributeValueUnquoted = func(code Code) State {
		if code == Null || code == '"' || code == '\'' || code == '/' || code == '<' || code == '=' ||
			code == '>' || code == '`' || MarkdownLineEndingOrSpace(code) {
			return completeAttributeNameAfter(code)
		}
		e.Consume(code)
		return completeAttributeValueUnquoted
	}

	completeAttributeValueQuotedAfter = func(code Code) State {
		if code == '/' || code == '>' || MarkdownSpace(code) {
			return completeAttributeNameBefore(code)
		}
		return nok(code)
	}

	completeEnd = func(code Code) State {
		if code == '>' {
			e.Consume(code)
			return completeAfter
		}
		return nok(code)
	}

	completeAfter = func(code Code) State {
		if code == Null || MarkdownLineEnding(code) {
			return continuation(code)
		}
		if MarkdownSpace(code) {
			e.Consume(code)
			return completeAfter
		}
		return nok(code)
	}

	continuation = func(code Code) State {
		if code == '-' && marker == 2 {
			e.Consume(code)
			return continuationCommentInside
		}
		if code == '<' && marker == 1 {
			e.Consume(code)
			return continuationRawTagOpen
		}
		if code == '>' && marker == 4 {
			e.Consume(code)
			return continuationClose
		}
		if code == '?' && marker == 3 {
			e.Consume(code)
			return continuationDeclarationInside
		}
		if code == ']' && marker == 5 {
			e.Consume(code)
			return continuationCdataInside
		}
		if MarkdownLineEnding(code) && (marker == 6 || marker == 7) {
			e.Exit("htmlFlowData")
			return e.Check(blankLineBefore, continuationAfter, continuationStart)(code)
		}
		if code == Null || MarkdownLineEnding(code) {
			e.Exit("htmlFlowData")
			return continuationStart(code)
		}
		e.Consume(code)
		return continuation
	}

	continuationStart = func(code Code) State {
		return e.Check(nonLazyContinuationStart, continuationStartNonLazy, continuationAfter)(code)
	}

	continuationStartNonLazy = func(code Code) State {
		e.Enter("lineEnding", nil)
		e.Consume(code)
		e.Exit("lineEnding")
		return continuationBefore
	}

	continuationBefore = func(code Code) State {
		if code == Null || MarkdownLineEnding(code) {
			return continuationStart(code)
		}
		e.Enter("htmlFlowData", nil)
		return continuation(code)
	}

	continuationCommentInside = func(code Code) State {
		if code == '-' {
			e.Consume(code)
			return continuationDeclarationInside
		}
		return continuation(code)
	}

	continuationRawTagOpen = func(code Code) State {
		if code == '/' {
			e.Consume(code)
			buffer = ""
			return continuationRawEndTag
		}
		return continuation(code)
	}

	continuationRawEndTag = func(code Code) State {
		if code == '>' {
			name := strings.ToLower(buffer)
			if includesName(htmlRawNames, name) {
				e.Consume(code)
				return continuationClose
			}
			return continuation(code)
		}
		if AsciiAlpha(code) && len(buffer) < 8 {
			e.Consume(code)
			buffer += string(rune(code))
			return continuationRawEndTag
		}
		return continuation(code)
	}

	continuationCdataInside = func(code Code) State {
		if code == ']' {
			e.Consume(code)
			return continuationDeclarationInside
		}
		return continuation(code)
	}

	continuationDeclarationInside = func(code Code) State {
		if code == '>' {
			e.Consume(code)
			return continuationClose
		}
		if code == '-' && marker == 2 {
			e.Consume(code)
			return continuationDeclarationInside
		}
		return continuation(code)
	}

	continuationClose = func(code Code) State {
		if code == Null || MarkdownLineEnding(code) {
			e.Exit("htmlFlowData")
			return continuationAfter(code)
		}
		e.Consume(code)
		return continuationClose
	}

	continuationAfter = func(code Code) State {
		e.Exit("htmlFlow")
		return ok(code)
	}

	return start
}

func tokenizeNonLazyContinuationStart(c *Context, e *Effects, ok State, nok State) State {
	var start, after State

	start = func(code Code) State {
		if MarkdownLineEnding(code) {
			e.Enter("lineEnding", nil)
			e.Consume(code)
			e.Exit("lineEnding")
			return after
		}
		return nok(code)
	}

	after = func(code Code) State {
		if c.Parser.Lazy[c.Now().Line] {
			return nok(code)
		}
		return ok(code)
	}

	return start
}

func tokenizeBlankLineBefore(c *Context, e *Effects, ok State, nok State) State {
	var start State

	start = func(code Code) State {
		e.Enter("lineEnding", nil)
		e.Consume(code)
		e.Exit("lineEnding")
		return e.Attempt(BlankLine, ok, nok)
	}

	return start
}
