package usage

import (
	"encoding/json"
	"math"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
)

func TestParseBreakdownMatchesTheInputSchema(t *testing.T) {
	got, failure := parseBreakdown(orpc.Input{Raw: json.RawMessage(`{}`)})
	if failure != nil || got.Range != "30d" || got.BotID != nil || got.Provider != nil || got.Model != nil {
		t.Fatalf("defaults: %+v, %v", got, failure)
	}
	got, failure = parseBreakdown(orpc.Input{Raw: json.RawMessage(
		`{"botId":null,"provider":"openai","model":"gpt","range":"all","extra":1}`)})
	if failure != nil || got.Range != "all" || got.BotID != nil || *got.Provider != "openai" || *got.Model != "gpt" {
		t.Fatalf("full input: %+v, %v", got, failure)
	}
	got, failure = parseBreakdown(orpc.Input{Raw: json.RawMessage(`{"botId":"b1"}`)})
	if failure != nil || got.BotID == nil || *got.BotID != "b1" {
		t.Fatalf("bot id: %+v, %v", got, failure)
	}
	for _, raw := range []string{
		``, `null`, `[]`,
		`{"range":"year"}`,
		`{"range":null}`,
		`{"provider":""}`,
		`{"provider":5}`,
		`{"model":null}`,
		`{"botId":""}`,
		`{"botId":5}`,
	} {
		if _, failure := parseBreakdown(orpc.Input{Raw: json.RawMessage(raw)}); failure == nil || failure.Status != 400 {
			t.Errorf("%s: expected a 400, got %v", raw, failure)
		}
	}
}

func TestBreakdownDayArithmetic(t *testing.T) {
	if got := nextDay("2026-12-31"); got != "2027-01-01" {
		t.Errorf("nextDay across the year = %q", got)
	}
	if got := nextDay("2024-02-28"); got != "2024-02-29" {
		t.Errorf("nextDay on a leap day = %q", got)
	}
	if dayNumber("2026-01-01")-dayNumber("2025-12-31") != 86_400_000 {
		t.Error("dayNumber must be UTC midnights")
	}
}

func TestBreakdownFiguresFollowTheTotalsContract(t *testing.T) {
	// Two calls: one with a full token count and cost, one untracked and unpriced.
	row := aggregate{
		calls: 2, untracked: 1, unpriced: 1,
		input: new(int64(10)), output: new(int64(4)), cacheRead: new(int64(6)),
		total: new(int64(14)), cost: new(0.5),
	}
	got := row.totals()
	if got.InputTokens == nil || *got.InputTokens != 10 || got.CacheReadTokens == nil || *got.CacheReadTokens != 6 {
		t.Errorf("summed input/cache = %+v", got)
	}
	if got.CacheWriteTokens != nil {
		t.Errorf("no counted call has cache writes, must be null, got %v", *got.CacheWriteTokens)
	}
	if got.ModelCalls != 2 || got.UntrackedCalls != 1 || got.UnpricedCalls != 1 {
		t.Errorf("call counts = %+v", got)
	}
	zero := aggregate{}.totals()
	if zero.InputTokens == nil || *zero.InputTokens != 0 || zero.CostUSD == nil || zero.CacheWriteTokens == nil {
		t.Errorf("zero-call totals must read zero, got %+v", zero)
	}
	if !finite(zero) {
		t.Error("zero figures must be finite")
	}
	if merged := mergeTotals(Totals{InputTokens: new(1.0), ModelCalls: 1}, Totals{InputTokens: new(2.0), ModelCalls: 1}); merged.InputTokens == nil || *merged.InputTokens != 3 || merged.ModelCalls != 2 {
		t.Errorf("merge = %+v", merged)
	}
	if merged := mergeTotals(Totals{InputTokens: new(1.0), ModelCalls: 1}, Totals{ModelCalls: 1}); merged.InputTokens == nil || *merged.InputTokens != 1 {
		t.Errorf("merge must keep a figure only one bucket has, got %+v", merged)
	}
	if merged := mergeTotals(Totals{ModelCalls: 1}, Totals{ModelCalls: 1}); merged.InputTokens != nil {
		t.Errorf("merge must propagate null when neither bucket has it, got %v", *merged.InputTokens)
	}
	if merged := mergeTotals(aggregate{}.totals(), Totals{InputTokens: new(7.0), ModelCalls: 1}); merged.InputTokens == nil || *merged.InputTokens != 7 {
		t.Errorf("an empty bucket must add nothing, got %+v", merged)
	}
	sum := new(math.Inf(1))
	infinite := Totals{InputTokens: sum, OutputTokens: new(0.0), TotalTokens: new(0.0), CostUSD: new(0.0)}
	if finite(infinite) {
		t.Error("Infinity must fail the output schema")
	}
}

func TestOutputValidRejectsWhatTheSchemaRejects(t *testing.T) {
	one, nan, inf := 1.0, math.NaN(), math.Inf(1)
	valid := breakdownResult{Bots: []botFigures{{ID: "bot-1", Totals: Totals{CostUSD: &one}}}}
	if !outputValid(valid) {
		t.Fatalf("valid result rejected: %+v", valid)
	}
	cases := []struct {
		name   string
		result breakdownResult
	}{
		{"empty bot id", breakdownResult{Bots: []botFigures{{ID: ""}}}},
		{"nan bot cost", breakdownResult{Bots: []botFigures{{ID: "bot-1", Totals: Totals{CostUSD: &nan}}}}},
		{"infinite bot tokens", breakdownResult{Bots: []botFigures{{ID: "bot-1", Totals: Totals{TotalTokens: &inf}}}}},
		{"nan totals cost", breakdownResult{Totals: breakdownTotals{Totals: Totals{CostUSD: &nan}}}},
		{"infinite model tokens", breakdownResult{Models: []modelFigures{{Provider: "openai", Model: "gpt", Totals: Totals{TotalTokens: &inf}}}}},
		{"nan point cost", breakdownResult{OverTime: []pointFigures{{Date: "2026-01-01", Totals: Totals{CostUSD: &nan}}}}},
	}
	for _, test := range cases {
		if outputValid(test.result) {
			t.Fatalf("%s accepted: %+v", test.name, test.result)
		}
	}
}
