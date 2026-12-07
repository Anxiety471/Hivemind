package mdast

import (
	"fmt"
	"slices"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/micromark"
)

// mdast-util-from-markdown 2.0.3, lib/index.js: the compiler. Handlers live in
// handlers_flow.go and handlers_text.go; the GFM extensions in gfm_*.go.
//
// Two differences from the JavaScript are forced by Go: its thrown Errors are
// panics carrying an *Error (they only fire on a malformed event stream), and
// `enter` has no errorHandler parameter because no handler passes one.

// Error is the panic value for the compiler's "Cannot close ..." failures.
type Error struct{ Message string }

func (e *Error) Error() string { return e.Message }

// handler is an enter or exit handler: `this` is the compiler, whose
// sliceSerialize reads the current event's tokenizer.
type handler func(c *compiler, token *micromark.Token)

// extension is one mdast extension (an mdast-util-from-markdown Extension).
type extension struct {
	canContainEols []string
	transforms     []func(*Node) *Node
	enter          map[string]handler
	exit           map[string]handler
}

// config is the combined configuration.
type config struct {
	transforms     []func(*Node) *Node
	canContainEols []string
	enter          map[string]handler
	exit           map[string]handler
}

// compileData is the compiler's `data` object: the keys the handlers and the
// extensions share. The zero value is JavaScript's `undefined`.
type compileData struct {
	expectingFirstListItemValue  bool
	flowCodeInside               bool
	setextHeadingSlurpLineEnding bool
	atHardBreak                  bool
	inReference                  bool
	referenceType                string
	characterReferenceType       string
	inTable                      bool
}

type compiler struct {
	config     *config
	stack      []*Node
	tokenStack []*micromark.Token
	data       compileData
	context    *micromark.Context
	// budget limits the work of the compile; nil is unlimited.
	budget *micromark.Budget
}

// FromEvents is compile(events): the mdast root for post-processed micromark
// events, with the remark-gfm mdast extensions applied (autolink literal,
// footnote, strikethrough, table, task list item). The work is charged to budget
// (nil for none): preparing a list rescans its events once per nesting level, so
// a deeply nested document costs more here than its size suggests.
func FromEvents(events []micromark.Event, budget *micromark.Budget) *Node {
	compiler := newCompiler(gfmExtensions())
	compiler.budget = budget
	return compiler.compile(events)
}

// gfmExtensions is mdast-util-gfm's combined `fromMarkdown` extensions, in order.
func gfmExtensions() []*extension {
	return []*extension{
		gfmAutolinkLiteralFromMarkdown(),
		gfmFootnoteFromMarkdown(),
		gfmStrikethroughFromMarkdown(),
		gfmTableFromMarkdown(),
		gfmTaskListItemFromMarkdown(),
	}
}

func newCompiler(extensions []*extension) *compiler {
	c := &compiler{config: &config{
		canContainEols: []string{"emphasis", "fragment", "heading", "paragraph", "strong"},
		enter:          enterHandlers(),
		exit:           exitHandlers(),
	}}
	for _, ext := range extensions {
		configure(c.config, ext)
	}
	return c
}

func enterHandlers() map[string]handler {
	return map[string]handler{
		"autolink":                    opener(link),
		"autolinkProtocol":            onenterdata,
		"autolinkEmail":               onenterdata,
		"atxHeading":                  opener(heading),
		"blockQuote":                  opener(blockQuote),
		"characterEscape":             onenterdata,
		"characterReference":          onenterdata,
		"codeFenced":                  opener(codeFlow),
		"codeFencedFenceInfo":         buffer,
		"codeFencedFenceMeta":         buffer,
		"codeIndented":                opener(codeFlow, buffer),
		"codeText":                    opener(codeText, buffer),
		"codeTextData":                onenterdata,
		"data":                        onenterdata,
		"codeFlowValue":               onenterdata,
		"definition":                  opener(definition),
		"definitionDestinationString": buffer,
		"definitionLabelString":       buffer,
		"definitionTitleString":       buffer,
		"emphasis":                    opener(emphasis),
		"hardBreakEscape":             opener(hardBreak),
		"hardBreakTrailing":           opener(hardBreak),
		"htmlFlow":                    opener(html, buffer),
		"htmlFlowData":                onenterdata,
		"htmlText":                    opener(html, buffer),
		"htmlTextData":                onenterdata,
		"image":                       opener(image),
		"label":                       buffer,
		"link":                        opener(link),
		"listItem":                    opener(listItem),
		"listItemValue":               onenterlistitemvalue,
		"listOrdered":                 opener(list, onenterlistordered),
		"listUnordered":               opener(list),
		"paragraph":                   opener(paragraph),
		"reference":                   onenterreference,
		"referenceString":             buffer,
		"resourceDestinationString":   buffer,
		"resourceTitleString":         buffer,
		"setextHeading":               opener(heading),
		"strong":                      opener(strong),
		"thematicBreak":               opener(thematicBreak),
	}
}

