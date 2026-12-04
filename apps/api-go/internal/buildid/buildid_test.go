package buildid

import (
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

const (
	idOld = "20261203190456"
	idNew = "20261205101112"
)

var base = time.Date(2026, 12, 5, 12, 0, 0, 0, time.UTC)

// clock is a settable time source.
type clock struct{ t time.Time }

func (c *clock) now() time.Time { return c.t }

// write puts body in path and stamps its modification time.
func write(t *testing.T, path, body string, modified time.Time) {
	t.Helper()
	if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(path, modified, modified); err != nil {
		t.Fatal(err)
	}
}

// newAged follows path with the file's age taken from mtime alone, so a test places the settle
// boundary exactly; the tests of the ctime rule use New directly.
func newAged(path string, clk *clock) *Reader {
	reader := New(path, Settle, clk.now)
	reader.mtimeOnly = true
	return reader
}

func fixture(t *testing.T, body string, age time.Duration) (string, *clock) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "build-id")
	write(t, path, body, base.Add(-age))
	return path, &clock{t: base}
}

func TestParse(t *testing.T) {
	for _, c := range []struct {
		in   string
		want string
		ok   bool
	}{
		{idOld + "\n", idOld, true},
		{"  " + idOld + " \n", idOld, true},
		{"", "", false},
		{"\n", "", false},
		{"2026120319045", "", false},
		{"202612031904567", "", false},
		{"2026120319045x", "", false},
		{"٢٠٢٦١٢٠٣١٩٠٤٥٦", "", false},
		{"not-a-build", "", false},
	} {
		got, ok := Parse([]byte(c.in))
		if got != c.want || ok != c.ok {
			t.Errorf("Parse(%q) = %q, %v; want %q, %v", c.in, got, ok, c.want, c.ok)
		}
	}
}

func TestStartupAdoptsTheFileWhateverItsAge(t *testing.T) {
	path, clk := fixture(t, idOld+"\n", time.Second) // written a second ago: a deploy builds, then restarts
	if got := New(path, Settle, clk.now).Current(); got != idOld {
		t.Fatalf("Current = %q, want %q", got, idOld)
	}
	for name, p := range map[string]string{"no path": "", "missing file": filepath.Join(t.TempDir(), "absent")} {
		if got := New(p, Settle, clk.now).Current(); got != "" {
			t.Errorf("%s: Current = %q, want none", name, got)
		}
	}
	bad, _ := fixture(t, "not-a-build", time.Hour)
	if got := New(bad, Settle, clk.now).Current(); got != "" {
		t.Errorf("malformed file: Current = %q, want none", got)
	}
}

func TestANewIDIsAdoptedOnlyOnceTheFileHasSettled(t *testing.T) {
	path, clk := fixture(t, idOld+"\n", time.Hour)
	reader := newAged(path, clk)

	write(t, path, idNew+"\n", clk.t.Add(-time.Second)) // the build is still writing its assets
	if id, changed := reader.Poll(); changed || id != idOld {
		t.Fatalf("a one-second-old file was adopted: %q, %v", id, changed)
	}
	clk.t = clk.t.Add(Settle - time.Second - time.Millisecond) // 4.999s old
	if id, changed := reader.Poll(); changed || id != idOld {
		t.Fatalf("a file just inside the settle time was adopted: %q, %v", id, changed)
	}
	clk.t = clk.t.Add(time.Millisecond) // exactly the settle time
	if id, changed := reader.Poll(); !changed || id != idNew {
		t.Fatalf("a settled file was not adopted: %q, %v", id, changed)
	}
	if id, changed := reader.Poll(); changed || id != idNew || reader.Current() != idNew {
		t.Fatalf("an unchanged file reported a change: %q, %v", id, changed)
	}
}

