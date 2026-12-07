// Package mdvisible ports visibleTextFromMarkdown (packages/core/src/messages/
// message-quote.ts): the text the web Markdown renderer exposes for a message,
// without UI chrome.
//
// The pipeline is remark-parse + remark-gfm (micromark), then
// mdast-util-from-markdown, a table-cell HTML salvage pass, mdast-util-to-hast
// and hast-util-to-text. Everything after the parse is in this package; the
// parse itself is internal/micromark and the tree conversion internal/mdast.
package mdvisible

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/hasttext"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/mdast"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/micromark"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/wtf8"
)

// MaxParseSteps bounds the work of one parse; see VisibleTextUnitsOrErr. A step
// is one tokenizer step; moving events on a splice, scanning back for an
// attention opener or a label opener, normalizing a label and building a
// tokenizer are charged in proportion. A typical reply costs about 7 steps per
// UTF-16 unit (a 20 KB reply is about 150k). A list nested 100 deep costs 380k
// (bullets) to 550k (ordered): the work is cubic in the depth, and 200 levels
// cost 2.8M. The budget lets every 100-level shape through and stops the rest
// well inside a second.
const MaxParseSteps = 600_000

// MaxTreeDepth bounds the nesting of the mdast tree handed to hast-util-to-text,
// whose text collection is quadratic in the depth (1000 nested block quotes take
// a second). Ordinary Markdown nests a handful of levels; a list nested 100 deep
// is 200 levels (list + item) and still passes.
const MaxTreeDepth = 256

// ParseTimeLimit is the wall-clock backstop of one parse. The step budget is
// the deterministic bound; this one catches work the step accounting does not
// model exactly, so no input runs for more than this plus one budget check
// interval. An ordinary reply parses in a few milliseconds (a dense 33 KB one in
// under 100 ms on an idle host), so only a text built to be slow reaches it.
const ParseTimeLimit = 250 * time.Millisecond

// RequestTimeLimit is the wall-clock a Renderer spends on all its parses. A page
// of replies quotes at most one parent per reply (30 per page); past this the
// remaining parents are declined instead of read one slow parse after another.
// An ordinary page spends single-digit milliseconds, so the limit only shortens
// the time wasted on a page that ends in TypeScript anyway; the render runs
// inside the snapshot transaction, so it is also how long that transaction (and
// the FOR SHARE lock on the thread row, where the procedure takes one) can be
// held up by it.
const RequestTimeLimit = 300 * time.Millisecond

// ErrPanic marks a parse that panicked for a reason other than its limits: a
// tokenizer that stalls, a missing state. The caller declines it like any other.
var ErrPanic = errors.New("mdvisible: the Markdown parse failed")

// errTooDeep is ErrTooComplex for nesting rather than work, so a decline can say which.
var errTooDeep = fmt.Errorf("%w: nesting deeper than %d", micromark.ErrTooComplex, MaxTreeDepth)

// limits are the bounds of one parse. The zero value is unlimited.
type limits struct {
	maxSteps int
	deadline time.Time
	context  context.Context
}

// VisibleTextUnitsOrErr is visibleTextFromMarkdown over UTF-16 code units. A
// document that needs more than MaxParseSteps steps (the work is superlinear for
// deeply nested containers), runs past ParseTimeLimit, or panics is not parsed:
// it returns an error, so a procedure can decline to the TypeScript
// implementation before it has written anything.
func VisibleTextUnitsOrErr(source []uint16) ([]uint16, error) {
	began := time.Now()
	units, steps, err := visibleTextUnitsLimited(source, limits{maxSteps: MaxParseSteps, deadline: began.Add(ParseTimeLimit)})
	if err != nil {
		recordDecline(declineReason(err, false), len(source), steps, time.Since(began), 0)
	}
	return units, err
}

func visibleTextUnits(source []uint16, maxSteps int) ([]uint16, error) {
	units, _, err := visibleTextUnitsSteps(source, maxSteps)
	return units, err
}

// visibleTextUnitsSteps also reports the tokenizer steps the parse took.
func visibleTextUnitsSteps(source []uint16, maxSteps int) ([]uint16, int, error) {
	return visibleTextUnitsLimited(source, limits{maxSteps: maxSteps})
}

// visibleTextUnitsLimited runs the pipeline under limits and reports the work
// charged. Any panic inside it, whatever its cause, becomes an error.
func visibleTextUnitsLimited(source []uint16, bound limits) (units []uint16, steps int, err error) {
	parser := micromark.FromMarkdown()
	budget := &parser.Budget
	budget.Max = bound.maxSteps
	budget.Deadline = bound.deadline
	budget.Context = bound.context
	defer func() {
		steps = budget.Steps
		if recovered := recover(); recovered != nil {
			units, err = nil, parseError(recovered)
		}
	}()
	start := micromark.Point{BufferIndex: -1, Line: 1, Column: 1}
	events := parser.Document(start).Write(micromark.Preprocess()(source, true))
	events = micromark.Postprocess(events)
	// Counting the container nesting costs one pass over the events. The depth
	// check on the finished tree is still the exact one, but listing a document
	// nested tens of thousands deep before refusing it is quadratic work.
	if bound.maxSteps > 0 && containerDepth(events) > MaxTreeDepth {
		return nil, budget.Steps, errTooDeep
	}
	root := mdast.FromEvents(events, budget)
	if bound.maxSteps > 0 && treeDepth(root) > MaxTreeDepth {
		return nil, budget.Steps, errTooDeep
	}
	salvageSkippedTableHTML(root, false)
	return hasttext.VisibleText(root), budget.Steps, nil
}

