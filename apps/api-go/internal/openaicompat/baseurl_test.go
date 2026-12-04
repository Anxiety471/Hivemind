package openaicompat

import "testing"

func TestNormalizeBaseURL(t *testing.T) {
	for _, test := range []struct {
		in   string
		want string
		ok   bool
	}{
		{"https://ollama.com", "https://ollama.com/v1", true},
		{"HTTPS://OLLAMA.COM/", "https://ollama.com/v1", true},
		{"https://ollama.com:443/v1", "https://ollama.com/v1", true},
		{"https://ollama.com:/v1", "https://ollama.com/v1", true},
		{"https://ollama.com\\v1", "https://ollama.com/v1", true},
		{"https://ollama.com/a/../v1", "https://ollama.com/v1", true},
		{"https://ollama\u3002com/v1", "https://ollama.com/v1", true},
		{"https://oll\tama.com/v1", "https://ollama.com/v1", true},
		{"https://ollama.com/%76%31", "https://ollama.com/%76%31/v1", true},
		{"https://ollama.com/v1%2F", "https://ollama.com/v1%2F/v1", true},
		{"http://127.1:8000", "http://127.0.0.1:8000/v1", true},
		{"https://a.example.test/v1beta/openai/", "https://a.example.test/v1beta/openai", true},
		{"https://a.example.test/V1", "https://a.example.test/V1/v1", true},
		{"https://@ollama.com/v1", "https://ollama.com/v1", true},
		{"https://user@ollama.com/v1", "", false},
		{"ftp://ollama.com", "", false},
		{"ollama.com", "", false},
		{"", "", false},
	} {
		got, ok := NormalizeBaseURL(test.in)
		if got != test.want || ok != test.ok {
			t.Errorf("%q: got %q %v, want %q %v", test.in, got, ok, test.want, test.ok)
		}
	}
}
