package micromark

// micromark-util-resolve-all: run every construct's resolveAll over an event
// stream, each construct once.

// resolveAll is resolveAll(constructs, events, context).
func resolveAll(constructs []*Construct, events []Event, c *Context) []Event {
	var called []*Construct
	for _, construct := range constructs {
		resolve := construct.ResolveAll
		if resolve == nil || containsConstruct(called, construct) {
			continue
		}
		events = resolve(events, c)
		called = append(called, construct)
	}
	return events
}
