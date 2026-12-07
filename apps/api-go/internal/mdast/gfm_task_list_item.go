package mdast

import (
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/micromark"
)

// mdast-util-gfm-task-list-item 2.0.0, fromMarkdown half.

func gfmTaskListItemFromMarkdown() *extension {
	return &extension{
		exit: map[string]handler{
			"taskListCheckValueChecked":   exitCheck,
			"taskListCheckValueUnchecked": exitCheck,
			"paragraph":                   exitParagraphWithTaskListItem,
		},
	}
}

func exitCheck(c *compiler, token *micromark.Token) {
	// We're always in a paragraph, in a list item.
	checked := token.Type == "taskListCheckValueChecked"
	c.ancestor().Checked = &checked
}

func exitParagraphWithTaskListItem(c *compiler, token *micromark.Token) {
	var parent *Node
	if len(c.stack) >= 2 {
		parent = c.ancestor()
	}

	if parent != nil && parent.Type == "listItem" && parent.Checked != nil {
		node := c.top()
		var head *Node
		if len(node.Children) > 0 {
			head = node.Children[0]
		}

		if head != nil && head.Type == "text" {
			var firstParagraph *Node
			for _, sibling := range parent.Children {
				if sibling.Type == "paragraph" {
					firstParagraph = sibling
					break
				}
			}

			if firstParagraph == node {
				// Must start with a space or a tab.
				units := micromark.UnitsOf(head.Value)
				if len(units) > 0 {
					units = units[1:]
				}
				head.Value = micromark.String(units)

				if len(head.Value) == 0 {
					node.Children = node.Children[1:]
				} else if node.Position != nil && head.Position != nil {
					head.Position.Start.Column++
					head.Position.Start.Offset++
					node.Position.Start = head.Position.Start
				}
			}
		}
	}

	c.exit(token)
}
