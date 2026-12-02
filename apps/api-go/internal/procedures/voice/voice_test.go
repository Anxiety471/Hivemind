package voice

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"reflect"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/local"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/tsoracle"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/validate"
)

const tool = "packages/adapters/src/contracts/voice-fixture.ts"

// TestFixturesAreCurrent regenerates both fixtures from TypeScript and requires the committed
// bytes to match: a new provider, a reworded catalog entry, a changed gating rule or a changed
// input schema fails here until the Go side follows.
func TestFixturesAreCurrent(t *testing.T) {
	for _, entry := range []struct {
		args []string
		path string
	}{{nil, "testdata/voice.json"}, {[]string{"cases"}, "testdata/voice-cases.json"}} {
		out := tsoracle.Generate(t, tool, entry.args...)
		want, err := os.ReadFile(entry.path)
		if err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(out, want) {
			t.Errorf("%s is stale: regenerate it with\n  node_modules/.bin/tsx %s %v > apps/api-go/internal/procedures/voice/%s",
				entry.path, tool, entry.args, entry.path)
		}
	}
}

type matrixRow struct {
	AgentRuntime *string  `json:"agentRuntime"`
	AllowPublic  *string  `json:"allowPublic"`
	AllowPrivate *bool    `json:"allowPrivate"`
	IDs          []string `json:"ids"`
}

// TestListMatchesTheGeneratedMatrix runs listVoiceCatalog's three deciding inputs through every
// combination TypeScript enumerated: the providers listed, in order.
func TestListMatchesTheGeneratedMatrix(t *testing.T) {
	var data struct {
		Matrix []matrixRow `json:"matrix"`
	}
	if err := json.Unmarshal(fixtureJSON, &data); err != nil {
		t.Fatal(err)
	}
	if len(data.Matrix) < 100 {
		t.Fatalf("only %d matrix rows", len(data.Matrix))
	}
	for _, row := range data.Matrix {
		// The environment as the gateway reads it: unset and empty differ only where the
		// TypeScript compares against a value.
		config := shared.VoiceConfig{
			ScriptedRuntime:     row.AgentRuntime != nil && *row.AgentRuntime == "scripted",
			PublicHostsDisabled: row.AllowPublic != nil && *row.AllowPublic == "0",
			// macOS speech is platform-dependent and left out of the matrix.
		}
		private := row.AllowPrivate != nil && *row.AllowPrivate
		var got []string
		for _, entry := range List(config, private) {
			got = append(got, entry.ID)
		}
		if !reflect.DeepEqual(got, row.IDs) {
			t.Errorf("runtime=%v public=%v private=%v: go %v, ts %v", deref(row.AgentRuntime), deref(row.AllowPublic), row.AllowPrivate, got, row.IDs)
		}
	}
}

func deref(value *string) any {
	if value == nil {
		return nil
	}
	return *value
}

// TestRegistryEntriesAreTheFixtureVerbatim: every provider's catalog entry marshals to the
// object TypeScript's output parse produced, key order included.
func TestRegistryEntriesAreTheFixtureVerbatim(t *testing.T) {
	var raw struct {
		Providers []json.RawMessage `json:"providers"`
		Voices    []json.RawMessage `json:"openaiVoices"`
	}
	if err := json.Unmarshal(fixtureJSON, &raw); err != nil {
		t.Fatal(err)
	}
	compact := func(message json.RawMessage) string {
		var out bytes.Buffer
		if err := json.Compact(&out, message); err != nil {
			t.Fatal(err)
		}
		return out.String()
	}
	if len(registry) != len(raw.Providers) || len(openAIList) != len(raw.Voices) {
		t.Fatalf("registry %d/%d, fixture %d/%d", len(registry), len(openAIList), len(raw.Providers), len(raw.Voices))
	}
	for index, entry := range registry {
		got, _ := json.Marshal(entry)
		if string(got) != compact(raw.Providers[index]) {
			t.Errorf("provider %d: go %s, ts %s", index, got, compact(raw.Providers[index]))
		}
	}
	for index, voice := range openAIList {
		got, _ := json.Marshal(voice)
		if string(got) != compact(raw.Voices[index]) {
			t.Errorf("voice %d: go %s, ts %s", index, got, compact(raw.Voices[index]))
		}
	}
}

