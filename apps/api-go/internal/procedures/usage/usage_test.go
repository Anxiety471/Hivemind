package usage

import "testing"

// A total is the sum over the calls that have the figure; it is unknown only when none has it.
func TestTotalsSumTheCallsThatHaveTheFigure(t *testing.T) {
	complete := aggregate{calls: 2, input: new(int64(5_000_000_000)), output: new(int64(3)),
		total: new(int64(8)), cost: new(0.25)}
	got := complete.totals()
	if got.InputTokens == nil || *got.InputTokens != 5_000_000_000 || got.CostUSD == nil || *got.CostUSD != 0.25 || got.ModelCalls != 2 {
		t.Fatalf("complete = %+v", got)
	}
	// Two calls lack a cost and one lacks tokens: the sums still count the rest.
	partial := aggregate{calls: 3, untracked: 1, unpriced: 2, input: new(int64(1)), output: new(int64(2)), cost: new(1.0)}
	got = partial.totals()
	if got.InputTokens == nil || *got.InputTokens != 1 || got.TotalTokens != nil || got.OutputTokens == nil || *got.OutputTokens != 2 {
		t.Fatalf("partial = %+v", got)
	}
	if got.UntrackedCalls != 1 || got.UnpricedCalls != 2 {
		t.Fatalf("counts = %+v", got)
	}
	// No calls at all: every figure reads zero.
	empty := aggregate{}.totals()
	if empty.InputTokens == nil || *empty.InputTokens != 0 || empty.CostUSD == nil || *empty.CostUSD != 0 || empty.ModelCalls != 0 {
		t.Fatalf("empty = %+v", empty)
	}
}
