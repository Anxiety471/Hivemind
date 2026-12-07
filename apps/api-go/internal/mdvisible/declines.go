package mdvisible

import (
	"context"
	"errors"
	"log/slog"
	"sync/atomic"
	"time"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/micromark"
)

// Why a parse was declined. Steps and depth are deterministic properties of the text; time and
// request depend on how loaded the host is, which is what the counters are there to show.
const (
	ReasonSteps    = "steps"    // more than MaxParseSteps tokenizer steps
	ReasonDepth    = "depth"    // nesting deeper than MaxTreeDepth
	ReasonTime     = "time"     // the parse ran past ParseTimeLimit
	ReasonRequest  = "request"  // the request's RequestTimeLimit ran out, before or during this parse
	ReasonPanic    = "panic"    // the parse panicked (a defect of the port; also logged as a warning)
	ReasonCanceled = "canceled" // the request's context was done
)

// declineReasons lists the reasons in the order Declines reports them.
var declineReasons = [...]string{ReasonSteps, ReasonDepth, ReasonTime, ReasonRequest, ReasonPanic, ReasonCanceled}

var declineCounts [len(declineReasons)]atomic.Int64

// Declines is the number of parses declined to TypeScript since the process started, by reason.
// A text a Renderer has already declined is answered from its memo and not counted again.
func Declines() map[string]int64 {
	counts := make(map[string]int64, len(declineReasons))
	for index, reason := range declineReasons {
		counts[reason] = declineCounts[index].Load()
	}
	return counts
}

// declineReason names why err ended a parse. requestBound says the parse's deadline was what
// the request had left rather than ParseTimeLimit.
func declineReason(err error, requestBound bool) string {
	switch {
	case errors.Is(err, ErrPanic):
		return ReasonPanic
	case errors.Is(err, errTooDeep):
		return ReasonDepth
	case errors.Is(err, micromark.ErrTooComplex):
		return ReasonSteps
	case errors.Is(err, micromark.ErrOutOfTime):
		if requestBound {
			return ReasonRequest
		}
		return ReasonTime
	case errors.Is(err, context.Canceled), errors.Is(err, context.DeadlineExceeded):
		return ReasonCanceled
	}
	return ReasonPanic
}

// countDecline counts one decline under its reason.
func countDecline(reason string) {
	for index, name := range declineReasons {
		if name == reason {
			declineCounts[index].Add(1)
		}
	}
}

// recordDecline counts one decline and logs it: the entry point with no Renderer has one decline
// per request.
func recordDecline(reason string, units, steps int, elapsed, requestSpent time.Duration) {
	countDecline(reason)
	logDecline(declineRecord{reason, units, steps, elapsed}, requestSpent, 1)
}

// declineRecord is what one decline logs: sizes and times, never the text.
type declineRecord struct {
	reason  string
	units   int
	steps   int
	elapsed time.Duration
}

// logDecline writes the Info line of a request's declines: the first one's details, and how many
// the request had in all.
func logDecline(first declineRecord, requestSpent time.Duration, declines int) {
	slog.Info("Markdown preview declined to TypeScript",
		"reason", first.reason,
		"units", first.units,
		"steps", first.steps,
		"elapsedMs", first.elapsed.Milliseconds(),
		"requestSpentMs", requestSpent.Milliseconds(),
		"declines", declines,
	)
}
