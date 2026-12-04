package local

import (
	"net/http"
	"strings"
	"testing"
)

func withBuild(body, build string) Snapshot {
	header := http.Header{}
	if build != "" {
		header.Set("X-Rakazo-Build", build)
	}
	return Snapshot{Status: 200, Header: header, Body: []byte(body)}
}

// TestBuildHeaderIsReportedApartFromTheComparison: a different X-Rakazo-Build neither ends the
// comparison (it used to, at the first differing header, hiding the body) nor is lost.
func TestBuildHeaderIsReportedApartFromTheComparison(t *testing.T) {
	const left, right = "20261203190456", "20261204090000"

	// Equal bodies, different build: the comparison is equal, and the build diff names both ids.
	if equal, reason, detail := CompareDetailed(withBuild(`{"json":{"runs":[]}}`, left), withBuild(`{"json":{"runs":[]}}`, right)); !equal || reason != "" || detail != nil {
		t.Errorf("equal bodies, different build: equal %v reason %q detail %v", equal, reason, detail)
	}
	tsBuild, goBuild, differs := BuildHeaderDiff(withBuild(`{}`, left), withBuild(`{}`, right))
	if !differs || tsBuild != left || goBuild != right {
		t.Errorf("BuildHeaderDiff = %q %q %v", tsBuild, goBuild, differs)
	}
	if _, _, differs := BuildHeaderDiff(withBuild(`{}`, left), withBuild(`{}`, left)); differs {
		t.Error("equal builds reported as different")
	}
	// A side with no build header (an unreadable file) differs from one that has it, with an empty id.
	if tsBuild, goBuild, differs := BuildHeaderDiff(withBuild(`{}`, left), withBuild(`{}`, "")); !differs || tsBuild != left || goBuild != "" {
		t.Errorf("missing header: %q %q %v", tsBuild, goBuild, differs)
	}

	// A body difference is reported, with its detail, even though the build also differs.
	equal, reason, detail := CompareDetailed(withBuild(`{"json":{"count":1}}`, left), withBuild(`{"json":{"count":2}}`, right))
	if equal || reason != "body differs at json.json.count" || detail == nil || detail.Kind != "number" {
		t.Errorf("body diff under a build diff: equal %v reason %q detail %+v", equal, reason, detail)
	}
}

// TestEveryOtherHeaderStaysExact: the first differing header of the others still ends the
// comparison with the old reason, whatever the build headers say and wherever they would have
// sat in the old order (it was third, so Access-Control-* and Vary used to be masked by it).
func TestEveryOtherHeaderStaysExact(t *testing.T) {
	for _, name := range []string{"Content-Type", "Cache-Control", "Access-Control-Allow-Origin", "Access-Control-Allow-Credentials", "Access-Control-Expose-Headers", "Vary"} {
		for _, buildsDiffer := range []bool{false, true} {
			ts, goResp := withBuild(`{"json":1}`, "20261203190456"), withBuild(`{"json":1}`, "20261203190456")
			if buildsDiffer {
				goResp = withBuild(`{"json":1}`, "20261204090000")
			}
			ts.Header.Set(name, "a")
			goResp.Header.Set(name, "b")
			equal, reason, detail := CompareDetailed(ts, goResp)
			if equal || reason != "header "+name+" differs" || detail != nil {
				t.Errorf("%s (builds differ %v): equal %v reason %q detail %v", name, buildsDiffer, equal, reason, detail)
			}
		}
	}
	// Status still comes first, and a body that is not JSON is still named.
	if _, reason, _ := CompareDetailed(Snapshot{Status: 200, Header: http.Header{}, Body: []byte(`{}`)}, Snapshot{Status: 500, Header: http.Header{}, Body: []byte(`{}`)}); reason != "status 200 != 500" {
		t.Errorf("status reason = %q", reason)
	}
}

// TestBuildHeaderValuesAreNeverEchoedUnlessBuildIDs: only a 14-digit id is logged; anything else
// some layer put in the header is replaced.
func TestBuildHeaderValuesAreNeverEchoedUnlessBuildIDs(t *testing.T) {
	// "SECRET_VALUE_a1" is 15 characters; the 14-character non-digit shapes are the ones a length-only
	// check would let through.
	for _, value := range []string{"SECRET_VALUE_alpha", "SECRET_VALUE_a", "SECRET_VALUE_a1", "2026120319045", "2026120319045x", "x2026120319045", "20261203190456", "202612031904567", "2026-12-03 19:04", "20261203190456\n", strings.Repeat("9", 400)} {
		if value == "20261203190456" {
			continue // a real id: covered above
		}
		tsBuild, goBuild, differs := BuildHeaderDiff(withBuild(`{}`, value), withBuild(`{}`, "20261204090000"))
		if !differs || tsBuild != "[not a build id]" || goBuild != "20261204090000" {
			t.Errorf("%q: %q %q %v", value, tsBuild, goBuild, differs)
		}
	}
}

// TestDifferentNonIDValuesStillDiffer: the decision is on the raw header values, not on what is
// logged. Two different junk values both log as "[not a build id]", and must still be reported as
// a difference (not silently match).
func TestDifferentNonIDValuesStillDiffer(t *testing.T) {
	for _, pair := range [][2]string{{"SECRET_VALUE_a1", "SECRET_VALUE_b2"}, {"junk", "other junk"}, {"junk", ""}, {"2026120319045x", "2026120319045y"}} {
		tsBuild, goBuild, differs := BuildHeaderDiff(withBuild(`{}`, pair[0]), withBuild(`{}`, pair[1]))
		if !differs {
			t.Errorf("%q vs %q reported as equal (logged %q %q)", pair[0], pair[1], tsBuild, goBuild)
		}
	}
	if _, _, differs := BuildHeaderDiff(withBuild(`{}`, "SECRET_VALUE_a1"), withBuild(`{}`, "SECRET_VALUE_a1")); differs {
		t.Error("identical junk values reported as different")
	}
}

// TestHeaderOrderIsContentTypeFirst: when two compared headers differ the first in the documented
// order is the reason, and Vary is last.
func TestHeaderOrderIsContentTypeFirst(t *testing.T) {
	order := []string{"Content-Type", "Cache-Control", "Access-Control-Allow-Origin", "Access-Control-Allow-Credentials", "Access-Control-Expose-Headers", "Vary"}
	for i := 0; i < len(order); i++ {
		for j := i + 1; j < len(order); j++ {
			ts, goResp := withBuild(`{"json":1}`, "20261203190456"), withBuild(`{"json":1}`, "20261203190456")
			for _, name := range []string{order[i], order[j]} {
				ts.Header.Set(name, "a")
				goResp.Header.Set(name, "b")
			}
			if _, reason, _ := CompareDetailed(ts, goResp); reason != "header "+order[i]+" differs" {
				t.Errorf("%s and %s differ: reason %q, want the first", order[i], order[j], reason)
			}
		}
	}
}
