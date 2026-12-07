package mdast

import (
	"strconv"
	"strings"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/jstext"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/micromark"
)

// mdast-util-from-markdown 2.0.3: node creators and the handlers for flow
// content (lists, code, definitions, headings, HTML).

func onenterlistordered(c *compiler, _ *micromark.Token) {
	c.data.expectingFirstListItemValue = true
}

func onenterlistitemvalue(c *compiler, token *micromark.Token) {
	if c.data.expectingFirstListItemValue {
		ancestor := c.ancestor()
		ancestor.Start, _ = strconv.Atoi(micromark.String(c.sliceSerialize(token)))
		c.data.expectingFirstListItemValue = false
	}
}

func onexitcodefencedfenceinfo(c *compiler, _ *micromark.Token) {
	data := c.resume()
	c.top().Lang = data
}

func onexitcodefencedfencemeta(c *compiler, _ *micromark.Token) {
	data := c.resume()
	c.top().Meta = data
}

func onexitcodefencedfence(c *compiler, _ *micromark.Token) {
	// Exit if this is the closing fence.
	if c.data.flowCodeInside {
		return
	}
	buffer(c, nil)
	c.data.flowCodeInside = true
}

func onexitcodefenced(c *compiler, _ *micromark.Token) {
	data := c.resume()
	// data.replace(/^(\r?\n|\r)|(\r?\n|\r)$/g, ''): one leading and one trailing
	// line ending.
	data = trimTrailingLineEnding(trimLeadingLineEnding(data))
	c.top().Value = data
	c.data.flowCodeInside = false
}

func onexitcodeindented(c *compiler, _ *micromark.Token) {
	data := c.resume()
	c.top().Value = trimTrailingLineEnding(data)
}

func trimLeadingLineEnding(value string) string {
	if strings.HasPrefix(value, "\r\n") {
		return value[2:]
	}
	if strings.HasPrefix(value, "\n") || strings.HasPrefix(value, "\r") {
		return value[1:]
	}
	return value
}

func trimTrailingLineEnding(value string) string {
	if strings.HasSuffix(value, "\r\n") {
		return value[:len(value)-2]
	}
	if strings.HasSuffix(value, "\n") || strings.HasSuffix(value, "\r") {
		return value[:len(value)-1]
	}
	return value
}

func onexitdefinitionlabelstring(c *compiler, token *micromark.Token) {
	label := c.resume()
	node := c.top()
	node.Label = label
	node.Identifier = identifierOf(c.sliceSerialize(token))
}

func onexitdefinitiontitlestring(c *compiler, _ *micromark.Token) {
	data := c.resume()
	c.top().Title = data
}

func onexitdefinitiondestinationstring(c *compiler, _ *micromark.Token) {
	data := c.resume()
	c.top().URL = data
}

func onexitatxheadingsequence(c *compiler, token *micromark.Token) {
	node := c.top()
	if node.Depth == 0 {
		node.Depth = len(c.sliceSerialize(token))
	}
}

func onexitsetextheadingtext(c *compiler, _ *micromark.Token) {
	c.data.setextHeadingSlurpLineEnding = true
}

func onexitsetextheadinglinesequence(c *compiler, token *micromark.Token) {
	node := c.top()
	// codePointAt(0) === 61: `=`.
	if c.sliceSerialize(token)[0] == '=' {
		node.Depth = 1
	} else {
		node.Depth = 2
	}
}

func onexitsetextheading(c *compiler, _ *micromark.Token) {
	c.data.setextHeadingSlurpLineEnding = false
}

func onexithtmlflow(c *compiler, _ *micromark.Token) {
	data := c.resume()
	c.top().Value = data
}

func onexithtmltext(c *compiler, _ *micromark.Token) {
	data := c.resume()
	c.top().Value = data
}

func onexitcodetext(c *compiler, _ *micromark.Token) {
	data := c.resume()
	c.top().Value = data
}

// identifierOf is normalizeIdentifier(string).toLowerCase() over the token's
// source.
func identifierOf(units []uint16) string {
	return jstext.Lower(micromark.NormalizeIdentifier(micromark.String(units)))
}

// Creaters.

func blockQuote(*micromark.Token) *Node { return &Node{Type: "blockquote"} }

func codeFlow(*micromark.Token) *Node { return &Node{Type: "code"} }

func codeText(*micromark.Token) *Node { return &Node{Type: "inlineCode"} }

func definition(*micromark.Token) *Node { return &Node{Type: "definition"} }

func emphasis(*micromark.Token) *Node { return &Node{Type: "emphasis"} }

func heading(*micromark.Token) *Node { return &Node{Type: "heading"} }

func hardBreak(*micromark.Token) *Node { return &Node{Type: "break"} }

func html(*micromark.Token) *Node { return &Node{Type: "html"} }

func image(*micromark.Token) *Node { return &Node{Type: "image"} }

func link(*micromark.Token) *Node { return &Node{Type: "link"} }

func list(token *micromark.Token) *Node {
	return &Node{Type: "list", Ordered: token.Type == "listOrdered", Spread: token.Spread}
}

func listItem(token *micromark.Token) *Node {
	return &Node{Type: "listItem", Spread: token.Spread}
}

func paragraph(*micromark.Token) *Node { return &Node{Type: "paragraph"} }

func strong(*micromark.Token) *Node { return &Node{Type: "strong"} }

func text() *Node { return &Node{Type: "text"} }

func thematicBreak(*micromark.Token) *Node { return &Node{Type: "thematicBreak"} }
