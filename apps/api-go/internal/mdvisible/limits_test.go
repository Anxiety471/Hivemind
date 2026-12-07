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

// declineIn renders source through renderer and flushes its log line, as a request does when its
// texts are rendered.
func declineIn(renderer *Renderer, source []uint16) error {
	_, err := renderer.VisibleTextUnits(source)
	renderer.Flush()
	return err
}

// TestDeclinesAreCountedAndLogged: every production decline counts once under its reason, and a
// request logs one Info line with the reason of its first decline, the sizes and the times, and
// never the text.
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
	reply := wtf8.Units(replyOfSize(20 << 10))

	cases := []struct {
		reason  string
		decline func() error
	}{
		{ReasonSteps, func() error { return declineIn(unhurried(), shapeUnits(slowShapes["quote-nest"], 25_000)) }},
		{ReasonDepth, func() error {
			return declineIn(unhurried(), wtf8.Units(strings.Repeat("> ", MaxTreeDepth+40)+secret))
		}},
		{ReasonTime, func() error {
			return declineIn(NewRendererWithin(context.Background(), time.Nanosecond, time.Hour), reply)
		}},
		{ReasonRequest, func() error { return declineIn(spentRequest, wtf8.Units("# "+secret)) }},
		{ReasonRequest, func() error { return declineIn(nearlySpent, reply) }},
		{ReasonPanic, func() error {
			return declineIn(NewRendererWithin(stalledContext{context.Background()}, time.Hour, time.Hour), reply)
		}},
		{ReasonCanceled, func() error { return declineIn(NewRendererWithin(canceled, time.Hour, time.Hour), reply) }},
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
	renderer.Flush()
	if after := Declines(); after[ReasonSteps] != before[ReasonSteps]+1 || strings.Count(logged.String(), "level=INFO") != lines+1 {
		t.Errorf("one decline, remembered once and one answer: counters %v -> %v", before, after)
	}
	// The package-level entry point counts and logs too.
	before, lines = Declines(), strings.Count(logged.String(), "level=INFO")
	if _, err := VisibleTextUnitsOrErr(shapeUnits(slowShapes["quote-nest"], 25_000)); err == nil {
		t.Fatal("answered a text built to be slow")
	}
	after := Declines()
	if after[ReasonSteps]+after[ReasonTime] != before[ReasonSteps]+before[ReasonTime]+1 || strings.Count(logged.String(), "level=INFO") != lines+1 {
		t.Errorf("VisibleTextUnitsOrErr decline not counted and logged once: %v -> %v", before, after)
	}
}

// TestAPageLogsOnceAndCountsEveryDecline: a page whose time ran out declines every remaining
// parent; each decline is counted, and the request logs one line, the first decline's, with how
// many there were.
func TestAPageLogsOnceAndCountsEveryDecline(t *testing.T) {
	var logged bytes.Buffer
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logged, nil)))
	defer slog.SetDefault(previous)

	renderer := unhurried()
	renderer.spent = renderer.requestLimit
	before := Declines()
	for index := 0; index < 30; index++ {
		if _, err := renderer.VisibleTextUnits(wtf8.Units("# parent " + strings.Repeat("x", index))); err == nil {
			t.Fatal("answered past the request's time")
		}
	}
	if logged.Len() != 0 {
		t.Errorf("a decline logged before the request was done: %q", logged.String())
	}
	renderer.Flush()
	renderer.Flush()
	if got := Declines()[ReasonRequest] - before[ReasonRequest]; got != 30 {
		t.Errorf("%d declines counted, want 30", got)
	}
	if lines := strings.Count(logged.String(), "level=INFO"); lines != 1 || !strings.Contains(logged.String(), "declines=30") || !strings.Contains(logged.String(), "reason=request") {
		t.Errorf("want one line with reason=request declines=30, got %d: %q", lines, logged.String())
	}
}

// unhurried is a Renderer that only the step and depth limits can stop.
func unhurried() *Renderer { return NewRendererWithin(context.Background(), time.Hour, time.Hour) }

// quoteLines is a text that stays inside the step budget but takes most of a second to parse
// (about 557 000 steps at 25 000 lines), so only the clock can stop it early.
func quoteLines() []uint16 { return wtf8.Units(strings.Repeat("> a\n", 25_000)) }

// TestParseDeadlineIsRecheckedDuringTheParse: the clock is polled while a parse runs, not only
// at its first check. A parse that fits the step budget but outlasts the deadline stops at the
// first poll after it (checkEvery units later) with the work it had done, not at the end.
func TestParseDeadlineIsRecheckedDuringTheParse(t *testing.T) {
	source := quoteLines()
	_, whole, err := visibleTextUnitsSteps(source, MaxParseSteps)
	if err != nil {
		t.Fatalf("the text must fit the step budget to isolate the clock: %v after %d steps", err, whole)
	}
	_, steps, err := visibleTextUnitsLimited(source, limits{maxSteps: MaxParseSteps, deadline: time.Now().Add(20 * time.Millisecond)})
	if !errors.Is(err, micromark.ErrOutOfTime) {
		t.Fatalf("a parse that outlasts its deadline: %v after %d of %d steps, want ErrOutOfTime", err, steps, whole)
	}
	if steps >= whole {
		t.Errorf("declined only after all %d steps", steps)
	}
}