// parseError is the error a recovered panic stands for. The limits panic with
// their own errors, which pass through; anything else is a defect of the port
// that a decline contains, and is logged so it is found.
func parseError(recovered any) error {
	if err, ok := recovered.(error); ok {
		if errors.Is(err, micromark.ErrTooComplex) || errors.Is(err, micromark.ErrOutOfTime) ||
			errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
			return err
		}
	}
	slog.Warn("Markdown parse panicked; declining to TypeScript", "panic", fmt.Sprint(recovered))
	return fmt.Errorf("%w: %v", ErrPanic, recovered)
}

// Renderer renders the Markdown of one request: every distinct text once, and
// all of them within RequestTimeLimit. A page of replies quotes up to 30 parents,
// and several replies commonly quote the same one.
type Renderer struct {
	ctx          context.Context
	parseLimit   time.Duration
	requestLimit time.Duration
	spent        time.Duration
	memo         map[string]rendered
	declined     int            // parses this request declined (a remembered decline is not another)
	first        *declineRecord // the first of them, for the one log line of the request
}

type rendered struct {
	units []uint16
	err   error
}

// NewRenderer is a Renderer for one request; its parses stop when ctx is done.
func NewRenderer(ctx context.Context) *Renderer {
	return NewRendererWithin(ctx, ParseTimeLimit, RequestTimeLimit)
}

// NewRendererWithin is NewRenderer with other time limits, for a test that must not
// depend on the speed of the machine (the race detector slows a parse tenfold).
func NewRendererWithin(ctx context.Context, parse, request time.Duration) *Renderer {
	return &Renderer{ctx: ctx, parseLimit: parse, requestLimit: request, memo: map[string]rendered{}}
}

// noteDecline counts the decline and keeps the first one of the request for Flush: a page whose
// time ran out declines every remaining parent, which would otherwise be a line each per read.
func (r *Renderer) noteDecline(decline declineRecord) {
	countDecline(decline.reason)
	r.declined++
	if r.first == nil {
		r.first = &decline
	}
}

// Flush writes the request's one decline log line, if it had a decline: the first decline's
// reason, size, steps and time, with the number of declines in all. Call it once the request's
// texts are rendered; it writes the line once, and again only for declines after it.
func (r *Renderer) Flush() {
	if r.first == nil {
		return
	}
	logDecline(*r.first, r.spent, r.declined)
	r.first = nil
}

// VisibleTextUnits is VisibleTextUnitsOrErr under the request's context and
// time. A decline is remembered too: the next reply to the same parent does not
// spend another ParseTimeLimit finding out.
func (r *Renderer) VisibleTextUnits(source []uint16) ([]uint16, error) {
	key := wtf8.FromUnits(source)
	if done, present := r.memo[key]; present {
		return done.units, done.err
	}
	var units []uint16
	var err error
	if remaining := r.requestLimit - r.spent; remaining <= 0 {
		err = micromark.ErrOutOfTime
		r.noteDecline(declineRecord{reason: ReasonRequest, units: len(source)})
	} else {
		began := time.Now()
		var steps int
		units, steps, err = visibleTextUnitsLimited(source, limits{
			maxSteps: MaxParseSteps,
			deadline: began.Add(min(r.parseLimit, remaining)),
			context:  r.ctx,
		})
		elapsed := time.Since(began)
		r.spent += elapsed
		if err != nil {
			r.noteDecline(declineRecord{declineReason(err, remaining < r.parseLimit), len(source), steps, elapsed})
		}
	}
	r.memo[key] = rendered{units, err}
	return units, err
}

// VisibleTextUnits is visibleTextFromMarkdown with no work or depth limit, for the
// oracle tests; production code calls VisibleTextUnitsOrErr.
func VisibleTextUnits(source []uint16) []uint16 {
	units, err := visibleTextUnits(source, 0)
	if err != nil {
		panic(err)
	}
	return units
}

// VisibleText is visibleTextFromMarkdown.
func VisibleText(markdown string) string {
	return wtf8.FromUnits(VisibleTextUnits(wtf8.Units(markdown)))
}

// salvageSkippedTableHTML is salvageSkippedTableHtml (message-quote.ts:47): an
// html node inside a table cell becomes the text the renderer keeps from it
// (`<br>` a space, `<img alt>` its alt), so a quote validates against the cell's
// rendered text.
func salvageSkippedTableHTML(node *mdast.Node, insideCell bool) {
	inCell := insideCell || node.Type == "tableCell"
	if node.Children == nil {
		return
	}
	children := make([]*mdast.Node, 0, len(node.Children))
	for _, child := range node.Children {
		if inCell && child.Type == "html" {
			if value, ok := droppedTableHTMLText(child.Value); ok {
				children = append(children, &mdast.Node{Type: "text", Value: value})
				continue
			}
		}
		salvageSkippedTableHTML(child, inCell)
		children = append(children, child)
	}
	node.Children = children
}

// containerDepth is a lower bound of the tree's depth from the events alone: the
// deepest nesting of block quotes (one level each) and lists (a list and its
// item, two levels), plus the root. A tree is at least this deep, so a document
// over MaxTreeDepth by this count is over it by treeDepth too.
func containerDepth(events []micromark.Event) int {
	depth, deepest := 1, 1
	for _, event := range events {
		var levels int
		switch event.Token.Type {
		case "blockQuote":
			levels = 1
		case "listOrdered", "listUnordered":
			levels = 2
		default:
			continue
		}
		if event.Kind == micromark.EnterEvent {
			depth += levels
			deepest = max(deepest, depth)
		} else {
			depth -= levels
		}
	}
	return deepest
}

// treeDepth is the nesting depth of the tree (a leaf under the root is 2).
func treeDepth(node *mdast.Node) int {
	deepest := 0
	for _, child := range node.Children {
		deepest = max(deepest, treeDepth(child))
	}
	return deepest + 1
}
