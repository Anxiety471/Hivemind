package mdast

import "github.com/Anxiety471/Hivemind/apps/api-go/internal/micromark"

// mdast-util-gfm-footnote 2.1.0, fromMarkdown half.

func gfmFootnoteFromMarkdown() *extension {
	return &extension{
		enter: map[string]handler{
			"gfmFootnoteCallString":            enterFootnoteCallString,
			"gfmFootnoteCall":                  enterFootnoteCall,
			"gfmFootnoteDefinitionLabelString": enterFootnoteDefinitionLabelString,
			"gfmFootnoteDefinition":            enterFootnoteDefinition,
		},
		exit: map[string]handler{
			"gfmFootnoteCallString":            exitFootnoteCallString,
			"gfmFootnoteCall":                  exitFootnoteCall,
			"gfmFootnoteDefinitionLabelString": exitFootnoteDefinitionLabelString,
			"gfmFootnoteDefinition":            exitFootnoteDefinition,
		},
	}
}

func enterFootnoteCallString(c *compiler, _ *micromark.Token) { buffer(c, nil) }

func enterFootnoteCall(c *compiler, token *micromark.Token) {
	c.enter(&Node{Type: "footnoteReference"}, token)
}

func enterFootnoteDefinitionLabelString(c *compiler, _ *micromark.Token) { buffer(c, nil) }

func enterFootnoteDefinition(c *compiler, token *micromark.Token) {
	c.enter(&Node{Type: "footnoteDefinition"}, token)
}

func exitFootnoteCallString(c *compiler, token *micromark.Token) {
	label := c.resume()
	node := c.top()
	node.Identifier = identifierOf(c.sliceSerialize(token))
	node.Label = label
}

func exitFootnoteCall(c *compiler, token *micromark.Token) { c.exit(token) }

func exitFootnoteDefinitionLabelString(c *compiler, token *micromark.Token) {
	label := c.resume()
	node := c.top()
	node.Identifier = identifierOf(c.sliceSerialize(token))
	node.Label = label
}

func exitFootnoteDefinition(c *compiler, token *micromark.Token) { c.exit(token) }
