package jstext

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"os"
	"testing"
	"unicode/utf16"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/tsoracle"
)

//go:embed testdata/fixture.json
var fixtureJSON []byte

type fixture struct {
	Lower     [][2]any    `json:"lower"`
	Space     []float64   `json:"space"`
	Cased     [][2]int    `json:"cased"`
	Ignorable [][2]int    `json:"ignorable"`
	Contexts  [][2]string `json:"contexts"`
}

// inRanges is whether cp is inside one of the inclusive ranges.
func inRanges(ranges [][2]int, cp int) bool {
	low, high := 0, len(ranges)-1
	for low <= high {
		middle := (low + high) / 2
		switch {
		case cp < ranges[middle][0]:
			high = middle - 1
		case cp > ranges[middle][1]:
			low = middle + 1
		default:
			return true
		}
	}
	return false
}

// TestFixtureIsCurrent pins the embedded data to what the installed Node's String.prototype
// returns today.
func TestFixtureIsCurrent(t *testing.T) {
	got := tsoracle.Generate(t, "apps/api-go/tools/jstext-fixture.mts")
	want, err := os.ReadFile("testdata/fixture.json")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, want) {
		t.Fatal("testdata/fixture.json is stale: regenerate with\n" +
			"  node_modules/.bin/tsx apps/api-go/tools/jstext-fixture.mts > apps/api-go/internal/jstext/testdata/fixture.json")
	}
}

func loadFixture(t *testing.T) fixture {
	t.Helper()
	var f fixture
	if err := json.Unmarshal(fixtureJSON, &f); err != nil {
		t.Fatal(err)
	}
	if len(f.Lower) < 1000 || len(f.Space) < 20 || len(f.Cased) < 3 || len(f.Ignorable) < 100 || len(f.Contexts) < 100 {
		t.Fatalf("fixture is too small: %d lower, %d space, %d cased, %d ignorable, %d contexts",
			len(f.Lower), len(f.Space), len(f.Cased), len(f.Ignorable), len(f.Contexts))
	}
	return f
}

// TestLowerMatchesJavaScript checks every code point: the ones whose lower-casing JavaScript
// changes map to the fixture string, every other one is fixed.
func TestLowerMatchesJavaScript(t *testing.T) {
	f := loadFixture(t)
	changed := make(map[rune]string, len(f.Lower))
	for _, e := range f.Lower {
		changed[rune(e[0].(float64))] = e[1].(string)
	}
	bad := 0
	for cp := rune(0); cp <= 0x10FFFF; cp++ {
		if cp >= 0xD800 && cp <= 0xDFFF {
			continue
		}
		want, isChanged := changed[cp]
		if !isChanged {
			want = string(cp)
		}
		if got := Lower(string(cp)); got != want {
			bad++
			if bad <= 20 {
				t.Errorf("Lower(U+%04X) = %q, JavaScript %q", cp, got, want)
			}
		}
	}
	if bad > 0 {
		t.Errorf("%d code points lower-case differently from JavaScript", bad)
	}
}

func TestLowerUnitsContext(t *testing.T) {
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
		if got := string(utf16.Decode(LowerUnits(utf16.Encode([]rune(in))))); got != want {
			t.Errorf("LowerUnits(%q) = %q, want %q", in, got, want)
		}
	}
}

// TestUnitsKeepLoneSurrogates: a Go string carries a lone surrogate as WTF-8, and the UTF-16
// conversion keeps it as its own unit instead of replacing it.
func TestUnitsKeepLoneSurrogates(t *testing.T) {
	lone := "x\xed\xa0\x80y"
	u := Units(lone)
	if len(u) != 3 || u[1] != 0xD800 {
		t.Fatalf("Units(%q) = %x", lone, u)
	}
	if got := String(u); got != lone {
		t.Fatalf("String(Units(%q)) = %q", lone, got)
	}
	if got := Lower("A" + lone); got != "a"+lone {
		t.Fatalf("Lower kept %q", got)
	}
	pair := "x.\U0001F600"
	if got := String(Units(pair)); got != pair {
		t.Fatalf("round trip of %q gave %q", pair, got)
	}
}

// TestTrimMatchesJavaScript: IsSpace is exactly the set trim removes, and Trim keeps what
// strings.TrimSpace would wrongly remove (U+0085) and removes what it keeps (U+FEFF).
func TestTrimMatchesJavaScript(t *testing.T) {
	f := loadFixture(t)
	spaces := map[rune]bool{}
	for _, cp := range f.Space {
		spaces[rune(cp)] = true
	}
	for cp := rune(0); cp <= 0x10FFFF; cp++ {
		if cp >= 0xD800 && cp <= 0xDFFF {
			continue
		}
		if IsSpace(cp) != spaces[cp] {
			t.Fatalf("IsSpace(U+%04X) = %v, JavaScript trim says %v", cp, !spaces[cp], spaces[cp])
		}
	}
	for in, want := range map[string]string{
		"":                    "",
		"  a b \t\n":          "a b",
		"\u0085x\u0085":       "\u0085x\u0085",
		"\ufeffx\ufeff":       "x",
		"\u00a0\u2003x\u3000": "x",
		"\u200bx":             "\u200bx",
	} {
		if got := Trim(in); got != want {
			t.Errorf("Trim(%q) = %q, want %q", in, got, want)
		}
	}
}

// TestSigmaContextMatchesJavaScript pins how the capital-sigma rule classifies every code point
// (cased, case-ignorable, or neither) to what the installed Node's toLowerCase does, so a move in
// its Unicode tables fails here rather than in a comparison nobody checks. A character that is both
// cased and case-ignorable reads as case-ignorable, which is the only way the rule uses it.
func TestSigmaContextMatchesJavaScript(t *testing.T) {
	f := loadFixture(t)
	for cp := 0; cp <= 0x10FFFF; cp++ {
		if cp >= 0xD800 && cp <= 0xDFFF {
			continue
		}
		cased, ignorable := inRanges(f.Cased, cp), inRanges(f.Ignorable, cp)
		switch {
		case cased && ignorable:
			t.Fatalf("U+%04X is in both fixture sets", cp)
		case cased:
			if !isCased(rune(cp)) || isCaseIgnorable(rune(cp)) {
				t.Fatalf("isCased(U+%04X) = %v, isCaseIgnorable = %v; JavaScript cased", cp, isCased(rune(cp)), isCaseIgnorable(rune(cp)))
			}
		case ignorable:
			if !isCaseIgnorable(rune(cp)) {
				t.Fatalf("isCaseIgnorable(U+%04X) = false; JavaScript skips it", cp)
			}
		default:
			if isCased(rune(cp)) || isCaseIgnorable(rune(cp)) {
				t.Fatalf("U+%04X: JavaScript neither cased nor case-ignorable, Go cased=%v ignorable=%v", cp, isCased(rune(cp)), isCaseIgnorable(rune(cp)))
			}
		}
	}
}

// TestLowerContextsMatchJavaScript compares whole sequences around capital sigmas with Node's.
func TestLowerContextsMatchJavaScript(t *testing.T) {
	for _, context := range loadFixture(t).Contexts {
		if got := Lower(context[0]); got != context[1] {
			t.Errorf("Lower(%q) = %q, JavaScript %q", context[0], got, context[1])
		}
	}
}