func TestAnEmptyTornOrMalformedFileKeepsTheLastGoodID(t *testing.T) {
	path, clk := fixture(t, idOld+"\n", time.Hour)
	reader := newAged(path, clk)
	for i, body := range []string{"", "\n", "2026120", "20261205101", "not-a-build", idNew + "garbage"} {
		write(t, path, body, clk.t.Add(-time.Hour-time.Duration(i+1)*time.Minute))
		if id, changed := reader.Poll(); changed || id != idOld || reader.Current() != idOld {
			t.Fatalf("body %q replaced the id: %q, %v", body, id, changed)
		}
	}
	// The bad content was not recorded as seen: the good content that follows is adopted.
	write(t, path, idNew+"\n", clk.t.Add(-2*time.Hour))
	if id, changed := reader.Poll(); !changed || id != idNew {
		t.Fatalf("the repaired file was not adopted: %q, %v", id, changed)
	}
}

func TestAMissingFileKeepsTheIDAndAnAppearingFileIsAdopted(t *testing.T) {
	path, clk := fixture(t, idOld+"\n", time.Hour)
	reader := newAged(path, clk)
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if id, changed := reader.Poll(); changed || id != idOld {
		t.Fatalf("a deleted file changed the id: %q, %v", id, changed)
	}
	write(t, path, idNew+"\n", clk.t.Add(-2*time.Hour)) // a new file can reuse the old inode
	if id, changed := reader.Poll(); !changed || id != idNew {
		t.Fatalf("the file that came back was not adopted: %q, %v", id, changed)
	}

	// A process that started with no file picks the first one up.
	late := filepath.Join(t.TempDir(), "build-id")
	reader = newAged(late, clk)
	if reader.Current() != "" {
		t.Fatal("an absent file gave an id")
	}
	write(t, late, idOld+"\n", clk.t.Add(-time.Hour))
	if id, changed := reader.Poll(); !changed || id != idOld {
		t.Fatalf("a first file was not adopted: %q, %v", id, changed)
	}
}

// An atomic rename (the new file has another inode) is a change even when the modification time
// and the size are the same as before.
func TestAReplacedFileIsSeenByItsInode(t *testing.T) {
	path, clk := fixture(t, idOld+"\n", time.Hour)
	reader := newAged(path, clk)
	stamp := clk.t.Add(-time.Hour)
	staged := path + ".next"
	write(t, staged, idNew+"\n", stamp) // same mtime, same size
	if err := os.Rename(staged, path); err != nil {
		t.Fatal(err)
	}
	if id, changed := reader.Poll(); !changed || id != idNew {
		t.Fatalf("a renamed-over file was not seen: %q, %v", id, changed)
	}
}

// The same id rewritten (a rebuild of the same second) moves the identity but not the id.
func TestARewriteOfTheSameIDIsNotAChange(t *testing.T) {
	path, clk := fixture(t, idOld+"\n", time.Hour)
	reader := newAged(path, clk)
	write(t, path, idOld+"\n", clk.t.Add(-30*time.Minute))
	if id, changed := reader.Poll(); changed || id != idOld {
		t.Fatalf("got %q, %v", id, changed)
	}
}

