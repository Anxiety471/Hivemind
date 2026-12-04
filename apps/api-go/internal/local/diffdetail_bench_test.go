package local

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"testing"
)

// legacyCompareBody is the body comparison as it was before the diff detail existed (base
// 2968ab3a3): unmarshal both, walk, return the reason. It is the baseline the benchmarks hold the
// current comparison against, for equal bodies (the common case) and for a body that differs in
// its last row.
func legacyCompareBody(tsBody, goBody []byte) (bool, string) {
	var left, right any
	if err := json.Unmarshal(tsBody, &left); err != nil {
		return false, "typescript body is not JSON"
	}
	if err := json.Unmarshal(goBody, &right); err != nil {
		return false, "go body is not JSON"
	}
	if path := legacyFirstDifference(left, right, "json"); path != "" {
		return false, "body differs at " + path
	}
	return true, ""
}

func legacyFirstDifference(left, right any, path string) string {
	switch leftValue := left.(type) {
	case map[string]any:
		rightValue, ok := right.(map[string]any)
		if !ok {
			return path
		}
		if len(leftValue) != len(rightValue) {
			return path + " (key count)"
		}
		for key, value := range leftValue {
			other, ok := rightValue[key]
			if !ok {
				return path + "." + key + " (missing)"
			}
			if difference := legacyFirstDifference(value, other, path+"."+key); difference != "" {
				return difference
			}
		}
		return ""
	case []any:
		rightValue, ok := right.([]any)
		if !ok {
			return path
		}
		if len(leftValue) != len(rightValue) {
			return path + " (length)"
		}
		for index := range leftValue {
			if difference := legacyFirstDifference(leftValue[index], rightValue[index], path+"["+strconv.Itoa(index)+"]"); difference != "" {
				return difference
			}
		}
		return ""
	default:
		if left != right {
			return path
		}
		return ""
	}
}

// benchBody is a runs.list-shaped body: rows rows of 20 fields each, with one row's updatedAt
// optionally changed (the last row, so a walk visits everything before finding it).
func benchBody(rows int, lastUpdatedAt string) []byte {
	var b strings.Builder
	b.WriteString(`{"json":{"runs":[`)
	for i := 0; i < rows; i++ {
		if i > 0 {
			b.WriteByte(',')
		}
		updated := "2026-12-02T10:00:00.000Z"
		if i == rows-1 {
			updated = lastUpdatedAt
		}
		fmt.Fprintf(&b, `{"runId":"cmx%022d","botId":"cmb%022d","botName":"Bot number %d","groupId":null,"groupName":null,"threadId":"cmt%022d","status":"running","trigger":"user","notificationsEnabled":true,"promptSnippet":"please summarise the quarterly report for row %d","agentMessage":null,"updatedAt":%q,"a1":1,"a2":2,"a3":3,"a4":4,"a5":5,"a6":6}`,
			i, i, i, i, i, updated)
	}
	b.WriteString(`]}}`)
	return []byte(b.String())
}

func BenchmarkCompareBodies(b *testing.B) {
	equalTS, equalGo := benchBody(5000, "2026-12-02T10:00:00.000Z"), benchBody(5000, "2026-12-02T10:00:00.000Z")
	diffGo := benchBody(5000, "2026-12-02T10:00:00.250Z")
	for _, c := range []struct {
		name         string
		tsBody       []byte
		goBody       []byte
		wantEqual    bool
		legacyBinary bool
	}{
		{"equal", equalTS, equalGo, true, true},
		{"different-last-row", equalTS, diffGo, false, true},
	} {
		b.Run(c.name+"/legacy", func(b *testing.B) {
			b.ReportAllocs()
			for i := 0; i < b.N; i++ {
				if equal, _ := legacyCompareBody(c.tsBody, c.goBody); equal != c.wantEqual {
					b.Fatal("wrong decision")
				}
			}
		})
		b.Run(c.name+"/current", func(b *testing.B) {
			b.ReportAllocs()
			ts, goResp := snapshotOf(string(c.tsBody)), snapshotOf(string(c.goBody))
			for i := 0; i < b.N; i++ {
				if equal, _, _ := CompareDetailed(ts, goResp); equal != c.wantEqual {
					b.Fatal("wrong decision")
				}
			}
		})
	}
}

// BenchmarkLongStringDiff is a 4 MB string field that differs: counting runes must not copy it.
func BenchmarkLongStringDiff(b *testing.B) {
	long := strings.Repeat("abcdefghij", 400_000)
	ts := snapshotOf(`{"json":{"note":"` + long + `"}}`)
	goResp := snapshotOf(`{"json":{"note":"` + long + `x"}}`)
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		if equal, _, _ := CompareDetailed(ts, goResp); equal {
			b.Fatal("compared equal")
		}
	}
}

// TestCompareDecisionMatchesTheLegacyWalk: the equal/different decision is the pre-detail one on
// a spread of shapes, including every kind of difference.
func TestCompareDecisionMatchesTheLegacyWalk(t *testing.T) {
	bodies := []string{
		`{"json":{"a":1}}`, `{"json":{"a":2}}`, `{"json":{"a":"1"}}`, `{"json":{"a":null}}`, `{"json":{"a":[1,2]}}`,
		`{"json":{"a":[1,2,3]}}`, `{"json":{"a":{"b":1}}}`, `{"json":{"a":{"b":1,"c":2}}}`, `{"json":{"b":1}}`, `{"json":[]}`,
		`{"json":{}}`, `{"json":null}`, `{"json":true}`, `{"json":false}`, `{"json":1.0}`, `{"json":1}`, `{"json":"x"}`,
		`{"json":{"a":[{"b":[1]},{"c":null}]}}`, `{"json":{"a":[{"b":[2]},{"c":null}]}}`, `{"json":{"settings":{"SECRET_KEY_x":1}}}`,
	}
	for _, left := range bodies {
		for _, right := range bodies {
			want, _ := legacyCompareBody([]byte(left), []byte(right))
			got, _, detail := CompareDetailed(snapshotOf(left), snapshotOf(right))
			if got != want {
				t.Errorf("%s vs %s: equal = %v, legacy %v", left, right, got, want)
			}
			if !got && detail == nil {
				t.Errorf("%s vs %s: a difference has no detail", left, right)
			}
		}
	}
}
