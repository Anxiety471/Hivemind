package drivefiles

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
)

// issuesOf is the issue list a failed parse answers with, as code:path:message lines.
func issuesOf(t *testing.T, failure *orpc.Error) string {
	t.Helper()
	if failure == nil {
		return ""
	}
	raw, err := json.Marshal(failure.Data)
	if err != nil {
		t.Fatal(err)
	}
	var envelope struct {
		Issues []struct {
			Code    string `json:"code"`
			Path    []any  `json:"path"`
			Message string `json:"message"`
		} `json:"issues"`
	}
	if err := json.Unmarshal(raw, &envelope); err != nil {
		t.Fatal(err)
	}
	var lines []string
	for _, issue := range envelope.Issues {
		path, _ := json.Marshal(issue.Path)
		lines = append(lines, issue.Code+" "+string(path)+" "+issue.Message)
	}
	return strings.Join(lines, "\n")
}

func TestWriteInputsMatchTheZodSchemas(t *testing.T) {
	tooShort := "too_small [\"%s\"] Too small: expected string to have >=1 characters"
	tests := []struct {
		name  string
		parse func(orpc.Input) *orpc.Error
		input string
		want  string
	}{
		{"createFolder valid", func(i orpc.Input) *orpc.Error { _, _, f := parseCreateFolder(i); return f }, `{"parentId":null,"name":" a "}`, ""},
		{"createFolder blank name", func(i orpc.Input) *orpc.Error { _, _, f := parseCreateFolder(i); return f }, `{"name":"   "}`,
			strings.Replace(tooShort, "%s", "name", 1)},
		{"createFolder bad name keeps both issues", func(i orpc.Input) *orpc.Error { _, _, f := parseCreateFolder(i); return f }, `{"name":"a/b"}`,
			`custom ["name"] Folder name cannot contain slashes or control characters`},
		{"createFolder dot after trim", func(i orpc.Input) *orpc.Error { _, _, f := parseCreateFolder(i); return f }, `{"name":" .. "}`,
			`custom ["name"] Folder name cannot contain slashes or control characters`},
		{"createFolder null name is a type issue only", func(i orpc.Input) *orpc.Error { _, _, f := parseCreateFolder(i); return f }, `{"name":null}`,
			`invalid_type ["name"] Invalid input: expected string, received null`},
		{"createFolder empty parent", func(i orpc.Input) *orpc.Error { _, _, f := parseCreateFolder(i); return f }, `{"parentId":"","name":"a"}`,
			strings.Replace(tooShort, "%s", "parentId", 1)},
		{"moveFolder parentId is required", func(i orpc.Input) *orpc.Error { _, _, f := parseMoveFolder(i); return f }, `{"folderId":"a"}`,
			`invalid_type ["parentId"] Invalid input: expected string, received undefined`},
		{"moveFolder null parent", func(i orpc.Input) *orpc.Error { _, _, f := parseMoveFolder(i); return f }, `{"folderId":"a","parentId":null}`, ""},
		{"move folderId is required", func(i orpc.Input) *orpc.Error { _, _, f := parseMoveFile(i); return f }, `{"fileId":"a"}`,
			`invalid_type ["folderId"] Invalid input: expected string, received undefined`},
		{"ids are not trimmed or capped", func(i orpc.Input) *orpc.Error { _, f := parseKeyedID(i, "fileId"); return f }, `{"fileId":" ` + strings.Repeat("x", 300) + ` "}`, ""},
		{"update null name", func(i orpc.Input) *orpc.Error { _, f := parseUpdateFile(i); return f }, `{"fileId":"a","name":null}`,
			`invalid_type ["name"] Invalid input: expected string, received null`},
		{"update null description and slug", func(i orpc.Input) *orpc.Error { _, f := parseUpdateFile(i); return f }, `{"fileId":"a","description":null,"slug":null}`, ""},
		{"update bad slug", func(i orpc.Input) *orpc.Error { _, f := parseUpdateFile(i); return f }, `{"fileId":"a","slug":"A b"}`,
			`custom ["slug"] Slug must use lowercase letters, digits, and hyphens`},
		{"update empty slug fails both checks", func(i orpc.Input) *orpc.Error { _, f := parseUpdateFile(i); return f }, `{"fileId":"a","slug":""}`,
			"too_small [\"slug\"] Too small: expected string to have >=1 characters\ncustom [\"slug\"] Slug must use lowercase letters, digits, and hyphens"},
		{"update long description", func(i orpc.Input) *orpc.Error { _, f := parseUpdateFile(i); return f }, `{"fileId":"a","description":"` + strings.Repeat("x", 281) + `"}`,
			`too_big ["description"] Too big: expected string to have <=280 characters`},
		{"create artifact intersection reports a non-object twice", func(i orpc.Input) *orpc.Error { _, f := parseCreateArtifact(i); return f }, `5`,
			"invalid_type [] Invalid input: expected object, received number\ninvalid_type [] Invalid input: expected object, received number"},
		{"create artifact needs one target", func(i orpc.Input) *orpc.Error { _, f := parseCreateArtifact(i); return f },
			`{"name":"a","mimeType":"b","contentBase64":"c"}`, `custom ["botId"] Provide exactly one of botId or groupId`},
		{"create artifact null description", func(i orpc.Input) *orpc.Error { _, f := parseCreateArtifact(i); return f },
			`{"botId":"b","name":"a","description":null,"mimeType":"b","contentBase64":"c"}`,
			`invalid_type ["description"] Invalid input: expected string, received null`},
		{"create artifact a type issue skips the refinement", func(i orpc.Input) *orpc.Error { _, f := parseCreateArtifact(i); return f },
			`{"botId":null,"name":"a","mimeType":"b","contentBase64":"c"}`,
			`invalid_type ["botId"] Invalid input: expected string, received null`},
		{"create artifact does not trim", func(i orpc.Input) *orpc.Error { _, f := parseCreateArtifact(i); return f },
			`{"botId":"b","name":" ","mimeType":" ","contentBase64":" "}`, ""},
	}
	for _, test := range tests {
		got := issuesOf(t, test.parse(orpc.Input{Raw: json.RawMessage(test.input)}))
		if got != test.want {
			t.Errorf("%s:\n got  %q\n want %q", test.name, got, test.want)
		}
	}
}
