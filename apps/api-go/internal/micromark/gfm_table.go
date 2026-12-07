package micromark

import "sort"

// micromark-extension-gfm-table: lib/syntax.js, lib/edit-map.js, lib/infer.js.

// gfmTable is the table construct.
var gfmTable = &Construct{
	Name:       "table",
	Tokenize:   tokenizeTable,
	ResolveAll: resolveTable,
}

// gfmTableExtension is gfmTable().
func gfmTableExtension() *Extension {
	return &Extension{Flow: ConstructTable{Null: {gfmTable}}}
}

func tokenizeTable(c *Context, e *Effects, ok State, nok State) State {
	size := 0
	sizeB := 0
	seen := false

	var start, headRowBefore, headRowStart, headRowBreak, headRowData, headRowEscape State
	var headDelimiterStart, headDelimiterBefore, headDelimiterCellBefore, headDelimiterValueBefore State
	var headDelimiterLeftAlignmentAfter, headDelimiterFiller, headDelimiterRightAlignmentAfter State
	var headDelimiterCellAfter, headDelimiterNok State
	var bodyRowStart, bodyRowBreak, bodyRowData, bodyRowEscape State

	// Start of a GFM table.
	//
	// If there is a valid table row or table head before, then we try to parse
	// another row.
	// Otherwise, we try to parse a head.
	start = func(code Code) State {
		index := len(c.Events) - 1
		for index > -1 {
			typ := c.Events[index].Token.Type
			if typ == "lineEnding" ||
				// Note: markdown-rs uses `whitespace` instead of `linePrefix`
				typ == "linePrefix" {
				index--
			} else {
				break
			}
		}
		tail := ""
		if index > -1 {
			tail = c.Events[index].Token.Type
		}
		body := tail == "tableHead" || tail == "tableRow"

		// Don't allow lazy body rows.
		if body && c.Parser.Lazy[c.Now().Line] {
			return nok(code)
		}
		if body {
			return bodyRowStart(code)
		}
		return headRowBefore(code)
	}

	// Before table head row.
	headRowBefore = func(code Code) State {
		e.Enter("tableHead", nil)
		e.Enter("tableRow", nil)
		return headRowStart(code)
	}

	// Before table head row, after whitespace.
	headRowStart = func(code Code) State {
		if code == '|' {
			return headRowBreak(code)
		}

		// To do: micromark-js should let us parse our own whitespace in extensions,
		// like `markdown-rs`:
		//
		// ```js
		// // 4+ spaces.
		// if (markdownSpace(code)) {
		//   return nok(code)
		// }
		// ```

		seen = true
		// Count the first character, that isn't a pipe, double.
		sizeB++
		return headRowBreak(code)
	}

	// At break in table head row.
	headRowBreak = func(code Code) State {
		if code == Null {
			// Note: in `markdown-rs`, we need to reset, in `micromark-js` we don't.
			return nok(code)
		}
		if MarkdownLineEnding(code) {
			// If anything other than one pipe (ignoring whitespace) was used, it's fine.
			if sizeB > 1 {
				sizeB = 0
				// To do: check if this works.
				// Feel free to interrupt:
				c.Interrupt = true
				e.Exit("tableRow")
				e.Enter("lineEnding", nil)
				e.Consume(code)
				e.Exit("lineEnding")
				return headDelimiterStart
			}

			// Note: in `markdown-rs`, we need to reset, in `micromark-js` we don't.
			return nok(code)
		}
		if MarkdownSpace(code) {
			// To do: check if this is fine.
			// effects.attempt(State::Next(StateName::GfmTableHeadRowBreak), State::Nok)
			// State::Retry(space_or_tab(tokenizer))
			return factorySpace(e, headRowBreak, "whitespace", 0)(code)
		}
		sizeB++
		if seen {
			seen = false
			// Header cell count.
			size++
		}
		if code == '|' {
			e.Enter("tableCellDivider", nil)
			e.Consume(code)
			e.Exit("tableCellDivider")
			// Whether a delimiter was seen.
			seen = true
			return headRowBreak
		}

		// Anything else is cell data.
		e.Enter("data", nil)
		return headRowData(code)
	}

	// In table head row data.
	headRowData = func(code Code) State {
		if code == Null || code == '|' || MarkdownLineEndingOrSpace(code) {
			e.Exit("data")
			return headRowBreak(code)
		}
		e.Consume(code)
		if code == '\\' {
			return headRowEscape
		}
		return headRowData
	}

	// In table head row escape.
	headRowEscape = func(code Code) State {
		if code == '\\' || code == '|' {
			e.Consume(code)
			return headRowData
		}
		return headRowData(code)
	}

	// Before delimiter row.
	headDelimiterStart = func(code Code) State {
		// Reset `interrupt`.
		c.Interrupt = false

		// Note: in `markdown-rs`, we need to handle piercing here too.
		if c.Parser.Lazy[c.Now().Line] {
			return nok(code)
		}
		e.Enter("tableDelimiterRow", nil)
		// Track if we've seen a `:` or `|`.
		seen = false
		if MarkdownSpace(code) {
			limit := 4
			if c.Parser.Constructs.Disabled("codeIndented") {
				limit = 0
			}
			return factorySpace(e, headDelimiterBefore, "linePrefix", limit)(code)
		}
		return headDelimiterBefore(code)
	}

	// Before delimiter row, after optional whitespace.
	//
	// Reused when a `|` is found later, to parse another cell.
	headDelimiterBefore = func(code Code) State {
		if code == '-' || code == ':' {
			return headDelimiterValueBefore(code)
		}
		if code == '|' {
			seen = true
			// If we start with a pipe, we open a cell marker.
			e.Enter("tableCellDivider", nil)
			e.Consume(code)
			e.Exit("tableCellDivider")
			return headDelimiterCellBefore
		}

		// More whitespace / empty row not allowed at start.
		return headDelimiterNok(code)
	}

	// After `|`, before delimiter cell.
	headDelimiterCellBefore = func(code Code) State {
		if MarkdownSpace(code) {
			return factorySpace(e, headDelimiterValueBefore, "whitespace", 0)(code)
		}
		return headDelimiterValueBefore(code)
	}

	// Before delimiter cell value.
	headDelimiterValueBefore = func(code Code) State {
		// Align: left.
		if code == ':' {
			sizeB++
			seen = true
			e.Enter("tableDelimiterMarker", nil)
			e.Consume(code)
			e.Exit("tableDelimiterMarker")
			return headDelimiterLeftAlignmentAfter
		}

		// Align: none.
		if code == '-' {
			sizeB++
			// To do: seems weird that this *isn't* left aligned, but that state is used?
			return headDelimiterLeftAlignmentAfter(code)
		}
		if code == Null || MarkdownLineEnding(code) {
			return headDelimiterCellAfter(code)
		}
		return headDelimiterNok(code)
	}

	// After delimiter cell left alignment marker.
	headDelimiterLeftAlignmentAfter = func(code Code) State {
		if code == '-' {
			e.Enter("tableDelimiterFiller", nil)
			return headDelimiterFiller(code)
		}

		// Anything else is not ok after the left-align colon.
		return headDelimiterNok(code)
	}

	// In delimiter cell filler.
	headDelimiterFiller = func(code Code) State {
		if code == '-' {
			e.Consume(code)
			return headDelimiterFiller
		}

		// Align is `center` if it was `left`, `right` otherwise.
		if code == ':' {
			seen = true
			e.Exit("tableDelimiterFiller")
			e.Enter("tableDelimiterMarker", nil)
			e.Consume(code)
			e.Exit("tableDelimiterMarker")
			return headDelimiterRightAlignmentAfter
		}
		e.Exit("tableDelimiterFiller")
		return headDelimiterRightAlignmentAfter(code)
	}

	// After delimiter cell right alignment marker.
	headDelimiterRightAlignmentAfter = func(code Code) State {
		if MarkdownSpace(code) {
			return factorySpace(e, headDelimiterCellAfter, "whitespace", 0)(code)
		}
		return headDelimiterCellAfter(code)
	}

	// After delimiter cell.
	headDelimiterCellAfter = func(code Code) State {
		if code == '|' {
			return headDelimiterBefore(code)
		}
		if code == Null || MarkdownLineEnding(code) {
			// Exit when:
			// * there was no `:` or `|` at all (it's a thematic break or setext
			//   underline instead)
			// * the header cell count is not the delimiter cell count
			if !seen || size != sizeB {
				return headDelimiterNok(code)
			}

			// Note: in markdown-rs`, a reset is needed here.
			e.Exit("tableDelimiterRow")
			e.Exit("tableHead")
			// To do: in `markdown-rs`, resolvers need to be registered manually.
			// effects.register_resolver(ResolveName::GfmTable)
			return ok(code)
		}
		return headDelimiterNok(code)
	}

	// In delimiter row, at a disallowed byte.
	headDelimiterNok = func(code Code) State {
		// Note: in `markdown-rs`, we need to reset, in `micromark-js` we don't.
		return nok(code)
	}

	// Before table body row.
	bodyRowStart = func(code Code) State {
		// Note: in `markdown-rs` we need to manually take care of a prefix,
		// but in `micromark-js` that is done for us, so if we're here, we're
		// never at whitespace.
		e.Enter("tableRow", nil)
		return bodyRowBreak(code)
	}

	// At break in table body row.
	bodyRowBreak = func(code Code) State {
		if code == '|' {
			e.Enter("tableCellDivider", nil)
			e.Consume(code)
			e.Exit("tableCellDivider")
			return bodyRowBreak
		}
		if code == Null || MarkdownLineEnding(code) {
			e.Exit("tableRow")
			return ok(code)
		}
		if MarkdownSpace(code) {
			return factorySpace(e, bodyRowBreak, "whitespace", 0)(code)
		}

		// Anything else is cell content.
		e.Enter("data", nil)
		return bodyRowData(code)
	}

	// In table body row data.
	bodyRowData = func(code Code) State {
		if code == Null || code == '|' || MarkdownLineEndingOrSpace(code) {
			e.Exit("data")
			return bodyRowBreak(code)
		}
		e.Consume(code)
		if code == '\\' {
			return bodyRowEscape
		}
		return bodyRowData
	}

	// In table body row escape.
	bodyRowEscape = func(code Code) State {
		if code == '\\' || code == '|' {
			e.Consume(code)
			return bodyRowData
		}
		return bodyRowData(code)
	}

	return start
}

