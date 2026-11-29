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
	row := aggregateRow{
		modelCalls:     2,
		inputSum:       new(10.0),
		inputComplete:  new(true),
		outputSum:      new(20.0),
		outputComplete: new(false),
	}
	got := row.figures()
	if got.InputTokens == nil || *got.InputTokens != 10 {
		t.Errorf("complete input = %v", got.InputTokens)
	}
	if got.OutputTokens != nil {
		t.Errorf("incomplete output must be null, got %v", *got.OutputTokens)
	}
	if got.TotalTokens != nil || got.CostUSD != nil || got.ModelCalls != 2 {
		t.Errorf("figures = %+v", got)
	}
	zero := zeroFigures()
	if zero.InputTokens == nil || *zero.InputTokens != 0 || zero.CostUSD == nil {
		t.Errorf("zero figures = %+v", zero)
	}
	if !zero.finite() {
		t.Error("zero figures must be finite")
	}
	if merged := add(new(1.5), new(2.5)); merged == nil || *merged != 4 {
		t.Errorf("add = %v", merged)
	}
	if add(new(1.0), nil) != nil {
		t.Error("add must propagate null")
	}
	sum := new(math.Inf(1))
	infinite := figures{InputTokens: sum, OutputTokens: new(0.0), TotalTokens: new(0.0), CostUSD: new(0.0)}
	if infinite.finite() {
		t.Error("Infinity must fail the output schema")
	}
}

func TestOutputValidRejectsWhatTheSchemaRejects(t *testing.T) {
	one, nan, inf := 1.0, math.NaN(), math.Inf(1)
	valid := breakdownResult{Bots: []botFigures{{ID: "bot-1", figures: figures{CostUSD: &one}}}}
	if !outputValid(valid) {
		t.Fatalf("valid result rejected: %+v", valid)
	}
	cases := []struct {
		name   string
		result breakdownResult
	}{
		{"empty bot id", breakdownResult{Bots: []botFigures{{ID: ""}}}},
		{"nan bot cost", breakdownResult{Bots: []botFigures{{ID: "bot-1", figures: figures{CostUSD: &nan}}}}},
		{"infinite bot tokens", breakdownResult{Bots: []botFigures{{ID: "bot-1", figures: figures{TotalTokens: &inf}}}}},
		{"nan totals cost", breakdownResult{Totals: breakdownTotals{figures: figures{CostUSD: &nan}}}},
		{"infinite model tokens", breakdownResult{Models: []modelFigures{{Provider: "openai", Model: "gpt", figures: figures{TotalTokens: &inf}}}}},
		{"nan point cost", breakdownResult{OverTime: []pointFigures{{Date: "2026-01-01", figures: figures{CostUSD: &nan}}}}},
	}
	for _, test := range cases {
		if outputValid(test.result) {
			t.Fatalf("%s accepted: %+v", test.name, test.result)
		}
	}
}
