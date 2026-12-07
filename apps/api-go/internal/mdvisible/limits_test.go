package mdvisible

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"strings"
	"testing"
	"time"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/micromark"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/wtf8"
)

// slowShapes are the inputs that took seconds (some of them minutes) before the parse was
// bounded: each is a short text whose cost grows faster than its length. n is the number of
// repeats; every shape is cut at maxQuotable, the 100 000 units a reply preview reads.
var slowShapes = map[string]func(n int) string{
	"bracket-nest": func(n int) string { return strings.Repeat("[", n) + "a" + strings.Repeat("]", n) },
	// Few events, long labels: every closing bracket normalizes the whole label inside it.
	"bracket-long-label": func(n int) string {
		return strings.Repeat("[", 1000) + strings.Repeat("a", 3*n) + strings.Repeat("]", 1000)
	},
	"bracket-close":    func(n int) string { return strings.Repeat("a]", n) },
	"close-run":        func(n int) string { return strings.Repeat("]", n) },
	"quote-lazy":       func(n int) string { return "> a\n" + strings.Repeat("b\n", n) },
	"list-lazy":        func(n int) string { return "- a\n" + strings.Repeat("b\n", n) },
	"table-rows":       func(n int) string { return "|a|b|\n|-|-|\n" + strings.Repeat("|1|2|\n", n) },
	"pipe-hdr-lines":   func(n int) string { return strings.Repeat("a|b\n-|-\n", n) },
	"quote-list-nest":  func(n int) string { return strings.Repeat("> - ", n) + "a" },
	"list-quote-nest":  func(n int) string { return strings.Repeat("- > ", n) + "a" },
	"quote-nest":       func(n int) string { return strings.Repeat("> ", n) + "a" },
	"footnote-label":   func(n int) string { return "[^" + strings.Repeat("a ", n) },
	"definition-label": func(n int) string { return "[" + strings.Repeat("a ", n) + "]: /u" },
	"table-cell-html":  func(n int) string { return "|a|\n|-|\n" + strings.Repeat("|<br>|\n", n) },
	"table-code-pipes": func(n int) string { return "|a|\n|-|\n|" + strings.Repeat("`|", n) + "|" },
}

// maxQuotable is the longest source a reply preview hands the renderer.
const maxQuotable = 100_000

func shapeUnits(shape func(int) string, n int) []uint16 {
	units := wtf8.Units(shape(n))
	if len(units) > maxQuotable {
		units = units[:maxQuotable]
	}
	return units
}

// TestSlowShapesDecline: every shape declines at 25 000 repeats, two ways. By the step budget
// alone, deterministically (the work is charged where it happens, so the count passes
// MaxParseSteps and stops there), and in production, where the clock is a second line of
// defence: the answer, a decline, comes back in a bounded time on any machine. The bound is
// generous (the limit is 250 ms) so a loaded host or the race detector does not fail it.
func TestSlowShapesDecline(t *testing.T) {
	for name, shape := range slowShapes {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			source := shapeUnits(shape, 25_000)
			_, steps, err := visibleTextUnitsSteps(source, MaxParseSteps)
			if !errors.Is(err, micromark.ErrTooComplex) {
				t.Fatalf("by steps: %v after %d steps, want ErrTooComplex", err, steps)
			}
			if steps < MaxParseSteps || steps > 2*MaxParseSteps {
				t.Fatalf("stopped at %d steps, want just past %d", steps, MaxParseSteps)
			}
			began := time.Now()
			if _, err := VisibleTextUnitsOrErr(source); err == nil {
				t.Fatal("answered in production")
			}
			if elapsed := time.Since(began); elapsed > 2*time.Second {
				t.Fatalf("declined after %v, want about %v", elapsed, ParseTimeLimit)
			}
		})
	}
}