func TestCatalogEntryIsOwnPropertiesOnly(t *testing.T) {
	for _, id := range []string{"constructor", "__proto__", "toString", "hasOwnProperty", "", "Openai", "xai "} {
		if _, ok := CatalogEntry(id); ok {
			t.Errorf("%q must not be a provider", id)
		}
	}
	for _, id := range []string{"macos", "elevenlabs", "openai", "cartesia", "fish-audio", "xai", "openai-compatible", "scripted"} {
		if _, ok := CatalogEntry(id); !ok {
			t.Errorf("%q must be a provider", id)
		}
	}
}

type casesFile struct {
	ServerCases []struct {
		Plaintext string          `json:"plaintext"`
		Server    json.RawMessage `json:"server"`
	} `json:"serverCases"`
	Inputs []struct {
		Procedure string `json:"procedure"`
		Entries   []struct {
			Raw    *string `json:"raw"`
			Issues []any   `json:"issues"`
		} `json:"entries"`
	} `json:"inputs"`
}

func loadCases(t *testing.T) casesFile {
	t.Helper()
	body, err := os.ReadFile("testdata/voice-cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases casesFile
	if err := json.Unmarshal(body, &cases); err != nil {
		t.Fatal(err)
	}
	return cases
}

// TestParseServerMatchesTypeScript: the saved connection's address and model ids, over a corpus
// of secrets (URLs the WHATWG parser and Go's net/url read differently, wrong kinds, odd JSON).
func TestParseServerMatchesTypeScript(t *testing.T) {
	cases := loadCases(t)
	if len(cases.ServerCases) < 300 {
		t.Fatalf("only %d server cases", len(cases.ServerCases))
	}
	accepted := 0
	for _, entry := range cases.ServerCases {
		got, ok := ParseServer(entry.Plaintext)
		if string(entry.Server) == "null" {
			if ok {
				t.Errorf("%q: go read %+v, ts read nothing", entry.Plaintext, got)
			}
			continue
		}
		accepted++
		// The expected values are decoded the way the gateway decodes any JSON text, so a lone
		// surrogate escape survives the comparison.
		decoded, err := validate.DecodeAny(entry.Server)
		if err != nil {
			t.Fatal(err)
		}
		want := decoded.(*validate.Object)
		field := func(key string) string { return want.Field(key).(string) }
		if !ok || got.Endpoint != field("endpoint") || got.STTEndpoint != field("sttEndpoint") ||
			got.TTSModel != field("ttsModel") || got.STTModel != field("sttModel") {
			t.Errorf("%q: go %+v (%v), ts %s", entry.Plaintext, got, ok, entry.Server)
		}
	}
	if accepted < 100 {
		t.Fatalf("only %d accepted secrets: the corpus is not exercising the parser", accepted)
	}
}

// TestInputsMatchTheContractSchemas: each procedure's zod issues over the generated corpus.
func TestInputsMatchTheContractSchemas(t *testing.T) {
	parsers := map[string]func(orpc.Input) []validate.Issue{
		"voice.status": func(input orpc.Input) []validate.Issue { _, issues := scopeIssues(input); return issues },
		"voice.credentials": func(input orpc.Input) []validate.Issue {
			_, issues := scopeIssues(input)
			return issues
		},
		"voice.voices": func(input orpc.Input) []validate.Issue { _, issues := voicesIssues(input); return issues },
	}
	cases := loadCases(t)
	if len(cases.Inputs) != len(parsers) {
		t.Fatalf("fixture has %d procedures, parsers cover %d", len(cases.Inputs), len(parsers))
	}
	for _, group := range cases.Inputs {
		parse, ok := parsers[group.Procedure]
		if !ok {
			t.Fatalf("no Go parser for %s", group.Procedure)
		}
		mismatches := 0
		for _, entry := range group.Entries {
			var input orpc.Input
			if entry.Raw != nil {
				input.Raw = json.RawMessage(*entry.Raw)
			}
			got, want := roundTrip(t, parse(input)), roundTrip(t, entry.Issues)
			if !reflect.DeepEqual(got, want) {
				mismatches++
				if mismatches <= 5 {
					raw := "<none>"
					if entry.Raw != nil {
						raw = *entry.Raw
					}
					t.Errorf("%s %s\n   go: %v\n   ts: %v", group.Procedure, raw, got, want)
				}
			}
		}
		if mismatches > 5 {
			t.Errorf("%s: %d more mismatches", group.Procedure, mismatches-5)
		}
		if len(group.Entries) < 30 {
			t.Errorf("%s: only %d corpus entries", group.Procedure, len(group.Entries))
		}
	}
}

func roundTrip(t *testing.T, value any) any {
	t.Helper()
	if issues, ok := value.([]validate.Issue); ok && issues == nil {
		return []any{}
	}
	body, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	var out any
	if err := json.Unmarshal(body, &out); err != nil {
		t.Fatal(err)
	}
	if out == nil {
		return []any{}
	}
	return out
}

func TestStatusOfIsToVoiceStatus(t *testing.T) {
	if got := statusOf(nil); got != (Status{}) {
		t.Fatalf("no connection: %+v", got)
	}
	got := statusOf(&credentialRow{provider: "elevenlabs", voiceID: ""})
	provider := "elevenlabs"
	if want := (Status{Configured: true, Ready: false, Transcribe: true, Provider: &provider}); !reflect.DeepEqual(got, want) {
		t.Fatalf("no voice: %+v", got)
	}
	got = statusOf(&credentialRow{provider: "cartesia", voiceID: "v"})
	provider = "cartesia"
	if want := (Status{Configured: true, Ready: true, Transcribe: false, Provider: &provider, VoiceID: "v"}); !reflect.DeepEqual(got, want) {
		t.Fatalf("cartesia: %+v", got)
	}
	// A provider this build does not know still counts as configured, and never transcribes.
	got = statusOf(&credentialRow{provider: "fish", voiceID: "v"})
	provider = "fish"
	if want := (Status{Configured: true, Ready: true, Provider: &provider, VoiceID: "v"}); !reflect.DeepEqual(got, want) {
		t.Fatalf("unknown provider: %+v", got)
	}
}

// A process without the credential store must refuse voice.credentials, not list every
// self-hosted server as blank and every model-connection key as a key. The check comes before
// the transaction, so a nil database proves it.
func TestCredentialsFailWithoutAVault(t *testing.T) {
	actor := db.Actor{UserID: "u", SpaceID: "s"}
	for _, vault := range []*shared.SecretVault{nil, {}} {
		got, failure := GetCredentials(context.Background(), nil, shared.Deployment{Vault: vault}, actor, orpc.Input{})
		if failure == nil || got != nil {
			t.Fatalf("vault %+v: got %v, %v; want a failure", vault, got, failure)
		}
		if failure == local.ErrDecline {
			t.Fatal("a missing credential store is a failure, not a decline")
		}
	}
	// Input errors are zod's and come first: a bad scope is a 400 whatever the vault.
	_, failure := GetCredentials(context.Background(), nil, shared.Deployment{}, actor, orpc.Input{Raw: json.RawMessage(`{"scope":"x"}`)})
	if failure == nil || failure.Status != 400 {
		t.Fatalf("bad scope: %+v", failure)
	}
}

// voice.voices hands every named provider other than OpenAI back before it opens a transaction
// (nil database) or the vault (nil vault); its own input errors still come first.
func TestVoicesDeclinesNamedProvidersBeforeTheTransaction(t *testing.T) {
	actor := db.Actor{UserID: "u", SpaceID: "s"}
	for _, provider := range []string{"elevenlabs", "cartesia", "fish-audio", "xai", "openai-compatible", "macos", "scripted", "nope", "OpenAI", " openai", "constructor", "__proto__"} {
		body, _ := json.Marshal(map[string]string{"provider": provider})
		got, failure := Voices(context.Background(), nil, shared.Deployment{}, actor, orpc.Input{Raw: body})
		if failure != local.ErrDecline || got != nil {
			t.Errorf("%q: got %v, %v; want a decline", provider, got, failure)
		}
	}
	_, failure := Voices(context.Background(), nil, shared.Deployment{}, actor, orpc.Input{Raw: json.RawMessage(`{"provider":"elevenlabs","language":5}`)})
	if failure == nil || failure == local.ErrDecline || failure.Status != 400 {
		t.Fatalf("a bad input is zod's 400, not a decline: %+v", failure)
	}
}
