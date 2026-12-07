// Package hasttext ports mdast-util-to-hast 13.2.1 and hast-util-to-text 4.0.3,
// the last two stages of the pipeline behind visibleTextFromMarkdown, so Go
// can compute the same visible text from an mdast tree.
//
// Only what decides the text is modelled. hast properties (href, src, alt,
// className, ...) never reach the text, so elements carry a tag name and
// children only; mdast `data` (hName, hProperties, hChildren) is never set by
// the parser, so applyData is not ported. toHast runs with its defaults
// (allowDangerousHtml false, clobberPrefix "user-content-", default unknown
// handler, default footnote labels). Text values are UTF-16 code units, as
// JavaScript strings are, so lone surrogates survive.
package hasttext

import (
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/mdast"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/micromark"
)

// VisibleText is toText(toHast(root)) as UTF-16 code units.
func VisibleText(root *mdast.Node) []uint16 {
	return toText(toHast(root))
}

type nodeKind uint8

const (
	kindRoot nodeKind = iota
	kindElement
	kindText
)

// hnode is a hast root, element or text node.
type hnode struct {
	kind     nodeKind
	tagName  string
	value    []uint16
	children []*hnode
}

func textNode(value []uint16) *hnode { return &hnode{kind: kindText, value: value} }

func textString(value string) *hnode { return textNode(micromark.UnitsOf(value)) }

func element(tagName string, children []*hnode) *hnode {
	return &hnode{kind: kindElement, tagName: tagName, children: children}
}

func newline() *hnode { return textNode([]uint16{'\n'}) }

// state is mdast-util-to-hast's state.
type state struct {
	definitionByID map[string]*mdast.Node
	footnoteByID   map[string]*mdast.Node
	footnoteCounts map[string]int
	footnoteOrder  []string
}

// identifierKey is String(node.identifier).toUpperCase().
func identifierKey(identifier string) string {
	return micromark.String(micromark.UpperUnits(micromark.UnitsOf(identifier)))
}

func toHast(tree *mdast.Node) *hnode {
	s := &state{
		definitionByID: map[string]*mdast.Node{},
		footnoteByID:   map[string]*mdast.Node{},
		footnoteCounts: map[string]int{},
	}
	s.collect(tree)

	nodes, isArray := s.one(tree, nil)
	var result *hnode
	switch {
	case isArray:
		result = &hnode{kind: kindRoot, children: nodes}
	case len(nodes) == 1:
		result = nodes[0]
	default:
		result = &hnode{kind: kindRoot}
	}

	if foot := s.footer(); foot != nil && result.kind != kindText {
		result.children = append(result.children, newline(), foot)
	}
	return result
}

// collect is the unist-util-visit pass that fills the definition maps.
func (s *state) collect(node *mdast.Node) {
	if node.Type == "definition" || node.Type == "footnoteDefinition" {
		byID := s.definitionByID
		if node.Type == "footnoteDefinition" {
			byID = s.footnoteByID
		}
		id := identifierKey(node.Identifier)
		if _, present := byID[id]; !present {
			byID[id] = node
		}
	}
	for _, child := range node.Children {
		s.collect(child)
	}
}