// TestOrdinaryRepliesAnswer pins, in steps rather than time, that what people write is
// nowhere near the budget: a dense 33 KB reply (the review's "real@400") and 60 KB of prose
// answer with a quarter of the budget to spare.
func TestOrdinaryRepliesAnswer(t *testing.T) {
	cases := map[string]string{
		"dense-33KB": replyOfSize(33 << 10),
		"dense-8KB":  replyOfSize(8 << 10),
		"prose-60KB": strings.Repeat("The quick brown fox jumps over the lazy dog, again and again. ", 1000)[:60<<10],
		"lists":      strings.Repeat("- item one\n- item two\n  - nested item\n\n", 400),
		"long-doc":   strings.Repeat("# h\n\npara *em* `code`\n\n- a\n- b\n\n| x | y |\n|---|---|\n| 1 | 2 |\n\n", 300),
	}
	for name, text := range cases {
		_, steps, err := visibleTextUnitsSteps(wtf8.Units(text), MaxParseSteps)
		if err != nil {
			t.Errorf("%s declined after %d steps: %v", name, steps, err)
			continue
		}
		if steps > MaxParseSteps*3/4 {
			t.Errorf("%s took %d of %d steps", name, steps, MaxParseSteps)
		}
		t.Logf("%-10s %9d steps", name, steps)
	}
}

// TestTreeDepthBoundary: a block quote nested 253 deep is a tree exactly MaxTreeDepth deep and
// is answered; 254 is one level over and declined, by the depth check, not the step budget (a
// quote costs almost nothing per level).
func TestTreeDepthBoundary(t *testing.T) {
	for _, depth := range []int{252, 253, 254, 255} {
		source := wtf8.Units(strings.Repeat("> ", depth) + "x")
		units, steps, err := visibleTextUnitsSteps(source, MaxParseSteps)
		if steps >= MaxParseSteps/10 {
			t.Fatalf("depth %d took %d steps: the depth check is not what decides", depth, steps)
		}
		if depth <= 253 {
			if err != nil || wtf8.FromUnits(units) != "x" {
				t.Errorf("depth %d: %q, %v, want x", depth, wtf8.FromUnits(units), err)
			}
		} else if !errors.Is(err, micromark.ErrTooComplex) {
			t.Errorf("depth %d: %v, want ErrTooComplex", depth, err)
		}
	}
	// The early count over the events never refuses a tree the exact check would answer: lists
	// count two levels each (the list and its item), quotes one.
	if got := containerDepth(nil); got != 1 {
		t.Errorf("containerDepth of nothing = %d, want 1", got)
	}
}

// TestParseStopsOnItsDeadline: a parse past its deadline stops at the next check, however
// small its step count; and a done context stops it the same way, with the context's error.
func TestParseStopsOnItsDeadline(t *testing.T) {
	source := wtf8.Units(replyOfSize(20 << 10))
	if _, _, err := visibleTextUnitsLimited(source, limits{deadline: time.Now().Add(-time.Second)}); !errors.Is(err, micromark.ErrOutOfTime) {
		t.Errorf("past deadline: %v, want ErrOutOfTime", err)
	}
	done, cancel := context.WithCancel(context.Background())
	cancel()
	if _, _, err := visibleTextUnitsLimited(source, limits{context: done}); !errors.Is(err, context.Canceled) {
		t.Errorf("canceled context: %v, want context.Canceled", err)
	}
	if units, _, err := visibleTextUnitsLimited(source, limits{deadline: time.Now().Add(time.Hour), context: context.Background()}); err != nil || len(units) == 0 {
		t.Errorf("a generous deadline must answer: %d units, %v", len(units), err)
	}
}

// stalledContext panics from Err, as the tokenizer's "main stalled" or "no state" panics would.
type stalledContext struct{ context.Context }

func (stalledContext) Err() error { panic("main stalled: no state") }

