// Package micromark ports micromark 4.0.2 (remark-parse 11.0.0's engine) and the
// GFM 3.0.0 syntax extension, so the Go service can parse Markdown exactly as
// the TypeScript renderer does.
//
// The port follows the TypeScript line for line: same file per construct, same
// function names, same control flow. Two differences are forced by Go:
//
//   - JavaScript's `null` code (end of file) is the Null constant, and the
//     negative codes -5..-1 are the CR, LF, CRLF, tab and virtual-space markers
//     micromark uses for its chunk stream.
//   - JavaScript's `undefined` is the zero value; where `undefined` and `false`
//     are distinguished the field carries a separate boolean.
//
// Input is UTF-16 code units ([]uint16), never a Go string: JavaScript counts
// and slices strings by code unit, and a lone surrogate is a unit of its own.
package micromark

import (
	"context"
	"errors"
	"time"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/wtf8"
)

// Code is one value of the micromark chunk stream: a UTF-16 code unit, or one
// of the negative markers below, or Null at end of file.
type Code int32

const (
	// Null is JavaScript's `null`: no code (end of file).
	Null Code = -1 << 29
	// CR is -5, a carriage return not followed by a line feed.
	CR Code = -5
	// LF is -4, a line feed (or the second half of CRLF).
	LF Code = -4
	// CRLF is -3, a carriage return followed by a line feed.
	CRLF Code = -3
	// Tab is -2, a tab, followed by virtual spaces to the next tab stop.
	Tab Code = -2
	// VirtualSpace is -1, the virtual space a tab expands to.
	VirtualSpace Code = -1
)

// Point is a position in the source, as micromark tracks it.
type Point struct {
	BufferIndex int
	Index       int
	Line        int
	Column      int
	Offset      int
}

// Chunk is one entry of a tokenizer's chunk stream: a run of UTF-16 code units,
// or one negative marker code.
type Chunk struct {
	Text []uint16
	Code Code
}

// Units is a chunk holding code units.
func Units(units []uint16) Chunk { return Chunk{Text: units} }

// Marker is a chunk holding a marker code (CR, LF, CRLF, Tab, VirtualSpace).
func Marker(code Code) Chunk { return Chunk{Code: code} }

// String reports whether the chunk is a run of code units (JavaScript's
// `typeof chunk === 'string'`).
func (c Chunk) String() bool { return c.Text != nil }

// Token is one micromark token. Type names are the TypeScript strings
// ("paragraph", "attentionSequence", ...).
type Token struct {
	Type  string
	Start Point
	End   Point

	// ContentType is set on chunk tokens ("text", "string", "flow", "content").
	ContentType string
	// Previous and Next link the chunks of one paragraph, heading or content.
	Previous *Token
	Next     *Token

	// Fields constructs and the mdast builder read through.
	Container                         bool
	Open                              bool
	Close                             bool
	Inactive                          bool
	Balanced                          bool
	Loose                             bool
	Spread                            bool
	Size                              int
	Align                             []string
	GfmAutolinkLiteralWalkedInto      bool
	Tokenizer                         *Context
	ContentTypeTextTrailing           bool
	GfmTasklistFirstContentOfListItem bool
	GfmTableDynamicInterruptHack      bool
	IsInFirstContentOfListItem        bool
}

// EventKind is whether an event enters or exits a token.
type EventKind uint8

const (
	// Enter opens a token.
	EnterEvent EventKind = iota
	// Exit closes a token.
	ExitEvent
)

// Event is one event of a parse: an enter or exit of a token.
type Event struct {
	Kind    EventKind
	Token   *Token
	Context *Context
}

// ContainerState is the per-container state micromark keeps while a container
// construct (block quote, list, list item) continues.
type ContainerState struct {
	Open              bool
	Type              string
	Marker            Code
	Size              int
	InitialBlankLine  bool
	FurtherBlankLines bool
	CloseFlow         bool
}

