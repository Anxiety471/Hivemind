package mdvisible

import (
	"bufio"
	"encoding/json"
	"fmt"
	"hash/fnv"
	"os"
	"path/filepath"
	"sync"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/tsoracle"
)

// A fuzz run on its own proves only that the port terminates and is deterministic: Go cannot ask
// the TypeScript renderer about each mutated input. So the fuzz target can log a sample of the
// inputs it ran with Go's answer (MDVISIBLE_FUZZ_LOG=<file>), and TestFuzzLogAgainstOracle
// (MDVISIBLE_FUZZ_COMPARE=<file>) answers every logged input with the real renderer and compares.
//
//	MDVISIBLE_FUZZ_LOG=/tmp/fuzz.jsonl go test ./internal/mdvisible -run '^$' -fuzz FuzzVisibleText -fuzztime 10m
//	MDVISIBLE_FUZZ_COMPARE=/tmp/fuzz.jsonl go test ./internal/mdvisible -run TestFuzzLogAgainstOracle

const (
	fuzzLogSampleEvery = 16
	fuzzLogMaxUnits    = 3000
	fuzzLogMaxLines    = 40000
)

var (
	fuzzLogMutex sync.Mutex
	fuzzLogLines int
)

// logFuzzInput appends one sampled input and Go's answer to MDVISIBLE_FUZZ_LOG, if set.
func logFuzzInput(encoded string, markdown, got []uint16) {
	path := os.Getenv("MDVISIBLE_FUZZ_LOG")
	if path == "" || len(markdown) > fuzzLogMaxUnits {
		return
	}
	hash := fnv.New32a()
	_, _ = hash.Write([]byte(encoded))
	if hash.Sum32()%fuzzLogSampleEvery != 0 {
		return
	}
	line, err := json.Marshal(corpusCase{Name: "fuzz", Markdown: encoded, Text: encodeUnits(got)})
	if err != nil {
		return
	}
	// Several fuzz workers append to one file; O_APPEND keeps each short line whole.
	fuzzLogMutex.Lock()
	defer fuzzLogMutex.Unlock()
	if fuzzLogLines >= fuzzLogMaxLines {
		return
	}
	file, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return
	}
	defer file.Close()
	if _, err := file.Write(append(line, '\n')); err == nil {
		fuzzLogLines++
	}
}

func TestFuzzLogAgainstOracle(t *testing.T) {
	path := os.Getenv("MDVISIBLE_FUZZ_COMPARE")
	if path == "" {
		t.Skip("set MDVISIBLE_FUZZ_COMPARE=<log from MDVISIBLE_FUZZ_LOG>")
	}
	cases := readCases(t, path)
	// De-duplicate: several workers log the same input.
	seen := map[string]bool{}
	unique := cases[:0]
	for _, entry := range cases {
		if !seen[entry.Markdown] {
			seen[entry.Markdown] = true
			unique = append(unique, entry)
		}
	}
	cases = unique
	dir := t.TempDir()
	corpusFile := filepath.Join(dir, "corpus.jsonl")
	out, err := os.Create(corpusFile)
	if err != nil {
		t.Fatal(err)
	}
	writer := bufio.NewWriter(out)
	for index, entry := range cases {
		line, _ := json.Marshal(corpusCase{Name: fmt.Sprintf("fuzz/%d", index), Markdown: entry.Markdown})
		writer.Write(append(line, '\n'))
	}
	if err := writer.Flush(); err != nil {
		t.Fatal(err)
	}
	out.Close()
	expectedFile := filepath.Join(dir, "expected.jsonl")
	if err := os.WriteFile(expectedFile, tsoracle.Generate(t, oracleTool, "--corpus", corpusFile), 0o600); err != nil {
		t.Fatal(err)
	}
	expected := readCases(t, expectedFile)
	if len(expected) != len(cases) {
		t.Fatalf("oracle answered %d of %d inputs", len(expected), len(cases))
	}
	failures := 0
	for index, entry := range cases {
		want := decodeUnits(t, expected[index].Text)
		got := decodeUnits(t, entry.Text)
		if equalUnits(got, want) {
			continue
		}
		failures++
		if failures <= 10 {
			t.Errorf("markdown: %q\n  got:  %q\n  want: %q", escapeUnits(decodeUnits(t, entry.Markdown)), escapeUnits(got), escapeUnits(want))
		}
	}
	t.Logf("%d distinct fuzz inputs compared with the TypeScript renderer, %d differ", len(cases), failures)
	if failures > 0 {
		t.Fail()
	}
}