// tableRange is the JavaScript's Range: cell info.
type tableRange [4]int

func resolveTable(events []Event, c *Context) []Event {
	index := -1
	inFirstCellAwaitingPipe := true
	// Where we are: 1 for head row, 2 for delimiter row, 3 for body row.
	rowKind := 0
	var lastCell tableRange
	var cell tableRange
	afterHeadAwaitingFirstBodyRow := false
	lastTableEnd := 0
	var currentTable *Token
	var currentBody *Token
	var currentCell *Token
	m := &editMap{}

	c.Parser.charge(len(events) >> 5)
	for index++; index < len(events); index++ {
		event := events[index]
		token := event.Token
		if event.Kind == EnterEvent {
			// Start of head.
			if token.Type == "tableHead" {
				afterHeadAwaitingFirstBodyRow = false

				// Inject previous (body end and) table end.
				if lastTableEnd != 0 {
					flushTableEnd(m, events, c, lastTableEnd, currentTable, currentBody)
					currentBody = nil
					lastTableEnd = 0
				}

				// Inject table start.
				currentTable = &Token{
					Type:  "table",
					Start: token.Start,
					// Note: correct end is set later.
					End: token.End,
				}
				m.add(index, 0, []Event{{Kind: EnterEvent, Token: currentTable, Context: c}})
			} else if token.Type == "tableRow" || token.Type == "tableDelimiterRow" {
				inFirstCellAwaitingPipe = true
				currentCell = nil
				lastCell = tableRange{}
				cell = tableRange{0, index + 1, 0, 0}

				// Inject table body start.
				if afterHeadAwaitingFirstBodyRow {
					afterHeadAwaitingFirstBodyRow = false
					currentBody = &Token{
						Type:  "tableBody",
						Start: token.Start,
						// Note: correct end is set later.
						End: token.End,
					}
					m.add(index, 0, []Event{{Kind: EnterEvent, Token: currentBody, Context: c}})
				}
				if token.Type == "tableDelimiterRow" {
					rowKind = 2
				} else if currentBody != nil {
					rowKind = 3
				} else {
					rowKind = 1
				}
			} else if rowKind != 0 && (token.Type == "data" || token.Type == "tableDelimiterMarker" || token.Type == "tableDelimiterFiller") {
				// Cell data.
				inFirstCellAwaitingPipe = false

				// First value in cell.
				if cell[2] == 0 {
					if lastCell[1] != 0 {
						cell[0] = cell[1]
						currentCell = flushCell(m, events, c, lastCell, rowKind, -1, currentCell)
						lastCell = tableRange{}
					}
					cell[2] = index
				}
			} else if token.Type == "tableCellDivider" {
				if inFirstCellAwaitingPipe {
					inFirstCellAwaitingPipe = false
				} else {
					if lastCell[1] != 0 {
						cell[0] = cell[1]
						currentCell = flushCell(m, events, c, lastCell, rowKind, -1, currentCell)
					}
					lastCell = cell
					cell = tableRange{lastCell[1], index, 0, 0}
				}
			}
		} else if token.Type == "tableHead" {
			// Exit events.
			afterHeadAwaitingFirstBodyRow = true
			lastTableEnd = index
		} else if token.Type == "tableRow" || token.Type == "tableDelimiterRow" {
			lastTableEnd = index
			if lastCell[1] != 0 {
				cell[0] = cell[1]
				currentCell = flushCell(m, events, c, lastCell, rowKind, index, currentCell)
			} else if cell[1] != 0 {
				currentCell = flushCell(m, events, c, cell, rowKind, index, currentCell)
			}
			rowKind = 0
		} else if rowKind != 0 && (token.Type == "data" || token.Type == "tableDelimiterMarker" || token.Type == "tableDelimiterFiller") {
			cell[3] = index
		}
	}

	if lastTableEnd != 0 {
		flushTableEnd(m, events, c, lastTableEnd, currentTable, currentBody)
	}

	events = m.consume(events)

	// To do: move this into `html`, when events are exposed there.
	// That's what `markdown-rs` does.
	// That needs updates to `mdast-util-gfm-table`.
	for index = 0; index < len(events); index++ {
		event := events[index]
		if event.Kind == EnterEvent && event.Token.Type == "table" {
			event.Token.Align = gfmTableAlign(events, index)
		}
	}

	return events
}

