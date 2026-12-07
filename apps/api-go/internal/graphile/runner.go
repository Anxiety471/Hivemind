// Package graphile is a Go consumer for the graphile-worker 0.18.0 job queue the
// TypeScript worker uses.
//
// The queue lives in the application's own Postgres database (schema
// graphile_worker). A Go process and the TypeScript worker can claim from it at
// the same time because both use the library's own SQL: the claim is
// `for update skip locked`, a job is owned by whoever set `locked_by`, and a task
// belongs to whichever side lists its identifier. The ownership rule that keeps
// the two sides apart lives with the caller: give Config.Tasks only the
// identifiers this process owns.
package graphile

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"math/rand/v2"
	"runtime/debug"
	"sync"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// TaskFunc runs one job. A nil return completes (deletes) it; an error fails it
// and schedules graphile's exponential-backoff retry. ctx is cancelled when the
// runner gives up waiting for a shutdown drain.
type TaskFunc func(ctx context.Context, job *Job) error

// RetryLaterError is RetryJobLaterError (packages/adapter-kit/src/background-jobs.ts):
// fail the attempt, and try again no sooner than Delay.
type RetryLaterError struct {
	Delay time.Duration
	Err   error
}

func (e *RetryLaterError) Error() string {
	if e.Err != nil {
		return e.Err.Error()
	}
	return fmt.Sprintf("Retry no sooner than %dms", e.Delay.Milliseconds())
}

func (e *RetryLaterError) Unwrap() error { return e.Err }

// ReturnError gives the job back untouched: the attempt is not counted and the
// job is due again after Delay. A handler returns it when it must not act on the
// job, and it has written nothing.
type ReturnError struct {
	Delay  time.Duration
	Reason string
}

func (e *ReturnError) Error() string { return "job returned unhandled: " + e.Reason }

// Config is the runner's wiring.
type Config struct {
	Pool *pgxpool.Pool
	// Tasks are the identifiers this process owns. It must not be empty.
	Tasks map[string]TaskFunc
	// Concurrency is the number of jobs in flight at once; at least 1.
	Concurrency int
	// PollInterval is how long an idle worker waits before asking again; a
	// jobs:insert notification cuts the wait short. Graphile's default is 2s.
	PollInterval time.Duration
	// PoolID is written to locked_by; it must be unique among live processes.
	PoolID string
	Logger *slog.Logger
	// ShutdownGrace is how long Run lets running jobs finish after its context
	// is cancelled before it cancels their contexts. Zero means 30s.
	ShutdownGrace time.Duration
	// AbortGrace is how long Run waits, after cancelling the jobs' contexts,
	// before it fails the jobs still running. Zero means 5s (graphile's forceful
	// shutdown timeout).
	AbortGrace time.Duration
	// OnGaveUp is called when a failed attempt was the job's last, as
	// graphile's `job:failed` event is.
	OnGaveUp func(job *Job, err error)
	// ResetLockedMin and ResetLockedMax bound the stale-lock sweep's period;
	// graphile uses 8 to 10 minutes, which zero values mean.
	ResetLockedMin, ResetLockedMax time.Duration
}

// Runner claims and runs jobs until its context is cancelled.
type Runner struct {
	cfg   Config
	queue *Queue
	log   *slog.Logger

	taskIDs     []int32
	identifiers map[int32]string

	wake     chan struct{}
	stopping atomic.Bool

	mu     sync.Mutex
	active map[int64]*activeJob

	fatal   chan error
	started atomic.Bool
}

type activeJob struct {
	job       *Job
	cancel    context.CancelFunc
	abandoned atomic.Bool
}

// New checks the configuration and builds a runner.
func New(cfg Config) (*Runner, error) {
	if cfg.Pool == nil {
		return nil, errors.New("graphile: a pool is required")
	}
	if len(cfg.Tasks) == 0 {
		return nil, errors.New("graphile: no runnable tasks")
	}
	if cfg.PoolID == "" {
		return nil, errors.New("graphile: a pool id is required")
	}
	if cfg.Concurrency < 1 {
		cfg.Concurrency = 1
	}
	if cfg.PollInterval <= 0 {
		cfg.PollInterval = 2 * time.Second
	}
	if cfg.ShutdownGrace <= 0 {
		cfg.ShutdownGrace = 30 * time.Second
	}
	if cfg.AbortGrace <= 0 {
		cfg.AbortGrace = 5 * time.Second
	}
	if cfg.ResetLockedMin <= 0 || cfg.ResetLockedMax <= cfg.ResetLockedMin {
		cfg.ResetLockedMin, cfg.ResetLockedMax = 8*time.Minute, 10*time.Minute
	}
	if cfg.Logger == nil {
		cfg.Logger = slog.Default()
	}
	return &Runner{
		cfg:    cfg,
		queue:  NewQueue(cfg.Pool, cfg.PoolID),
		log:    cfg.Logger,
		wake:   make(chan struct{}, cfg.Concurrency),
		active: map[int64]*activeJob{},
		fatal:  make(chan error, 1),
	}, nil
}

