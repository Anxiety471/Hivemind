package validate

import (
	"sync"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/tz"
)

// timeZoneMaxLength is TimeZoneSchema's upper bound.
const timeZoneMaxLength = 64

var (
	intlZonesOnce sync.Once
	intlZones     map[string]struct{}
)

// asciiFold lower-cases A-Z only. ICU matches a zone id with ASCII case folding, so a letter that
// merely lower-cases to ASCII elsewhere in Unicode (the Kelvin sign, a dotted capital I) is no
// match, where Go's strings.ToLower would fold it.
func asciiFold(name string) string {
	folded := []byte(name)
	for i, c := range folded {
		if 'A' <= c && c <= 'Z' {
			folded[i] = c + ('a' - 'A')
		}
	}
	return string(folded)
}

// knownIntlZone reports whether `new Intl.DateTimeFormat("en-US", { timeZone: name })` accepts
// name: a zone or alias of the tz database, in any ASCII case. The tz package's zip also carries
// "Factory", which the tz database documents as no real zone and ICU refuses.
func knownIntlZone(name string) bool {
	intlZonesOnce.Do(func() {
		names := tz.Names()
		intlZones = make(map[string]struct{}, len(names))
		for _, zone := range names {
			if zone != "Factory" {
				intlZones[asciiFold(zone)] = struct{}{}
			}
		}
	})
	_, ok := intlZones[asciiFold(name)]
	return ok
}

// TimeZone validates TimeZoneSchema (packages/contracts/src/account/preferences.ts:21): a string of
// 1 to 64 characters that is no fixed offset and that Intl resolves as an IANA zone. Zod runs the
// refinement even when the length check failed, so a string collects both issues.
func TimeZone(path Path, raw any) (string, []Issue) {
	value, problems := String(path, raw, StringRules{Min: 1, Max: timeZoneMaxLength})
	if _, isString := raw.(string); !isString {
		return value, problems
	}
	if value == "" || value[0] == '+' || value[0] == '-' || !knownIntlZone(value) {
		problems = append(problems, Issue{"code": "custom", "path": path.json(), "message": "Unknown timezone"})
	}
	if problems != nil {
		return "", problems
	}
	return value, nil
}
