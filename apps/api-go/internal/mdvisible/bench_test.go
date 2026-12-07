package mdvisible

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/wtf8"
)

// replyOfSize builds a realistic assistant reply of about n bytes: headings,
// paragraphs with emphasis, links and code spans, lists, a table and a code
// fence, repeated.
func replyOfSize(n int) string {
	const block = "## Summary of the change\n\n" +
		"The **gateway** now answers `threads.get` itself. See [the design](https://example.com/design?x=1&y=2) " +
		"for _why_, and <https://example.com/auto> for the raw link. It handles ~~old~~ new input.\n\n" +
		"- first item with `code`\n- second item with a [link](https://example.com)\n  - nested item\n1. numbered\n2. numbered again\n\n" +
		"| name | value |\n|------|-------|\n| a | 1 |\n| b | <br>2 |\n\n" +
		"```go\nfunc main() {\n\tfmt.Println(\"hi\")\n}\n```\n\n" +
		"> quoted line one\n> quoted line two\n\n"
	var out strings.Builder
	for out.Len() < n {
		out.WriteString(block)
	}
	return out.String()[:n]
}

func BenchmarkVisibleTypical(b *testing.B) {
	for _, size := range []int{1 << 10, 4 << 10, 20 << 10} {
		source := wtf8.Units(replyOfSize(size))
		b.Run(fmt.Sprintf("%dKB", size>>10), func(b *testing.B) {
			b.ReportAllocs()
			b.SetBytes(int64(len(source)))
			for index := 0; index < b.N; index++ {
				if _, err := VisibleTextUnitsOrErr(source); err != nil {
					b.Fatal(err)
				}
			}
		})
	}
}

// pathological inputs: each is a known worst case for a markdown parser.
func pathologicalInputs() map[string]string {
	deepList := func(depth int) string {
		lines := make([]string, depth)
		for index := range lines {
			lines[index] = strings.Repeat("  ", index) + "- x"
		}
		return strings.Join(lines, "\n")
	}
	return map[string]string{
		"deep-list-50":      deepList(50),
		"deep-list-100":     deepList(100),
		"deep-list-200":     deepList(200),
		"deep-quote-1000":   strings.Repeat("> ", 1000) + "x",
		"emphasis-runs":     strings.Repeat("*a ", 20000),
		"unclosed-brackets": strings.Repeat("[", 20000),
		"unclosed-links":    strings.Repeat("[a](", 10000),
		"backticks":         strings.Repeat("`a", 30000),
		"many-lines-100KB":  strings.Repeat("line of text\n", 100000/13),
		"one-line-100KB":    strings.Repeat("word ", 20000),
		"table-wide":        "|" + strings.Repeat("a|", 2000) + "\n|" + strings.Repeat("-|", 2000) + "\n|" + strings.Repeat("b|", 2000),
		"entities":          strings.Repeat("&amp;&#35;&copy;", 10000),
		"html-tags":         strings.Repeat("<a href='x'>", 8000),
		"autolinks":         strings.Repeat("www.example.com/a_b ", 4000),
		"setext-pairs":      strings.Repeat("a\n---\n", 15000),
		"footnotes":         strings.Repeat("[^1] ", 20000) + "\n\n[^1]: note",
		"nested-emph":       strings.Repeat("*_", 10000) + "a" + strings.Repeat("_*", 10000),
	}
}

func BenchmarkVisiblePathological(b *testing.B) {
	for name, text := range pathologicalInputs() {
		source := wtf8.Units(text)
		if len(source) > 100000 {
			source = source[:100000]
		}
		b.Run(name, func(b *testing.B) {
			b.ReportAllocs()
			for index := 0; index < b.N; index++ {
				if _, err := visibleTextUnits(source, 0); err != nil {
					b.Fatal(err)
				}
			}
		})
	}
}

// TestPathologicalCost prints one parse's time and tokenizer steps per input
// under a generous budget; it is the data MaxParseSteps is chosen from.
func TestPathologicalCost(t *testing.T) {
	if testing.Short() {
		t.Skip()
	}
	for name, text := range pathologicalInputs() {
		source := wtf8.Units(text)
		if len(source) > 100000 {
			source = source[:100000]
		}
		started := time.Now()
		_, steps, err := visibleTextUnitsSteps(source, MaxParseSteps)
		t.Logf("%-18s %7d units %12v %10d steps err=%v", name, len(source), time.Since(started), steps, err)
	}
}