// TestProductionParseLimit pins the wall-clock limits and that the production entry point
// really declines past them: a text that fits the step budget does not run for seconds.
func TestProductionParseLimit(t *testing.T) {
	if ParseTimeLimit != 250*time.Millisecond || RequestTimeLimit != 300*time.Millisecond {
		t.Fatalf("limits are %v and %v, want 250ms and 300ms", ParseTimeLimit, RequestTimeLimit)
	}
	began := time.Now()
	_, err := VisibleTextUnitsOrErr(quoteLines())
	if elapsed := time.Since(began); err == nil && elapsed > 2*ParseTimeLimit {
		t.Errorf("answered after %v, past twice the %v limit", elapsed, ParseTimeLimit)
	}
}

// TestPageStopsAtRequestTime: a page of parents that are each fine alone is cut off by the
// time they add up to, through NewRenderer and nothing set by hand: the first ones answer,
// the rest decline as request declines, and the request does not run on past its allowance.
func TestPageStopsAtRequestTime(t *testing.T) {
	renderer := NewRenderer(context.Background())
	before := Declines()
	began := time.Now()
	answered, declined := 0, 0
	for index := 0; index < 30; index++ {
		parent := replyOfSize(33<<10) + "\n\nparent " + strings.Repeat("x", index)
		if _, err := renderer.VisibleTextUnits(wtf8.Units(parent)); err == nil {
			answered++
		} else {
			declined++
		}
	}
	if declined == 0 || renderer.spent < RequestTimeLimit/2 {
		t.Errorf("30 parents of 33 KB: %d answered, %d declined, %v spent of %v", answered, declined, renderer.spent, RequestTimeLimit)
	}
	if after := Declines(); after[ReasonRequest] == before[ReasonRequest] {
		t.Errorf("no request decline was counted: %v -> %v", before, after)
	}
	if elapsed := time.Since(began); elapsed > RequestTimeLimit+3*ParseTimeLimit {
		t.Errorf("the page took %v, past its %v allowance", elapsed, RequestTimeLimit)
	}
}

// TestRendererKeysOnTheWholeText: texts that agree on a prefix, on their length, or differ by
// one lone surrogate each get their own answer from one Renderer, in either order.
func TestRendererKeysOnTheWholeText(t *testing.T) {
	sources := [][]uint16{
		wtf8.Units("0123456789abcdef# one\n"),
		wtf8.Units("0123456789abcdef# two\n"),
		wtf8.Units("0123456789abcdef# one!"),
		wtf8.Units("0123456789abcdef# one\n\n- x"),
		wtf8.Units("0123456789abcdef# one\n\n- y"),
		{'#', ' ', 0xD800, 'x'},
		{'#', ' ', 0xDC00, 'x'},
		{'#', ' ', 0xFFFD, 'x'},
		{'#', ' ', 0xD7FF, 'x'},
		{'#', ' ', 0xE000, 'x'},
		{'#', ' ', 0xD83D, 0xDE00},
		{'#', ' ', 0xDE00, 0xD83D},
	}
	want := make([][]uint16, len(sources))
	for index, source := range sources {
		want[index] = VisibleTextUnits(source)
	}
	renderer := unhurried()
	for round := 0; round < 2; round++ {
		for step := range sources {
			index := step
			if round == 1 {
				index = len(sources) - 1 - step
			}
			got, err := renderer.VisibleTextUnits(sources[index])
			if err != nil || !equalUnits(got, want[index]) {
				t.Errorf("round %d, text %x: got %x (%v), want %x", round, sources[index], got, err, want[index])
			}
		}
	}
	if len(renderer.memo) != len(sources) {
		t.Errorf("%d distinct texts made %d memo entries", len(sources), len(renderer.memo))
	}
}

// TestLinkHeavyRepliesAnswerUpToTheDocumentedThreshold pins the cost of the label-end charge
// (see resolveToLabelEnd): 400 inline links in 6 KB answer, 1 200 decline to TypeScript.
func TestLinkHeavyRepliesAnswerUpToTheDocumentedThreshold(t *testing.T) {
	if _, err := visibleTextUnits(wtf8.Units(strings.Repeat("[a](http://b.c) ", 400)), MaxParseSteps); err != nil {
		t.Errorf("400 links: %v", err)
	}
	if _, err := visibleTextUnits(wtf8.Units(strings.Repeat("- [Title](url) - description\n", 500)), MaxParseSteps); err != nil {
		t.Errorf("a list of 500 links: %v", err)
	}
	if _, err := visibleTextUnits(wtf8.Units(strings.Repeat("[a](http://b.c) ", 1200)), MaxParseSteps); err == nil {
		t.Error("1200 links answered: the over-charge is gone, update the comment and section 76")
	}
}
