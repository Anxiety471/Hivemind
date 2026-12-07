// Package mdvisible ports visibleTextFromMarkdown (packages/core/src/messages/
// message-quote.ts): the text the web Markdown renderer exposes for a message,
// without UI chrome.
//
// The pipeline is remark-parse + remark-gfm (micromark), then
// mdast-util-from-markdown, a table-cell HTML salvage pass, mdast-util-to-hast
// and hast-util-to-text. Everything after the parse is in this package; the
// parse itself is internal/micromark and the tree conversion internal/mdast.
package mdvisible

import (
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/hasttext"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/mdast"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/micromark"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/wtf8"
)

// VisibleText is visibleTextFromMarkdown over UTF-16 code units: the Markdown's
// visible text, with lone surrogates preserved.
// VisibleTextUnitsOrErr is VisibleTextUnits, reporting micromark.ErrTooComplex
// (a document beyond the tokenizer work budget) instead of panicking, so a
// caller can decline to the TypeScript implementation for exactly that class.
func VisibleTextUnitsOrErr(source []uint16) (units []uint16, err error) {
	defer func() {
		if recovered := recover(); recovered != nil {
			if recovered == micromark.ErrTooComplex {
				err = micromark.ErrTooComplex
				return
			}
			panic(recovered)
		}
	}()
	return VisibleTextUnits(source), nil
}

func VisibleTextUnits(source []uint16) []uint16 {
	parser := micromark.FromMarkdown()
	start := micromark.Point{BufferIndex: -1, Line: 1, Column: 1}
	events := parser.Document(start).Write(micromark.Preprocess()(source, true))
	events = micromark.Postprocess(events)
	root := mdast.FromEvents(events)
	salvageSkippedTableHTML(root, false)
	return hasttext.VisibleText(root)
}

// VisibleText is visibleTextFromMarkdown.
func VisibleText(markdown string) string {
	return wtf8.FromUnits(VisibleTextUnits(wtf8.Units(markdown)))
}

// salvageSkippedTableHTML is salvageSkippedTableHtml (message-quote.ts:47): an
// html node inside a table cell becomes the text the renderer keeps from it
// (`<br>` a space, `<img alt>` its alt), so a quote validates against the cell's
// rendered text.
func salvageSkippedTableHTML(node *mdast.Node, insideCell bool) {
	inCell := insideCell || node.Type == "tableCell"
	if node.Children == nil {
		return
	}
	children := make([]*mdast.Node, 0, len(node.Children))
	for _, child := range node.Children {
		if inCell && child.Type == "html" {
			if value, ok := droppedTableHTMLText(child.Value); ok {
				children = append(children, &mdast.Node{Type: "text", Value: value})
				continue
			}
		}
		salvageSkippedTableHTML(child, inCell)
		children = append(children, child)
	}
	node.Children = children
}
