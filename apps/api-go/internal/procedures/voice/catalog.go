// Package voice ports the voice reads of routes/account.ts: voice.status, voice.credentials,
// voice.catalog and voice.voices (apps/api/src/calls/voice.ts, packages/adapters/src/voice).
//
// The provider registry (Settings order, each provider's catalog entry, the OpenAI voice list)
// is generated from TypeScript by packages/adapters/src/contracts/voice-fixture.ts and pinned by a staleness test; the
// rules that decide which providers are offered are code here and are checked against a
// generated matrix of every input that decides them.
//
// voice.voices lists voices through the provider's own HTTP API for every provider but OpenAI,
// whose list is fixed. The Go side answers what needs no network call (no connection, and
// OpenAI's list) and hands everything else to TypeScript (local.ErrDecline).
package voice

import (
	_ "embed"
	"encoding/json"
	"fmt"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
)

//go:embed testdata/voice.json
var fixtureJSON []byte

// Entry is VoiceCatalogEntrySchema in the schema's key order, which is the order the router's
// output parse leaves it in.
type Entry struct {
	ID              string `json:"id"`
	Name            string `json:"name"`
	Description     string `json:"description"`
	Transcribe      bool   `json:"transcribe"`
	Keyless         bool   `json:"keyless,omitempty"`
	SpeechModel     bool   `json:"speechModel,omitempty"`
	ModelConnection bool   `json:"modelConnection,omitempty"`
	Languages       bool   `json:"languages,omitempty"`
}

// Info is VoiceInfoSchema.
type Info struct {
	ID          string `json:"id"`
	Label       string `json:"label"`
	Description string `json:"description,omitempty"`
}

type fixture struct {
	Providers    []Entry `json:"providers"`
	OpenAIVoices []Info  `json:"openaiVoices"`
	Defaults     struct {
		TTSModel string `json:"ttsModel"`
		STTModel string `json:"sttModel"`
	} `json:"defaults"`
	ModelConnectionSecret string `json:"modelConnectionSecret"`
}

var (
	registry   []Entry
	known      = map[string]Entry{}
	openAIList []Info
	defaults   struct{ TTS, STT string }
	// modelConnectionSecret is MODEL_CONNECTION_VOICE_SECRET: a voice connection that
	// authenticates with the account's model connection stores this instead of a key.
	modelConnectionSecret string
)

func init() {
	var data fixture
	if err := json.Unmarshal(fixtureJSON, &data); err != nil {
		panic(fmt.Sprintf("voice: testdata/voice.json: %v", err))
	}
	registry = data.Providers
	for _, entry := range registry {
		known[entry.ID] = entry
	}
	openAIList = data.OpenAIVoices
	defaults.TTS, defaults.STT = data.Defaults.TTSModel, data.Defaults.STTModel
	modelConnectionSecret = data.ModelConnectionSecret
}

// CatalogEntry is voiceCatalogEntry: the registry's entry for an id this build has a provider
// for (Object.hasOwn on the registry, so an inherited name such as "constructor" has none),
// whether or not the server can run it.
func CatalogEntry(id string) (Entry, bool) {
	entry, ok := known[id]
	return entry, ok
}

// available is a provider's `available()`: the macOS provider needs `say`, the scripted
// fixture needs the scripted agent runtime, every other provider is always there.
func available(config shared.VoiceConfig, id string) bool {
	switch id {
	case "macos":
		return config.MacOSSay
	case "scripted":
		return config.ScriptedRuntime
	}
	return true
}

// listed is a provider's `listed(options)`: a self-hosted speech server is offered where public
// hosts are allowed or the caller may use a private address.
func listed(config shared.VoiceConfig, id string, allowPrivate bool) bool {
	if id == "openai-compatible" {
		return allowPrivate || !config.PublicHostsDisabled
	}
	return true
}

// List is listVoiceCatalog({ allowPrivateEndpoint }): the providers Settings offers, in registry
// order.
func List(config shared.VoiceConfig, allowPrivate bool) []Entry {
	entries := []Entry{}
	for _, entry := range registry {
		if available(config, entry.ID) && listed(config, entry.ID, allowPrivate) {
			entries = append(entries, entry)
		}
	}
	return entries
}

// Available is isVoiceProviderId: a provider id this build has and the server can run.
func Available(config shared.VoiceConfig, id string) bool {
	if _, ok := known[id]; !ok {
		return false
	}
	return available(config, id)
}

// IsModelConnectionSecret is isModelConnectionVoiceSecret.
func IsModelConnectionSecret(plaintext string) bool { return plaintext == modelConnectionSecret }
