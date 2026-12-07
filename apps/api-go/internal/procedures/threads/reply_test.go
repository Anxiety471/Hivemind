package threads

import (
	"bufio"
	"context"
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/mdvisible"
)

// unhurried is a renderer with no practical time limit: the tests that pin what is answered
// depend on the step budget, not on how fast the machine (or the race detector) is.
func unhurried() *mdvisible.Renderer {
	return mdvisible.NewRendererWithin(context.Background(), time.Hour, time.Hour)
}

// TestReplyPreviewMatchesTypeScript replays testdata/reply-excerpt-fuzz.jsonl, written by
// apps/api-go/tools/reply-excerpt-fuzz.mts from the real messageReplyPreview. Every string, plain or
// Markdown, must be answered by Go and produce the preview text TypeScript produced. The plain
// ones skip the Markdown port; the rest run it.
func TestReplyPreviewMatchesTypeScript(t *testing.T) {
	file, err := os.Open("testdata/reply-excerpt-fuzz.jsonl")
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	scanner := bufio.NewScanner(file)
	scanner.Buffer(make([]byte, 1<<20), 1<<20)
	total, plainCount, rendered := 0, 0, 0
	for scanner.Scan() {
		var line struct {
			Text    string `json:"text"`
			Preview string `json:"preview"`
		}
		if err := json.Unmarshal(scanner.Bytes(), &line); err != nil {
			t.Fatal(err)
		}
		total++
		if plainMarkdownText(line.Text) {
			plainCount++
		} else {
			rendered++
		}
		blocks := []any{map[string]any{"kind": "text", "text": line.Text}}
		preview, exact := replyPreview(blocks, "bot", nil, nil, unhurried())
		if !exact {
			t.Fatalf("%q: declined", line.Text)
		}
		if preview["text"] != line.Preview {
			t.Errorf("%q: Go preview %q, TypeScript %q", line.Text, preview["text"], line.Preview)
		}
	}
	if err := scanner.Err(); err != nil {
		t.Fatal(err)
	}
	t.Logf("corpus %d strings: %d plain (Markdown skipped), %d rendered by the Markdown port", total, plainCount, rendered)
	if total < 5000 || plainCount < 1500 || rendered < 1500 {
		t.Fatalf("corpus too small to mean anything: %d strings, %d plain, %d rendered", total, plainCount, rendered)
	}
}

func TestPlainMarkdownTextRefusesMarkers(t *testing.T) {
	for _, text := range []string{
		"a*b", "a_b", "`a`", "[a]", "a(b)", "a<b", "a>b", "# a", "a~b", "a|b", "a!b", "a&b", "a:b",
		"a\nb", "a\tb", "a  b", " a", "a ", "- a", "+ a", "1. a", "a\\b", "😀", ".a",
	} {
		if plainMarkdownText(text) {
			t.Errorf("%q accepted as plain", text)
		}
	}
	for _, text := range []string{"", "hello world", "x 3.5 apples", "a-b", "x = y", "日本語"} {
		if !plainMarkdownText(text) {
			t.Errorf("%q refused", text)
		}
	}
}

// TestReplyPreviewNamesTheJobTitle covers a reply to a job card: the preview names the job, the
// same as TypeScript's `case "voice_call", "cloud_agent", "job", "page": return block.title`
// (packages/core/src/messages/message-quote.ts:171-175).
func TestReplyPreviewNamesTheJobTitle(t *testing.T) {
	cases := []struct {
		name  string
		block map[string]any
	}{
		{
			name:  "minimal legacy card",
			block: map[string]any{"kind": "job", "jobId": "job-1", "title": "mcp-job-card", "state": "working"},
		},
		{
			name: "rich coding card",
			block: map[string]any{
				"kind": "job", "jobId": "job-1", "title": "mcp-job-card", "agent": "pi",
				"branch": "example-org/job-card", "state": "finished", "startedAt": 1_770_000_000_000,
				"reply": "Ported the job card.", "finishedAt": 1_770_000_060_000, "turn": 3,
				"repo": "example-org/example-repo", "commit": "fakesha0000", "model": "gpt-5.5",
				"summary": "Adds the coding details to the job card.", "prLabel": "#1",
				"stats": map[string]any{"filesChanged": 4, "costUsd": 0.42},
				"files": []any{map[string]any{"path": "tool-card.ts", "status": "modified"}},
				"steps": []any{map[string]any{"kind": "tool", "name": "grep", "status": "ok"}},
			},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			preview, exact := replyPreview([]any{tc.block}, "bot", nil, nil, unhurried())
			if !exact {
				t.Fatal("a job card's title needs no Markdown render")
			}
			if preview["text"] != tc.block["title"] {
				t.Fatalf("preview text = %v, want the title %v", preview["text"], tc.block["title"])
			}
			if preview["role"] != "bot" {
				t.Fatalf("preview role = %v", preview["role"])
			}
		})
	}
}

