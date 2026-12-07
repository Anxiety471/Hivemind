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