// one is state.one. The result is nothing (nil), one node, or, with isArray,
// a list of nodes (JavaScript distinguishes the two where all() trims after a
// break).
func (s *state) one(node *mdast.Node, parent *mdast.Node) (nodes []*hnode, isArray bool) {
	switch node.Type {
	case "blockquote":
		return one(element("blockquote", wrap(s.all(node), true)))
	case "break":
		return []*hnode{element("br", nil), newline()}, true
	case "code":
		return one(s.code(node))
	case "delete":
		return one(element("del", s.all(node)))
	case "emphasis":
		return one(element("em", s.all(node)))
	case "footnoteReference":
		return one(s.footnoteReference(node))
	case "heading":
		return one(element("h"+string(rune('0'+node.Depth)), s.all(node)))
	case "html", "toml", "yaml", "definition", "footnoteDefinition":
		return nil, false
	case "imageReference":
		if s.definitionByID[identifierKey(node.Identifier)] == nil {
			return s.revert(node), true
		}
		return one(element("img", nil))
	case "image":
		return one(element("img", nil))
	case "inlineCode":
		return one(element("code", []*hnode{textNode(replaceLineEndings(micromark.UnitsOf(node.Value)))}))
	case "linkReference":
		if s.definitionByID[identifierKey(node.Identifier)] == nil {
			return s.revert(node), true
		}
		return one(element("a", s.all(node)))
	case "link":
		return one(element("a", s.all(node)))
	case "listItem":
		return one(s.listItem(node, parent))
	case "list":
		tagName := "ul"
		if node.Ordered {
			tagName = "ol"
		}
		return one(element(tagName, wrap(s.all(node), true)))
	case "paragraph":
		return one(element("p", s.all(node)))
	case "root":
		return one(&hnode{kind: kindRoot, children: wrap(s.all(node), false)})
	case "strong":
		return one(element("strong", s.all(node)))
	case "table":
		return one(s.table(node))
	case "tableCell":
		return one(element("td", s.all(node)))
	case "tableRow":
		return one(s.tableRow(node, parent))
	case "text":
		return one(textNode(trimLines(micromark.UnitsOf(node.Value))))
	case "thematicBreak":
		return one(element("hr", nil))
	}
	// defaultUnknownHandler: a literal becomes text, anything else a div.
	if len(node.Children) == 0 && node.Value != "" {
		return one(textString(node.Value))
	}
	return one(element("div", s.all(node)))
}

func one(node *hnode) ([]*hnode, bool) { return []*hnode{node}, false }

// all is state.all.
func (s *state) all(parent *mdast.Node) []*hnode {
	var values []*hnode
	for index, child := range parent.Children {
		result, isArray := s.one(child, parent)
		if len(result) == 0 && !isArray {
			continue
		}
		if index > 0 && parent.Children[index-1].Type == "break" && !isArray {
			switch head := result[0]; head.kind {
			case kindText:
				head.value = trimMarkdownSpaceStart(head.value)
			case kindElement:
				if len(head.children) > 0 && head.children[0].kind == kindText {
					head.children[0].value = trimMarkdownSpaceStart(head.children[0].value)
				}
			}
		}
		values = append(values, result...)
	}
	return values
}

// wrap is state.wrap.
func wrap(nodes []*hnode, loose bool) []*hnode {
	var result []*hnode
	if loose {
		result = append(result, newline())
	}
	for index, node := range nodes {
		if index > 0 {
			result = append(result, newline())
		}
		result = append(result, node)
	}
	if loose && len(nodes) > 0 {
		result = append(result, newline())
	}
	return result
}

func trimMarkdownSpaceStart(value []uint16) []uint16 {
	index := 0
	for index < len(value) && (value[index] == '\t' || value[index] == ' ') {
		index++
	}
	return value[index:]
}

// replaceLineEndings is value.replace(/\r?\n|\r/g, ' ').
func replaceLineEndings(value []uint16) []uint16 {
	out := make([]uint16, 0, len(value))
	for index := 0; index < len(value); index++ {
		switch value[index] {
		case '\r':
			if index+1 < len(value) && value[index+1] == '\n' {
				index++
			}
			out = append(out, ' ')
		case '\n':
			out = append(out, ' ')
		default:
			out = append(out, value[index])
		}
	}
	return out
}

// trimLines is trim-lines 3.0.1: spaces and tabs around line endings go.
func trimLines(source []uint16) []uint16 {
	var out []uint16
	last := 0
	for index := 0; index < len(source); index++ {
		length := 0
		switch {
		case source[index] == '\r' && index+1 < len(source) && source[index+1] == '\n':
			length = 2
		case source[index] == '\r' || source[index] == '\n':
			length = 1
		default:
			continue
		}
		out = append(out, trimLine(source[last:index], last > 0, true)...)
		out = append(out, source[index:index+length]...)
		index += length - 1
		last = index + 1
	}
	return append(out, trimLine(source[last:], last > 0, false)...)
}

func trimLine(value []uint16, start, end bool) []uint16 {
	startIndex, endIndex := 0, len(value)
	if start {
		for startIndex < endIndex && (value[startIndex] == '\t' || value[startIndex] == ' ') {
			startIndex++
		}
	}
	if end {
		for endIndex > startIndex && (value[endIndex-1] == '\t' || value[endIndex-1] == ' ') {
			endIndex--
		}
	}
	return value[startIndex:endIndex]
}
