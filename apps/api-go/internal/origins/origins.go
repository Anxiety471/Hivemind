// Package origins decides whether a browser origin is one this deployment
// trusts. It is the Go counterpart of buildTrustedOrigins in packages/auth:
// configured origins, their loopback spelling, and the native app scheme.
package origins

import "strings"

// Trusted reports whether origin is trusted. The native clients send the app
// scheme; every other origin must match the list, or be the loopback spelling
// of one (a browser treats localhost and 127.0.0.1 as the same host).
func Trusted(origin string, trusted []string) bool {
	if origin == "" {
		return false
	}
	if strings.HasPrefix(origin, "rakazo://") {
		return true
	}
	for _, candidate := range trusted {
		if candidate == "" {
			continue
		}
		if origin == candidate || origin == loopbackTwin(candidate) {
			return true
		}
	}
	return false
}

// loopbackTwin mirrors buildTrustedOrigins in packages/auth.
func loopbackTwin(origin string) string {
	switch {
	case strings.Contains(origin, "://localhost"):
		return strings.Replace(origin, "://localhost", "://127.0.0.1", 1)
	case strings.Contains(origin, "://127.0.0.1"):
		return strings.Replace(origin, "://127.0.0.1", "://localhost", 1)
	}
	return ""
}
