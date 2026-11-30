// Package tsoracle runs a committed fixture generator under tsx so a Go test can require its
// embedded output to be byte-identical to what TypeScript produces today. A fixture that
// carries TypeScript-originated data (a list, a prose answer, a schema's refusals) is never a
// hand copy: the generator is the only author, and this is how the test proves it is current.
package tsoracle

import (
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/tsunions"
)

// Generate runs `tsx <tool> [args...]` from the repository root and returns its stdout. Without tsx a
// local run skips, but under CI=true a missing tsx fails: the workflow must install the
// workspace, otherwise the guard would pass by never running. A generator failure fails the
// test with its stderr, never a silent skip.
func Generate(t testing.TB, tool string, args ...string) []byte {
	t.Helper()
	root, err := tsunions.Root()
	if err != nil {
		t.Fatal(err)
	}
	return generate(t, root, tool, args)
}

func generate(t testing.TB, root, tool string, args []string) []byte {
	t.Helper()
	tsx := filepath.Join(root, "node_modules", ".bin", "tsx")
	if _, err := os.Stat(tsx); err != nil {
		if os.Getenv("CI") == "true" {
			t.Fatalf("tsx is missing at %s under CI: the workflow must install the workspace so the TypeScript oracle runs (%v)", tsx, err)
		}
		t.Skip("tsx is not installed; run pnpm install to check the TypeScript oracle")
	}
	cmd := exec.Command(tsx, append([]string{tool}, args...)...)
	cmd.Dir = root
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("regenerate %s: %v\n%s", tool, err, stderr.String())
	}
	return out
}
