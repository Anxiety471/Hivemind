package mdast

import "strings"

// mdast-util-to-string 4.0.0, with its default options (image alt and HTML
// included).

// ToString is toString(node): the node's text content.
func ToString(node *Node) string {
	if node == nil {
		return ""
	}
	if hasValue(node.Type) {
		return node.Value
	}
	if node.Alt != "" {
		return node.Alt
	}
	var out strings.Builder
	for _, child := range node.Children {
		out.WriteString(ToString(child))
	}
	return out.String()
}

// hasValue is `'value' in node`: the literal node types carry a value even when
// it is empty.
func hasValue(nodeType string) bool {
	switch nodeType {
	case "text", "inlineCode", "code", "html":
		return true
	}
	return false
}
