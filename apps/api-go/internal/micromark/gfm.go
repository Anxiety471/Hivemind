package micromark

// micromark-extension-gfm 3.0.0: autolink literals, footnotes, strikethrough,
// tables and task list items (the syntax half; the HTML serializers are not
// part of the port).

// GFMExtension is micromark-extension-gfm's syntax extension: the five
// extensions combined in the order index.js lists them.
func GFMExtension() *Extension {
	constructs := combineExtensions([]*Extension{
		gfmAutolinkLiteralExtension(),
		gfmFootnoteExtension(),
		gfmStrikethroughExtension(),
		gfmTableExtension(),
		gfmTaskListItemExtension(),
	})
	return &Extension{
		Document:              constructs.Document,
		ContentInitial:        constructs.ContentInitial,
		FlowInitial:           constructs.FlowInitial,
		Flow:                  constructs.Flow,
		String:                constructs.String,
		Text:                  constructs.Text,
		InsideSpan:            constructs.InsideSpan,
		AttentionMarkers:      constructs.AttentionMarkers,
		Disable:               constructs.Disable,
		HiddenFootnoteSupport: constructs.HiddenFootnoteSupport,
	}
}
