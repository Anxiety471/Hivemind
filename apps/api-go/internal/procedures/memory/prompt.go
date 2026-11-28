package memory

// The base system prompt memory.systemPrompt previews. TypeScript renders it from
// renderBaseSystemPromptPreview (packages/adapters/src/runs/assembly/system-prompt.prompt.ts:560),
// a pure function of three Labs flags; the text changes whenever the prompt does, so it is not
// copied by hand. testdata/system-prompt.json is generated from that function by
// tools/systemprompt-fixture.mts for all eight flag combinations, and
// TestSystemPromptFixtureIsCurrent regenerates it byte-for-byte.

import (
	_ "embed"
	"encoding/json"
)

//go:embed testdata/system-prompt.json
var systemPromptJSON []byte

type systemPromptFixture struct {
	Previews []struct {
		TicketBoardEnabled bool   `json:"ticketBoardEnabled"`
		CodeModeEnabled    bool   `json:"codeModeEnabled"`
		CodeFirst          bool   `json:"codeFirst"`
		Text               string `json:"text"`
	} `json:"previews"`
}

var systemPrompts = func() map[[3]bool]string {
	var fixture systemPromptFixture
	if err := json.Unmarshal(systemPromptJSON, &fixture); err != nil {
		panic(err)
	}
	previews := make(map[[3]bool]string, len(fixture.Previews))
	for _, preview := range fixture.Previews {
		previews[[3]bool{preview.TicketBoardEnabled, preview.CodeModeEnabled, preview.CodeFirst}] = preview.Text
	}
	if len(previews) != 8 {
		panic("system prompt fixture must hold every Labs combination")
	}
	return previews
}()

// PromptPreview is renderBaseSystemPromptPreview: the representative read-only prompt for the
// Settings preview. codeFirst only applies with code mode, which the renderer also enforces.
func PromptPreview(ticketBoardEnabled, codeModeEnabled, codeFirst bool) string {
	return systemPrompts[[3]bool{ticketBoardEnabled, codeModeEnabled, codeModeEnabled && codeFirst}]
}
