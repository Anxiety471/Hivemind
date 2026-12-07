package hasttext

// item is one entry of hast-util-to-text's results: either a required line
// break count (a JavaScript number) or a string.
type item struct {
	isCount bool
	count   int
	text    []uint16
}

func ptr(value item) *item { return &value }

func countItem(count int) item { return item{isCount: true, count: count} }

func textItem(text []uint16) item { return item{text: text} }

// collectionInfo is the `info` object of the rendered text collection steps.
type collectionInfo struct {
	breakAfter  bool
	breakBefore bool
	rowAfter    bool
	whitespace  string
}

const (
	whitespaceNormal = "normal"
)

func notRendered(tagName string) bool {
	switch tagName {
	case "datalist", "head", "noembed", "noframes", "noscript", "rp", "script", "style", "template", "title":
		return true
	}
	return false
}

func blockOrCaption(tagName string) bool {
	switch tagName {
	case "address", "article", "aside", "blockquote", "body", "caption", "center", "dd", "dialog",
		"dir", "dl", "dt", "div", "figure", "figcaption", "footer", "form", "h1", "h2", "h3", "h4",
		"h5", "h6", "header", "hgroup", "hr", "html", "legend", "li", "listing", "main", "menu",
		"nav", "ol", "p", "plaintext", "pre", "section", "ul", "xmp":
		return true
	}
	return false
}

func tablePart(tagName string) bool {
	switch tagName {
	case "caption", "col", "colgroup", "tbody", "td", "tfoot", "th", "thead", "tr":
		return true
	}
	return false
}

func cell(node *hnode) bool {
	return node.kind == kindElement && (node.tagName == "td" || node.tagName == "th")
}

func row(node *hnode) bool { return node.kind == kindElement && node.tagName == "tr" }

func rowGroup(node *hnode) bool {
	return node.kind == kindElement &&
		(node.tagName == "tbody" || node.tagName == "tfoot" || node.tagName == "thead")
}

func rowOrRowGroupWithRow(node *hnode) bool {
	if row(node) {
		return true
	}
	if rowGroup(node) {
		for _, child := range node.children {
			if row(child) {
				return true
			}
		}
	}
	return false
}

// toText is hast-util-to-text's toText with the default options.
func toText(tree *hnode) []uint16 {
	var children []*hnode
	if tree.kind != kindText {
		children = tree.children
	}
	block := tree.kind == kindElement && blockOrCaption(tree.tagName)
	inTable := tree.kind == kindElement && (tree.tagName == "table" || rowGroup(tree))
	whitespace := inferWhitespace(tree, whitespaceNormal)

	var results []item
	if tree.kind == kindText {
		results = append(results, collectText(tree, collectionInfo{
			breakAfter:  true,
			breakBefore: true,
			whitespace:  whitespace,
		})...)
	}

	for index, child := range children {
		breakAfter := block
		if index+1 < len(children) {
			next := children[index+1]
			breakAfter = next.kind == kindElement && next.tagName == "br"
		}
		breakBefore := index == 0 && block
		rowAfter := false
		if inTable {
			rowAfter = inferRowAfter(tree, index, false)
		}
		results = append(results, renderedTextCollection(child, index, tree, collectionInfo{
			breakAfter:  breakAfter,
			breakBefore: breakBefore,
			rowAfter:    rowAfter,
			whitespace:  whitespace,
		})...)
	}

	var result []uint16
	count := 0
	countSet := false
	for _, value := range results {
		if value.isCount {
			if countSet && value.count > count {
				count = value.count
			}
			continue
		}
		if len(value.text) == 0 {
			continue
		}
		if countSet && count > -1 {
			if count == 0 {
				result = append(result, ' ')
			} else {
				for range count {
					result = append(result, '\n')
				}
			}
		}
		count = -1
		countSet = true
		result = append(result, value.text...)
	}
	return result
}

func renderedTextCollection(node *hnode, index int, parent *hnode, info collectionInfo) []item {
	switch node.kind {
	case kindElement:
		return collectElement(node, index, parent, info)
	case kindText:
		// White space in a table, row group, or row, between table parts, is
		// not rendered.
		if whitespaceOnly(node.value) && parent.kind == kindElement &&
			(parent.tagName == "table" || parent.tagName == "tr" || rowGroup(parent)) {
			var before, after *hnode
			if index > 0 {
				before = parent.children[index-1]
			}
			if index+1 < len(parent.children) {
				after = parent.children[index+1]
			}
			if (before == nil || (before.kind == kindElement && tablePart(before.tagName))) &&
				(after == nil || (after.kind == kindElement && tablePart(after.tagName))) {
				return nil
			}
		}
		if info.whitespace == whitespaceNormal {
			return collectText(node, info)
		}
		return []item{textItem(node.value)}
	}
	return nil
}