func exitHandlers() map[string]handler {
	return map[string]handler{
		"atxHeading":                          closer(),
		"atxHeadingSequence":                  onexitatxheadingsequence,
		"autolink":                            closer(),
		"autolinkEmail":                       onexitautolinkemail,
		"autolinkProtocol":                    onexitautolinkprotocol,
		"blockQuote":                          closer(),
		"characterEscapeValue":                onexitdata,
		"characterReferenceMarkerHexadecimal": onexitcharacterreferencemarker,
		"characterReferenceMarkerNumeric":     onexitcharacterreferencemarker,
		"characterReferenceValue":             onexitcharacterreferencevalue,
		"characterReference":                  onexitcharacterreference,
		"codeFenced":                          closer(onexitcodefenced),
		"codeFencedFence":                     onexitcodefencedfence,
		"codeFencedFenceInfo":                 onexitcodefencedfenceinfo,
		"codeFencedFenceMeta":                 onexitcodefencedfencemeta,
		"codeFlowValue":                       onexitdata,
		"codeIndented":                        closer(onexitcodeindented),
		"codeText":                            closer(onexitcodetext),
		"codeTextData":                        onexitdata,
		"data":                                onexitdata,
		"definition":                          closer(),
		"definitionDestinationString":         onexitdefinitiondestinationstring,
		"definitionLabelString":               onexitdefinitionlabelstring,
		"definitionTitleString":               onexitdefinitiontitlestring,
		"emphasis":                            closer(),
		"hardBreakEscape":                     closer(onexithardbreak),
		"hardBreakTrailing":                   closer(onexithardbreak),
		"htmlFlow":                            closer(onexithtmlflow),
		"htmlFlowData":                        onexitdata,
		"htmlText":                            closer(onexithtmltext),
		"htmlTextData":                        onexitdata,
		"image":                               closer(onexitimage),
		"label":                               onexitlabel,
		"labelText":                           onexitlabeltext,
		"lineEnding":                          onexitlineending,
		"link":                                closer(onexitlink),
		"listItem":                            closer(),
		"listOrdered":                         closer(),
		"listUnordered":                       closer(),
		"paragraph":                           closer(),
		"referenceString":                     onexitreferencestring,
		"resourceDestinationString":           onexitresourcedestinationstring,
		"resourceTitleString":                 onexitresourcetitlestring,
		"resource":                            onexitresource,
		"setextHeading":                       closer(onexitsetextheading),
		"setextHeadingLineSequence":           onexitsetextheadinglinesequence,
		"setextHeadingText":                   onexitsetextheadingtext,
		"strong":                              closer(),
		"thematicBreak":                       closer(),
	}
}

// configure is configure(combined, [extension]) / extension(combined, extension).
func configure(combined *config, ext *extension) {
	combined.canContainEols = append(combined.canContainEols, ext.canContainEols...)
	combined.transforms = append(combined.transforms, ext.transforms...)
	for key, value := range ext.enter {
		combined.enter[key] = value
	}
	for key, value := range ext.exit {
		combined.exit[key] = value
	}
}

