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

// MaxParseSteps bounds the work of one parse; see VisibleTextUnitsOrErr. A step
// is one tokenizer step; moving events on a splice, scanning back for an
// attention opener and building a tokenizer are charged in proportion. A typical
// reply costs about 7 steps per UTF-16 unit (a 20 KB reply is about 150k). A
// list nested 100 deep costs 380k (bullets) to 550k (ordered): the work is
// cubic in the depth, and 200 levels cost 2.8M. The budget lets every 100-level
// shape through and stops the rest well inside a second.
const MaxParseSteps = 600_000

// MaxTreeDepth bounds the nesting of the mdast tree handed to hast-util-to-text,
// whose text collection is quadratic in the depth (1000 nested block quotes take
// a second). Ordinary Markdown nests a handful of levels; a list nested 100 deep
// is 200 levels (list + item) and still passes.
const MaxTreeDepth = 256

// VisibleTextUnitsOrErr is visibleTextFromMarkdown over UTF-16 code units. A
// document that needs more than MaxParseSteps tokenizer steps (the work is
// superlinear for deeply nested containers) is not parsed: it returns
// micromark.ErrTooComplex, so a procedure can decline to the TypeScript
// implementation before it has written anything.
func VisibleTextUnitsOrErr(source []uint16) ([]uint16, error) {
	units, _, err := visibleTextUnitsSteps(source, MaxParseSteps)
	return units, err
}

func visibleTextUnits(source []uint16, maxSteps int) ([]uint16, error) {
	units, _, err := visibleTextUnitsSteps(source, maxSteps)
	return units, err
}

// visibleTextUnitsSteps also reports the tokenizer steps the parse took.
func visibleTextUnitsSteps(source []uint16, maxSteps int) (units []uint16, steps int, err error) {
	parser := micromark.FromMarkdown()
	parser.MaxSteps = maxSteps
	defer func() {
		steps = parser.Steps
		if recovered := recover(); recovered != nil {
			if recovered == micromark.ErrTooComplex {
				units, err = nil, micromark.ErrTooComplex
				return
			}
			panic(recovered)
		}
	}()
	start := micromark.Point{BufferIndex: -1, Line: 1, Column: 1}
	events := parser.Document(start).Write(micromark.Preprocess()(source, true))
	events = micromark.Postprocess(events)
	root := mdast.FromEvents(events)
	if maxSteps > 0 && treeDepth(root) > MaxTreeDepth {
		return nil, 0, micromark.ErrTooComplex
	}
	salvageSkippedTableHTML(root, false)
	return hasttext.VisibleText(root), 0, nil
}

// VisibleTextUnits is visibleTextFromMarkdown with no work or depth limit, for the
// oracle tests; production code calls VisibleTextUnitsOrErr.
func VisibleTextUnits(source []uint16) []uint16 {
	units, err := visibleTextUnits(source, 0)
	if err != nil {
		panic(err)
	}
	return units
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

// treeDepth is the nesting depth of the tree (a leaf under the root is 2).
func treeDepth(node *mdast.Node) int {
	deepest := 0
	for _, child := range node.Children {
		deepest = max(deepest, treeDepth(child))
	}
	return deepest + 1
}