// Context is micromark's tokenizer context (the `this` constructs run against).
type Context struct {
	Code Code
	// ContainerState is shared by reference with the container stack, as
	// JavaScript shares the object between a context and its stack entry.
	ContainerState   *ContainerState
	Events           []Event
	Previous         Code
	CurrentConstruct *Construct
	Interrupt        bool
	// origin is the context an effects.interrupt shadow copies; the TypeScript's
	// shadow reads through its prototype, so event reads go via EventList.
	origin *Context

	// ContentTypeTextTrailing is mdast-util-from-markdown's switch for a final
	// line's trailing whitespace in heading text.
	ContentTypeTextTrailing bool
	// GfmTasklistFirstContentOfListItem is the GFM task list item's flag while a
	// list item's first content is tokenized.
	GfmTasklistFirstContentOfListItem bool
	// GfmTableDynamicInterruptHack is the GFM table extension's interrupt marker.
	GfmTableDynamicInterruptHack bool
	Parser                       *Parser

	consume func(code Code)
	enter   func(typ string, fields *TokenFields) *Token
	exit    func() *Token
	state   func() State

	now            func() Point
	defineSkip     func(value Point)
	sliceSerialize func(token *Token, expandTabs bool) []uint16
	sliceStream    func(token *Token) []Chunk
	write          func(chunks []Chunk) []Event
}

// EventList is the live events of the tokenizer, `this.events`.
func (c *Context) EventList() []Event {
	if c.origin != nil {
		return c.origin.Events
	}
	return c.Events
}

// Now is context.now(): the current point.
func (c *Context) Now() Point { return c.now() }

// DefineSkip is context.defineSkip().
func (c *Context) DefineSkip(value Point) { c.defineSkip(value) }

// SliceSerialize is context.sliceSerialize(): the token's source text.
func (c *Context) SliceSerialize(token *Token, expandTabs bool) []uint16 {
	return c.sliceSerialize(token, expandTabs)
}

// SliceStream is context.sliceStream(): the token's chunks.
func (c *Context) SliceStream(token *Token) []Chunk { return c.sliceStream(token) }

// Write is context.write(): feed more chunks to the tokenizer.
func (c *Context) Write(chunks []Chunk) []Event { return c.write(chunks) }

// ErrTooComplex is the panic value of a parse that passed its step budget, and
// ErrOutOfTime of one that passed its deadline. Neither is raised without a
// limit: no input makes the tokenizer loop forever.
var (
	ErrTooComplex = errors.New("micromark: input too complex to tokenize")
	ErrOutOfTime  = errors.New("micromark: parse ran out of time")
)

// Budget is the work a parse may do. A parse that exceeds it panics, and the
// caller (a procedure that can hand the request to the TypeScript
// implementation before it has written anything) recovers and declines.
//
// Steps is deterministic: the work is superlinear for some inputs (a list nested
// n deep takes about n³ steps), and Max stops it at the same point on every run.
// Deadline and Context are the wall-clock backstop for work no step count
// models exactly; they are checked every checkEvery units, so an input that
// slips past the step accounting still stops within the deadline plus one
// check interval. A parse stopped by them declines non-deterministically,
// which is safe: a decline only moves the answer to the TypeScript path.
type Budget struct {
	// Steps is the work charged so far, across the document tokenizer, every
	// child tokenizer and the tree construction.
	Steps int
	// Max is the step limit; zero means unlimited.
	Max int
	// Deadline is the wall-clock limit; the zero time means none.
	Deadline time.Time
	// Context, when set, stops the parse once it is done; the panic value is its error.
	Context context.Context

	nextCheck int
}

// checkEvery is how many units of work pass between clock and context checks.
const checkEvery = 1024

// Charge adds n units of work and panics once a limit is spent. A tokenizer
// step is one unit; work that is not a step (moving events on a splice,
// scanning back for an opener, normalizing a label) is charged in proportion,
// so a quadratic input is stopped by the same budget. A nil budget is no limit.
func (b *Budget) Charge(n int) {
	if b == nil {
		return
	}
	b.Steps += n
	if b.Max > 0 && b.Steps > b.Max {
		panic(ErrTooComplex)
	}
	if b.Steps >= b.nextCheck {
		b.nextCheck = b.Steps + checkEvery
		b.check()
	}
}