func TestFollowAppliesAdoptedIDsUntilStopped(t *testing.T) {
	path := filepath.Join(t.TempDir(), "build-id")
	write(t, path, idOld+"\n", time.Now().Add(-time.Hour))
	reader := New(path, Settle, nil)
	reader.mtimeOnly = true // the file is stamped an hour old; its ctime is the write just now

	var mu sync.Mutex
	var applied []string
	stop := Follow(reader, 5*time.Millisecond, func(id string) {
		mu.Lock()
		applied = append(applied, id)
		mu.Unlock()
	}, slog.New(slog.NewJSONHandler(io.Discard, nil)))
	write(t, path, idNew+"\n", time.Now().Add(-time.Hour))
	deadline := time.Now().Add(5 * time.Second)
	for {
		mu.Lock()
		n := len(applied)
		mu.Unlock()
		if n > 0 || time.Now().After(deadline) {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	stop()
	stop() // idempotent
	mu.Lock()
	defer mu.Unlock()
	if len(applied) != 1 || applied[0] != idNew {
		t.Fatalf("applied = %v, want exactly [%s]", applied, idNew)
	}
}

func TestPollAndCurrentAreSafeTogether(t *testing.T) {
	path, clk := fixture(t, idOld+"\n", time.Hour)
	reader := newAged(path, clk)
	var group sync.WaitGroup
	for i := 0; i < 4; i++ {
		group.Add(2)
		go func() {
			defer group.Done()
			for j := 0; j < 200; j++ {
				if id := reader.Current(); id != idOld && id != idNew {
					t.Errorf("Current = %q", id)
				}
			}
		}()
		go func() {
			defer group.Done()
			for j := 0; j < 50; j++ {
				reader.Poll()
			}
		}()
	}
	write(t, path, idNew+"\n", clk.t.Add(-time.Hour))
	group.Wait()
}

// A file rewritten while it is being read is a torn read: nothing is adopted from it, and the
// rewritten file is adopted by the poll that finds it unchanged.
func TestAFileChangedDuringTheReadIsNotAdopted(t *testing.T) {
	path, clk := fixture(t, idOld+"\n", time.Hour)
	reader := newAged(path, clk)
	write(t, path, idNew+"\n", clk.t.Add(-2*time.Hour))
	rewritten := false
	reader.afterRead = func() {
		if !rewritten {
			rewritten = true
			write(t, path, "2026", clk.t.Add(-3*time.Hour)) // the writer is mid-way through the next version
		}
	}
	if id, changed := reader.Poll(); changed || id != idOld {
		t.Fatalf("a torn read was adopted: %q, %v", id, changed)
	}
	write(t, path, idNew+"\n", clk.t.Add(-4*time.Hour))
	if id, changed := reader.Poll(); !changed || id != idNew {
		t.Fatalf("the finished file was not adopted: %q, %v", id, changed)
	}
}

// The deploy copies dist with the build's mtimes preserved (cp -p, rsync -a, tar): the new file is
// an hour old by mtime and written just now by ctime. The settle counts from the write.
func TestACopyThatKeepsOldMtimesStillSettles(t *testing.T) {
	for name, install := range map[string]func(t *testing.T, path string, stamp time.Time){
		"rename over": func(t *testing.T, path string, stamp time.Time) {
			staged := path + ".next"
			write(t, staged, idNew+"\n", stamp)
			if err := os.Rename(staged, path); err != nil {
				t.Fatal(err)
			}
		},
		"rewrite in place": func(t *testing.T, path string, stamp time.Time) { write(t, path, idNew+"\n", stamp) },
		"remove and copy": func(t *testing.T, path string, stamp time.Time) {
			if err := os.Remove(path); err != nil {
				t.Fatal(err)
			}
			write(t, path, idNew+"\n", stamp)
		},
	} {
		t.Run(name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "build-id")
			write(t, path, idOld+"\n", time.Now().Add(-2*time.Hour))
			clk := &clock{t: time.Now()}
			reader := New(path, Settle, clk.now) // the real rule: mtime and ctime
			install(t, path, time.Now().Add(-time.Hour))
			clk.t = time.Now()
			if id, changed := reader.Poll(); changed || id != idOld {
				t.Fatalf("a copy with old mtimes was adopted at once: %q, %v", id, changed)
			}
			clk.t = time.Now().Add(Settle - time.Second)
			if id, changed := reader.Poll(); changed || id != idOld {
				t.Fatalf("a copy was adopted inside the settle time: %q, %v", id, changed)
			}
			clk.t = time.Now().Add(Settle + time.Second)
			if id, changed := reader.Poll(); !changed || id != idNew {
				t.Fatalf("a settled copy was not adopted: %q, %v", id, changed)
			}
		})
	}
}

