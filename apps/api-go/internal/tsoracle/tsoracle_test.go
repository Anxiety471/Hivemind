package tsoracle

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/tsunions"
)

// recorder stands in for *testing.T so a test can see how Generate ends: Fatalf and Skip record
// their message and stop the goroutine the way the real ones do.
type recorder struct {
	testing.TB
	mu      sync.Mutex
	fatal   string
	skipped string
}

func (r *recorder) Helper() {}

func (r *recorder) Fatal(args ...any) {
	r.Fatalf("%v", args)
}

func (r *recorder) Fatalf(format string, args ...any) {
	r.mu.Lock()
	r.fatal = sprintf(format, args...)
	r.mu.Unlock()
	runtime.Goexit()
}

func (r *recorder) Skip(args ...any) {
	r.mu.Lock()
	r.skipped = sprintf("%v", args)
	r.mu.Unlock()
	runtime.Goexit()
}

func sprintf(format string, args ...any) string { return fmt.Sprintf(format, args...) }

// run calls fn on its own goroutine, which Fatalf and Skip end early.
func run(fn func()) {
	done := make(chan struct{})
	go func() {
		defer close(done)
		fn()
	}()
	<-done
}

func requireTsx(t *testing.T) string {
	t.Helper()
	root, err := tsunions.Root()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(root, "node_modules", ".bin", "tsx")); err != nil {
		if os.Getenv("CI") == "true" {
			t.Fatalf("tsx is missing under CI: %v", err)
		}
		t.Skip("tsx is not installed")
	}
	return root
}

const selftest = "apps/api-go/tools/tsoracle-selftest.mts"

func TestGenerateReturnsStdoutOnly(t *testing.T) {
	requireTsx(t)
	got := Generate(t, selftest, "echo", "a b", "c")
	if want := "[\"echo\",\"a b\",\"c\"]\n"; string(got) != want {
		t.Fatalf("Generate = %q, want %q (stderr must not leak into the fixture)", got, want)
	}
}

func TestGenerateFailureReportsStderr(t *testing.T) {
	requireTsx(t)
	r := &recorder{TB: t}
	run(func() { Generate(r, selftest, "fail", "the generator said so") })
	if !strings.Contains(r.fatal, "the generator said so") || !strings.Contains(r.fatal, "exit status 3") {
		t.Fatalf("a failing generator must fail with its exit status and stderr, got %q (skipped %q)", r.fatal, r.skipped)
	}
}

func TestGenerateWithoutTsx(t *testing.T) {
	root := t.TempDir()
	t.Run("fails under CI", func(t *testing.T) {
		t.Setenv("CI", "true")
		r := &recorder{TB: t}
		run(func() { generate(r, root, selftest, nil) })
		if !strings.Contains(r.fatal, "tsx is missing") || r.skipped != "" {
			t.Fatalf("under CI a missing tsx must fail, got fatal %q skipped %q", r.fatal, r.skipped)
		}
	})
	t.Run("skips locally", func(t *testing.T) {
		t.Setenv("CI", "")
		r := &recorder{TB: t}
		run(func() { generate(r, root, selftest, nil) })
		if r.skipped == "" || r.fatal != "" {
			t.Fatalf("locally a missing tsx must skip, got fatal %q skipped %q", r.fatal, r.skipped)
		}
	})
}
