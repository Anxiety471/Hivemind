package micromark

import (
	"bufio"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/tsoracle"
)

// The tokenizer's differential test: the event stream must match micromark 4
// under remark-parse + remark-gfm token for token. mdast and text can only be
// right when this is.
//
//	go test ./internal/micromark -run TestEvents -v
//
// It runs in the normal suite, with the GFM extension on and off, over the whole corpus; the TypeScript
// oracle needs tsx, which a local run without it skips and CI=true fails (tsoracle.Generate).

type eventCase struct {
	Name   string  `json:"name"`
	Events [][]any `json:"events"`
}

const (
	eventsCorpus = "../../internal/mdvisible/testdata/corpus.jsonl"
	eventsTool   = "apps/api-go/tools/micromark-events.mts"
)

func corpusUnits(t testing.TB, path string) []struct {
	name string
	md   []uint16
} {
	t.Helper()
	file, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	var cases []struct {
		name string
		md   []uint16
	}
	scanner := bufio.NewScanner(file)
	scanner.Buffer(make([]byte, 1<<20), 8<<20)
	for scanner.Scan() {
		var entry struct {
			Name     string `json:"name"`
			Markdown string `json:"markdown"`
		}
		if err := json.Unmarshal(scanner.Bytes(), &entry); err != nil {
			t.Fatal(err)
		}
		raw, err := base64.StdEncoding.DecodeString(entry.Markdown)
		if err != nil {
			t.Fatal(err)
		}
		units := make([]uint16, len(raw)/2)
		for index := range units {
			units[index] = binary.LittleEndian.Uint16(raw[index*2:])
		}
		cases = append(cases, struct {
			name string
			md   []uint16
		}{entry.Name, units})
	}
	if err := scanner.Err(); err != nil {
		t.Fatal(err)
	}
	return cases
}

// EventShape is one event as the oracle writes it.
func eventShape(event Event) []any {
	token := event.Token
	kind := "enter"
	if event.Kind == ExitEvent {
		kind = "exit"
	}
	shape := []any{
		kind, token.Type,
		token.Start.Line, token.Start.Column, token.Start.Offset,
		token.End.Line, token.End.Column, token.End.Offset,
	}
	if token.ContentType != "" {
		shape = append(shape, token.ContentType)
	} else if token.Container {
		shape = append(shape, "container")
	}
	return shape
}

// Events is the tokenizer's event stream, as the oracle sees it.
func Events(source []uint16, gfm bool) []Event {
	parser := Parse()
	if gfm {
		parser = FromMarkdown()
	}
	start := Point{BufferIndex: -1, Line: 1, Column: 1}
	return Postprocess(parser.Document(start).Write(Preprocess()(source, true)))
}

func TestEvents(t *testing.T) {
	for _, gfm := range []bool{true, false} {
		name := "gfm"
		if !gfm {
			name = "commonmark"
		}
		t.Run(name, func(t *testing.T) { testEvents(t, gfm) })
	}
}

func testEvents(t *testing.T, gfm bool) {
	cases := corpusUnits(t, eventsCorpus)
	flag := "0"
	if gfm {
		flag = "1"
	}
	raw := tsoracle.Generate(t, eventsTool, "--corpus", "apps/api-go/internal/mdvisible/testdata/corpus.jsonl", "--gfm", flag)
	path := filepath.Join(t.TempDir(), "events.jsonl")
	if err := os.WriteFile(path, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	expected := map[string][][]any{}
	file, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	scanner := bufio.NewScanner(file)
	scanner.Buffer(make([]byte, 1<<20), 16<<20)
	for scanner.Scan() {
		var entry eventCase
		if err := json.Unmarshal(scanner.Bytes(), &entry); err != nil {
			t.Fatal(err)
		}
		expected[entry.Name] = entry.Events
	}
	file.Close()

	failures := 0
	for _, entry := range cases {
		want, present := expected[entry.name]
		if !present {
			t.Fatalf("%s: missing from the oracle", entry.name)
		}
		got := eventsOrFail(t, entry.name, entry.md, gfm)
		if eventsEqual(got, want) {
			continue
		}
		failures++
		if failures <= 3 {
			t.Errorf("%s: event streams differ", entry.name)
			limit := len(got)
			if len(want) < limit {
				limit = len(want)
			}
			for index := 0; index < limit; index++ {
				shape := eventShape(got[index])
				if fmt.Sprint(shape) != fmt.Sprint(want[index]) {
					t.Errorf("  first difference at %d:\n    go:   %v\n    node: %v", index, shape, want[index])
					break
				}
			}
			if limit == len(got) {
				t.Errorf("  Go stopped after %d events; node has %d", len(got), len(want))
			}
		}
	}
	if failures > 0 {
		t.Errorf("%d of %d cases differ", failures, len(cases))
	}
}

// eventsOrFail reports a panicking input by name, so one bad case does not hide
// the rest.
func eventsOrFail(t *testing.T, name string, source []uint16, gfm bool) (events []Event) {
	t.Helper()
	defer func() {
		if recovered := recover(); recovered != nil {
			t.Fatalf("%s panicked: %v\n  source: %q", name, recovered, escape(source))
		}
	}()
	return Events(source, gfm)
}

// escape renders code units readably.
func escape(units []uint16) string {
	var out strings.Builder
	for _, unit := range units {
		switch {
		case unit == 10:
			out.WriteString("\\n")
		case unit == 13:
			out.WriteString("\\r")
		case unit == 9:
			out.WriteString("\\t")
		case unit >= 32 && unit < 127:
			out.WriteByte(byte(unit))
		default:
			fmt.Fprintf(&out, "\\u%04x", unit)
		}
	}
	return out.String()
}

func eventsEqual(got []Event, want [][]any) bool {
	if len(got) != len(want) {
		return false
	}
	for index := range got {
		if fmt.Sprint(eventShape(got[index])) != fmt.Sprint(want[index]) {
			return false
		}
	}
	return true
}
