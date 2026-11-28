package memory

// The base system prompt memory.systemPrompt previews. TypeScript renders it from
// renderBaseSystemPromptPreview (packages/adapters/src/runs/assembly/system-prompt.prompt.ts),
// a pure function of the Labs features the account and deployment resolve; the text changes
// whenever the prompt does, so it is not copied by hand. testdata/system-prompt.json is
// generated from that function by tools/systemprompt-fixture.mts for every effective combination
// of LAB_FEATURES, and TestSystemPromptFixtureIsCurrent regenerates it byte-for-byte.

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/labs"
)

//go:embed testdata/system-prompt.json
var systemPromptJSON []byte

type systemPromptFixture struct {
	Source   string   `json:"source"`
	Features []string `json:"features"`
	Previews []struct {
		Enabled []string `json:"enabled"`
		Text    string   `json:"text"`
	} `json:"previews"`
}

var systemPrompts = func() map[string]string {
	decoder := json.NewDecoder(bytes.NewReader(systemPromptJSON))
	decoder.DisallowUnknownFields()
	var fixture systemPromptFixture
	if err := decoder.Decode(&fixture); err != nil {
		panic(err)
	}
	if !slices.Equal(fixture.Features, labs.Features) {
		panic(fmt.Sprintf("system prompt fixture features %v do not match LAB_FEATURES %v: regenerate it and extend the preview",
			fixture.Features, labs.Features))
	}
	previews := make(map[string]string, len(fixture.Previews))
	for _, preview := range fixture.Previews {
		key := promptKey(preview.Enabled)
		if _, duplicate := previews[key]; duplicate {
			panic("system prompt fixture repeats the Labs combination " + key)
		}
		previews[key] = preview.Text
	}
	// One combination per effective subset: every Labs feature except codeFirst may be on or off,
	// and codeFirst only exists with code mode.
	if want := 3 << (len(labs.Features) - 2); len(previews) != want {
		panic(fmt.Sprintf("system prompt fixture holds %d previews, want %d Labs combinations", len(previews), want))
	}
	return previews
}()

// promptKey normalizes an enabled Labs set to the contract's order, dropping codeFirst when code
// mode is off: the renderer clamps it, so the two answers are one preview.
func promptKey(enabled []string) string {
	code := labs.Has(enabled, "code")
	ordered := make([]string, 0, len(enabled))
	for _, feature := range labs.Features {
		if feature == "codeFirst" && !code {
			continue
		}
		if labs.Has(enabled, feature) {
			ordered = append(ordered, feature)
		}
	}
	return strings.Join(ordered, ",")
}

// PromptPreview is renderBaseSystemPromptPreview: the representative read-only prompt for the
// Settings preview, for the Labs features viewFor resolved. codeFirst only applies with code
// mode, which the renderer also enforces.
func PromptPreview(enabled []string) string {
	key := promptKey(enabled)
	text, ok := systemPrompts[key]
	if !ok {
		panic("system prompt fixture has no preview for the Labs combination " + key)
	}
	return text
}
