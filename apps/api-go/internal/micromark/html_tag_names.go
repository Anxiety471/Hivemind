package micromark

// micromark-util-html-tag-name: the tag names HTML (flow) conditions 1 and 6
// are keyed on, lowercase.

// htmlBlockNames is htmlBlockNames: the "block" tag names (condition 6).
var htmlBlockNames = []string{
	"address",
	"article",
	"aside",
	"base",
	"basefont",
	"blockquote",
	"body",
	"caption",
	"center",
	"col",
	"colgroup",
	"dd",
	"details",
	"dialog",
	"dir",
	"div",
	"dl",
	"dt",
	"fieldset",
	"figcaption",
	"figure",
	"footer",
	"form",
	"frame",
	"frameset",
	"h1",
	"h2",
	"h3",
	"h4",
	"h5",
	"h6",
	"head",
	"header",
	"hr",
	"html",
	"iframe",
	"legend",
	"li",
	"link",
	"main",
	"menu",
	"menuitem",
	"nav",
	"noframes",
	"ol",
	"optgroup",
	"option",
	"p",
	"param",
	"search",
	"section",
	"summary",
	"table",
	"tbody",
	"td",
	"tfoot",
	"th",
	"thead",
	"title",
	"tr",
	"track",
	"ul",
}

// htmlRawNames is htmlRawNames: the "raw" tag names (condition 1).
var htmlRawNames = []string{
	"pre",
	"script",
	"style",
	"textarea",
}

// includesName is Array.prototype.includes for a tag name list.
func includesName(list []string, name string) bool {
	for _, entry := range list {
		if entry == name {
			return true
		}
	}
	return false
}
