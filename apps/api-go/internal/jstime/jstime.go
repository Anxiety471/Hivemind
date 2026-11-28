// Package jstime reproduces the ECMAScript Date parsing the API's stored
// timestamps are read with. It is a leaf package so both the procedures and the
// Drive service can use it (procedures/shared imports drive, so drive cannot
// import shared).
package jstime

import (
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/tz"
)

var isoDate = regexp.MustCompile(`^([+-]\d{6}|\d{4})(?:-(\d{2})(?:-(\d{2}))?)?(?:[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|z|[+-]\d{2}:?\d{2})?)?$`)

// ParseDate is Date.parse for the ISO 8601 forms the server writes, with the
// ECMAScript rules: a date alone is UTC, a date-time without an offset is local
// time, 24:00:00 is the next midnight, fractions keep millisecond precision, and
// an offset may omit its colon (+0530), as V8's ES5 parser accepts.
//
// V8 also hands strings outside that grammar to its legacy parser ("May 1 2026",
// "Tue, 01 May 2026 00:00:00 GMT", "2026/01/01", "01/05/2026", "2026-001", a
// date with a trailing space). Those are not accepted here: the legacy parser
// reads date-only forms as *local* midnight, so approximating them with the ISO
// rules would answer a different instant. A crafted cursor key is the only way
// to reach one, and TZ-less Go answering 400 beats a silently wrong cursor.
func ParseDate(text string) (time.Time, bool) {
	match := isoDate.FindStringSubmatch(text)
	if match == nil {
		return time.Time{}, false
	}
	number := func(index int, fallback int) int {
		if match[index] == "" {
			return fallback
		}
		value, _ := strconv.Atoi(match[index])
		return value
	}
	year, _ := strconv.Atoi(strings.TrimPrefix(match[1], "+"))
	if match[1] == "-000000" {
		return time.Time{}, false
	}
	month, day := number(2, 1), number(3, 1)
	hour, minute, second := number(4, 0), number(5, 0), number(6, 0)
	if month < 1 || month > 12 || day < 1 || day > 31 || minute > 59 || second > 59 || hour > 24 {
		return time.Time{}, false
	}
	if hour == 24 && (minute != 0 || second != 0 || (match[7] != "" && strings.Trim(match[7], "0") != "")) {
		return time.Time{}, false
	}
	// V8 checks the day only against 1..31; a day past the month's end rolls into the next month.
	nanos := 0
	if fraction := match[7]; fraction != "" {
		if len(fraction) > 3 {
			fraction = fraction[:3]
		}
		milliseconds, _ := strconv.Atoi((fraction + "00")[:3])
		nanos = milliseconds * int(time.Millisecond)
	}
	location := time.UTC
	hasTime := match[4] != ""
	localTime := false
	switch offset := match[8]; {
	case offset == "" && hasTime:
		// V8 reads a datetime without an offset in the process zone; its rules
		// come from the embedded tzdata release, never the host's.
		localTime = true
	case offset == "" || offset == "Z" || offset == "z":
	default:
		sign := 1
		if offset[0] == '-' {
			sign = -1
		}
		if len(offset) == 5 { // +hhmm: V8 accepts the colon-less form too
			offset = offset[:3] + ":" + offset[3:]
		}
		hours, _ := strconv.Atoi(offset[1:3])
		minutes, _ := strconv.Atoi(offset[4:6])
		if hours > 23 || minutes > 59 {
			return time.Time{}, false
		}
		location = time.FixedZone("", sign*(hours*3600+minutes*60))
	}
	moment := time.Date(year, time.Month(month), day, hour, minute, second, nanos, location)
	if localTime {
		// V8 reads a datetime without an offset in the process zone, choosing
		// the instant Temporal calls "compatible"; tz.Local's rules come from
		// the embedded tzdata release, never the host's.
		moment = localInstant(time.Date(year, time.Month(month), day, hour, minute, second, nanos, time.UTC), tz.Local())
	}
	// ECMAScript TimeClip: a Date more than 8.64e15 ms from the epoch is Invalid Date,
	// so Date.parse rejects it (e.g. +275760-09-13T00:00:00.001Z).
	if milliseconds := moment.UnixMilli(); milliseconds > maxTimeClip || milliseconds < -maxTimeClip {
		return time.Time{}, false
	}
	return moment.UTC(), true
}

// localInstant resolves a wall-clock time in location the way V8's Date.parse
// does, with Temporal's "compatible" disambiguation: a wall time that occurs
// once has its single instant; one the clocks skip moves forward by the gap,
// using the offset in effect before the transition; one they repeat takes the
// earlier instant.
//
// The offset is sampled a day before and a day after the wall time read as UTC.
// Equal samples mean the wall time is unambiguous, and that offset gives its
// instant. Otherwise each sample is tried as a candidate and the zone must map
// the candidate back to the wall time; two consistent candidates are an
// overlap (take the earlier), one is the unique answer, and none means the wall
// time is in a gap, whose answer is the pre-transition offset.
func localInstant(wall time.Time, location *time.Location) time.Time {
	milliseconds := wall.UnixMilli()
	offsetAt := func(at int64) int64 {
		_, seconds := time.UnixMilli(at).In(location).Zone()
		return int64(seconds) * 1000
	}
	const day = int64(24 * time.Hour / time.Millisecond)
	before := offsetAt(milliseconds - day)
	after := offsetAt(milliseconds + day)
	if before == after {
		return time.UnixMilli(milliseconds - before)
	}
	instantBefore := milliseconds - before
	instantAfter := milliseconds - after
	beforeConsistent := offsetAt(instantBefore) == before
	afterConsistent := offsetAt(instantAfter) == after
	switch {
	case beforeConsistent && afterConsistent:
		if instantAfter < instantBefore {
			return time.UnixMilli(instantAfter)
		}
		return time.UnixMilli(instantBefore)
	case beforeConsistent:
		return time.UnixMilli(instantBefore)
	case afterConsistent:
		return time.UnixMilli(instantAfter)
	default:
		// A gap: the pre-transition offset shifts the wall time forward.
		return time.UnixMilli(instantBefore)
	}
}

// maxTimeClip is the ECMAScript maximum absolute time value, in milliseconds.
const maxTimeClip = 8_640_000_000_000_000