func (c *compiler) compile(events []micromark.Event) *Node {
	tree := &Node{Type: "root"}
	c.stack = []*Node{tree}
	// prepareList splices listItem events in, so work on a copy.
	events = slices.Clone(events)

	var listStack []int
	for index := 0; index < len(events); index++ {
		// We preprocess lists to add `listItem` tokens, and to infer whether
		// items the list itself are spread out.
		typ := events[index].Token.Type
		if typ == "listOrdered" || typ == "listUnordered" {
			if events[index].Kind == micromark.EnterEvent {
				listStack = append(listStack, index)
			} else {
				tail := listStack[len(listStack)-1]
				listStack = listStack[:len(listStack)-1]
				events, index = prepareList(events, tail, index, c.budget)
			}
		}
	}

	for index := 0; index < len(events); index++ {
		if index&63 == 0 {
			c.budget.Charge(1)
		}
		event := events[index]
		table := c.config.exit
		if event.Kind == micromark.EnterEvent {
			table = c.config.enter
		}
		if h, ok := table[event.Token.Type]; ok {
			c.context = event.Context
			h(c, event.Token)
		}
	}

	// Handle tokens still being open.
	if len(c.tokenStack) > 0 {
		c.defaultOnError(nil, c.tokenStack[len(c.tokenStack)-1])
	}

	// Figure out `root` position.
	position := &Position{
		Start: Point{Line: 1, Column: 1},
		End:   Point{Line: 1, Column: 1},
	}
	if len(events) > 0 {
		position.Start = point(events[0].Token.Start)
		position.End = point(events[len(events)-2].Token.End)
	}
	tree.Position = position

	// Call transforms.
	for _, transform := range c.config.transforms {
		if result := transform(tree); result != nil {
			tree = result
		}
	}
	return tree
}

func prepareList(events []micromark.Event, start, length int, budget *micromark.Budget) ([]micromark.Event, int) {
	index := start - 1
	containerBalance := -1
	listSpread := false
	var listItem *micromark.Token
	// lineIndex and firstBlankLineIndex are JavaScript numbers tested for
	// truthiness: 0 stands for undefined (an index of 0 is the list's own enter).
	var lineIndex, firstBlankLineIndex int
	atMarker := false

	for index++; index <= length; index++ {
		// An event costs a few nanoseconds here, a tokenizer step hundreds: 1 step per 32.
		if index&31 == 0 {
			budget.Charge(1)
		}
		event := events[index]
		switch event.Token.Type {
		case "listUnordered", "listOrdered", "blockQuote":
			if event.Kind == micromark.EnterEvent {
				containerBalance++
			} else {
				containerBalance--
			}
			atMarker = false
		case "lineEndingBlank":
			if event.Kind == micromark.EnterEvent {
				if listItem != nil && !atMarker && containerBalance == 0 && firstBlankLineIndex == 0 {
					firstBlankLineIndex = index
				}
				atMarker = false
			}
		case "linePrefix", "listItemValue", "listItemMarker", "listItemPrefix", "listItemPrefixWhitespace":
			// Empty.
		default:
			atMarker = false
		}

		if containerBalance == 0 && event.Kind == micromark.EnterEvent && event.Token.Type == "listItemPrefix" ||
			containerBalance == -1 && event.Kind == micromark.ExitEvent &&
				(event.Token.Type == "listUnordered" || event.Token.Type == "listOrdered") {
			if listItem != nil {
				tailIndex := index
				lineIndex = 0
				for tailIndex != 0 {
					tailIndex--
					if tailIndex&31 == 0 {
						budget.Charge(1)
					}
					tailEvent := events[tailIndex]
					typ := tailEvent.Token.Type
					if typ == "lineEnding" || typ == "lineEndingBlank" {
						if tailEvent.Kind == micromark.ExitEvent {
							continue
						}
						if lineIndex != 0 {
							events[lineIndex].Token.Type = "lineEndingBlank"
							listSpread = true
						}
						tailEvent.Token.Type = "lineEnding"
						lineIndex = tailIndex
					} else if typ == "linePrefix" || typ == "blockQuotePrefix" ||
						typ == "blockQuotePrefixWhitespace" || typ == "blockQuoteMarker" ||
						typ == "listItemIndent" {
						// Empty
					} else {
						break
					}
				}
				if firstBlankLineIndex != 0 && (lineIndex == 0 || firstBlankLineIndex < lineIndex) {
					listItem.Spread = true
				}

				// Fix position.
				if lineIndex != 0 {
					listItem.End = events[lineIndex].Token.Start
				} else {
					listItem.End = event.Token.End
				}
				at := lineIndex
				if at == 0 {
					at = index
				}
				budget.Charge((len(events) - at) >> 8)
				events = slices.Insert(events, at, micromark.Event{Kind: micromark.ExitEvent, Token: listItem, Context: event.Context})
				index++
				length++
			}

			// Create a new list item.
			if event.Token.Type == "listItemPrefix" {
				item := &micromark.Token{Type: "listItem", Start: event.Token.Start}
				listItem = item
				budget.Charge((len(events) - index) >> 8)
				events = slices.Insert(events, index, micromark.Event{Kind: micromark.EnterEvent, Token: item, Context: event.Context})
				index++
				length++
				firstBlankLineIndex = 0
				atMarker = true
			}
		}
	}
	events[start].Token.Spread = listSpread
	return events, length
}

