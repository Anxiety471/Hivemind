package micromark

// Helpers shared by the GFM syntax extensions.

// gfmIncludes is Array.prototype.includes for a list of identifiers.
func gfmIncludes(list []string, value string) bool {
	for _, item := range list {
		if item == value {
			return true
		}
	}
	return false
}

// footnoteDefined is gfmIncludes over the footnote definitions seen so far,
// charged to the parse: every `]` and every definition searches the whole list.
func footnoteDefined(c *Context, value string) bool {
	c.Parser.charge(len(c.Parser.GfmFootnotes) >> 4)
	return gfmIncludes(c.Parser.GfmFootnotes, value)
}