// TestReplyPreviewMatchesTypeScriptOnDocs replays testdata/reply-markdown-docs.jsonl, written by
// apps/api-go/tools/reply-markdown-corpus.mts: the repository's documentation cut into reply-sized
// texts (headings, tables, lists, links, code, HTML), each with the real messageReplyPreview.
func TestReplyPreviewMatchesTypeScriptOnDocs(t *testing.T) {
	file, err := os.Open("testdata/reply-markdown-docs.jsonl")
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	scanner := bufio.NewScanner(file)
	scanner.Buffer(make([]byte, 1<<20), 1<<20)
	total := 0
	for scanner.Scan() {
		var line struct {
			Text    string `json:"text"`
			Preview string `json:"preview"`
		}
		if err := json.Unmarshal(scanner.Bytes(), &line); err != nil {
			t.Fatal(err)
		}
		total++
		blocks := []any{map[string]any{"kind": "text", "text": line.Text}}
		preview, exact := replyPreview(blocks, "bot", nil, nil, unhurried())
		if !exact {
			t.Fatalf("%.60q: declined", line.Text)
		}
		if preview["text"] != line.Preview {
			t.Errorf("%.60q: Go preview %q, TypeScript %q", line.Text, preview["text"], line.Preview)
		}
	}
	if err := scanner.Err(); err != nil {
		t.Fatal(err)
	}
	if total < 150 {
		t.Fatalf("corpus too small: %d texts", total)
	}
}

// TestReplyPreviewDeclinesPastTheBudget: a parent nested far deeper than any reply is left to
// TypeScript, never answered half-way.
func TestReplyPreviewDeclinesPastTheBudget(t *testing.T) {
	lines := make([]string, 220)
	for index := range lines {
		lines[index] = strings.Repeat("  ", index) + "- x"
	}
	blocks := []any{map[string]any{"kind": "text", "text": strings.Join(lines, "\n")}}
	if preview, exact := replyPreview(blocks, "bot", nil, nil, unhurried()); exact {
		t.Fatalf("answered a 220-level list: %v", preview)
	}
	// The same text from a person is quoted as written: no Markdown, so no decline.
	if _, exact := replyPreview(blocks, "user", nil, nil, unhurried()); !exact {
		t.Fatal("declined a user's text, which is never rendered")
	}
}

// TestReplyPreviewDeclinesWhenTheRequestIsDone: a request whose context is done has no time left
// to render Markdown, and its quote is left to TypeScript (a plain one is answered: it never
// reaches the renderer).
func TestReplyPreviewDeclinesWhenTheRequestIsDone(t *testing.T) {
	done, cancel := context.WithCancel(context.Background())
	cancel()
	markdown := []any{map[string]any{"kind": "text", "text": strings.Repeat("# heading\n\n- **item** with `code`\n\n", 200)}}
	if preview, exact := replyPreview(markdown, "bot", nil, nil, mdvisible.NewRenderer(done)); exact {
		t.Fatalf("rendered Markdown for a canceled request: %v", preview)
	}
	plain := []any{map[string]any{"kind": "text", "text": "Sounds good"}}
	if preview, exact := replyPreview(plain, "bot", nil, nil, mdvisible.NewRenderer(done)); !exact || preview["text"] != "Sounds good" {
		t.Fatalf("a plain reply must not need the renderer: %v, %v", preview, exact)
	}
}

// TestRepliesOnAPageShareOneRender: the replies of a page that quote the same parent get the same
// answer, and the decline of one is the decline of all.
func TestRepliesOnAPageShareOneRender(t *testing.T) {
	renderer := unhurried()
	deep := []any{map[string]any{"kind": "text", "text": strings.Repeat("> ", 300) + "x"}}
	for reply := 0; reply < 30; reply++ {
		if _, exact := replyPreview(deep, "bot", nil, nil, renderer); exact {
			t.Fatalf("reply %d answered a 300-level quote", reply)
		}
	}
	nested := []any{map[string]any{"kind": "text", "text": "- one\n- two"}}
	first, exact := replyPreview(nested, "bot", nil, nil, renderer)
	second, again := replyPreview(nested, "bot", nil, nil, renderer)
	if !exact || !again || first["text"] != second["text"] {
		t.Fatalf("%v %v / %v %v", first, exact, second, again)
	}
}
