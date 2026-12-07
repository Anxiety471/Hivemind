package cron

import "time"

// This file is croner 10.0.1's CronDate search (dist/croner.js: CronDate.apply, _findMatch,
// recurse, increment), ported step for step, quirks included. It is not a calendar search: croner
// walks the fields from month to second, and its day search runs over 31 days whatever the month
// holds, so a day past the month's end is carried into the next month by apply() before the
// search resumes there. From a February that skips 1 March (`0 0 */5 * *` from 2026-02-26 is
// 2026-03-06, not 03-01). A matching run is only found by doing what croner does, so the
// differential test in croner_diff_test.go compares against croner itself.

// cronDate is CronDate with tz = 0 (utcOffset: 0): the fields are the wall clock. month is
// 0-based as in JavaScript. ms is always 0 after increment, so it is not kept.
type cronDate struct {
	year, month, day, hour, minute, second int
}

// field is one row of croner's f: the field searched, the field it carries into, and the offset
// between the field's value and its index in the pattern's table.
type field struct {
	carry  int // index in cronFields of the next-coarser field
	offset int
}

const (
	fMonth = iota
	fDay
	fHour
	fMinute
	fSecond
)

// cronFields is f: month (carry year, offset 0), day (carry month, -1), hour (day, 0), minute
// (hour, 0), second (minute, 0). The year is not a searched field for a "*" year.
var cronFields = [5]field{
	fMonth:  {carry: -1, offset: 0},
	fDay:    {carry: fMonth, offset: -1},
	fHour:   {carry: fDay, offset: 0},
	fMinute: {carry: fHour, offset: 0},
	fSecond: {carry: fMinute, offset: 0},
}

// daysInMonth is croner's P: February is 28 even in a leap year. apply() compares against it, and
// a leap February's day 29 therefore goes through Date.UTC (a no-op) and reports a change.
var daysInMonth = [12]int{31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31}

func (d *cronDate) get(f int) int {
	switch f {
	case fMonth:
		return d.month
	case fDay:
		return d.day
	case fHour:
		return d.hour
	case fMinute:
		return d.minute
	}
	return d.second
}

func (d *cronDate) set(f, value int) {
	switch f {
	case fMonth:
		d.month = value
	case fDay:
		d.day = value
	case fHour:
		d.hour = value
	case fMinute:
		d.minute = value
	default:
		d.second = value
	}
}

// bump is `this[f[r][1]]++`: the carry field of field r goes up by one.
func (d *cronDate) bump(f int) {
	if f == fMonth {
		d.year++
		return
	}
	carry := cronFields[f].carry
	d.set(carry, d.get(carry)+1)
}

// apply is CronDate.apply: when a field is out of range (note hour > 59, not 23, as croner has
// it) the fields are renormalised through Date.UTC and the result is true.
func (d *cronDate) apply() bool {
	if d.month > 11 || d.month < 0 || d.day > daysInMonth[clampMonth(d.month)] || d.day < 1 ||
		d.hour > 59 || d.minute > 59 || d.second > 59 || d.hour < 0 || d.minute < 0 || d.second < 0 {
		// JavaScript reads daysInMonth[month] as undefined for a month outside 0..11, which
		// compares false; the month test has already fired for those.
		normalised := time.Date(d.year, time.Month(d.month+1), d.day, d.hour, d.minute, d.second, 0, time.UTC)
		d.year, d.day = normalised.Year(), normalised.Day()
		d.month = int(normalised.Month()) - 1
		d.hour, d.minute, d.second = normalised.Hour(), normalised.Minute(), normalised.Second()
		return true
	}
	return false
}

func clampMonth(month int) int {
	if month < 0 || month > 11 {
		return 0
	}
	return month
}

// lastDay is getLastDayOfMonth: P[month], except February, which honours leap years.
func lastDay(year, month int) int {
	if month != 1 {
		return daysInMonth[month]
	}
	return lastDayOfMonth(year, time.February)
}

// findNext is _findMatch(…, 1): 1 when the field already matches, 2 when it moved forward within
// its carry field, 3 when nothing from here to the end of the table matches.
func (d *cronDate) findNext(p *pattern, f int) int {
	offset := cronFields[f].offset
	before := d.get(f)
	last := 0
	if p.lastDayOfMonth {
		last = lastDay(d.year, d.month)
	}
	firstWeekday := 0
	if f == fDay && !p.starDOW {
		firstWeekday = int(time.Date(d.year, time.Month(d.month+1), 1, 0, 0, 0, 0, time.UTC).Weekday())
	}
	size := 0
	switch f {
	case fMonth:
		size = 12
	case fDay:
		size = 31
	case fHour:
		size = 24
	default:
		size = 60
	}
	for index := d.get(f) + offset; index < size; index++ {
		matched := false
		switch f {
		case fMonth:
			matched = p.months[index]
		case fDay:
			matched = p.days[index]
		case fHour:
			matched = p.hours[index]
		case fMinute:
			matched = p.minutes[index]
		default:
			matched = index == 0
		}
		if f == fDay && !matched {
			for slot, present := range p.nearestWeekdays {
				if !present {
					continue
				}
				nearest := nearestWeekday(d.year, time.Month(d.month+1), slot+1)
				if nearest == -1 {
					continue
				}
				if nearest == index-offset {
					matched = true
					break
				}
			}
		}
		if f == fDay && p.lastWeekday {
			if index-offset == lastWeekdayOfMonth(d.year, time.Month(d.month+1)) {
				matched = true
			}
		}
		if f == fDay && p.lastDayOfMonth && index-offset == last {
			matched = true
		}
		if f == fDay && !p.starDOW {
			value := p.dow[(firstWeekday+(index-offset-1))%7]
			weekday := value != 0
			if value != 0 && value&63 != 0 {
				weekday = isNthWeekdayOfMonth(d.year, time.Month(d.month+1), index-offset, value)
			}
			switch {
			case p.useAndLogic:
				matched = matched && weekday
			case !p.starDOM:
				matched = matched || weekday
			default:
				matched = matched && weekday
			}
		}
		if matched {
			d.set(f, index-offset)
			if before != d.get(f) {
				return 2
			}
			return 1
		}
	}
	return 3
}

// recurse is CronDate.recurse for a "*" year: it returns false where croner returns null (the
// year reached 3000, croner's limit for a wildcard year).
func (d *cronDate) recurse(p *pattern, f int) bool {
	found := d.findNext(p, f)
	if found > 1 {
		for later := f + 1; later < len(cronFields); later++ {
			d.set(later, -cronFields[later].offset)
		}
		if found == 3 {
			d.bump(f)
			d.set(f, -cronFields[f].offset)
			d.apply()
			return d.recurse(p, fMonth)
		} else if d.apply() {
			return d.recurse(p, f-1)
		}
	}
	f++
	if f >= len(cronFields) {
		return true
	}
	if d.year >= 3000 {
		return false
	}
	return d.recurse(p, f)
}

// next is Cron.nextRun on a clock that never changes: from's fields, one second on, searched as
// croner searches. The result has seconds 0.
func (p *pattern) next(from time.Time) (time.Time, bool) {
	from = from.UTC()
	d := cronDate{
		year: from.Year(), month: int(from.Month()) - 1, day: from.Day(),
		hour: from.Hour(), minute: from.Minute(), second: from.Second(),
	}
	d.apply() // the constructor's fromDate applies the offset
	d.second++
	d.apply()
	if !d.recurse(p, fMonth) {
		return time.Time{}, false
	}
	return time.Date(d.year, time.Month(d.month+1), d.day, d.hour, d.minute, d.second, 0, time.UTC), true
}