// TestParsePanicDeclines: any panic inside the parse, not only the limits', is a decline
// that names itself in the log, never a crash of the request.
func TestParsePanicDeclines(t *testing.T) {
	var logged bytes.Buffer
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logged, nil)))
	defer slog.SetDefault(previous)

	source := wtf8.Units(replyOfSize(20 << 10))
	units, _, err := visibleTextUnitsLimited(source, limits{context: stalledContext{context.Background()}})
	if !errors.Is(err, ErrPanic) || units != nil {
		t.Fatalf("a panic must decline: %v, %v", units, err)
	}
	if errors.Is(err, micromark.ErrTooComplex) {
		t.Error("a defect must not read as a limit")
	}
	if !strings.Contains(logged.String(), "level=WARN") || !strings.Contains(logged.String(), "main stalled") {
		t.Errorf("the panic is not logged: %q", logged.String())
	}
	// The limits are not defects: they pass through without a log line.
	logged.Reset()
	if _, _, err := visibleTextUnitsLimited(source, limits{maxSteps: 100}); !errors.Is(err, micromark.ErrTooComplex) || logged.Len() != 0 {
		t.Errorf("a budget decline: %v, log %q", err, logged.String())
	}
}

// TestRendererRendersEachTextOnce: a page of replies quotes the same parent again and again;
// the second answer is the first, not another parse.
func TestRendererRendersEachTextOnce(t *testing.T) {
	renderer := NewRenderer(context.Background())
	source := wtf8.Units(replyOfSize(8 << 10))
	first, err := renderer.VisibleTextUnits(source)
	if err != nil {
		t.Fatal(err)
	}
	spent := renderer.spent
	second, err := renderer.VisibleTextUnits(append([]uint16(nil), source...))
	if err != nil || len(first) == 0 || &first[0] != &second[0] || renderer.spent != spent {
		t.Fatalf("the same text was parsed twice (spent %v then %v, err %v)", spent, renderer.spent, err)
	}
	other, err := renderer.VisibleTextUnits(wtf8.Units("# other\n\n- text"))
	if err != nil || !strings.Contains(wtf8.FromUnits(other), "other") {
		t.Fatalf("a different text: %q, %v", wtf8.FromUnits(other), err)
	}
	// A decline is remembered too: the next reply to the same parent does not pay for it again.
	slow := shapeUnits(slowShapes["quote-nest"], 25_000)
	if _, err := renderer.VisibleTextUnits(slow); err == nil {
		t.Fatal("answered a text built to be slow")
	}
	spent = renderer.spent
	if _, err := renderer.VisibleTextUnits(slow); err == nil || renderer.spent != spent {
		t.Fatalf("the decline was not remembered: %v, spent %v then %v", err, spent, renderer.spent)
	}
}

// TestRendererStopsAtItsRequestTime: once a request has spent RequestTimeLimit on parses, the
// remaining texts are declined without being read; and a canceled request declines all of them.
func TestRendererStopsAtItsRequestTime(t *testing.T) {
	renderer := NewRenderer(context.Background())
	renderer.spent = renderer.requestLimit
	if _, err := renderer.VisibleTextUnits(wtf8.Units("# a")); !errors.Is(err, micromark.ErrOutOfTime) {
		t.Errorf("spent request: %v, want ErrOutOfTime", err)
	}
	done, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := NewRenderer(done).VisibleTextUnits(wtf8.Units(replyOfSize(8 << 10))); !errors.Is(err, context.Canceled) {
		t.Errorf("canceled request: %v, want context.Canceled", err)
	}
	// What the request has left bounds one parse: a parse never outlives the request allowance.
	renderer = NewRenderer(context.Background())
	renderer.spent = renderer.requestLimit - time.Nanosecond
	if _, err := renderer.VisibleTextUnits(wtf8.Units(replyOfSize(20 << 10))); !errors.Is(err, micromark.ErrOutOfTime) {
		t.Errorf("a parse over the request's allowance: %v, want ErrOutOfTime", err)
	}
}

