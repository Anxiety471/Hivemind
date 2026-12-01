package voice

import (
	"strings"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/jstext"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/validate"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/whatwgurl"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/wtf8"
)

// Server is OpenAiCompatibleVoiceServer: the non-secret part of a self-hosted speech
// connection, as Settings shows it. It never carries a key.
type Server struct {
	Endpoint    string
	STTEndpoint string
	TTSModel    string
	STTModel    string
}

// ParseServer is openAiCompatibleVoiceServer: the saved secret's address and model ids, or
// false for a secret that is not a readable self-hosted connection (JSON that does not parse,
// another kind, no base URL, or an address the endpoint normalizer refuses).
func ParseServer(plaintext string) (Server, bool) {
	decoded, err := validate.DecodeAny([]byte(plaintext))
	if err != nil {
		return Server{}, false
	}
	// parseOpenAiCompatibleVoiceSecret: anything but an object reads as an empty record.
	record, ok := decoded.(*validate.Object)
	if !ok {
		return Server{}, false
	}
	if kind, isString := record.Field("kind").(string); !isString || kind != "openai_compatible" {
		return Server{}, false
	}
	baseURL, isString := record.Field("baseUrl").(string)
	if !isString {
		return Server{}, false
	}
	endpoint, ok := normalizeBaseURL(baseURL)
	if !ok {
		return Server{}, false
	}
	server := Server{Endpoint: endpoint, TTSModel: defaults.TTS, STTModel: defaults.STT}
	if sttBase, isString := record.Field("sttBaseUrl").(string); isString && sttBase != "" {
		server.STTEndpoint, ok = normalizeBaseURL(sttBase)
		if !ok {
			return Server{}, false
		}
	}
	if model, isString := record.Field("ttsModel").(string); isString {
		server.TTSModel = model
	}
	if model, isString := record.Field("sttModel").(string); isString {
		server.STTModel = model
	}
	return server, true
}

// normalizeBaseURL is normalizeOpenAiCompatibleBaseUrl (packages/contracts/src/models/
// openai-compatible-ui.ts): the canonical endpoint the server stores. The URL is parsed as
// Node's `new URL` does (net/url is not WHATWG), trailing slashes are dropped, and `/v1` is
// added only when no path segment is already a version (`v1`, `v4`, `v1beta`, ...). false is
// the ConnectionSetupError the TypeScript throws.
func normalizeBaseURL(raw string) (string, bool) {
	// `new URL(text)` reads a USVString: an unpaired surrogate in the text becomes U+FFFD.
	parsed, err := whatwgurl.Parse(wtf8.ReplaceSurrogates(jstext.Trim(raw)))
	if err != nil {
		return "", false
	}
	if protocol := parsed.Protocol(); protocol != "http:" && protocol != "https:" {
		return "", false
	}
	if parsed.Username() != "" || parsed.Password() != "" {
		return "", false
	}
	path := strings.TrimRight(parsed.Pathname(), "/")
	if !hasVersionSegment(path) {
		path += "/v1"
	}
	return parsed.Origin() + path, true
}

// hasVersionSegment is path.split("/").some((segment) => /^v\d+[a-z]*$/.test(segment)).
func hasVersionSegment(path string) bool {
	for _, segment := range strings.Split(path, "/") {
		if len(segment) < 2 || segment[0] != 'v' {
			continue
		}
		digits := 1
		for digits < len(segment) && segment[digits] >= '0' && segment[digits] <= '9' {
			digits++
		}
		if digits == 1 {
			continue
		}
		letters := true
		for index := digits; index < len(segment); index++ {
			if segment[index] < 'a' || segment[index] > 'z' {
				letters = false
				break
			}
		}
		if letters {
			return true
		}
	}
	return false
}
