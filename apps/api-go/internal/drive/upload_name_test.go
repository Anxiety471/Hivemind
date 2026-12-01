package drive

import "testing"

// normalizeUploadFilename (apps/api/src/content/files/common.ts:303-307) falls back to "upload"
// for an empty base name, ".", and "/" only: a whitespace-only name is handed on as it is, for
// validateDriveName to refuse ("Invalid file or folder name").
func TestNormalizeFilenameKeepsBlankNames(t *testing.T) {
	for _, c := range []struct{ raw, want string }{
		{"", "upload"},
		{".", "upload"},
		{"/", "upload"},
		{"//", "upload"},
		{"x/", "x"},
		{"a/b.txt", "b.txt"},
		{`dir\x.txt`, "x.txt"},
		{"   ", "   "},
		{"\u00a0", "\u00a0"},
		{"\u3000", "\u3000"},
		{"dir/   ", "   "},
		{"..", ".."},
	} {
		if got := normalizeFilename(c.raw); got != c.want {
			t.Errorf("normalizeFilename(%q) = %q, want %q", c.raw, got, c.want)
		}
	}
}
