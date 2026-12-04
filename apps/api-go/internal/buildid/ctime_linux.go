//go:build linux

package buildid

import (
	"os"
	"syscall"
	"time"
)

// statusChangeOf is the file's ctime: when its inode last changed, which a copy cannot preserve.
func statusChangeOf(info os.FileInfo) time.Time {
	if stat, ok := info.Sys().(*syscall.Stat_t); ok {
		return time.Unix(int64(stat.Ctim.Sec), int64(stat.Ctim.Nsec))
	}
	return time.Time{}
}