// A file stamped in the future (a build host with a fast clock) waits until the clock reaches it,
// plus the settle time. That is the safe direction, and it is bounded by the skew.
func TestAFutureMtimeWaitsForTheClock(t *testing.T) {
	path, clk := fixture(t, idOld+"\n", time.Hour)
	reader := newAged(path, clk)
	write(t, path, idNew+"\n", clk.t.Add(time.Hour))
	clk.t = clk.t.Add(time.Second)
	if id, changed := reader.Poll(); changed || id != idOld {
		t.Fatalf("a file from the future was adopted: %q, %v", id, changed)
	}
	clk.t = clk.t.Add(time.Hour + Settle - 2*time.Second) // 1s short of mtime + settle
	if id, changed := reader.Poll(); changed || id != idOld {
		t.Fatalf("adopted before the clock passed mtime + settle: %q, %v", id, changed)
	}
	clk.t = clk.t.Add(time.Second)
	if id, changed := reader.Poll(); !changed || id != idNew {
		t.Fatalf("not adopted once the clock passed mtime + settle: %q, %v", id, changed)
	}
}

func TestAnUnreadableFileKeepsTheIDUntilItCanBeRead(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root reads a mode-000 file")
	}
	path, clk := fixture(t, idOld+"\n", time.Hour)
	reader := newAged(path, clk)
	write(t, path, idNew+"\n", clk.t.Add(-2*time.Hour))
	if err := os.Chmod(path, 0); err != nil {
		t.Fatal(err)
	}
	if id, changed := reader.Poll(); changed || id != idOld || reader.Current() != idOld {
		t.Fatalf("an unreadable file changed the id: %q, %v", id, changed)
	}
	if err := os.Chmod(path, 0o644); err != nil {
		t.Fatal(err)
	}
	if id, changed := reader.Poll(); !changed || id != idNew {
		t.Fatalf("the readable file was not adopted: %q, %v", id, changed)
	}
}

// stop returns only after a poll that is already reading the file has finished and applied its
// result, so the caller can tear down what apply feeds.
func TestStopWaitsForAPollInFlight(t *testing.T) {
	path, clk := fixture(t, idOld+"\n", time.Hour)
	reader := newAged(path, clk)
	write(t, path, idNew+"\n", clk.t.Add(-2*time.Hour))
	reading, release := make(chan struct{}), make(chan struct{})
	reader.afterRead = func() {
		close(reading)
		<-release
	}
	var applied sync.WaitGroup
	applied.Add(1)
	stop := Follow(reader, time.Millisecond, func(string) { applied.Done() }, slog.New(slog.NewJSONHandler(io.Discard, nil)))
	select {
	case <-reading:
	case <-time.After(5 * time.Second):
		t.Fatal("the poll never started")
	}
	stopped := make(chan struct{})
	go func() { stop(); close(stopped) }()
	select {
	case <-stopped:
		t.Fatal("stop returned while a poll was in flight")
	case <-time.After(100 * time.Millisecond):
	}
	close(release)
	select {
	case <-stopped:
	case <-time.After(5 * time.Second):
		t.Fatal("stop did not return after the poll finished")
	}
	applied.Wait() // the in-flight poll applied its id before stop returned
}

// cmd/gateway builds its reader as buildid.New(path, buildid.Settle, nil). mtimeOnly is
// unexported, so no other package can switch the ctime rule off; this runs that exact
// construction (real clock, production settle) on a copy that kept an old mtime and shows the
// settle holds it.
func TestTheGatewayConstructionSettlesByCtime(t *testing.T) {
	if Settle != 5*time.Second {
		t.Fatalf("Settle = %v, want 5s", Settle)
	}
	path := filepath.Join(t.TempDir(), "build-id")
	write(t, path, idOld+"\n", time.Now().Add(-2*time.Hour))
	reader := New(path, Settle, nil)
	if reader.mtimeOnly {
		t.Fatal("the gateway's reader ignores ctime")
	}
	staged := path + ".next"
	write(t, staged, idNew+"\n", time.Now().Add(-time.Hour)) // a copy that kept the build's mtime
	if err := os.Rename(staged, path); err != nil {
		t.Fatal(err)
	}
	if id, changed := reader.Poll(); changed || id != idOld {
		t.Fatalf("a just-copied file was adopted on the real clock: %q, %v", id, changed)
	}
}