// TestDeclinesAreCountedAndLogged: every production decline counts once under its reason and
// logs one Info line with that reason, the sizes and the times, and never the text.
func TestDeclinesAreCountedAndLogged(t *testing.T) {
	var logged bytes.Buffer
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logged, nil)))
	defer slog.SetDefault(previous)

	canceled, cancel := context.WithCancel(context.Background())
	cancel()
	spentRequest := unhurried()
	spentRequest.spent = spentRequest.requestLimit
	nearlySpent := NewRendererWithin(context.Background(), time.Hour, time.Hour)
	nearlySpent.spent = time.Hour - time.Nanosecond
	secret := "needle-in-the-text"

	cases := []struct {
		reason  string
		decline func() error
	}{
		{ReasonSteps, func() error {
			_, err := unhurried().VisibleTextUnits(shapeUnits(slowShapes["quote-nest"], 25_000))
			return err
		}},
		{ReasonDepth, func() error {
			_, err := unhurried().VisibleTextUnits(wtf8.Units(strings.Repeat("> ", MaxTreeDepth+40) + secret))
			return err
		}},
		{ReasonTime, func() error {
			_, err := NewRendererWithin(context.Background(), time.Nanosecond, time.Hour).VisibleTextUnits(wtf8.Units(replyOfSize(20 << 10)))
			return err
		}},
		{ReasonRequest, func() error { _, err := spentRequest.VisibleTextUnits(wtf8.Units("# " + secret)); return err }},
		{ReasonRequest, func() error { _, err := nearlySpent.VisibleTextUnits(wtf8.Units(replyOfSize(20 << 10))); return err }},
		{ReasonPanic, func() error {
			_, err := NewRendererWithin(stalledContext{context.Background()}, time.Hour, time.Hour).VisibleTextUnits(wtf8.Units(replyOfSize(20 << 10)))
			return err
		}},
		{ReasonCanceled, func() error {
			_, err := NewRendererWithin(canceled, time.Hour, time.Hour).VisibleTextUnits(wtf8.Units(replyOfSize(20 << 10)))
			return err
		}},
	}
	for _, tc := range cases {
		before, logBefore := Declines(), strings.Count(logged.String(), "level=INFO")
		if err := tc.decline(); err == nil {
			t.Errorf("%s: answered", tc.reason)
			continue
		}
		after := Declines()
		for reason, count := range after {
			want := before[reason]
			if reason == tc.reason {
				want++
			}
			if count != want {
				t.Errorf("%s: counter %s went from %d to %d, want %d", tc.reason, reason, before[reason], count, want)
			}
		}
		lines := strings.Split(strings.TrimSpace(logged.String()), "\n")
		if strings.Count(logged.String(), "level=INFO") != logBefore+1 || !strings.Contains(lines[len(lines)-1], "reason="+tc.reason) {
			t.Errorf("%s: want one more Info line with the reason, got %q", tc.reason, lines[len(lines)-1])
		}
	}
	if strings.Contains(logged.String(), secret) {
		t.Error("the log carries the text")
	}

	// An answer is not a decline, and a remembered decline is not counted twice.
	before, lines := Declines(), strings.Count(logged.String(), "level=INFO")
	renderer := unhurried()
	slow := shapeUnits(slowShapes["quote-nest"], 25_000)
	renderer.VisibleTextUnits(slow)
	renderer.VisibleTextUnits(slow)
	renderer.VisibleTextUnits(wtf8.Units("# fine"))
	if after := Declines(); after[ReasonSteps] != before[ReasonSteps]+1 || strings.Count(logged.String(), "level=INFO") != lines+1 {
		t.Errorf("one decline, remembered once and one answer: counters %v -> %v", before, after)
	}
	// The package-level entry point counts too.
	before = Declines()
	if _, err := VisibleTextUnitsOrErr(shapeUnits(slowShapes["quote-nest"], 25_000)); err == nil {
		t.Fatal("answered a text built to be slow")
	}
	after := Declines()
	if after[ReasonSteps]+after[ReasonTime] != before[ReasonSteps]+before[ReasonTime]+1 {
		t.Errorf("VisibleTextUnitsOrErr decline not counted: %v -> %v", before, after)
	}
}

// unhurried is a Renderer that only the step and depth limits can stop.
func unhurried() *Renderer { return NewRendererWithin(context.Background(), time.Hour, time.Hour) }
