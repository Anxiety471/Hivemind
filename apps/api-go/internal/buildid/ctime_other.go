//go:build !linux

package buildid

import (
	"os"
	"time"
)

// statusChangeOf is unavailable here: the age falls back to mtime.
func statusChangeOf(os.FileInfo) time.Time { return time.Time{} }