// Queue exposes the SQL layer, for tests and tools.
func (r *Runner) Queue() *Queue { return r.queue }

// Active is the number of jobs running now.
func (r *Runner) Active() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.active)
}

// Run claims jobs until ctx is cancelled, then shuts down: it stops claiming,
// lets running jobs finish for ShutdownGrace, cancels their contexts, waits
// AbortGrace, and fails whatever still runs so its lock is released with
// graphile's backoff. It returns an error only when the queue became
// unusable (a finished job could not be written back) or it could not start.
func (r *Runner) Run(ctx context.Context) error {
	if !r.started.CompareAndSwap(false, true) {
		return errors.New("graphile: runner already started")
	}
	identifiers := make([]string, 0, len(r.cfg.Tasks))
	for name := range r.cfg.Tasks {
		identifiers = append(identifiers, name)
	}
	byID, err := r.queue.EnsureTasks(ctx, identifiers)
	if err != nil {
		return err
	}
	r.identifiers = byID
	for id := range byID {
		r.taskIDs = append(r.taskIDs, id)
	}
	if len(r.taskIDs) == 0 {
		return errors.New("graphile: no task ids resolved")
	}
	if err := r.queue.ResetLocked(ctx); err != nil {
		r.log.Error("graphile.reset_locked_failed", "error", err)
	}

	claimCtx, stopClaims := context.WithCancel(context.Background())
	defer stopClaims()
	jobCtx, abortJobs := context.WithCancel(context.Background())
	defer abortJobs()

	var background sync.WaitGroup
	background.Add(2)
	go func() { defer background.Done(); r.listen(claimCtx) }()
	go func() { defer background.Done(); r.sweepLocks(claimCtx) }()

	var workers sync.WaitGroup
	for range r.cfg.Concurrency {
		workers.Add(1)
		go func() { defer workers.Done(); r.work(claimCtx, jobCtx) }()
	}
	r.log.Info("graphile.worker_started", "pool.id", r.cfg.PoolID, "concurrency", r.cfg.Concurrency, "tasks", identifiers)

	var fatal error
	select {
	case <-ctx.Done():
	case fatal = <-r.fatal:
		r.log.Error("graphile.worker_fatal", "error", fatal)
	}
	return r.shutdown(fatal, stopClaims, abortJobs, &workers, &background)
}

func (r *Runner) shutdown(fatal error, stopClaims, abortJobs context.CancelFunc, workers, background *sync.WaitGroup) error {
	r.stopping.Store(true)
	stopClaims()
	r.log.Info("graphile.worker_stopping", "pool.id", r.cfg.PoolID, "jobs.running", r.Active())

	drained := make(chan struct{})
	go func() { workers.Wait(); close(drained) }()
	select {
	case <-drained:
	case <-time.After(r.cfg.ShutdownGrace):
		r.log.Warn("graphile.drain_timeout", "pool.id", r.cfg.PoolID, "jobs.running", r.Active())
		abortJobs()
		select {
		case <-drained:
		case <-time.After(r.cfg.AbortGrace):
			r.releaseRemaining()
		}
	}
	abortJobs()
	background.Wait()
	return fatal
}

// releaseRemaining is graphile's forcefulShutdown: fail the jobs still running
// (backoff applies, the attempt counts) so they are not left locked for hours.
// A handler that finishes later finds itself abandoned and writes nothing.
func (r *Runner) releaseRemaining() {
	r.mu.Lock()
	remaining := make([]*activeJob, 0, len(r.active))
	for _, running := range r.active {
		running.abandoned.Store(true)
		remaining = append(remaining, running)
	}
	r.mu.Unlock()
	for _, running := range remaining {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		failed, err := r.queue.Fail(ctx, running.job, "Forced worker shutdown")
		cancel()
		r.log.Warn("graphile.job_released", "job.type", running.job.TaskIdentifier,
			"job.queue_id", running.job.ID, "failed", failed, "error", err)
	}
}

// claimContext is the context a claim runs under: it tolerates the runner stopping, because a
// statement cancelled halfway leaves the row it was locking in an unknown state.
func claimContext(claimCtx context.Context) (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.WithoutCancel(claimCtx), 30*time.Second)
}