func collectElement(node *hnode, position int, parent *hnode, info collectionInfo) []item {
	whitespace := inferWhitespace(node, info.whitespace)
	children := node.children
	inTable := node.tagName == "table" || rowGroup(node)

	var items []item
	if notRendered(node.tagName) || node.tagName == "dialog" {
		return items
	}

	var prefix int
	var suffix *item
	switch {
	case node.tagName == "br":
		suffix = ptr(textItem([]uint16{'\n'}))
	case row(node) && (info.rowAfter || after(parent, position, row)):
		suffix = ptr(textItem([]uint16{'\n'}))
	case node.tagName == "p":
		prefix = 2
		suffix = ptr(countItem(2))
	case blockOrCaption(node.tagName):
		prefix = 1
		suffix = ptr(countItem(1))
	}

	for index, child := range children {
		breakAfter := suffix != nil
		if index+1 < len(children) {
			next := children[index+1]
			breakAfter = next.kind == kindElement && next.tagName == "br"
		}
		breakBefore := index == 0 && prefix != 0
		rowAfter := info.rowAfter
		if inTable {
			rowAfter = inferRowAfter(node, index, info.rowAfter)
		}
		items = append(items, renderedTextCollection(child, index, node, collectionInfo{
			breakAfter:  breakAfter,
			breakBefore: breakBefore,
			rowAfter:    rowAfter,
			whitespace:  whitespace,
		})...)
	}

	if cell(node) && after(parent, position, cell) {
		items = append(items, textItem([]uint16{'\t'}))
	}
	if prefix != 0 {
		items = append([]item{countItem(prefix)}, items...)
	}
	if suffix != nil {
		items = append(items, *suffix)
	}
	return items
}

func collectText(node *hnode, info collectionInfo) []item {
	value := node.value
	var lines [][]uint16
	start := 0
	for start <= len(value) {
		end := len(value)
		for index := start; index < len(value); index++ {
			if value[index] == '\n' {
				end = index
				break
			}
		}
		segment := make([]uint16, 0, end-start)
		for _, unit := range value[start:end] {
			if invisible(unit) {
				continue
			}
			segment = append(segment, unit)
		}
		// A line that is not the first (last) of the node sits right after (before)
		// a segment break, which is what `true` says; only the node's own first
		// and last line take the break its neighbours imply.
		breakBefore, breakAfter := true, true
		if start == 0 {
			breakBefore = info.breakBefore
		}
		if end == len(value) {
			breakAfter = info.breakAfter
		}
		lines = append(lines, trimAndCollapseSpacesAndTabs(segment, breakBefore, breakAfter))
		start = end + 1
	}

	var result []item
	join := 0
	joinSet := false
	for index, line := range lines {
		lastZeroWidth := len(line) > 0 && line[len(line)-1] == 0x200b
		nextZeroWidth := index+1 < len(lines) && len(lines[index+1]) > 0 && lines[index+1][0] == 0x200b
		switch {
		case lastZeroWidth || nextZeroWidth:
			result = append(result, textItem(line))
			joinSet = false
		case len(line) > 0:
			if joinSet {
				result = append(result, countItem(join))
			}
			result = append(result, textItem(line))
			join = 0
			joinSet = true
		case index == 0 || index == len(lines)-1:
			result = append(result, countItem(0))
		}
	}
	return result
}

// trimAndCollapseSpacesAndTabs collapses runs of tabs and spaces to one space,
// dropping the run at a break boundary.
func trimAndCollapseSpacesAndTabs(value []uint16, breakBefore, breakAfter bool) []uint16 {
	var parts [][]uint16
	start := 0
	end := len(value)
	for start < len(value) {
		matchIndex, matchLength := -1, 0
		for index := start; index < len(value); index++ {
			if value[index] == '\t' || value[index] == ' ' {
				matchIndex = index
				for index < len(value) && (value[index] == '\t' || value[index] == ' ') {
					index++
				}
				matchLength = index - matchIndex
				break
			}
		}
		if matchIndex < 0 {
			end = len(value)
		} else {
			end = matchIndex
			if start == 0 && end == 0 && !breakBefore {
				parts = append(parts, nil)
			}
		}
		if start != end {
			parts = append(parts, value[start:end])
		}
		if matchIndex < 0 {
			start = end
		} else {
			start = end + matchLength
		}
	}
	if start != end && !breakAfter {
		parts = append(parts, nil)
	}

	var result []uint16
	for index, part := range parts {
		if index > 0 {
			result = append(result, ' ')
		}
		result = append(result, part...)
	}
	return result
}

// invisible is the [\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069] class.
func invisible(unit uint16) bool {
	switch unit {
	case 0x061C, 0x200E, 0x200F, 0x202A, 0x202B, 0x202C, 0x202D, 0x202E, 0x2066, 0x2067, 0x2068, 0x2069:
		return true
	}
	return false
}

// whitespaceOnly is /^[\t\n\f\r ]+$/.
func whitespaceOnly(value []uint16) bool {
	if len(value) == 0 {
		return false
	}
	for _, unit := range value {
		switch unit {
		case '\t', '\n', '\f', '\r', ' ':
		default:
			return false
		}
	}
	return true
}

// inferWhitespace is inferWhitespace; `wrap` and `noWrap` properties are never
// set by toHast, so only the defaults apply.
func inferWhitespace(node *hnode, whitespace string) string {
	if node.kind != kindElement {
		return whitespace
	}
	switch node.tagName {
	case "listing", "plaintext", "xmp":
		return "pre"
	case "nobr":
		return "nowrap"
	case "pre":
		return "pre"
	case "td", "th":
		return whitespace
	case "textarea":
		return "pre-wrap"
	}
	return whitespace
}

func inferRowAfter(parent *hnode, index int, rowAfter bool) bool {
	if parent.kind == kindElement && parent.tagName == "table" {
		return after(parent, index, rowOrRowGroupWithRow)
	}
	return rowAfter
}

// after reports whether a later sibling matches test.
func after(parent *hnode, index int, test func(*hnode) bool) bool {
	for index++; index < len(parent.children); index++ {
		child := parent.children[index]
		if child.kind == kindElement && test(child) {
			return true
		}
	}
	return false
}
