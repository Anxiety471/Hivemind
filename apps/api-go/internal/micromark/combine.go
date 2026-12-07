package micromark

// micromark-util-combine-extensions: merge the base constructs with the GFM
// extension the way micromark 4.0.2 does.

// Extension is one syntax extension: the hooks it contributes.
type Extension struct {
	Document       ConstructTable
	ContentInitial ConstructTable
	FlowInitial    ConstructTable
	Flow           ConstructTable
	String         ConstructTable
	Text           ConstructTable
	InsideSpan     ConstructTable
	// AttentionMarkers are extra attention marker codes (GFM strikethrough's 126).
	AttentionMarkers []Code
	// Disable holds construct names this extension turns off.
	Disable []string
	// HiddenFootnoteSupport is the `_hiddenFootnoteSupport` constructs key.
	HiddenFootnoteSupport bool
}

// mergeConstructs is combine-extensions' constructs(): a construct that asks to
// go after an existing one is appended, every other one is spliced in front.
func mergeConstructs(table *ConstructTable, code Code, list []*Construct) {
	if *table == nil {
		*table = ConstructTable{}
	}
	existing := (*table)[code]
	var before []*Construct
	for _, construct := range list {
		if construct.Add == "after" {
			existing = append(existing, construct)
		} else {
			before = append(before, construct)
		}
	}
	merged := make([]*Construct, 0, len(before)+len(existing))
	merged = append(merged, before...)
	merged = append(merged, existing...)
	(*table)[code] = merged
}

// mergeValues is combines' push for plain values (attention marker codes and
// disable names): every value is spliced in front of the existing ones.
func mergeValues[T any](existing []T, values []T) []T {
	merged := make([]T, 0, len(values)+len(existing))
	merged = append(merged, values...)
	return append(merged, existing...)
}

// combineExtensions is combineExtensions(extensions).
func combineExtensions(extensions []*Extension) *Constructs {
	constructs := &Constructs{
		Document:       ConstructTable{},
		ContentInitial: ConstructTable{},
		FlowInitial:    ConstructTable{},
		Flow:           ConstructTable{},
		String:         ConstructTable{},
		Text:           ConstructTable{},
		InsideSpan:     ConstructTable{},
	}
	for _, extension := range extensions {
		for code, list := range extension.Document {
			mergeConstructs(&constructs.Document, code, list)
		}
		for code, list := range extension.ContentInitial {
			mergeConstructs(&constructs.ContentInitial, code, list)
		}
		for code, list := range extension.FlowInitial {
			mergeConstructs(&constructs.FlowInitial, code, list)
		}
		for code, list := range extension.Flow {
			mergeConstructs(&constructs.Flow, code, list)
		}
		for code, list := range extension.String {
			mergeConstructs(&constructs.String, code, list)
		}
		for code, list := range extension.Text {
			mergeConstructs(&constructs.Text, code, list)
		}
		for code, list := range extension.InsideSpan {
			mergeConstructs(&constructs.InsideSpan, code, list)
		}
		constructs.AttentionMarkers = mergeValues(constructs.AttentionMarkers, extension.AttentionMarkers)
		constructs.Disable = mergeValues(constructs.Disable, extension.Disable)
		if extension.HiddenFootnoteSupport {
			constructs.HiddenFootnoteSupport = true
		}
	}
	return constructs
}
