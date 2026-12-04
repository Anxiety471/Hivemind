// Package buildid follows the deployed web build's id file.
//
// The web build writes `build-id` (14 digits, the UTC build time) and every API response names
// it in X-Rakazo-Build. A process that reads the file once at start serves a stale id after the
// next web build rewrites the file under it, and the two APIs (TypeScript and this gateway) then
// disagree for every request until each is restarted. Reader follows the file instead, with the
// rules apps/api/src/http/client-build.ts follows too:
//
//   - the id the process starts with is adopted whatever the file's age (a deploy builds, then
//     restarts);
//   - a later id is adopted only once the file has been unchanged for the settle time: the build
//     emits it while it is still writing the assets the web server serves, and an id announced
//     early sends a tab to a half-written dist. The file's age is measured from the later of its
//     modification and status-change times: a deploy that copies dist keeps the build's old
//     mtimes (cp -p, rsync -a, tar), but cannot keep ctime, which is when the copy landed. A
//     file stamped in the future (a skewed build host) therefore waits until the clock reaches it
//     plus the settle time, which is the safe direction;
//   - a change is a different modification time, inode or size, so an atomic rename (new inode)
//     and an in-place rewrite are both seen even when the new id is the same length;
//   - an unreadable, empty, torn or malformed file never replaces the id: the last good one
//     stays, and the next poll tries again.
package buildid

import (
	"log/slog"
	"os"
	"strings"
	"sync"
	"time"
)

// Settle is how long the file must have been unchanged before a new id is adopted.
const Settle = 5 * time.Second

// Parse returns the id in a file's contents: 14 ASCII digits, surrounding whitespace ignored.
func Parse(body []byte) (string, bool) {
	value := strings.TrimSpace(string(body))
	if len(value) != 14 {
		return "", false
	}
	for _, char := range value {
		if char < '0' || char > '9' {
			return "", false
		}
	}
	return value, true
}

// identity is what tells one version of the file from another.
type identity struct {
	modified time.Time
	inode    uint64
	size     int64
}

func identityOf(info os.FileInfo) identity {
	return identity{modified: info.ModTime(), inode: inodeOf(info), size: info.Size()}
}

// Reader follows one file. Poll is called from one goroutine at a time (it holds a lock); Current
// may be called from any.
type Reader struct {
	path   string
	settle time.Duration
	now    func() time.Time

	// afterRead, when set (tests only), runs between reading the file and checking it again.
	afterRead func()
	// mtimeOnly (tests only) measures the file's age from mtime alone, so a test can place the
	// settle boundary exactly; production also counts ctime.
	mtimeOnly bool

	mu      sync.Mutex
	adopted identity
	seen    bool
	current string
}

// New reads path once and adopts its id whatever the file's age; a missing or malformed file
// leaves the id empty (no header), as before. now is time.Now unless a test replaces it.
func New(path string, settle time.Duration, now func() time.Time) *Reader {
	if now == nil {
		now = time.Now
	}
	r := &Reader{path: path, settle: settle, now: now}
	if path == "" {
		return r
	}
	info, err := os.Stat(path)
	if err != nil {
		return r
	}
	body, err := os.ReadFile(path)
	if err != nil {
		return r
	}
	if id, ok := Parse(body); ok {
		r.current, r.adopted, r.seen = id, identityOf(info), true
	}
	return r
}

// changedAt is when the file last changed: the later of its mtime and ctime.
func (r *Reader) changedAt(info os.FileInfo) time.Time {
	changed := info.ModTime()
	if r.mtimeOnly {
		return changed
	}
	if status := statusChangeOf(info); status.After(changed) {
		return status
	}
	return changed
}

// Current is the id in force.
func (r *Reader) Current() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.current
}

// Poll looks at the file once and reports the id in force and whether this call changed it.
func (r *Reader) Poll() (id string, changed bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.path == "" {
		return r.current, false
	}
	info, err := os.Stat(r.path)
	if err != nil {
		return r.current, false // gone mid-rebuild: keep the last good id
	}
	version := identityOf(info)
	if r.seen && version == r.adopted {
		return r.current, false
	}
	if r.now().Sub(r.changedAt(info)) < r.settle {
		return r.current, false // still being written, or just written: wait
	}
	body, err := os.ReadFile(r.path)
	if err != nil {
		return r.current, false
	}
	if r.afterRead != nil {
		r.afterRead()
	}
	// A file that changed while it was read is a torn read, whatever it parses to.
	after, err := os.Stat(r.path)
	if err != nil || identityOf(after) != version {
		return r.current, false
	}
	next, ok := Parse(body)
	if !ok {
		return r.current, false // empty, torn or malformed: keep the last good id and retry
	}
	r.adopted, r.seen = version, true
	if next == r.current {
		return r.current, false
	}
	r.current = next
	return r.current, true
}

// Follow polls the reader every interval until stop is called, handing each id it adopts to
// apply. stop waits for an in-flight poll to finish.
func Follow(reader *Reader, interval time.Duration, apply func(string), logger *slog.Logger) (stop func()) {
	done, finished := make(chan struct{}), make(chan struct{})
	go func() {
		defer close(finished)
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-done:
				return
			case <-ticker.C:
				if id, changed := reader.Poll(); changed {
					apply(id)
					logger.Info("web build id changed", "build", id)
				}
			}
		}
	}()
	var once sync.Once
	return func() {
		once.Do(func() { close(done) })
		<-finished
	}
}
