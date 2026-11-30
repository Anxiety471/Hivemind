package publicsuffix

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"os"
	"strings"
	"testing"
	"unicode/utf16"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/tsoracle"
)

//go:embed testdata/site-corpus.json
var corpusJSON []byte

type corpusFile struct {
	TLDTS string   `json:"tldts"`
	URL   [][2]any `json:"url"`
	Host  [][2]any `json:"host"`
	Lower [][2]any `json:"lower"`
}

// TestPSLFixtureIsCurrent pins the embedded trie to what the installed tldts ships.
func TestPSLFixtureIsCurrent(t *testing.T) {
	got := tsoracle.Generate(t, "apps/api-go/tools/publicsuffix-fixture.mts")
	want, err := os.ReadFile("testdata/psl-trie.json")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, want) {
		t.Fatal("testdata/psl-trie.json is stale (tldts changed): regenerate with\n" +
			"  node_modules/.bin/tsx apps/api-go/tools/publicsuffix-fixture.mts > apps/api-go/internal/publicsuffix/testdata/psl-trie.json\n" +
			"then re-run the corpus generator and review every mismatch")
	}
}

// TestSiteCorpusIsCurrent pins the corpus to what the real egress.ts urlSite/hostSite return.
func TestSiteCorpusIsCurrent(t *testing.T) {
	got := tsoracle.Generate(t, "apps/api-go/tools/publicsuffix-corpus-fixture.mts")
	want, err := os.ReadFile("testdata/site-corpus.json")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, want) {
		t.Fatal("testdata/site-corpus.json is stale: regenerate with\n" +
			"  node_modules/.bin/tsx apps/api-go/tools/publicsuffix-corpus-fixture.mts > apps/api-go/internal/publicsuffix/testdata/site-corpus.json")
	}
}

func loadCorpus(t *testing.T) corpusFile {
	t.Helper()
	var c corpusFile
	if err := json.Unmarshal(corpusJSON, &c); err != nil {
		t.Fatal(err)
	}
	var trie trieFile
	if err := json.Unmarshal(trieJSON, &trie); err != nil {
		t.Fatal(err)
	}
	if c.TLDTS != trie.TLDTS {
		t.Fatalf("corpus is for tldts %s, trie for %s", c.TLDTS, trie.TLDTS)
	}
	return c
}

func want(v any) (string, bool) {
	if v == nil {
		return "", false
	}
	return v.(string), true
}

func checkEntries(t *testing.T, name string, entries [][2]any, fn func(string) (string, bool)) {
	t.Helper()
	if len(entries) < 100 {
		t.Fatalf("%s corpus has only %d entries", name, len(entries))
	}
	bad := 0
	for _, e := range entries {
		input := e[0].(string)
		wantSite, wantOK := want(e[1])
		gotSite, gotOK := fn(input)
		if gotSite == wantSite && gotOK == wantOK {
			continue
		}
		bad++
		if bad <= 20 {
			t.Errorf("%s(%q) = %q,%v; TypeScript %q,%v", name, input, gotSite, gotOK, wantSite, wantOK)
		}
	}
	if bad > 0 {
		t.Errorf("%s: %d of %d corpus entries differ from TypeScript", name, bad, len(entries))
	}
}

func TestURLSiteMatchesTypeScript(t *testing.T) {
	checkEntries(t, "URLSite", loadCorpus(t).URL, URLSite)
}

func TestHostSiteMatchesTypeScript(t *testing.T) {
	checkEntries(t, "HostSite", loadCorpus(t).Host, HostSite)
}

// TestLowerJSMatchesTypeScript checks every code point: the ones whose lower-casing JavaScript
// changes map to the corpus string, every other one is fixed.
func TestLowerJSMatchesTypeScript(t *testing.T) {
	c := loadCorpus(t)
	changed := make(map[rune]string, len(c.Lower))
	for _, e := range c.Lower {
		changed[rune(e[0].(float64))] = e[1].(string)
	}
	bad := 0
	for cp := rune(0); cp <= 0x10FFFF; cp++ {
		if cp >= 0xD800 && cp <= 0xDFFF {
			continue
		}
		in := utf16.Encode([]rune{cp})
		wantLower, isChanged := changed[cp]
		if !isChanged {
			wantLower = string(cp)
		}
		if got := string(utf16.Decode(lowerJS(in))); got != wantLower {
			bad++
			if bad <= 20 {
				t.Errorf("lowerJS(U+%04X) = %q, JavaScript %q", cp, got, wantLower)
			}
		}
	}
	if bad > 0 {
		t.Errorf("%d code points lower-case differently from JavaScript", bad)
	}
}

func TestTrieShape(t *testing.T) {
	tr := loadTrie()
	for _, root := range []int{tr.rules, tr.exceptions} {
		if root < 0 || root >= len(tr.flags) {
			t.Fatalf("root %d out of range", root)
		}
	}
	// Spot-check that the rule kinds the quirks below depend on are in the data.
	sum := func(host string) string { s, _ := HostSite(host); return s }
	for host, site := range map[string]string{
		"a.b.example.co.uk":    "example.co.uk",      // ICANN multi-label
		"x.alice.github.io":    "alice.github.io",    // private section
		"x.a.b.ck":             "a.b.ck",             // wildcard *.ck
		"x.www.ck":             "www.ck",             // exception !www.ck
		"x.example.unknowntld": "example.unknowntld", // default * rule
	} {
		if got := sum(host); got != site {
			t.Errorf("HostSite(%q) = %q, want %q", host, got, site)
		}
	}
}