// flushCell generates a cell. rowEnd is -1 for JavaScript's undefined.
func flushCell(m *editMap, events []Event, c *Context, rng tableRange, rowKind int, rowEnd int, previousCell *Token) *Token {
	// `markdown-rs` uses:
	// rowKind === 2 ? 'tableDelimiterCell' : 'tableCell'
	groupName := "tableData"
	if rowKind == 1 {
		groupName = "tableHeader"
	} else if rowKind == 2 {
		groupName = "tableDelimiter"
	}
	// `markdown-rs` uses:
	// rowKind === 2 ? 'tableDelimiterCellValue' : 'tableCellText'
	valueName := "tableContent"

	// Insert an exit for the previous cell, if there is one.
	//
	// ```markdown
	// > | | aa | bb | cc |
	//          ^-- exit
	//           ^^^^-- this cell
	// ```
	if rng[0] != 0 {
		previousCell.End = getTablePoint(events, rng[0])
		m.add(rng[0], 0, []Event{{Kind: ExitEvent, Token: previousCell, Context: c}})
	}

	// Insert enter of this cell.
	//
	// ```markdown
	// > | | aa | bb | cc |
	//           ^-- enter
	//           ^^^^-- this cell
	// ```
	now := getTablePoint(events, rng[1])
	previousCell = &Token{
		Type:  groupName,
		Start: now,
		// Note: correct end is set later.
		End: now,
	}
	m.add(rng[1], 0, []Event{{Kind: EnterEvent, Token: previousCell, Context: c}})

	// Insert text start at first data start and end at last data end, and
	// remove events between.
	//
	// ```markdown
	// > | | aa | bb | cc |
	//            ^-- enter
	//             ^-- exit
	//           ^^^^-- this cell
	// ```
	if rng[2] != 0 {
		relatedStart := getTablePoint(events, rng[2])
		relatedEnd := getTablePoint(events, rng[3])
		valueToken := &Token{
			Type:  valueName,
			Start: relatedStart,
			End:   relatedEnd,
		}
		m.add(rng[2], 0, []Event{{Kind: EnterEvent, Token: valueToken, Context: c}})
		if rowKind != 2 {
			// Fix positional info on remaining events
			start := events[rng[2]]
			end := events[rng[3]]
			start.Token.End = end.Token.End
			start.Token.Type = "chunkText"
			start.Token.ContentType = "text"

			// Remove if needed.
			if rng[3] > rng[2]+1 {
				a := rng[2] + 1
				b := rng[3] - rng[2] - 1
				m.add(a, b, nil)
			}
		}
		m.add(rng[3]+1, 0, []Event{{Kind: ExitEvent, Token: valueToken, Context: c}})
	}

	// Insert an exit for the last cell, if at the row end.
	//
	// ```markdown
	// > | | aa | bb | cc |
	//                    ^-- exit
	//               ^^^^^^-- this cell (the last one contains two “between” parts)
	// ```
	if rowEnd != -1 {
		previousCell.End = getTablePoint(events, rowEnd)
		m.add(rowEnd, 0, []Event{{Kind: ExitEvent, Token: previousCell, Context: c}})
		previousCell = nil
	}

	return previousCell
}

