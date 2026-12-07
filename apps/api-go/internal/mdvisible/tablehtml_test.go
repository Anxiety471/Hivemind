package mdvisible

import (
	"bufio"
	"bytes"
	"encoding/json"
	"os"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/tsoracle"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/wtf8"
)

const (
	droppedPath = "testdata/dropped-html.jsonl"
	droppedTool = "apps/api-go/tools/dropped-html-corpus.mts"
)

type droppedCase struct {
	Name     string  `json:"name"`
	Markdown string  `json:"markdown"`
	Text     *string `json:"text"`
}

func readDropped(t testing.TB, path string) []droppedCase {
	t.Helper()
	file, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	var cases []droppedCase
	scanner := bufio.NewScanner(file)
	scanner.Buffer(make([]byte, 1<<20), 1<<20)
	for scanner.Scan() {
		var entry droppedCase
		if err := json.Unmarshal(scanner.Bytes(), &entry); err != nil {
			t.Fatal(err)
		}
		cases = append(cases, entry)
	}
	if err := scanner.Err(); err != nil {
		t.Fatal(err)
	}
	return cases
}

// TestDroppedTableHTMLText compares droppedTableHTMLText with the real droppedTableHtmlText over
// testdata/dropped-html.jsonl: every `<br` follower (each JavaScript \s character and near
// misses), every `<img` attribute shape, and every numeric-reference edge, surrogate halves
// included. `<br />`, `<br >` and `<br\t>` are the common spellings a model writes.
func TestDroppedTableHTMLText(t *testing.T) {
	cases := readDropped(t, droppedPath)
	if len(cases) < 2000 {
		t.Fatalf("corpus too small: %d", len(cases))
	}
	failures := 0
	for _, entry := range cases {
		html := wtf8.FromUnits(decodeUnits(t, entry.Markdown))
		got, ok := droppedTableHTMLText(html)
		var want []uint16
		wantOK := entry.Text != nil
		if wantOK {
			want = decodeUnits(t, *entry.Text)
		}
		if ok == wantOK && (!ok || equalUnits(wtf8.Units(got), want)) {
			continue
		}
		failures++
		if failures <= 15 {
			t.Errorf("%s: %q\n  got  (%q, %v)\n  want (%q, %v)", entry.Name, escapeUnits(decodeUnits(t, entry.Markdown)),
				escapeUnits(wtf8.Units(got)), ok, escapeUnits(want), wantOK)
		}
	}
	if failures > 0 {
		t.Errorf("%d of %d cases differ", failures, len(cases))
	}
}

// TestDroppedHTMLCorpusIsCurrent regenerates the corpus with the installed TypeScript.
func TestDroppedHTMLCorpusIsCurrent(t *testing.T) {
	got := tsoracle.Generate(t, droppedTool)
	want, err := os.ReadFile(droppedPath)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, want) {
		t.Fatalf("%s is stale: regenerate with\n  node_modules/.bin/tsx %s > %s", droppedPath, droppedTool, "apps/api-go/internal/mdvisible/"+droppedPath)
	}
}

// TestSurrogateReferencesJoin pins the case the corpus exists for: two surrogate halves written as
// numeric references are one character, and a lone half stays lone (U+FFFD is wrong).
func TestSurrogateReferencesJoin(t *testing.T) {
	cases := []struct {
		html string
		want []uint16
	}{
		{`<img alt="&#xD83D;&#xDE00;">`, []uint16{0xD83D, 0xDE00}},
		{`<img alt="&#55357;&#56832;">`, []uint16{0xD83D, 0xDE00}},
		{`<img alt="&#xD83D;">`, []uint16{0xD83D}},
		{`<img alt="&#xDE00;&#xD83D;">`, []uint16{0xDE00, 0xD83D}},
		{`<img alt="&#xFFFE;&#xFDD0;">`, []uint16{0xFFFE, 0xFDD0}},
		{`<img alt="&#x1F600;">`, []uint16{0xD83D, 0xDE00}},
	}
	for _, tc := range cases {
		got, ok := droppedTableHTMLText(tc.html)
		if !ok || !equalUnits(wtf8.Units(got), tc.want) {
			t.Errorf("%s: got %q (%v), want units %x", tc.html, escapeUnits(wtf8.Units(got)), ok, tc.want)
		}
		// The string is the canonical WTF-8 of those units (a pair is one 4-byte character, not
		// two surrogate halves), the form every other producer of text values uses.
		if got != wtf8.FromUnits(tc.want) {
			t.Errorf("%s: %x is not the canonical encoding of %x", tc.html, got, tc.want)
		}
	}
	for _, html := range []string{"<br />", "<br >", "<br\t>", "<BR />", "<br\n/>", "<br/>", "<br>"} {
		if got, ok := droppedTableHTMLText(html); !ok || got != " " {
			t.Errorf("%q: got (%q, %v), want a space", html, got, ok)
		}
	}
}
