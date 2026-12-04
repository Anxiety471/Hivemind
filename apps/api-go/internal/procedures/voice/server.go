package voice

import (
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/openaicompat"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/validate"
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
	endpoint, ok := openaicompat.NormalizeBaseURL(baseURL)
	if !ok {
		return Server{}, false
	}
	server := Server{Endpoint: endpoint, TTSModel: defaults.TTS, STTModel: defaults.STT}
	if sttBase, isString := record.Field("sttBaseUrl").(string); isString && sttBase != "" {
		server.STTEndpoint, ok = openaicompat.NormalizeBaseURL(sttBase)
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
