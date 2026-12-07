// Package mdast ports mdast-util-from-markdown 2.0.3 and the mdast extensions
// remark-gfm 4.0.1 registers (tables, footnotes, autolink literals, task list
// items, strikethrough), so Go can build the same mdast tree the TypeScript
// reply preview renders.
package mdast

import "strings"

// Position is an mdast position (start and end points, 1-based lines and
// columns, 0-based offsets).
type Position struct {
	Start Point
	End   Point
}

// Point is one end of a position.
type Point struct {
	Line   int
	Column int
	Offset int
}

// Node is one mdast node. Only the fields the Markdown preview reads are
// modelled; the union is flat, as it is in the TypeScript where each node type
// carries its own literal fields.
type Node struct {
	Type     string
	Children []*Node
	Value    string
	Position *Position

	// value accumulates Value across many appends (a paragraph's text arrives
	// one line at a time) without re-copying it each time; see appendValue.
	value *strings.Builder

	// Heading depth (1-6).
	Depth int

	// List fields.
	Ordered bool
	Start   int
	Spread  bool
	// Checked is nil when a list item is not a task item, else its state.
	Checked *bool

	// Table alignment per column: "", "left", "right", "center".
	Align []string

	// Link, image and definition fields.
	URL        string
	Title      string
	Alt        string
	Identifier string
	Label      string
	// ReferenceType is "shortcut", "collapsed" or "full".
	ReferenceType string

	// Code fields.
	Lang string
	Meta string
}

// appendValue is `node.value += text` for a value built from many pieces. The
// builder is rebuilt if Value was set elsewhere since the last append.
func (n *Node) appendValue(text string) {
	if n.value == nil || n.value.Len() != len(n.Value) {
		n.value = &strings.Builder{}
		n.value.WriteString(n.Value)
	}
	n.value.WriteString(text)
	n.Value = n.value.String()
}
