package mdast

import "github.com/Anxiety471/Hivemind/apps/api-go/internal/micromark"

// mdast-util-gfm-strikethrough 2.0.0, fromMarkdown half.

func gfmStrikethroughFromMarkdown() *extension {
	return &extension{
		canContainEols: []string{"delete"},
		enter:          map[string]handler{"strikethrough": enterStrikethrough},
		exit:           map[string]handler{"strikethrough": exitStrikethrough},
	}
}

func enterStrikethrough(c *compiler, token *micromark.Token) {
	c.enter(&Node{Type: "delete"}, token)
}

func exitStrikethrough(c *compiler, token *micromark.Token) { c.exit(token) }
