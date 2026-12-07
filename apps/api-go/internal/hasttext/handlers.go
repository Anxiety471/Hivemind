package hasttext

import (
	"strconv"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/mdast"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/micromark"
)

// code is handlers/code.js: pre > code with the value and a final newline.
func (s *state) code(node *mdast.Node) *hnode {
	var value []uint16
	if node.Value != "" {
		value = append(micromark.UnitsOf(node.Value), '\n')
	}
	return element("pre", []*hnode{element("code", []*hnode{textNode(value)})})
}

// footnoteReference is handlers/footnote-reference.js: sup > a with the
// reference's number (the order of first use) as text.
func (s *state) footnoteReference(node *mdast.Node) *hnode {
	id := identifierKey(node.Identifier)
	index := -1
	for position, known := range s.footnoteOrder {
		if known == id {
			index = position
			break
		}
	}

	var counter int
	reuseCounter, seen := s.footnoteCounts[id]
	if !seen {
		s.footnoteOrder = append(s.footnoteOrder, id)
		counter = len(s.footnoteOrder)
	} else {
		counter = index + 1
	}
	s.footnoteCounts[id] = reuseCounter + 1

	link := element("a", []*hnode{textString(strconv.Itoa(counter))})
	return element("sup", []*hnode{link})
}

// revert is revert.js: an unresolved reference degrades to its source text.
func (s *state) revert(node *mdast.Node) []*hnode {
	suffix := "]"
	switch node.ReferenceType {
	case "collapsed":
		suffix += "[]"
	case "full":
		label := node.Label
		if label == "" {
			label = node.Identifier
		}
		suffix += "[" + label + "]"
	}

	if node.Type == "imageReference" {
		return []*hnode{textString("![" + node.Alt + suffix)}
	}

	contents := s.all(node)
	if len(contents) > 0 && contents[0].kind == kindText {
		contents[0].value = append([]uint16{'['}, contents[0].value...)
	} else {
		contents = append([]*hnode{textString("[")}, contents...)
	}

	if tail := contents[len(contents)-1]; tail.kind == kindText {
		tail.value = append(tail.value, micromark.UnitsOf(suffix)...)
	} else {
		contents = append(contents, textString(suffix))
	}
	return contents
}

// listItem is handlers/list-item.js. Task items get an input (which renders
// no text) and a space before the first paragraph content.
func (s *state) listItem(node *mdast.Node, parent *mdast.Node) *hnode {
	results := s.all(node)
	var loose bool
	if parent != nil {
		loose = listLoose(parent)
	} else {
		loose = listItemLoose(node)
	}

	var children []*hnode
	if node.Checked != nil {
		var paragraph *hnode
		if len(results) > 0 && results[0].kind == kindElement && results[0].tagName == "p" {
			paragraph = results[0]
		} else {
			paragraph = element("p", nil)
			results = append([]*hnode{paragraph}, results...)
		}
		if len(paragraph.children) > 0 {
			paragraph.children = append([]*hnode{textString(" ")}, paragraph.children...)
		}
		paragraph.children = append([]*hnode{element("input", nil)}, paragraph.children...)
	}

	for index, child := range results {
		isParagraph := child.kind == kindElement && child.tagName == "p"
		if loose || index != 0 || !isParagraph {
			children = append(children, newline())
		}
		if isParagraph && !loose {
			children = append(children, child.children...)
		} else {
			children = append(children, child)
		}
	}

	if len(results) > 0 {
		tail := results[len(results)-1]
		if loose || tail.kind != kindElement || tail.tagName != "p" {
			children = append(children, newline())
		}
	}
	return element("li", children)
}

func listLoose(node *mdast.Node) bool {
	if node.Type != "list" {
		return false
	}
	loose := node.Spread
	for index := 0; !loose && index < len(node.Children); index++ {
		loose = listItemLoose(node.Children[index])
	}
	return loose
}

// listItemLoose is `node.spread ?? node.children.length > 1`; Spread is always
// set on parsed list items, so only its value is read.
func listItemLoose(node *mdast.Node) bool { return node.Spread }

// table is handlers/table.js.
func (s *state) table(node *mdast.Node) *hnode {
	rows := s.all(node)
	var firstRow *hnode
	if len(rows) > 0 {
		firstRow, rows = rows[0], rows[1:]
	}

	var tableContent []*hnode
	if firstRow != nil {
		tableContent = append(tableContent, element("thead", wrap([]*hnode{firstRow}, true)))
	}
	if len(rows) > 0 {
		tableContent = append(tableContent, element("tbody", wrap(rows, true)))
	}
	return element("table", wrap(tableContent, true))
}

// tableRow is handlers/table-row.js: one cell per column of the table's align
// list, missing cells empty and extra cells dropped.
func (s *state) tableRow(node *mdast.Node, parent *mdast.Node) *hnode {
	rowIndex := 1
	if parent != nil {
		rowIndex = -1
		for position, sibling := range parent.Children {
			if sibling == node {
				rowIndex = position
				break
			}
		}
	}
	tagName := "td"
	if rowIndex == 0 {
		tagName = "th"
	}

	length := len(node.Children)
	if parent != nil && parent.Type == "table" && parent.Align != nil {
		length = len(parent.Align)
	}

	cells := make([]*hnode, 0, length)
	for cellIndex := range length {
		result := element(tagName, nil)
		if cellIndex < len(node.Children) {
			result.children = s.all(node.Children[cellIndex])
		}
		cells = append(cells, result)
	}
	return element("tr", wrap(cells, true))
}
