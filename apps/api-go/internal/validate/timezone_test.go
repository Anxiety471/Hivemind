package validate

import "testing"

// A zone name is valid where Intl accepts it: the tz database's names and aliases in any ASCII
// case, and nothing that only Unicode case folding or the zip's own layout would match.
func TestTimeZoneIsWhatIntlAccepts(t *testing.T) {
	accepted := []string{
		"Asia/Kolkata", "asia/kolkata", "ASIA/KOLKATA", "Asia/Calcutta", "Europe/Istanbul", "EUROPE/ISTANBUL",
		"utc", "UTC", "Etc/GMT+5", "est5edt", "US/Pacific", "Pacific/Auckland", "america/new_york",
	}
	for _, name := range accepted {
		if value, problems := TimeZone(Path{"timezone"}, name); problems != nil || value != name {
			t.Errorf("%q: %q, %v; want it accepted", name, value, problems)
		}
	}
	refused := map[string]string{
		"Factory":              "the zip's placeholder entry, which the tz database says is no zone",
		"factory":              "the same, folded",
		"EUROPE/\u0130STANBUL": "a dotted capital I lower-cases to i only outside ASCII",
		"Asia/\u212Aolkata":    "the Kelvin sign lower-cases to k only outside ASCII",
		"No/Such_Zone":         "no such zone",
		"+01:00":               "a fixed offset",
		"-05:00":               "a fixed offset",
		"":                     "empty",
		"Local":                "Go's own name for the host zone",
		"../Asia/Tokyo":        "a path",
	}
	for name, why := range refused {
		if value, problems := TimeZone(Path{"timezone"}, name); problems == nil {
			t.Errorf("%q was accepted as %q: %s", name, value, why)
		}
	}
}
