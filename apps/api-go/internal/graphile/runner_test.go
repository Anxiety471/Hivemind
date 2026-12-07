package graphile

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

func quietLogger() *slog.Logger { return slog.New(slog.NewTextHandler(io.Discard, nil)) }

// start runs a runner for one task and returns a stop function that cancels it
// and returns Run's result.
func start(t *testing.T, pool *pgxpool.Pool, name string, handler TaskFunc, mutate func(*Config)) (*Runner, func() error) {
	t.Helper()
	cfg := Config{
		Pool:         pool,
		Tasks:        map[string]TaskFunc{name: handler},
		Concurrency:  2,
		PollInterval: time.Hour, // only a notification can start a job quickly
		PoolID:       fmt.Sprintf("wq1-run-%d", time.Now().UnixNano()),
		Logger:       quietLogger(),
	}
	if mutate != nil {
		mutate(&cfg)
	}
	runner, err := New(cfg)
	if err != nil {
		t.Fatalf("new runner: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- runner.Run(ctx) }()
	var once sync.Once
	var result error
	stop := func() error {
		once.Do(func() {
			cancel()
			select {
			case result = <-done:
			case <-time.After(20 * time.Second):
				t.Error("runner did not stop")
			}
		})
		return result
	}
	t.Cleanup(func() { _ = stop() })
	return runner, stop
}

func eventually(t *testing.T, what string, within time.Duration, condition func() bool) {
	t.Helper()
	deadline := time.Now().Add(within)
	for time.Now().Before(deadline) {
		if condition() {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", what)
}

func countJobs(t *testing.T, pool *pgxpool.Pool, name string) int {
	t.Helper()
	var n int
	if err := pool.QueryRow(context.Background(), `select count(*) from graphile_worker._private_jobs j
		join graphile_worker._private_tasks k on k.id = j.task_id where k.identifier = $1`, name).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func TestRunnerStartsAJobOnNotificationNotPoll(t *testing.T) {
	pool := testPool(t)
	name := task(t, pool)
	var ran atomic.Int32
	start(t, pool, name, func(context.Context, *Job) error { ran.Add(1); return nil }, nil)
	time.Sleep(300 * time.Millisecond) // let LISTEN settle; the poll interval is an hour
	addJob(t, pool, name, `{}`, jobOptions{})
	eventually(t, "the job to run on jobs:insert", 5*time.Second, func() bool { return ran.Load() == 1 })
	eventually(t, "the finished job to be deleted", 5*time.Second, func() bool { return countJobs(t, pool, name) == 0 })
}

func TestRunnerRunsJobsConcurrentlyUpToTheLimit(t *testing.T) {
	pool := testPool(t)
	name := task(t, pool)
	var running, peak atomic.Int32
	release := make(chan struct{})
	start(t, pool, name, func(context.Context, *Job) error {
		now := running.Add(1)
		for {
			old := peak.Load()
			if now <= old || peak.CompareAndSwap(old, now) {
				break
			}
		}
		<-release
		running.Add(-1)
		return nil
	}, func(c *Config) { c.Concurrency = 3 })
	time.Sleep(300 * time.Millisecond)
	for range 6 {
		addJob(t, pool, name, `{}`, jobOptions{})
	}
	eventually(t, "three jobs in flight", 5*time.Second, func() bool { return running.Load() == 3 })
	time.Sleep(200 * time.Millisecond)
	if peak.Load() != 3 {
		t.Fatalf("peak concurrency = %d, want 3", peak.Load())
	}
	close(release)
	eventually(t, "all jobs done", 10*time.Second, func() bool { return countJobs(t, pool, name) == 0 })
}

func TestRunnerFailsAnErrorAndAPanic(t *testing.T) {
	pool := testPool(t)
	name := task(t, pool)
	var calls atomic.Int32
	start(t, pool, name, func(context.Context, *Job) error {
		if calls.Add(1) == 1 {
			return errors.New("it broke")
		}
		panic("kaboom")
	}, nil)
	time.Sleep(300 * time.Millisecond)
	addJob(t, pool, name, `{"n":1}`, jobOptions{})
	addJob(t, pool, name, `{"n":2}`, jobOptions{})
	eventually(t, "both jobs to fail", 5*time.Second, func() bool {
		var n int
		_ = pool.QueryRow(context.Background(), `select count(*) from graphile_worker._private_jobs j
			join graphile_worker._private_tasks k on k.id = j.task_id
			where k.identifier = $1 and j.last_error is not null and j.locked_by is null and j.attempts = 1`, name).Scan(&n)
		return n == 2
	})
	rows, err := pool.Query(context.Background(), `select last_error from graphile_worker._private_jobs j
		join graphile_worker._private_tasks k on k.id = j.task_id where k.identifier = $1 order by last_error`, name)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var errs []string
	for rows.Next() {
		var e string
		_ = rows.Scan(&e)
		errs = append(errs, e)
	}
	if fmt.Sprint(errs) != "[it broke task panicked: kaboom]" {
		t.Fatalf("last_error values = %v", errs)
	}
}

func TestRunnerRetryLaterAndReturn(t *testing.T) {
	pool := testPool(t)
	name := task(t, pool)
	start(t, pool, name, func(_ context.Context, job *Job) error {
		switch string(job.Payload) {
		case `{"k":"later"}`:
			return &RetryLaterError{Delay: 2 * time.Minute, Err: errors.New("429")}
		default:
			return &ReturnError{Delay: time.Minute, Reason: "not mine"}
		}
	}, nil)
	time.Sleep(300 * time.Millisecond)
	addJob(t, pool, name, `{"k":"later"}`, jobOptions{})
	addJob(t, pool, name, `{"k":"return"}`, jobOptions{})
	type outcome struct {
		attempts int16
		lastErr  *string
		secs     float64
	}
	read := func(payload string) (outcome, bool) {
		var o outcome
		err := pool.QueryRow(context.Background(), `select attempts, last_error, extract(epoch from (run_at - now()))::float8
			from graphile_worker._private_jobs j join graphile_worker._private_tasks k on k.id = j.task_id
			where k.identifier = $1 and j.payload::text = $2 and j.locked_by is null and j.run_at > now() + interval '30 seconds'`, name, payload).
			Scan(&o.attempts, &o.lastErr, &o.secs)
		return o, err == nil
	}
	eventually(t, "both jobs settled", 5*time.Second, func() bool {
		_, a := read(`{"k":"later"}`)
		_, b := read(`{"k":"return"}`)
		return a && b
	})
	later, _ := read(`{"k":"later"}`)
	if later.attempts != 1 || later.lastErr == nil || *later.lastErr != "429" || math.Abs(later.secs-(120+math.E)) > 3 {
		t.Fatalf("retry-later job = %+v, want attempt 1, error 429, due in about %.0fs", later, 120+math.E)
	}
	returned, _ := read(`{"k":"return"}`)
	if returned.attempts != 0 || returned.lastErr != nil || math.Abs(returned.secs-60) > 3 {
		t.Fatalf("returned job = %+v, want no attempt, no error, due in about 60s", returned)
	}
}

func TestRunnerReportsAJobThatGaveUp(t *testing.T) {
	pool := testPool(t)
	name := task(t, pool)
	gaveUp := make(chan *Job, 1)
	start(t, pool, name, func(context.Context, *Job) error { return errors.New("always") }, func(c *Config) {
		c.OnGaveUp = func(job *Job, err error) {
			if err == nil {
				t.Error("gave up without an error")
			}
			gaveUp <- job
		}
	})
	time.Sleep(300 * time.Millisecond)
	addJob(t, pool, name, `{}`, jobOptions{maxAttempts: 1})
	select {
	case job := <-gaveUp:
		if job.Attempts != 1 || job.MaxAttempts != 1 {
			t.Fatalf("gave up job = %+v", job)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("OnGaveUp was not called for the last failed attempt")
	}
}

func TestRunnerDrainsRunningJobsOnStop(t *testing.T) {
	pool := testPool(t)
	name := task(t, pool)
	entered := make(chan struct{})
	finish := make(chan struct{})
	_, stop := start(t, pool, name, func(context.Context, *Job) error {
		close(entered)
		<-finish
		return nil
	}, func(c *Config) { c.ShutdownGrace = 10 * time.Second })
	time.Sleep(300 * time.Millisecond)
	addJob(t, pool, name, `{}`, jobOptions{})
	<-entered
	stopped := make(chan error, 1)
	go func() { stopped <- stop() }()
	select {
	case <-stopped:
		t.Fatal("Run returned while a job was still running inside the grace period")
	case <-time.After(300 * time.Millisecond):
	}
	close(finish)
	select {
	case err := <-stopped:
		if err != nil {
			t.Fatalf("Run = %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Run did not return after the job finished")
	}
	if n := countJobs(t, pool, name); n != 0 {
		t.Fatalf("the job that finished during the drain was not completed (%d rows left)", n)
	}
}

func TestRunnerReleasesAJobThatIgnoresShutdown(t *testing.T) {
	pool := testPool(t)
	name := task(t, pool)
	entered := make(chan struct{})
	unblock := make(chan struct{})
	finished := make(chan struct{})
	_, stop := start(t, pool, name, func(context.Context, *Job) error {
		close(entered)
		<-unblock // ignores ctx on purpose
		close(finished)
		return nil
	}, func(c *Config) {
		c.ShutdownGrace = 100 * time.Millisecond
		c.AbortGrace = 100 * time.Millisecond
	})
	time.Sleep(300 * time.Millisecond)
	addJob(t, pool, name, `{}`, jobOptions{})
	<-entered
	if err := stop(); err != nil {
		t.Fatalf("Run = %v", err)
	}
	var lockedBy *string
	var lastErr *string
	var attempts int16
	if err := pool.QueryRow(context.Background(), `select locked_by, last_error, attempts from graphile_worker._private_jobs j
		join graphile_worker._private_tasks k on k.id = j.task_id where k.identifier = $1`, name).Scan(&lockedBy, &lastErr, &attempts); err != nil {
		t.Fatalf("the job must remain, failed: %v", err)
	}
	if lockedBy != nil || lastErr == nil || *lastErr != "Forced worker shutdown" || attempts != 1 {
		t.Fatalf("released job: locked_by=%v last_error=%v attempts=%d", lockedBy, lastErr, attempts)
	}
	// The handler returns later; it must not delete a job this process no longer holds.
	close(unblock)
	<-finished
	time.Sleep(300 * time.Millisecond)
	if n := countJobs(t, pool, name); n != 1 {
		t.Fatalf("an abandoned handler deleted the job (%d rows)", n)
	}
}

func TestRunnerCancelsJobContextsAfterTheGrace(t *testing.T) {
	pool := testPool(t)
	name := task(t, pool)
	entered := make(chan struct{})
	_, stop := start(t, pool, name, func(ctx context.Context, _ *Job) error {
		close(entered)
		<-ctx.Done()
		return ctx.Err()
	}, func(c *Config) { c.ShutdownGrace = 100 * time.Millisecond })
	time.Sleep(300 * time.Millisecond)
	addJob(t, pool, name, `{}`, jobOptions{})
	<-entered
	if err := stop(); err != nil {
		t.Fatalf("Run = %v", err)
	}
	var lockedBy *string
	var lastErr *string
	if err := pool.QueryRow(context.Background(), `select locked_by, last_error from graphile_worker._private_jobs j
		join graphile_worker._private_tasks k on k.id = j.task_id where k.identifier = $1`, name).Scan(&lockedBy, &lastErr); err != nil {
		t.Fatal(err)
	}
	if lockedBy != nil || lastErr == nil || *lastErr != "context canceled" {
		t.Fatalf("a handler that honoured cancellation: locked_by=%v last_error=%v", lockedBy, lastErr)
	}
}

func TestRunnerRefusesBadConfiguration(t *testing.T) {
	pool := testPool(t)
	for name, cfg := range map[string]Config{
		"no pool":  {Tasks: map[string]TaskFunc{"x": nil}, PoolID: "p"},
		"no tasks": {Pool: pool, PoolID: "p"},
		"no id":    {Pool: pool, Tasks: map[string]TaskFunc{"x": nil}},
	} {
		if _, err := New(cfg); err == nil {
			t.Errorf("%s: want an error", name)
		}
	}
}

func TestNotificationPayloads(t *testing.T) {
	for payload, want := range map[string]int{`{"count":3}`: 3, `{"count":0}`: 0, ``: 1, `nope`: 1, `{}`: 1} {
		if got := insertCount(payload); got != want {
			t.Errorf("insertCount(%q) = %d, want %d", payload, got, want)
		}
	}
	if !breaking(`{"breaking":true,"migrationNumber":21}`) || breaking(`{"breaking":false}`) || breaking(`x`) {
		t.Error("breaking misread a worker:migrate payload")
	}
}

// The claim's context must ignore the runner's cancellation: only its own 30 s bound may end it.
func TestClaimContextIgnoresTheRunnerStopping(t *testing.T) {
	stopped, cancel := context.WithCancel(context.Background())
	cancel()
	claim, release := claimContext(stopped)
	defer release()
	if err := claim.Err(); err != nil {
		t.Fatalf("claim context err = %v; a claim must not be cancelled by the runner stopping", err)
	}
	if _, ok := claim.Deadline(); !ok {
		t.Fatal("claim context has no deadline")
	}
}

// giveBack returns a job that was claimed while the runner was already stopping: attempt given
// back, unlocked, due now.
func TestGiveBackReturnsTheJobUntouched(t *testing.T) {
	pool := testPool(t)
	name := task(t, pool)
	addJob(t, pool, name, `{"n":1}`, jobOptions{})
	runner, err := New(Config{
		Pool: pool, Tasks: map[string]TaskFunc{name: func(context.Context, *Job) error { return nil }},
		Concurrency: 1, PollInterval: 20 * time.Millisecond, PoolID: "rakazo-go-worker-giveback", Logger: quietLogger(),
	})
	if err != nil {
		t.Fatal(err)
	}
	ids, err := runner.queue.EnsureTasks(context.Background(), []string{name})
	if err != nil {
		t.Fatal(err)
	}
	byID := map[int32]string{}
	taskIDs := make([]int32, 0, len(ids))
	for id := range ids {
		byID[id] = name
		taskIDs = append(taskIDs, id)
	}
	job, err := runner.queue.Claim(context.Background(), taskIDs, byID)
	if err != nil || job == nil {
		t.Fatalf("claim = %v, %v", job, err)
	}
	runner.giveBack(job)
	var lockedBy *string
	var attempts int
	var runAt time.Time
	if err := pool.QueryRow(context.Background(), `select locked_by, attempts, run_at from graphile_worker._private_jobs where id = $1`, job.ID).Scan(&lockedBy, &attempts, &runAt); err != nil {
		t.Fatal(err)
	}
	if lockedBy != nil || attempts != 0 || runAt.Before(time.Now().Add(-time.Minute)) {
		t.Fatalf("job = locked_by %v, attempts %d, run_at %v; give-back returns it unlocked, attempt given back, due now", lockedBy, attempts, runAt)
	}
}

// A terminal write that keeps failing stops the runner (graphile's "committing seppuku"): carrying
// on would leave the job locked until the sweep while the queue is untrustworthy. It is retried
// first, so a momentary failure does not take the process down.
func TestRunnerRetriesATerminalWriteThenStops(t *testing.T) {
	pool := testPool(t)
	name := task(t, pool)
	addJob(t, pool, name, `{"n":1}`, jobOptions{})
	runner, err := New(Config{
		Pool: pool, Concurrency: 1, PollInterval: 20 * time.Millisecond,
		PoolID: "rakazo-go-worker-writefail", Logger: quietLogger(), ShutdownGrace: 2 * time.Second,
		Tasks: map[string]TaskFunc{name: func(context.Context, *Job) error {
			pool.Close() // every terminal write from here on fails
			return nil
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	started := time.Now()
	err = runner.Run(ctx)
	elapsed := time.Since(started)
	if err == nil {
		t.Fatal("Run = nil; a runner that cannot commit a terminal write must stop with the error")
	}
	if elapsed < 1200*time.Millisecond {
		t.Fatalf("Run gave up after %v; the write must be retried before the runner stops", elapsed)
	}
	if elapsed > 10*time.Second {
		t.Fatalf("Run took %v; the runner must stop rather than keep claiming", elapsed)
	}
}

// The periodic sweep runs: a lock older than four hours that appears after start is freed without
// restarting the process.
func TestRunnerSweepsStaleLocksWhileRunning(t *testing.T) {
	pool := testPool(t)
	name := task(t, pool)
	other := name + ".stale"
	defer func() {
		_, _ = pool.Exec(context.Background(), `delete from graphile_worker._private_jobs where task_id in (select id from graphile_worker._private_tasks where identifier = $1)`, other)
	}()
	addJob(t, pool, other, `{}`, jobOptions{})
	ctx, cancel := context.WithCancel(context.Background())
	runner, err := New(Config{
		Pool: pool, Concurrency: 1, PollInterval: 20 * time.Millisecond, PoolID: "rakazo-go-worker-sweep",
		Logger: quietLogger(), ResetLockedMin: 80 * time.Millisecond, ResetLockedMax: 120 * time.Millisecond,
		Tasks: map[string]TaskFunc{name: func(context.Context, *Job) error { return nil }},
	})
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- runner.Run(ctx) }()
	defer func() { cancel(); <-done }()
	time.Sleep(250 * time.Millisecond) // past the startup sweep
	var id int64
	if err := pool.QueryRow(ctx, `select id from graphile_worker._private_jobs where task_id = (select id from graphile_worker._private_tasks where identifier = $1)`, other).Scan(&id); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `update graphile_worker._private_jobs set locked_by = 'worker-gone', locked_at = now() - interval '5 hours' where id = $1`, id); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(4 * time.Second)
	for time.Now().Before(deadline) {
		var lockedBy *string
		if err := pool.QueryRow(ctx, `select locked_by from graphile_worker._private_jobs where id = $1`, id).Scan(&lockedBy); err != nil {
			t.Fatal(err)
		}
		if lockedBy == nil {
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatal("a five-hour-old lock was not freed: the periodic sweep does not run")
}

// A breaking worker:migrate announcement stops the runner: the queue's tables changed underneath it.
func TestRunnerStopsOnABreakingMigration(t *testing.T) {
	pool := testPool(t)
	name := task(t, pool)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	runner, err := New(Config{
		Pool: pool, Concurrency: 1, PollInterval: 20 * time.Millisecond, PoolID: "rakazo-go-worker-migrate",
		Logger: quietLogger(), ShutdownGrace: 2 * time.Second,
		Tasks: map[string]TaskFunc{name: func(context.Context, *Job) error { return nil }},
	})
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- runner.Run(ctx) }()
	time.Sleep(500 * time.Millisecond) // let LISTEN attach
	if _, err := pool.Exec(ctx, `select pg_notify('worker:migrate', '{"breaking":true}')`); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("Run = nil; a breaking migration must stop the runner with the reason")
		}
	case <-time.After(10 * time.Second):
		t.Fatal("the runner ignored a breaking worker:migrate announcement")
	}
}

// lineLog is a logger that keeps every record's message, so a test can see what a runner
// said (and did not say) without parsing text.
type lineLog struct {
	mu    sync.Mutex
	lines []string
}

func (l *lineLog) Handle(_ context.Context, record slog.Record) error {
	l.mu.Lock()
	l.lines = append(l.lines, record.Message)
	l.mu.Unlock()
	return nil
}
func (l *lineLog) Enabled(context.Context, slog.Level) bool { return true }
func (l *lineLog) WithAttrs([]slog.Attr) slog.Handler       { return l }
func (l *lineLog) WithGroup(string) slog.Handler            { return l }

func (l *lineLog) saw(message string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	for _, line := range l.lines {
		if line == message {
			return true
		}
	}
	return false
}

// A handler the runner has already given up on (forced release) is abandoned: when it returns it
// reports nothing and writes nothing, whether it succeeded or failed. The runner's own terminal
// guard (locked_by = this pool) would turn a late write into a harmless no-op, but it would also
// log a lost lock for a job the runner itself released, and that is what separates "abandoned"
// from "wrote and lost".
func TestAnAbandonedHandlerReportsAndWritesNothing(t *testing.T) {
	for _, outcome := range []struct {
		name string
		err  error
	}{{"success", nil}, {"failure", errors.New("late failure")}} {
		t.Run(outcome.name, func(t *testing.T) {
			pool := testPool(t)
			name := task(t, pool)
			entered := make(chan struct{})
			unblock := make(chan struct{})
			finished := make(chan struct{})
			log := &lineLog{}
			_, stop := start(t, pool, name, func(context.Context, *Job) error {
				close(entered)
				<-unblock
				defer close(finished)
				return outcome.err
			}, func(c *Config) {
				c.Logger = slog.New(log)
				c.ShutdownGrace = 100 * time.Millisecond
				c.AbortGrace = 100 * time.Millisecond
			})
			time.Sleep(300 * time.Millisecond)
			addJob(t, pool, name, `{}`, jobOptions{})
			<-entered
			if err := stop(); err != nil {
				t.Fatalf("Run = %v", err)
			}
			if !log.saw("graphile.job_released") {
				t.Fatal("the forced release did not run, so the test proves nothing")
			}
			close(unblock)
			<-finished
			time.Sleep(300 * time.Millisecond)
			for _, message := range []string{"graphile.lock_lost", "job.completed", "job.failed", "job.gave_up"} {
				if log.saw(message) {
					t.Fatalf("an abandoned handler reported %q", message)
				}
			}
		})
	}
}
