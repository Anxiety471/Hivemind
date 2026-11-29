package pages

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
)

func TestParseGetMatchesTheStrictInputSchema(t *testing.T) {
	valid := []struct {
		name  string
		raw   string
		check func(GetInput) bool
	}{
		{"minimal", `{"pageId":"p1"}`, func(in GetInput) bool {
			return in.PageID == "p1" && !in.HasVersion && !in.HasLink
		}},
		{"full", `{"pageId":"p1","version":2,"link":true}`, func(in GetInput) bool {
			return in.Version == 2 && in.HasVersion && in.Link && in.HasLink
		}},
		{"link false stays present", `{"pageId":"p1","link":false}`, func(in GetInput) bool {
			return in.HasLink && !in.Link
		}},
	}
	for _, test := range valid {
		got, failure := parseGet(orpc.Input{Raw: json.RawMessage(test.raw)})
		if failure != nil {
			t.Errorf("%s: unexpected failure %v", test.name, failure)
			continue
		}
		if !test.check(got) {
			t.Errorf("%s: %+v", test.name, got)
		}
	}
	invalid := []string{
		``,
		`null`,
		`[]`,
		`{}`,
		`{"pageId":""}`,
		`{"pageId":5}`,
		`{"pageId":"p1","version":0}`,
		`{"pageId":"p1","version":-1}`,
		`{"pageId":"p1","version":1.5}`,
		`{"pageId":"p1","version":"1"}`,
		`{"pageId":"p1","link":"yes"}`,
		`{"pageId":"p1","link":null}`,
		`{"pageId":"p1","extra":1}`,
	}
	for _, raw := range invalid {
		if _, failure := parseGet(orpc.Input{Raw: json.RawMessage(raw)}); failure == nil || failure.Status != 400 {
			t.Errorf("%s: expected a 400, got %v", raw, failure)
		}
	}
}

func TestDetailValidRejectsWhatTheOutputSchemaRejects(t *testing.T) {
	bot, group := "bot-1", "group-1"
	empty := ""
	valid := func() PageDetail {
		return PageDetail{ID: "page-1", Title: "A page", BotID: &bot, GroupID: &group,
			Visibility: "private", CurrentVersion: 1, Version: 1}
	}
	if detail := valid(); !detailValid(detail) {
		t.Fatalf("valid detail rejected: %+v", detail)
	}
	cases := []struct {
		name   string
		change func(*PageDetail)
	}{
		{"empty id", func(d *PageDetail) { d.ID = "" }},
		{"zero current version", func(d *PageDetail) { d.CurrentVersion = 0 }},
		{"negative current version", func(d *PageDetail) { d.CurrentVersion = -1 }},
		{"zero version", func(d *PageDetail) { d.Version = 0 }},
		{"negative version", func(d *PageDetail) { d.Version = -1 }},
		{"title over 200 units", func(d *PageDetail) { d.Title = strings.Repeat("a", 201) }},
		// Zod's .length counts UTF-16 units, so 200 astral characters (400 units) are over the
		// bound even though the string has 200 code points.
		{"title over 200 utf-16 units", func(d *PageDetail) { d.Title = strings.Repeat("😀", 200) }},
		{"empty bot id", func(d *PageDetail) { d.BotID = &empty }},
		{"empty group id", func(d *PageDetail) { d.GroupID = &empty }},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			detail := valid()
			test.change(&detail)
			if detailValid(detail) {
				t.Fatalf("%s accepted: %+v", test.name, detail)
			}
		})
	}
	atBound := valid()
	atBound.Title = strings.Repeat("a", 200)
	if !detailValid(atBound) {
		t.Fatalf("200-unit title rejected")
	}
}
