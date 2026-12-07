package cron

import (
	"bufio"
	"bytes"
	"encoding/json"
	"strconv"
	"testing"
	"time"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/tsoracle"
)

// The Go schedule is held against croner 10.0.1 itself, case by case, through
// tools/cron-croner-diff.mts: nothing here is a recorded answer, so it cannot be stale and it
// cannot be satisfied by what Go happens to compute. A day-of-month search from February is where
// croner differs from the calendar (it carries a day past the month's end into the next month),
// so the core part starts from every day of the year.

type differentialCase struct {
	expr string
	zone string
	from time.Time
	next string // an instant, "null", or "error"
}

func readDifferential(t *testing.T, output []byte) []differentialCase {
	t.Helper()
	var cases []differentialCase
	scanner := bufio.NewScanner(bytes.NewReader(output))
	scanner.Buffer(make([]byte, 1<<20), 1<<20)
	for scanner.Scan() {
		var row []*string
		if err := json.Unmarshal(scanner.Bytes(), &row); err != nil || len(row) != 4 || row[0] == nil || row[1] == nil || row[2] == nil {
			t.Fatalf("bad row %q: %v", scanner.Bytes(), err)
		}
		from, err := time.Parse(time.RFC3339Nano, *row[2])
		if err != nil {
			t.Fatal(err)
		}
		next := "null"
		if row[3] != nil {
			next = *row[3]
		}
		cases = append(cases, differentialCase{expr: *row[0], zone: *row[1], from: from, next: next})
	}
	if err := scanner.Err(); err != nil {
		t.Fatal(err)
	}
	return cases
}

func requireNoMismatches(t *testing.T, name string, mismatches []string, total int, minimum int) {
	t.Helper()
	if total < minimum {
		t.Fatalf("%s: only %d cases, want at least %d: the generator shrank", name, total, minimum)
	}
	for index, line := range mismatches {
		if index == 20 {
			t.Errorf("… and %d more", len(mismatches)-20)
			break
		}
		t.Error(line)
	}
	if len(mismatches) > 0 {
		t.Fatalf("%s: %d of %d cases differ from croner", name, len(mismatches), total)
	}
	t.Logf("%s: %d cases, 0 mismatches", name, total)
}

// core: Cron#nextRun on the wall clock against pattern.next, every day of leap and ordinary
// years. "UTC" in the case is the clock, not a zone.
func TestNextMatchesCronerOnEveryDayOfTheYear(t *testing.T) {
	for _, year := range []string{"2026", "2027", "2028", "2100"} {
		t.Run(year, func(t *testing.T) {
			cases := readDifferential(t, tsoracle.Generate(t, "apps/api-go/tools/cron-croner-diff.mts", "core", year))
			var mismatches []string
			fresh := map[string]*pattern{}
			for _, entry := range cases {
				schedule, ok := fresh[entry.expr]
				if !ok {
					parsed, err := parsePattern(entry.expr)
					if err != nil {
						t.Fatalf("%q: croner accepts it, Go refuses: %v", entry.expr, err)
					}
					schedule, fresh[entry.expr] = parsed, parsed
				}
				got := "null"
				if next, ok := schedule.next(entry.from); ok {
					got = next.UTC().Format("2006-01-02T15:04:05.000Z")
				}
				if got != entry.next {
					mismatches = append(mismatches, entry.expr+" from "+entry.from.Format(time.RFC3339)+": croner "+entry.next+", Go "+got)
				}
			}
			requireNoMismatches(t, "core "+year, mismatches, len(cases), 300_000)
		})
	}
}

// The pinned divergence the reviewer found: February's day search skips 1 March.
func TestNextCarriesAFebruaryDayPastTheMonthEndAsCronerDoes(t *testing.T) {
	for _, entry := range []struct{ expr, from, want string }{
		{"0 0 */5 * *", "2026-02-26T00:00:37Z", "2026-03-06T00:00:00.000Z"},
		{"0 0 */5 * *", "2026-04-27T00:00:37Z", "2026-05-01T00:00:00.000Z"},
		{"0 0 1 * 1", "2026-02-26T00:00:37Z", "2026-03-02T00:00:00.000Z"},
		{"30 4 1-7 * 1", "2026-02-26T00:00:37Z", "2026-03-02T04:30:00.000Z"},
		{"0 0 31 * 1#1", "2026-02-26T00:00:37Z", "2026-03-31T00:00:00.000Z"},
		{"0 0 */5 * *", "2028-02-26T00:00:37Z", "2028-03-06T00:00:00.000Z"},
		{"0 0 1-3 * MON", "2026-02-26T00:00:37Z", "2026-03-02T00:00:00.000Z"},
		{"0 0 1 * *", "2026-02-26T00:00:37Z", "2026-03-01T00:00:00.000Z"},
	} {
		from, _ := time.Parse(time.RFC3339, entry.from)
		got, ok := NextCronDate(entry.expr, from, "UTC")
		if !ok || got.Format("2006-01-02T15:04:05.000Z") != entry.want {
			t.Errorf("%s from %s: got %v (%v), want %s", entry.expr, entry.from, got, ok, entry.want)
		}
	}
}

func differentialAcross(t *testing.T, name string, output []byte, minimum int) {
	t.Helper()
	cases := readDifferential(t, output)
	var mismatches []string
	var errors int
	for _, entry := range cases {
		got := "error"
		if next, ok := NextCronDate(entry.expr, entry.from, entry.zone); ok {
			got = next.UTC().Format("2006-01-02T15:04:05.000Z")
		}
		if entry.next == "error" {
			errors++
		}
		if got != entry.next {
			mismatches = append(mismatches, strconv.Quote(entry.expr)+" "+entry.zone+" from "+entry.from.Format(time.RFC3339Nano)+": TypeScript "+entry.next+", Go "+got)
		}
	}
	t.Logf("%s: %d answers, %d refusals", name, len(cases)-errors, errors)
	requireNoMismatches(t, name, mismatches, len(cases), minimum)
}

// zones: nextCronDate (packages/core) through the zones, DST changes included.
func TestNextCronDateMatchesTypeScriptAcrossZones(t *testing.T) {
	differentialAcross(t, "zones", tsoracle.Generate(t, "apps/api-go/tools/cron-croner-diff.mts", "zones"), 20_000)
}

// random: generated expressions, a fifth of them malformed, in every zone.
func TestNextCronDateMatchesTypeScriptOnGeneratedExpressions(t *testing.T) {
	for _, seed := range []string{"3", "11"} {
		t.Run("seed "+seed, func(t *testing.T) {
			differentialAcross(t, "random "+seed, tsoracle.Generate(t, "apps/api-go/tools/cron-croner-diff.mts", "random", seed, "20000"), 20_000)
		})
	}
}