func (r *Runner) work(claimCtx, jobCtx context.Context) {
	failures := 0
	for claimCtx.Err() == nil {
		// A claim is never cancelled halfway: the statement either locked a job
		// for this pool or it did not, and abandoning it would strand the job.
		claim, cancel := claimContext(claimCtx)
		job, err := r.queue.Claim(claim, r.taskIDs, r.identifiers)
		cancel()
		if err != nil {
			failures++
			r.log.Warn("graphile.claim_failed", "error", err, "contiguous", failures)
			r.idle(claimCtx)
			continue
		}
		failures = 0
		if job == nil {
			r.idle(claimCtx)
			continue
		}
		if r.stopping.Load() {
			r.giveBack(job)
			return
		}
		r.execute(jobCtx, job)
	}
}

// idle waits for a notification or the poll interval.
func (r *Runner) idle(claimCtx context.Context) {
	timer := time.NewTimer(r.cfg.PollInterval)
	defer timer.Stop()
	select {
	case <-claimCtx.Done():
	case <-r.wake:
	case <-timer.C:
	}
}

// nudge wakes up to n idle workers.
func (r *Runner) nudge(n int) {
	for range n {
		select {
		case r.wake <- struct{}{}:
		default:
			return
		}
	}
}

// giveBack returns a job claimed while the runner was already stopping.
func (r *Runner) giveBack(job *Job) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if _, err := r.queue.Return(ctx, job, 0); err != nil {
		r.log.Error("graphile.return_failed", "job.queue_id", job.ID, "error", err)
	}
}

func (r *Runner) execute(jobCtx context.Context, job *Job) {
	task, ok := r.cfg.Tasks[job.TaskIdentifier]
	handlerCtx, cancel := context.WithCancel(jobCtx)
	running := &activeJob{job: job, cancel: cancel}
	r.mu.Lock()
	r.active[job.ID] = running
	r.mu.Unlock()
	defer func() {
		cancel()
		r.mu.Lock()
		delete(r.active, job.ID)
		r.mu.Unlock()
	}()

	started := time.Now()
	var err error
	if !ok {
		err = fmt.Errorf("Unsupported task '%s'", job.TaskIdentifier)
	} else {
		err = r.call(handlerCtx, task, job)
	}
	if running.abandoned.Load() {
		return
	}
	duration := time.Since(started)

	var back *ReturnError
	switch {
	case err == nil:
		r.finish(job, duration)
	case errors.As(err, &back):
		r.returnJob(job, back)
	default:
		r.fail(job, err, duration)
	}
}

// call runs the handler and turns a panic into the failure graphile's host
// sees from a thrown error.
func (r *Runner) call(ctx context.Context, task TaskFunc, job *Job) (err error) {
	defer func() {
		if recovered := recover(); recovered != nil {
			r.log.Error("graphile.job_panic", "job.type", job.TaskIdentifier, "job.queue_id", job.ID,
				"panic", fmt.Sprint(recovered), "stack", string(debug.Stack()))
			err = fmt.Errorf("task panicked: %v", recovered)
		}
	}()
	return task(ctx, job)
}

func (r *Runner) finish(job *Job, duration time.Duration) {
	done, err := r.write(func(ctx context.Context) (bool, error) { return r.queue.Complete(ctx, job) })
	if err != nil {
		r.die(fmt.Errorf("could not complete job %d after success; the queue is in an inconsistent state: %w", job.ID, err))
		return
	}
	if !done {
		r.log.Warn("graphile.lock_lost", "job.type", job.TaskIdentifier, "job.queue_id", job.ID, "after", "success")
		return
	}
	attrs := []any{"job.type", job.TaskIdentifier, "job.queue_id", job.ID, "duration_ms", duration.Milliseconds()}
	if job.Attempts > 1 {
		attrs = append(attrs, "job.attempts", job.Attempts, "job.max_attempts", job.MaxAttempts)
	}
	r.log.Info("job.completed", attrs...)
}