func opener(create func(*micromark.Token) *Node, and ...handler) handler {
	return func(c *compiler, token *micromark.Token) {
		c.enter(create(token), token)
		for _, h := range and {
			h(c, token)
		}
	}
}

func buffer(c *compiler, _ *micromark.Token) {
	c.stack = append(c.stack, &Node{Type: "fragment"})
}

func (c *compiler) enter(node *Node, token *micromark.Token) {
	parent := c.stack[len(c.stack)-1]
	parent.Children = append(parent.Children, node)
	c.stack = append(c.stack, node)
	c.tokenStack = append(c.tokenStack, token)
	node.Position = &Position{Start: point(token.Start)}
}

func closer(and ...handler) handler {
	return func(c *compiler, token *micromark.Token) {
		for _, h := range and {
			h(c, token)
		}
		c.exit(token)
	}
}

func (c *compiler) exit(token *micromark.Token) {
	node := c.stack[len(c.stack)-1]
	c.stack = c.stack[:len(c.stack)-1]
	if len(c.tokenStack) == 0 {
		panic(&Error{"Cannot close `" + token.Type + "` (" + stringifyPosition(token.Start, token.End) + "): it\u2019s not open"})
	}
	open := c.tokenStack[len(c.tokenStack)-1]
	c.tokenStack = c.tokenStack[:len(c.tokenStack)-1]
	if open.Type != token.Type {
		c.defaultOnError(token, open)
	}
	node.Position.End = point(token.End)
}

func (c *compiler) resume() string {
	node := c.stack[len(c.stack)-1]
	c.stack = c.stack[:len(c.stack)-1]
	return ToString(node)
}

// sliceSerialize is this.sliceSerialize: the token's source in the current
// event's tokenizer.
func (c *compiler) sliceSerialize(token *micromark.Token) []uint16 {
	return c.context.SliceSerialize(token, false)
}

// top is this.stack[this.stack.length - 1].
func (c *compiler) top() *Node { return c.stack[len(c.stack)-1] }

// ancestor is this.stack[this.stack.length - 2].
func (c *compiler) ancestor() *Node { return c.stack[len(c.stack)-2] }

func point(d micromark.Point) Point {
	return Point{Line: d.Line, Column: d.Column, Offset: d.Offset}
}

// defaultOnError throws; left is nil when the document ends with a token open.
func (c *compiler) defaultOnError(left, right *micromark.Token) {
	if left != nil {
		panic(&Error{"Cannot close `" + left.Type + "` (" + stringifyPosition(left.Start, left.End) +
			"): a different token (`" + right.Type + "`, " + stringifyPosition(right.Start, right.End) + ") is open"})
	}
	panic(&Error{"Cannot close document, a token (`" + right.Type + "`, " + stringifyPosition(right.Start, right.End) + ") is still open"})
}

// stringifyPosition is unist-util-stringify-position for a start/end pair.
func stringifyPosition(start, end micromark.Point) string {
	return fmt.Sprintf("%s-%s", stringifyPoint(start), stringifyPoint(end))
}

func stringifyPoint(p micromark.Point) string {
	index := func(value int) int {
		if value == 0 {
			return 1
		}
		return value
	}
	return fmt.Sprintf("%d:%d", index(p.Line), index(p.Column))
}
