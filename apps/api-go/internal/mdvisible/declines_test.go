package mdvisible

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/wtf8"
)

// The three tests below are the review's (rp2rev r3), adapted to the one line a request logs.

const logNeedle = "ZQNEEDLE9-secret-text"

// declineBattery makes each of the six reasons happen on a text that carries the needle and a
// lone surrogate, through the production entry points, and returns the reasons in order.
func declineBattery(t *testing.T) []string {
	t.Helper()
	tail := "\n\n" + logNeedle + " \xed\xa0\xbd lone"
	var got []string
	run := func(reason string, decline func() error) {
		before := Declines()
		if err := decline(); err == nil {
			t.Fatalf("%s: answered", reason)
		}
		if after := Declines(); after[reason] != before[reason]+1 {
			t.Fatalf("%s: counter %v -> %v", reason, before, after)
		}
		got = append(got, reason)
	}
	canceled, cancel := context.WithCancel(context.Background())
	cancel()
	run(ReasonSteps, func() error {
		return declineIn(unhurried(), wtf8.Units(wtf8.FromUnits(shapeUnits(slowShapes["quote-nest"], 25_000))+tail))
	})
	run(ReasonDepth, func() error {
		return declineIn(unhurried(), wtf8.Units(strings.Repeat("> ", MaxTreeDepth+40)+tail))
	})
	run(ReasonTime, func() error {
		return declineIn(NewRendererWithin(context.Background(), time.Nanosecond, time.Hour), wtf8.Units(replyOfSize(20<<10)+tail))
	})
	run(ReasonTime, func() error { // the production entry point
		_, err := VisibleTextUnitsOrErr(wtf8.Units(strings.Repeat("> a\n", 25_000) + tail))
		return err
	})
	spent := unhurried()
	spent.spent = spent.requestLimit
	run(ReasonRequest, func() error { return declineIn(spent, wtf8.Units("# "+logNeedle)) })
	run(ReasonCanceled, func() error {
		return declineIn(NewRendererWithin(canceled, time.Hour, time.Hour), wtf8.Units(replyOfSize(20<<10)+tail))
	})
	run(ReasonPanic, func() error {
		return declineIn(NewRendererWithin(stalledContext{context.Background()}, time.Hour, time.Hour), wtf8.Units(replyOfSize(20<<10)+tail))
	})
	return got
}

// TestLogNeverCarriesText: with a JSON handler at debug level, every record the declines (and
// the panic warning) emit has only the documented keys, typed values, and no byte of the text
// (the needle, nor the lone surrogate in any of its spellings).
func TestLogNeverCarriesText(t *testing.T) {
	var logged bytes.Buffer
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(&logged, &slog.HandlerOptions{Level: slog.LevelDebug})))
	defer slog.SetDefault(previous)

	reasons := declineBattery(t)
	allowed := map[string]bool{"time": true, "level": true, "msg": true, "reason": true, "units": true, "steps": true, "elapsedMs": true, "requestSpentMs": true, "declines": true}
	infos := 0
	for _, line := range strings.Split(strings.TrimSpace(logged.String()), "\n") {
		var record map[string]any
		if err := json.Unmarshal([]byte(line), &record); err != nil {
			t.Fatalf("not JSON: %q", line)
		}
		for _, needle := range []string{logNeedle, "needle", "lone", "\xed\xa0\xbd", "\\ud83d", "\\ufffd"} {
			if strings.Contains(line, needle) {
				t.Errorf("a log line carries %q: %s", needle, line)
			}
		}
		if record["level"] != "INFO" {
			if record["level"] != "WARN" || !strings.Contains(fmt.Sprint(record["msg"]), "panicked") {
				t.Errorf("unexpected record %s", line)
			}
			continue
		}
		infos++
		for key, value := range record {
			if !allowed[key] {
				t.Errorf("unexpected key %q in %s", key, line)
			}
			switch key {
			case "units", "steps", "elapsedMs", "requestSpentMs", "declines":
				if _, ok := value.(float64); !ok {
					t.Errorf("%s is %T in %s", key, value, line)
				}
			}
		}
	}
	if infos != len(reasons) {
		t.Errorf("%d reasons, %d Info lines", len(reasons), infos)
	}
}

// TestCountersAreAtomic: 24 goroutines decline cheap texts for four reasons while a reader polls
// Declines(); the totals are exact and no counter ever goes backwards.
func TestCountersAreAtomic(t *testing.T) {
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(io.Discard, nil)))
	defer slog.SetDefault(previous)

	const workers, rounds = 24, 150
	canceled, cancel := context.WithCancel(context.Background())
	cancel()
	deep := wtf8.Units(strings.Repeat("> ", MaxTreeDepth+10) + "x")
	small := wtf8.Units(replyOfSize(2 << 10))
	before := Declines()
	stop := make(chan struct{})
	var readerErr atomic.Value
	var readers sync.WaitGroup
	readers.Add(1)
	go func() {
		defer readers.Done()
		last := Declines()
		for {
			select {
			case <-stop:
				return
			default:
			}
			now := Declines()
			for reason, count := range now {
				if count < last[reason] {
					readerErr.Store(fmt.Sprintf("%s went %d -> %d", reason, last[reason], count))
				}
			}
			last = now
		}
	}()
	var wg sync.WaitGroup
	for range workers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for range rounds {
				spent := NewRendererWithin(context.Background(), time.Hour, time.Hour)
				spent.spent = time.Hour
				if _, err := spent.VisibleTextUnits(small); err == nil { // request
					t.Error("request: answered")
				}
				if _, err := NewRendererWithin(canceled, time.Hour, time.Hour).VisibleTextUnits(small); err == nil { // canceled
					t.Error("canceled: answered")
				}
				if _, err := NewRendererWithin(context.Background(), time.Nanosecond, time.Hour).VisibleTextUnits(small); err == nil { // time
					t.Error("time: answered")
				}
				if _, err := unhurried().VisibleTextUnits(deep); err == nil { // depth
					t.Error("depth: answered")
				}
			}
		}()
	}
	wg.Wait()
	close(stop)
	readers.Wait()
	if message := readerErr.Load(); message != nil {
		t.Error(message)
	}
	after := Declines()
	for _, reason := range []string{ReasonRequest, ReasonCanceled, ReasonTime, ReasonDepth} {
		if got := after[reason] - before[reason]; got != workers*rounds {
			t.Errorf("%s: %d declines counted, want %d", reason, got, workers*rounds)
		}
	}
	for _, reason := range []string{ReasonSteps, ReasonPanic} {
		if after[reason] != before[reason] {
			t.Errorf("%s moved: %d -> %d", reason, before[reason], after[reason])
		}
	}
}

// TestExpiredContextCountsAsCanceled: a request context whose own deadline passed (the
// transaction's) is a canceled decline, not a "panic" (the reason an alert would watch).
func TestExpiredContextCountsAsCanceled(t *testing.T) {
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(io.Discard, nil)))
	defer slog.SetDefault(previous)
	expired, cancel := context.WithDeadline(context.Background(), time.Now().Add(-time.Second))
	defer cancel()
	before := Declines()
	if _, err := NewRendererWithin(expired, time.Hour, time.Hour).VisibleTextUnits(wtf8.Units(replyOfSize(20 << 10))); err == nil {
		t.Fatal("answered on an expired context")
	}
	after := Declines()
	if after[ReasonCanceled] != before[ReasonCanceled]+1 || after[ReasonPanic] != before[ReasonPanic] {
		t.Errorf("counters %v -> %v, want one canceled and no panic", before, after)
	}
}
