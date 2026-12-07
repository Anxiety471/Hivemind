package micromark

// postprocess.js: expand every chunk token until none is left.

// Postprocess is postprocess(events).
func Postprocess(events []Event) []Event {
	for {
		var more bool
		events, more = subtokenize(events)
		if more {
			return events
		}
	}
}