func (r *Runner) fail(job *Job, cause error, duration time.Duration) {
	var later *RetryLaterError
	if errors.As(cause, &later) && later.Delay > 0 {
		if _, err := r.write(func(ctx context.Context) (bool, error) {
			return true, r.queue.RetryNoSoonerThan(ctx, job, later.Delay)
		}); err != nil {
			r.die(fmt.Errorf("could not postpone job %d: %w", job.ID, err))
			return
		}
	}
	message := cause.Error()
	failed, err := r.write(func(ctx context.Context) (bool, error) { return r.queue.Fail(ctx, job, message) })
	if err != nil {
		r.die(fmt.Errorf("could not fail job %d; the queue is in an inconsistent state: %w", job.ID, err))
		return
	}
	if !failed {
		r.log.Warn("graphile.lock_lost", "job.type", job.TaskIdentifier, "job.queue_id", job.ID, "after", "failure")
		return
	}
	r.log.Error("job.failed", "job.type", job.TaskIdentifier, "job.queue_id", job.ID,
		"duration_ms", duration.Milliseconds(), "job.attempts", job.Attempts, "job.max_attempts", job.MaxAttempts,
		"error", message)
	if job.Attempts >= job.MaxAttempts {
		r.log.Error("job.gave_up", "job.type", job.TaskIdentifier, "job.queue_id", job.ID,
			"job.attempts", job.Attempts, "job.max_attempts", job.MaxAttempts,
			"job.queued_ms", time.Since(job.CreatedAt).Milliseconds(), "error", message)
		if r.cfg.OnGaveUp != nil {
			r.cfg.OnGaveUp(job, cause)
		}
	}
}

func (r *Runner) returnJob(job *Job, back *ReturnError) {
	returned, err := r.write(func(ctx context.Context) (bool, error) { return r.queue.Return(ctx, job, back.Delay) })
	if err != nil {
		r.die(fmt.Errorf("could not return job %d: %w", job.ID, err))
		return
	}
	r.log.Warn("job.returned", "job.type", job.TaskIdentifier, "job.queue_id", job.ID,
		"delay_ms", back.Delay.Milliseconds(), "reason", back.Reason, "returned", returned)
}

// write runs a statement that finishes a job, retrying briefly: losing the
// write would leave the job locked until the four-hour sweep. It is not tied
// to the job's context, which is cancelled on shutdown.
func (r *Runner) write(statement func(context.Context) (bool, error)) (bool, error) {
	var lastErr error
	for attempt := range 4 {
		if attempt > 0 {
			time.Sleep(time.Duration(attempt) * 250 * time.Millisecond)
		}
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		ok, err := statement(ctx)
		cancel()
		if err == nil {
			return ok, nil
		}
		lastErr = err
	}
	return false, lastErr
}

// die stops the runner because the queue cannot be trusted: graphile does the
// same when it cannot release a job ("committing seppuku").
func (r *Runner) die(err error) {
	select {
	case r.fatal <- err:
	default:
	}
}

// sweepLocks is graphile's resetLocked loop.
func (r *Runner) sweepLocks(ctx context.Context) {
	for {
		delay := r.cfg.ResetLockedMin + time.Duration(rand.Int64N(int64(r.cfg.ResetLockedMax-r.cfg.ResetLockedMin)))
		select {
		case <-ctx.Done():
			return
		case <-time.After(delay):
		}
		if err := r.queue.ResetLocked(ctx); err != nil && ctx.Err() == nil {
			r.log.Error("graphile.reset_locked_failed", "error", err)
		}
	}
}

// listen subscribes to jobs:insert so a new job starts without waiting for the
// next poll, reconnecting with backoff. A breaking worker:migrate announcement
// stops the runner: the queue schema changed under it.
func (r *Runner) listen(ctx context.Context) {
	config := r.cfg.Pool.Config().ConnConfig.Copy()
	attempts := 0
	for ctx.Err() == nil {
		conn, err := pgx.ConnectConfig(ctx, config)
		if err == nil {
			err = r.listenOn(ctx, conn)
			closeCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			_ = conn.Close(closeCtx)
			cancel()
			if err == nil || ctx.Err() != nil {
				return
			}
			attempts = 0
		}
		attempts++
		delay := min(time.Duration(1<<min(attempts, 10))*50*time.Millisecond, time.Minute)
		r.log.Warn("graphile.listen_failed", "error", err, "retry_ms", delay.Milliseconds())
		select {
		case <-ctx.Done():
			return
		case <-time.After(delay):
		}
	}
}

func (r *Runner) listenOn(ctx context.Context, conn *pgx.Conn) error {
	if _, err := conn.Exec(ctx, `LISTEN "jobs:insert"`); err != nil {
		return err
	}
	if _, err := conn.Exec(ctx, `LISTEN "worker:migrate"`); err != nil {
		return err
	}
	// A job may have arrived while the connection was down.
	r.nudge(r.cfg.Concurrency)
	for {
		notification, err := conn.WaitForNotification(ctx)
		if err != nil {
			return err
		}
		switch notification.Channel {
		case "jobs:insert":
			r.nudge(insertCount(notification.Payload))
		case "worker:migrate":
			if breaking(notification.Payload) {
				r.die(errors.New("graphile-worker announced a breaking schema migration; it is unsafe to continue"))
				return nil
			}
		}
	}
}
