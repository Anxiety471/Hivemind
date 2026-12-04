package modelcredentials

import "testing"

// endpointName matches the stored address against the hosted presets after the WHATWG
// normalization TypeScript applies (`new URL`), so a non-canonical stored form still names its
// service and a path that merely decodes to /v1 does not. (The harness compares each of these
// with TypeScript through models.credentials.)
func TestEndpointNameNormalizesLikeTypeScript(t *testing.T) {
	for baseURL, want := range map[string]string{
		"https://ollama.com/v1":      "Ollama Cloud",
		"HTTPS://OLLAMA.COM":         "Ollama Cloud",
		"https://ollama.com:443/v1":  "Ollama Cloud",
		"https://ollama.com:/v1":     "Ollama Cloud",
		"https://@ollama.com/v1":     "Ollama Cloud",
		"https://ollama.com\\v1":     "Ollama Cloud",
		"https://ollama.com/a/../v1": "Ollama Cloud",
		"https://ollama\u3002com/v1": "Ollama Cloud",
		"https://oll\nama.com/v1":    "Ollama Cloud",
		"https://ollama.com/%76%31":  "",
		"https://ollama.com/v1%2F":   "",
		"https://user@ollama.com":    "",
		"":                           "",
	} {
		if got := endpointName(baseURL); got != want {
			t.Errorf("%q: %q, want %q", baseURL, got, want)
		}
	}
}
