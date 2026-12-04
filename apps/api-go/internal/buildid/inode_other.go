//go:build !unix

package buildid

import "os"

func inodeOf(os.FileInfo) uint64 { return 0 }