// flushTableEnd generates table end (and table body end).
func flushTableEnd(m *editMap, events []Event, c *Context, index int, table *Token, tableBody *Token) {
	var exits []Event
	related := getTablePoint(events, index)
	if tableBody != nil {
		tableBody.End = related
		exits = append(exits, Event{Kind: ExitEvent, Token: tableBody, Context: c})
	}
	table.End = related
	exits = append(exits, Event{Kind: ExitEvent, Token: table, Context: c})
	m.add(index+1, 0, exits)
}

func getTablePoint(events []Event, index int) Point {
	event := events[index]
	if event.Kind == EnterEvent {
		return event.Token.Start
	}
	return event.Token.End
}

// gfmTableAlign is infer.js's gfmTableAlign: the column alignments of the
// table starting at events[index].
func gfmTableAlign(events []Event, index int) []string {
	inDelimiterRow := false
	align := []string{}
	for index < len(events) {
		event := events[index]
		if inDelimiterRow {
			if event.Kind == EnterEvent {
				// Start of alignment value: set a new column.
				// To do: `markdown-rs` uses `tableDelimiterCellValue`.
				if event.Token.Type == "tableContent" {
					if events[index+1].Token.Type == "tableDelimiterMarker" {
						align = append(align, "left")
					} else {
						align = append(align, "none")
					}
				}
			} else if event.Token.Type == "tableContent" {
				// Exits:
				// End of alignment value: change the column.
				// To do: `markdown-rs` uses `tableDelimiterCellValue`.
				if events[index-1].Token.Type == "tableDelimiterMarker" {
					alignIndex := len(align) - 1
					if align[alignIndex] == "left" {
						align[alignIndex] = "center"
					} else {
						align[alignIndex] = "right"
					}
				}
			} else if event.Token.Type == "tableDelimiterRow" {
				// Done!
				break
			}
		} else if event.Kind == EnterEvent && event.Token.Type == "tableDelimiterRow" {
			inDelimiterRow = true
		}
		index++
	}
	return align
}

