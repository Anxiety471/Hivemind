package hasttext

import "strconv"

// footer is footer.js with the default options: a section holding the
// "Footnotes" heading and an ordered list of the referenced definitions, each
// ending in "↩" back references (with a superscript count from the second
// reference on). Nil when no definition was referenced.
func (s *state) footer() *hnode {
	var listItems []*hnode

	// Rendering a definition can reference further footnotes, so the order
	// is re-read each round.
	for referenceIndex := 0; referenceIndex < len(s.footnoteOrder); referenceIndex++ {
		id := s.footnoteOrder[referenceIndex]
		definition := s.footnoteByID[id]
		if definition == nil {
			continue
		}

		content := s.all(definition)

		var backReferences []*hnode
		for rereferenceIndex := 1; rereferenceIndex <= s.footnoteCounts[id]; rereferenceIndex++ {
			if len(backReferences) > 0 {
				backReferences = append(backReferences, textString(" "))
			}
			// defaultFootnoteBackContent.
			children := []*hnode{textString("↩")}
			if rereferenceIndex > 1 {
				children = append(children, element("sup", []*hnode{textString(strconv.Itoa(rereferenceIndex))}))
			}
			backReferences = append(backReferences, element("a", children))
		}

		if tail := lastNode(content); tail != nil && tail.kind == kindElement && tail.tagName == "p" {
			if tailTail := lastNode(tail.children); tailTail != nil && tailTail.kind == kindText {
				tailTail.value = append(tailTail.value, ' ')
			} else {
				tail.children = append(tail.children, textString(" "))
			}
			tail.children = append(tail.children, backReferences...)
		} else {
			content = append(content, backReferences...)
		}

		listItems = append(listItems, element("li", wrap(content, true)))
	}

	if len(listItems) == 0 {
		return nil
	}

	return element("section", []*hnode{
		element("h2", []*hnode{textString("Footnotes")}),
		newline(),
		element("ol", wrap(listItems, true)),
		newline(),
	})
}

func lastNode(nodes []*hnode) *hnode {
	if len(nodes) == 0 {
		return nil
	}
	return nodes[len(nodes)-1]
}
