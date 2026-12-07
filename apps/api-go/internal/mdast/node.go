// Package mdast ports mdast-util-from-markdown 2.0.3 and the mdast extensions
// remark-gfm 4.0.1 registers (tables, footnotes, autolink literals, task list
// items, strikethrough), so Go can build the same mdast tree the TypeScript
// reply preview renders.
package mdast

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