// editMapEntry is one edit: at an index, remove some events and add some.
type editMapEntry struct {
	at     int
	remove int
	add    []Event
}

// editMap is edit-map.js's EditMap: several changes to events, batched.
type editMap struct {
	entries []*editMapEntry
	// byAt finds the entry for a position: edit-map.js searches the list for it,
	// which is quadratic in the number of edits (a table of n rows makes about 4n).
	byAt map[int]*editMapEntry
}

func (m *editMap) add(at int, remove int, add []Event) {
	if remove == 0 && len(add) == 0 {
		return
	}
	if entry, present := m.byAt[at]; present {
		entry.remove += remove
		entry.add = append(entry.add, add...)
		return
	}
	entry := &editMapEntry{at: at, remove: remove, add: append([]Event(nil), add...)}
	if m.byAt == nil {
		m.byAt = map[int]*editMapEntry{}
	}
	m.byAt[at] = entry
	m.entries = append(m.entries, entry)
}

// consume applies the edits to events and returns the result.
func (m *editMap) consume(events []Event) []Event {
	sort.SliceStable(m.entries, func(a, b int) bool { return m.entries[a].at < m.entries[b].at })

	if len(m.entries) == 0 {
		return events
	}

	// edit-map.js copies the tail after every edit (events.slice(from)), which
	// is quadratic in the number of edits. Each edit replaces events[at:at+remove]
	// with its additions, never reaching into the next edit's start, so the result
	// is the events up to the first edit, then each edit's additions followed by
	// what it left of the events before the next one.
	total := len(events)
	for _, entry := range m.entries {
		total += len(entry.add)
	}
	result := make([]Event, 0, total)
	result = append(result, events[:min(m.entries[0].at, len(events))]...)
	for index, entry := range m.entries {
		end := len(events)
		if index+1 < len(m.entries) {
			end = min(m.entries[index+1].at, len(events))
		}
		from := min(entry.at+entry.remove, end)
		result = append(result, entry.add...)
		result = append(result, events[from:end]...)
	}

	// Truncate everything.
	m.entries = nil
	m.byAt = nil
	return result
}
