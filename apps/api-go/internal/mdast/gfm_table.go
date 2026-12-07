package mdast

import (
	"strings"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/micromark"
)

// mdast-util-gfm-table 2.0.0, fromMarkdown half.

func gfmTableFromMarkdown() *extension {
	return &extension{
		enter: map[string]handler{
			"table":       enterTable,
			"tableData":   enterCell,
			"tableHeader": enterCell,
			"tableRow":    enterRow,
		},
		exit: map[string]handler{
			"codeText":    exitCodeText,
			"table":       exitTable,
			"tableData":   exitTableNode,
			"tableHeader": exitTableNode,
			"tableRow":    exitTableNode,
		},
	}
}

func enterTable(c *compiler, token *micromark.Token) {
	align := make([]string, len(token.Align))
	for index, d := range token.Align {
		if d != "none" {
			align[index] = d
		}
	}
	c.enter(&Node{Type: "table", Align: align}, token)
	c.data.inTable = true
}

func exitTable(c *compiler, token *micromark.Token) {
	c.exit(token)
	c.data.inTable = false
}

func enterRow(c *compiler, token *micromark.Token) {
	c.enter(&Node{Type: "tableRow"}, token)
}

func exitTableNode(c *compiler, token *micromark.Token) {
	c.exit(token)
}

func enterCell(c *compiler, token *micromark.Token) {
	c.enter(&Node{Type: "tableCell"}, token)
}

// Overwrite the default code text data handler to unescape escaped pipes when
// they are in tables.
func exitCodeText(c *compiler, token *micromark.Token) {
	value := c.resume()
	if c.data.inTable {
		value = unescapePipes(value)
	}
	c.top().Value = value
	c.exit(token)
}

// unescapePipes is value.replace(/\\([\\|])/g, replace): pipes work, backslashes
// don't (but can't escape pipes).
func unescapePipes(value string) string {
	if !strings.Contains(value, `\`) {
		return value
	}
	var out strings.Builder
	for index := 0; index < len(value); index++ {
		if value[index] == '\\' && index+1 < len(value) && (value[index+1] == '\\' || value[index+1] == '|') {
			if value[index+1] == '|' {
				out.WriteByte('|')
			} else {
				out.WriteString(`\\`)
			}
			index++
			continue
		}
		out.WriteByte(value[index])
	}
	return out.String()
}
