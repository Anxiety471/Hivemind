package mdast

import (
	"slices"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/micromark"
)

// mdast-util-from-markdown 2.0.3: handlers for text content (data, line
// endings, links, images, references, character references, autolinks).

func onenterdata(c *compiler, token *micromark.Token) {
	node := c.top()
	tail := lastChild(node)
	if tail == nil || tail.Type != "text" {
		// Add a new text node.
		tail = text()
		tail.Position = &Position{Start: point(token.Start)}
		node.Children = append(node.Children, tail)
	}
	c.stack = append(c.stack, tail)
}

func onexitdata(c *compiler, token *micromark.Token) {
	tail := c.stack[len(c.stack)-1]
	c.stack = c.stack[:len(c.stack)-1]
	tail.appendValue(micromark.String(c.sliceSerialize(token)))
	tail.Position.End = point(token.End)
}

func lastChild(node *Node) *Node {
	if len(node.Children) == 0 {
		return nil
	}
	return node.Children[len(node.Children)-1]
}

func onexitlineending(c *compiler, token *micromark.Token) {
	context := c.top()
	// If we're at a hard break, include the line ending in there.
	if c.data.atHardBreak {
		tail := lastChild(context)
		tail.Position.End = point(token.End)
		c.data.atHardBreak = false
		return
	}
	if !c.data.setextHeadingSlurpLineEnding && slices.Contains(c.config.canContainEols, context.Type) {
		onenterdata(c, token)
		onexitdata(c, token)
	}
}

func onexithardbreak(c *compiler, _ *micromark.Token) {
	c.data.atHardBreak = true
}

func onexitlink(c *compiler, _ *micromark.Token) { exitLinkOrImage(c) }

func onexitimage(c *compiler, _ *micromark.Token) { exitLinkOrImage(c) }

// exitLinkOrImage is the shared body of onexitlink and onexitimage.
func exitLinkOrImage(c *compiler) {
	node := c.top()
	// Note: there are also `identifier` and `label` fields on this link node!
	// These are used / cleaned here.
	if c.data.inReference {
		referenceType := c.data.referenceType
		if referenceType == "" {
			referenceType = "shortcut"
		}
		node.Type += "Reference"
		node.ReferenceType = referenceType
		node.URL = ""
		node.Title = ""
	} else {
		node.Identifier = ""
		node.Label = ""
	}
	c.data.referenceType = ""
}

func onexitlabeltext(c *compiler, token *micromark.Token) {
	units := c.sliceSerialize(token)
	ancestor := c.ancestor()
	ancestor.Label = micromark.String(micromark.DecodeStringUnits(units))
	ancestor.Identifier = identifierOf(units)
}

func onexitlabel(c *compiler, _ *micromark.Token) {
	fragment := c.top()
	value := c.resume()
	node := c.top()
	// Assume a reference.
	c.data.inReference = true
	if node.Type == "link" {
		node.Children = fragment.Children
	} else {
		node.Alt = value
	}
}

func onexitresourcedestinationstring(c *compiler, _ *micromark.Token) {
	data := c.resume()
	c.top().URL = data
}

func onexitresourcetitlestring(c *compiler, _ *micromark.Token) {
	data := c.resume()
	c.top().Title = data
}

func onexitresource(c *compiler, _ *micromark.Token) {
	c.data.inReference = false
}

func onenterreference(c *compiler, _ *micromark.Token) {
	c.data.referenceType = "collapsed"
}

func onexitreferencestring(c *compiler, token *micromark.Token) {
	label := c.resume()
	node := c.top()
	node.Label = label
	node.Identifier = identifierOf(c.sliceSerialize(token))
	c.data.referenceType = "full"
}

func onexitcharacterreferencemarker(c *compiler, token *micromark.Token) {
	c.data.characterReferenceType = token.Type
}

func onexitcharacterreferencevalue(c *compiler, token *micromark.Token) {
	data := micromark.String(c.sliceSerialize(token))
	typ := c.data.characterReferenceType
	var value string
	if typ != "" {
		base := 16
		if typ == "characterReferenceMarkerNumeric" {
			base = 10
		}
		value = micromark.String(micromark.DecodeNumericCharacterReference(data, base))
		c.data.characterReferenceType = ""
	} else {
		// decodeNamedCharacterReference returns false for an unknown name, which
		// `+=` appends as "false"; the construct only accepts known names.
		result, ok := micromark.DecodeNamedCharacterReference(data)
		if !ok {
			result = "false"
		}
		value = result
	}
	c.top().appendValue(value)
}

func onexitcharacterreference(c *compiler, token *micromark.Token) {
	tail := c.stack[len(c.stack)-1]
	c.stack = c.stack[:len(c.stack)-1]
	tail.Position.End = point(token.End)
}

func onexitautolinkprotocol(c *compiler, token *micromark.Token) {
	onexitdata(c, token)
	c.top().URL = micromark.String(c.sliceSerialize(token))
}

func onexitautolinkemail(c *compiler, token *micromark.Token) {
	onexitdata(c, token)
	c.top().URL = "mailto:" + micromark.String(c.sliceSerialize(token))
}
