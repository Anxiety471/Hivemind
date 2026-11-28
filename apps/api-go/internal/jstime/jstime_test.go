package jstime

import (
	"testing"
	"time"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/tz"
)

func TestParseDate(t *testing.T) {
	utc := func(year int, month time.Month, day, hour, minute, second, millisecond int) time.Time {
		return time.Date(year, month, day, hour, minute, second, millisecond*int(time.Millisecond), time.UTC)
	}
	cases := []struct {
		in   string
		want time.Time
	}{
		{"2026-05-01T12:00:00Z", utc(2026, 5, 1, 12, 0, 0, 0)},
		{"2026-05-01T12:00:00.123Z", utc(2026, 5, 1, 12, 0, 0, 123)},
		{"2026-05-01T12:00:00.123456Z", utc(2026, 5, 1, 12, 0, 0, 123)},
		// A date alone is UTC, as Date.parse reads it.
		{"2026-05-01", utc(2026, 5, 1, 0, 0, 0, 0)},
		{"2026-05-01T12:00:00+02:30", utc(2026, 5, 1, 9, 30, 0, 0)},
		{"2026-05-01T12:00:00-05:00", utc(2026, 5, 1, 17, 0, 0, 0)},
		// V8's ES5 parser also takes an offset without the colon.
		{"2026-05-01T12:00:00+0530", utc(2026, 5, 1, 6, 30, 0, 0)},
		{"2026-05-01T12:00:00.123456-0530", utc(2026, 5, 1, 17, 30, 0, 123)},
		// 24:00:00 is the next midnight; V8 checks only 1..31 for the day, so a day
		// past the month's end rolls forward.
		{"2026-05-01T24:00:00Z", utc(2026, 5, 2, 0, 0, 0, 0)},
		{"2026-02-30T00:00:00Z", utc(2026, 3, 2, 0, 0, 0, 0)},
		// TimeClip: the instant 8.64e15 ms from the epoch is the last valid one.
		{"+275760-09-13T00:00:00.000Z", utc(275760, 9, 13, 0, 0, 0, 0)},
	}
	for _, c := range cases {
		got, ok := ParseDate(c.in)
		if !ok {
			t.Errorf("ParseDate(%q) = invalid, want %s", c.in, c.want.Format(time.RFC3339Nano))
			continue
		}
		if !got.Equal(c.want) {
			t.Errorf("ParseDate(%q) = %s, want %s", c.in, got.Format(time.RFC3339Nano), c.want.Format(time.RFC3339Nano))
		}
		if got.Location() != time.UTC {
			t.Errorf("ParseDate(%q) returned location %s, want UTC", c.in, got.Location())
		}
	}

	invalid := []string{
		"",
		"not a date",
		"May 1 2026",                    // legacy parser only
		"2026-13-01T00:00:00Z",          // month out of range
		"2026-00-01T00:00:00Z",          // month out of range
		"2026-05-00T00:00:00Z",          // day out of range
		"2026-05-01T24:00:01Z",          // 24:00 with a non-zero minute
		"2026-05-01T12:60:00Z",          // minute out of range
		"2026-05-01T12:00:60Z",          // second out of range
		"2026-05-01T12:00:00+24:00",     // offset hour out of range
		"2026-05-01T12:00:00+02:60",     // offset minute out of range
		"2026-05-01T12:00:00+2400",      // colon-less offset hour out of range
		"2026-05-01T12:00:00+0260",      // colon-less offset minute out of range
		"2026-05-01T12:00:00+05",        // minutes are required
		"2026-05-01T12:00:00+05:3",      // minutes are two digits
		"2026-05-01T12:00:00 ",          // V8's legacy parser reads this; the ISO one does not
		"2026-05-01 ",                   // date-only trailing space is legacy (local midnight)
		"2026/01/01",                    // legacy slash date (local midnight)
		"01/05/2026",                    // legacy US month/day/year (local midnight)
		"2026-001",                      // legacy ordinal date (local midnight)
		"Tue, 01 May 2026 00:00:00 GMT", // legacy RFC 2822 form
		"+275760-09-13T00:00:00.001Z",   // one ms past TimeClip
		"-000000-01-01T00:00:00Z",       // -000000 is not a year
	}
	for _, in := range invalid {
		if got, ok := ParseDate(in); ok {
			t.Errorf("ParseDate(%q) = %s, want invalid", in, got.Format(time.RFC3339Nano))
		}
	}
}

func TestParseDateLocalDatetime(t *testing.T) {
	// A datetime without an offset is local time, not UTC: it must round-trip
	// through the same zone the parser used.
	got, ok := ParseDate("2026-05-01T12:34:56")
	if !ok {
		t.Fatal(`ParseDate("2026-05-01T12:34:56") = invalid`)
	}
	local := got.In(tz.Local())
	if local.Year() != 2026 || local.Month() != time.May || local.Day() != 1 ||
		local.Hour() != 12 || local.Minute() != 34 || local.Second() != 56 {
		t.Fatalf("local wall time = %s, want 2026-05-01 12:34:56 in %s",
			local.Format(time.RFC3339Nano), tz.Local())
	}
}
