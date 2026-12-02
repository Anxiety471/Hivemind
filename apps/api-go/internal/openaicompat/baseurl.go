// Package openaicompat holds what the voice and model connections share about a self-hosted
// OpenAI-compatible server: the canonical form of its base URL.
package openaicompat

import (
	"strings"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/jstext"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/whatwgurl"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/wtf8"
)

// NormalizeBaseURL is normalizeOpenAiCompatibleBaseUrl (packages/contracts/src/models/
// openai-compatible-ui.ts): the canonical endpoint the server stores. The URL is parsed as
// Node's `new URL` does (net/url is not WHATWG: empty userinfo, IPv4 short forms, IDN,
// percent-encoding and backslashes all differ), trailing slashes are dropped, and `/v1` is
// added only when no path segment is already a version (`v1`, `v4`, `v1beta`, ...). false is
// the ConnectionSetupError the TypeScript throws.
func NormalizeBaseURL(raw string) (string, bool) {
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
