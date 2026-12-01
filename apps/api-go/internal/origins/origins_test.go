package origins

import "testing"

func TestTrusted(t *testing.T) {
	trusted := []string{"https://app.example.test", "http://localhost:5173"}
	cases := []struct {
		name   string
		origin string
		want   bool
	}{
		{"configured origin", "https://app.example.test", true},
		{"native app scheme", "rakazo://sign-in", true},
		{"loopback twin", "http://127.0.0.1:5173", true},
		{"other loopback port", "http://127.0.0.1:9", false},
		{"public origin", "https://evil.example", false},
		{"empty origin", "", false},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			if got := Trusted(test.origin, trusted); got != test.want {
				t.Fatalf("Trusted(%q) = %v, want %v", test.origin, got, test.want)
			}
		})
	}
}