// TestQuirks pins behaviours of the tldts sources that a straightforward port would get wrong.
// Each expectation was taken from the real TypeScript (see the corpus for the broad proof).
func TestQuirks(t *testing.T) {
	type tc struct {
		name, in, site string
		ok             bool
	}
	cases := []tc{
		// normalizedHost strips ONE trailing dot; extractHostname then trims the rest.
		{"one dot", "a.example.com.", "example.com", true},
		{"two dots", "a.example.com..", "example.com", true},
		{"only a dot", ".", "", false},
		{"two dots only", "..", ".", true},
		{"leading dot", ".example.com", "example.com", true},
		// A host that is just a suffix has no registrable domain: hostSite falls back to the host.
		{"suffix only", "co.uk", "co.uk", true},
		{"bare tld", "com", "com", true},
		{"localhost", "localhost", "localhost", true},
		// Exception and wildcard rules.
		{"exception", "www.ck", "www.ck", true},
		{"wildcard bare", "ck", "ck", true},
		{"wildcard child is a suffix", "foo.ck", "foo.ck", true},
		{"wildcard registrable", "a.foo.ck", "a.foo.ck", true},
		{"wildcard deeper", "b.a.foo.ck", "a.foo.ck", true},
		// IP literals are returned whole; a bracket start returns the host before parsing.
		{"ipv4", "10.20.30.40", "10.20.30.40", true},
		{"ipv6 bare", "2001:db8::1", "2001:db8::1", true},
		{"ipv6 bracketed", "[2001:db8::1]", "[2001:db8::1]", true},
		{"bracket junk", "[x].example.com", "[x].example.com", true},
		// Not an IPv4 (too few dots) so it is a hostname with suffix 3.
		{"three part number", "1.2.3", "2.3", true},
		// extractHostname treats the rest as a URL: userinfo, port and path are stripped.
		{"user and port", "user:pw@a.b.example.com:8080/x", "example.com", true},
		{"data url has no host", "data:a.b.com", "data:a.b.com", true},
		{"scheme-less path", "a.b.com/x/y", "b.com", true},
		// JS trim removes NBSP and BOM; lower-casing happens before the site is taken.
		{"nbsp padding", "\u00a0A.B.COM\ufeff", "b.com", true},
		{"nel is not trimmed, it is part of a label", "\u0085a.b.com", "b.com", true},
	}
	for _, c := range cases {
		got, ok := HostSite(c.in)
		if got != c.site || ok != c.ok {
			t.Errorf("%s: HostSite(%q) = %q,%v; want %q,%v", c.name, c.in, got, ok, c.site, c.ok)
		}
	}
}

func TestWTF8RoundTrip(t *testing.T) {
	lone := "a\xed\xa0\x80.example.com"
	u := fromString(lone)
	if len(u) != 14 || u[1] != 0xD800 {
		t.Fatalf("fromString(%q) = %x", lone, u)
	}
	if got := toString(u); got != lone {
		t.Fatalf("toString(fromString(%q)) = %q", lone, got)
	}
	if got, ok := HostSite(lone); !ok || got != "example.com" {
		t.Fatalf("HostSite(%q) = %q,%v", lone, got, ok)
	}
	pair := "x.\U0001F600"
	if got := toString(fromString(pair)); got != pair {
		t.Fatalf("round trip of %q gave %q", pair, got)
	}
}

func TestLowerJSSpecialCasing(t *testing.T) {
	for in, want := range map[string]string{
		"İ":          "i\u0307",
		"ΑΣ":         "ας",
		"ΑΣΑ":        "ασα",
		"Σ":          "σ",
		"ΑΣ.Σ":       "ασ.ς",
		"Α'Σ":        "α'ς",
		"ΑΣ'Α":       "ασ'α",
		"Α\u00b7Σ":   "α\u00b7ς",
		"ΑΣ\u0301":   "ας\u0301",
		"A.B":        "a.b",
		"\U00010400": "\U00010428",
	} {
		if got := string(utf16.Decode(lowerJS(utf16.Encode([]rune(in))))); got != want {
			t.Errorf("lowerJS(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestURLSiteRefusals(t *testing.T) {
	for _, in := range []string{"", " ", "ftp://example.com", "javascript:alert(1)", "data:text/plain,x", "example.com", "http://", "http://999.1.1.1"} {
		if got, ok := URLSite(in); ok {
			t.Errorf("URLSite(%q) = %q, want undefined", in, got)
		}
	}
	if got, ok := URLSite("\u00a0HTTPS://User@Www.Example.CO.UK:8443/x?y#z\ufeff"); !ok || got != "example.co.uk" {
		t.Errorf("URLSite padded = %q,%v", got, ok)
	}
	if !strings.HasPrefix(string(corpusJSON), "{") {
		t.Error("corpus is not an object")
	}
}