func (b *Budget) check() {
	if !b.Deadline.IsZero() && time.Now().After(b.Deadline) {
		panic(ErrOutOfTime)
	}
	if b.Context != nil {
		if err := b.Context.Err(); err != nil {
			panic(err)
		}
	}
}

// Parser is micromark's parser: the combined constructs and parse state.
type Parser struct {
	Constructs *Constructs
	Defined    []string
	Lazy       map[int]bool
	// GfmFootnotes is the GFM footnote extension's parser.gfmFootnotes: the
	// normalized identifiers of the footnote definitions seen so far.
	GfmFootnotes []string

	// Budget is the parse's work limit; see Budget.
	Budget Budget

	content  func(from Point) *Context
	document func(from Point) *Context
	flow     func(from Point) *Context
	str      func(from Point) *Context
	text     func(from Point) *Context
}

// charge adds n units of work to the parse's budget.
func (p *Parser) charge(n int) { p.Budget.Charge(n) }

// Content creates a content tokenizer from a point.
func (p *Parser) Content(from Point) *Context { return p.content(from) }

// Document creates a document tokenizer from a point.
func (p *Parser) Document(from Point) *Context { return p.document(from) }

// Flow creates a flow tokenizer from a point.
func (p *Parser) Flow(from Point) *Context { return p.flow(from) }

// String creates a string tokenizer from a point.
func (p *Parser) String(from Point) *Context { return p.str(from) }

// Text creates a text tokenizer from a point.
func (p *Parser) Text(from Point) *Context { return p.text(from) }

// State is a tokenizer state: it consumes one code and returns the state for
// the next one. A nil return means the tokenizer is done (end of file).
type State func(code Code) State

// Construct is one syntax construct.
type Construct struct {
	Name     string
	Partial  bool
	Concrete bool
	// Add is "before" or "after": where an extension places the construct.
	Add string

	Tokenize func(c *Context, e *Effects, ok State, nok State) State
	// Continuation is the construct that continues a container on later lines.
	Continuation *Construct
	// Exit closes a container's token when the container ends.
	Exit func(c *Context, e *Effects)
	// Previous reports whether a construct is relevant after the previous code.
	Previous func(c *Context, code Code) bool

	Resolve    func(events []Event, c *Context) []Event
	ResolveAll func(events []Event, c *Context) []Event
	ResolveTo  func(events []Event, c *Context) []Event
}

// ConstructTable maps a code (or Null for "any code") to the constructs tried
// for it, in order.
type ConstructTable map[Code][]*Construct

// Constructs is micromark's combined extension table.
type Constructs struct {
	Document       ConstructTable
	ContentInitial ConstructTable
	FlowInitial    ConstructTable
	Flow           ConstructTable
	String         ConstructTable
	Text           ConstructTable
	InsideSpan     ConstructTable
	// AttentionMarkers holds the marker codes attention-like constructs run on.
	AttentionMarkers []Code
	// Disable holds construct names extensions turned off.
	Disable []string
	// HiddenFootnoteSupport is micromark-util's `_hiddenFootnoteSupport` key:
	// GFM footnotes set it, and label starts then refuse a `^`.
	HiddenFootnoteSupport bool
}

// Disabled reports whether a construct name is in disable.null.
func (c *Constructs) Disabled(name string) bool {
	for _, disabled := range c.Disable {
		if disabled == name {
			return true
		}
	}
	return false
}

// String is wtf8.FromUnits: the code units as a Go string, keeping lone
// surrogates in their WTF-8 form.
func String(units []uint16) string { return wtf8.FromUnits(units) }

// UnitsOf is wtf8.Units: a Go string's UTF-16 code units.
func UnitsOf(value string) []uint16 { return wtf8.Units(value) }

// UpperUnits is String.prototype.toUpperCase over code units.
func UpperUnits(units []uint16) []uint16 { return upperUnits(units) }
