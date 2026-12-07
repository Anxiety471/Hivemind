package mdast

import "slices"

// mdast-util-find-and-replace 3.0.0 with unist-util-visit-parents 6.0.1 and
// unist-util-is 6.0.0 folded in for the one use the GFM autolink literal
// transform makes of them: visit every `text` node (in document order), skip
// those with an ignored ancestor type, and splice replacements in.

// regexMatch is one RegExp exec result: the match's code-unit span and its
// capture groups (-1 for a group that did not participate).
type regexMatch struct {
	index  int
	end    int
	input  []uint16
	groups [][2]int
}

// group is match[n]'s text.
func (m *regexMatch) group(n int) []uint16 {
	if m.groups[n][0] < 0 {
		return nil
	}
	return m.input[m.groups[n][0]:m.groups[n][1]]
}

// finder is a global RegExp's exec from lastIndex: the first match at or after
// from, or nil.
type finder func(input []uint16, from int) *regexMatch

// replacer is the replace function: the replacement nodes, or ok == false for
// JavaScript's `false` ("it wasn't a match after all").
type replacer func(m *regexMatch) (nodes []*Node, ok bool)

type findPair struct {
	find    finder
	replace replacer
}

// findAndReplace is findAndReplace(tree, list, {ignore: ignore}); ignore is a
// list of node types.
func findAndReplace(tree *Node, list []findPair, ignore []string) {
	for _, pair := range list {
		var parents []*Node
		visitText(tree, &parents, 0, func(node *Node, parents []*Node, offset int) (int, bool) {
			var grandparent *Node
			for _, parent := range parents {
				for _, ignored := range ignore {
					if parent.Type == ignored {
						return 0, false
					}
				}
				grandparent = parent
			}
			if grandparent != nil {
				return replaceInText(pair, node, parents, offset)
			}
			return 0, false
		})
	}
}

// visitText is visitParents(tree, 'text', visitor): the visitor's number result
// is the index the parent continues from.
func visitText(node *Node, parents *[]*Node, offset int, visitor func(*Node, []*Node, int) (int, bool)) (int, bool) {
	var next int
	var hasNext bool
	if node.Type == "text" {
		next, hasNext = visitor(node, *parents, offset)
	}
	if len(node.Children) > 0 {
		*parents = append(*parents, node)
		for childOffset := 0; childOffset < len(node.Children); {
			childNext, childHasNext := visitText(node.Children[childOffset], parents, childOffset, visitor)
			if childHasNext {
				childOffset = childNext
			} else {
				childOffset++
			}
		}
		*parents = (*parents)[:len(*parents)-1]
	}
	return next, hasNext
}

func replaceInText(pair findPair, node *Node, parents []*Node, offset int) (int, bool) {
	parent := parents[len(parents)-1]
	input := textUnits(node)
	start := 0
	// The visitor knows the child's offset; the search is only a safeguard.
	index := offset
	if index >= len(parent.Children) || parent.Children[index] != node {
		index = indexOfChild(parent, node)
	}
	change := false
	var nodes []*Node

	lastIndex := 0
	match := pair.find(input, lastIndex)
	for match != nil {
		position := match.index
		value, ok := pair.replace(match)

		if !ok {
			// False acts as if there was no match: resume right after its start.
			lastIndex = position + 1
		} else {
			if start != position {
				nodes = append(nodes, &Node{Type: "text", Value: unitsString(input[start:position])})
			}
			nodes = append(nodes, value...)
			start = match.end
			lastIndex = match.end
			change = true
		}

		match = pair.find(input, lastIndex)
	}

	if change {
		if start < len(input) {
			nodes = append(nodes, &Node{Type: "text", Value: unitsString(input[start:])})
		}
		parent.Children = slices.Replace(parent.Children, index, index+1, nodes...)
	} else {
		nodes = []*Node{node}
	}

	return index + len(nodes), true
}

func indexOfChild(parent, node *Node) int {
	for index, child := range parent.Children {
		if child == node {
			return index
		}
	}
	return -1
}
