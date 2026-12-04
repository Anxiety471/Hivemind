package config

import "testing"

func TestDriveURL(t *testing.T) {
	for in, want := range map[string]struct {
		origin  string
		unknown bool
	}{
		"https://drive.example.com":        {origin: "https://drive.example.com"},
		" https://drive.example.com/ ":     {origin: "https://drive.example.com"},
		"https://d.test:443":               {origin: "https://d.test"},
		"https://x.test/p, https://d.test": {origin: "https://d.test"},
		"http://127.0.0.1:5173":            {origin: "http://127.0.0.1:5173"},
		"http://[::1]:3000":                {origin: "http://[::1]:3000"},
		// An http host that may be a private network is TypeScript's call (isPrivateNetworkHost).
		"http://192.168.1.4":             {unknown: true},
		"http://drive.example.com":       {unknown: true},
		"https://drive.example.com/path": {},
		"https://u:p@drive.example.com":  {},
		"ftp://drive.example.com":        {},
		"":                               {},
	} {
		origin, unknown := driveURL(in)
		if origin != want.origin || unknown != want.unknown {
			t.Errorf("driveURL(%q) = %q, %v; want %q, %v", in, origin, unknown, want.origin, want.unknown)
		}
	}
}
