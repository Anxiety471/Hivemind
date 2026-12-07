package graphile

import (
	"context"
	"fmt"
	"math"
	"os"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// testPool opens the fixture database (RAKAZO_TEST_DATABASE_URL), or skips.
func testPool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	url := os.Getenv("RAKAZO_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("set RAKAZO_TEST_DATABASE_URL to the fixture database to run graphile tests")
	}
	config, err := pgxpool.ParseConfig(url)
	if err != nil {
		t.Fatalf("parse url: %v", err)
	}
	config.MaxConns = 16
	pool, err := pgxpool.NewWithConfig(context.Background(), config)
	if err != nil {
		t.Fatalf("open pool: %v", err)
	}
	t.Cleanup(pool.Close)
	return pool
}

type jobOptions struct {
	runAt       string // timestamptz text; empty means now
	maxAttempts int
	priority    int
	queue       string
	key         string
}

// task names a task unique to one test and removes its jobs afterwards.
func task(t *testing.T, pool *pgxpool.Pool) string {
	t.Helper()
	name := fmt.Sprintf("wq1.%s.%d", t.Name(), time.Now().UnixNano())
	if len(name) > 120 {
		name = name[len(name)-120:]
	}
	t.Cleanup(func() {
		ctx := context.Background()
		_, _ = pool.Exec(ctx, `delete from graphile_worker._private_jobs where task_id in (select id from graphile_worker._private_tasks where identifier = $1)`, name)
		_, _ = pool.Exec(ctx, `delete from graphile_worker._private_job_queues where queue_name like $1`, name+"%")
	})
	return name
}

func addJob(t *testing.T, pool *pgxpool.Pool, name, payload string, options jobOptions) {
	t.Helper()
	var runAt, queue, key *string
	if options.runAt != "" {
		runAt = &options.runAt
	}
	if options.queue != "" {
		queue = &options.queue
	}
	if options.key != "" {
		key = &options.key
	}
	var maxAttempts *int
	if options.maxAttempts > 0 {
		maxAttempts = &options.maxAttempts
	}
	_, err := pool.Exec(context.Background(), `select graphile_worker.add_job($1::text, $2::json, queue_name => $3::text,
		run_at => $4::timestamptz, max_attempts => $5::int, job_key => $6::text, priority => $7::int)`,
		name, payload, queue, runAt, maxAttempts, key, options.priority)
	if err != nil {
		t.Fatalf("add job: %v", err)
	}
}

func queueFor(t *testing.T, pool *pgxpool.Pool, name, poolID string) (*Queue, []int32, map[int32]string) {
	t.Helper()
	q := NewQueue(pool, poolID)
	ids, err := q.EnsureTasks(context.Background(), []string{name})
	if err != nil {
		t.Fatalf("ensure tasks: %v", err)
	}
	var taskIDs []int32
	for id := range ids {
		taskIDs = append(taskIDs, id)
	}
	return q, taskIDs, ids
}

type jobRow struct {
	Attempts  int16
	LastError *string
	LockedBy  *string
	LockedAt  *time.Time
	RunAtSecs float64 // seconds from now
	Exists    bool
}

func readJob(t *testing.T, pool *pgxpool.Pool, id int64) jobRow {
	t.Helper()
	var row jobRow
	err := pool.QueryRow(context.Background(), `select attempts, last_error, locked_by, locked_at,
		extract(epoch from (run_at - now()))::float8 from graphile_worker._private_jobs where id = $1`, id).
		Scan(&row.Attempts, &row.LastError, &row.LockedBy, &row.LockedAt, &row.RunAtSecs)
	if err != nil {
		return jobRow{}
	}
	row.Exists = true
	return row
}

func TestClaimOrdersByPriorityThenRunAt(t *testing.T) {
	pool := testPool(t)
	name := task(t, pool)
	q, ids, byID := queueFor(t, pool, name, "wq1-order")
	ctx := context.Background()
	addJob(t, pool, name, `{"n":"late-low"}`, jobOptions{runAt: "2020-01-02T00:00:00Z", priority: 5})
	addJob(t, pool, name, `{"n":"early-low"}`, jobOptions{runAt: "2020-01-01T00:00:00Z", priority: 5})
	addJob(t, pool, name, `{"n":"high"}`, jobOptions{runAt: "2020-01-03T00:00:00Z", priority: -1})
	addJob(t, pool, name, `{"n":"future"}`, jobOptions{runAt: "2999-01-01T00:00:00Z"})
	var got []string
	for {
		job, err := q.Claim(ctx, ids, byID)
		if err != nil {
			t.Fatalf("claim: %v", err)
		}
		if job == nil {
			break
		}
		if job.TaskIdentifier != name || job.Attempts != 1 || job.LockedBy == nil || *job.LockedBy != "wq1-order" {
			t.Fatalf("claimed job = %+v", job)
		}
		got = append(got, string(job.Payload))
	}
	want := []string{`{"n":"high"}`, `{"n":"early-low"}`, `{"n":"late-low"}`}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("claim order = %v, want %v (the future job must stay)", got, want)
	}
}

func TestClaimIgnoresOtherTasks(t *testing.T) {
	pool := testPool(t)
	mine, other := task(t, pool), task(t, pool)+".other"
	q, ids, byID := queueFor(t, pool, mine, "wq1-filter")
	addJob(t, pool, other, `{}`, jobOptions{})
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `delete from graphile_worker._private_jobs where task_id in (select id from graphile_worker._private_tasks where identifier = $1)`, other)
	})
	job, err := q.Claim(context.Background(), ids, byID)
	if err != nil || job != nil {
		t.Fatalf("claim = %v, %v; a job of a task this worker does not own must not be claimed", job, err)
	}
}

func TestClaimIsExclusiveAcrossPools(t *testing.T) {
	pool := testPool(t)
	name := task(t, pool)
	const jobs, claimers = 40, 8
	for i := range jobs {
		addJob(t, pool, name, fmt.Sprintf(`{"i":%d}`, i), jobOptions{})
	}
	var mu sync.Mutex
	seen := map[int64]string{}
	var wg sync.WaitGroup
	for c := range claimers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			q, ids, byID := queueFor(t, pool, name, fmt.Sprintf("wq1-race-%d", c))
			for {
				job, err := q.Claim(context.Background(), ids, byID)
				if err != nil {
					t.Errorf("claim: %v", err)
					return
				}
				if job == nil {
					return
				}
				mu.Lock()
				if first, dup := seen[job.ID]; dup {
					t.Errorf("job %d claimed twice: %s and %s", job.ID, first, q.PoolID())
				}
				seen[job.ID] = q.PoolID()
				mu.Unlock()
			}
		}()
	}
	wg.Wait()
	if len(seen) != jobs {
		t.Fatalf("claimed %d jobs, want %d", len(seen), jobs)
	}
}

func TestFailBacksOffByExponentialAttempts(t *testing.T) {
	pool := testPool(t)
	name := task(t, pool)
	q, ids, byID := queueFor(t, pool, name, "wq1-fail")
	ctx := context.Background()
	addJob(t, pool, name, `{}`, jobOptions{maxAttempts: 3})
	for attempt := 1; attempt <= 3; attempt++ {
		job, err := q.Claim(ctx, ids, byID)
		if err != nil || job == nil {
			t.Fatalf("attempt %d: claim = %v, %v", attempt, job, err)
		}
		if int(job.Attempts) != attempt {
			t.Fatalf("attempt = %d, want %d", job.Attempts, attempt)
		}
		failed, err := q.Fail(ctx, job, fmt.Sprintf("boom %d", attempt))
		if err != nil || !failed {
			t.Fatalf("fail = %v, %v", failed, err)
		}
		row := readJob(t, pool, job.ID)
		want := math.Exp(float64(attempt))
		if row.LockedBy != nil || row.LockedAt != nil || row.LastError == nil || *row.LastError != fmt.Sprintf("boom %d", attempt) {
			t.Fatalf("after fail: %+v", row)
		}
		if row.RunAtSecs < want-2 || row.RunAtSecs > want+0.5 {
			t.Fatalf("attempt %d retries in %.2fs, want about %.2fs", attempt, row.RunAtSecs, want)
		}
		if _, err := pool.Exec(ctx, `update graphile_worker._private_jobs set run_at = now() where id = $1`, job.ID); err != nil {
			t.Fatal(err)
		}
	}
	// The third failure used the last attempt: the row stays but is never available.
	job, err := q.Claim(ctx, ids, byID)
	if err != nil || job != nil {
		t.Fatalf("exhausted job was claimed again: %v, %v", job, err)
	}
}

func TestFailBackoffStopsGrowingAtTenAttempts(t *testing.T) {
	pool := testPool(t)
	name := task(t, pool)
	q, ids, byID := queueFor(t, pool, name, "wq1-cap")
	ctx := context.Background()
	addJob(t, pool, name, `{}`, jobOptions{maxAttempts: 50})
	if _, err := pool.Exec(ctx, `update graphile_worker._private_jobs set attempts = 14 where task_id = $1`, ids[0]); err != nil {
		t.Fatal(err)
	}
	job, _ := q.Claim(ctx, ids, byID)
	if job == nil || job.Attempts != 15 {
		t.Fatalf("claim = %+v", job)
	}
	if _, err := q.Fail(ctx, job, "x"); err != nil {
		t.Fatal(err)
	}
	row := readJob(t, pool, job.ID)
	want := math.Exp(10)
	if math.Abs(row.RunAtSecs-want) > 5 {
		t.Fatalf("retry in %.1fs, want about e^10 = %.1fs", row.RunAtSecs, want)
	}
}

func TestCompleteAndFailAreGuardedByTheLock(t *testing.T) {
	pool := testPool(t)
	name := task(t, pool)
	owner, ids, byID := queueFor(t, pool, name, "wq1-owner")
	stranger := NewQueue(pool, "wq1-stranger")
	ctx := context.Background()
	addJob(t, pool, name, `{}`, jobOptions{})
	job, _ := owner.Claim(ctx, ids, byID)
	if job == nil {
		t.Fatal("no job")
	}
	if done, err := stranger.Complete(ctx, job); err != nil || done {
		t.Fatalf("a pool that does not hold the lock completed the job: %v, %v", done, err)
	}
	if failed, err := stranger.Fail(ctx, job, "x"); err != nil || failed {
		t.Fatalf("a pool that does not hold the lock failed the job: %v, %v", failed, err)
	}
	if row := readJob(t, pool, job.ID); !row.Exists || row.LockedBy == nil || *row.LockedBy != "wq1-owner" {
		t.Fatalf("the job changed under a stranger: %+v", row)
	}
	if done, err := owner.Complete(ctx, job); err != nil || !done {
		t.Fatalf("owner complete = %v, %v", done, err)
	}
	if row := readJob(t, pool, job.ID); row.Exists {
		t.Fatalf("a completed job must be deleted: %+v", row)
	}
	if done, _ := owner.Complete(ctx, job); done {
		t.Fatal("completing twice reported a deletion")
	}
}

func TestNamedQueueRunsOneJobAtATime(t *testing.T) {
	pool := testPool(t)
	name := task(t, pool)
	q, ids, byID := queueFor(t, pool, name, "wq1-queue")
	other := NewQueue(pool, "wq1-queue-2")
	ctx := context.Background()
	queue := name + ".conv"
	addJob(t, pool, name, `{"n":1}`, jobOptions{queue: queue})
	addJob(t, pool, name, `{"n":2}`, jobOptions{queue: queue})
	first, _ := q.Claim(ctx, ids, byID)
	if first == nil || first.QueueID == nil {
		t.Fatalf("first claim = %+v", first)
	}
	if second, _ := other.Claim(ctx, ids, byID); second != nil {
		t.Fatalf("a second job of a locked named queue was claimed: %+v", second)
	}
	if done, err := q.Complete(ctx, first); err != nil || !done {
		t.Fatalf("complete: %v, %v", done, err)
	}
	second, _ := other.Claim(ctx, ids, byID)
	if second == nil || string(second.Payload) != `{"n":2}` {
		t.Fatalf("completing the first job did not release its queue: %+v", second)
	}
	// Failing also releases the queue.
	if _, err := other.Fail(ctx, second, "x"); err != nil {
		t.Fatal(err)
	}
	var locked bool
	if err := pool.QueryRow(ctx, `select locked_by is not null from graphile_worker._private_job_queues where queue_name = $1`, queue).Scan(&locked); err != nil || locked {
		t.Fatalf("queue still locked after fail: %v %v", locked, err)
	}
}

func TestReturnGivesTheAttemptBack(t *testing.T) {
	pool := testPool(t)
	name := task(t, pool)
	q, ids, byID := queueFor(t, pool, name, "wq1-return")
	ctx := context.Background()
	addJob(t, pool, name, `{}`, jobOptions{})
	job, _ := q.Claim(ctx, ids, byID)
	if job == nil || job.Attempts != 1 {
		t.Fatalf("claim = %+v", job)
	}
	if done, err := q.Return(ctx, job, 90*time.Second); err != nil || !done {
		t.Fatalf("return = %v, %v", done, err)
	}
	row := readJob(t, pool, job.ID)
	if row.Attempts != 0 || row.LockedBy != nil || row.LastError != nil {
		t.Fatalf("a returned job keeps no trace of the claim: %+v", row)
	}
	if row.RunAtSecs < 85 || row.RunAtSecs > 91 {
		t.Fatalf("returned job due in %.1fs, want about 90", row.RunAtSecs)
	}
}

func TestRetryNoSoonerThanThenFailAddsBackoff(t *testing.T) {
	pool := testPool(t)
	name := task(t, pool)
	q, ids, byID := queueFor(t, pool, name, "wq1-later")
	ctx := context.Background()
	addJob(t, pool, name, `{}`, jobOptions{})
	job, _ := q.Claim(ctx, ids, byID)
	if err := q.RetryNoSoonerThan(ctx, job, 120*time.Second); err != nil {
		t.Fatal(err)
	}
	if _, err := q.Fail(ctx, job, "rate limited"); err != nil {
		t.Fatal(err)
	}
	row := readJob(t, pool, job.ID)
	want := 120 + math.Exp(1)
	if row.RunAtSecs < want-2 || row.RunAtSecs > want+0.5 {
		t.Fatalf("retry in %.1fs, want about %.1fs (delay plus backoff)", row.RunAtSecs, want)
	}
}

func TestResetLockedFreesOnlyOldLocks(t *testing.T) {
	pool := testPool(t)
	name := task(t, pool)
	q, ids, byID := queueFor(t, pool, name, "wq1-reset")
	ctx := context.Background()
	addJob(t, pool, name, `{"n":"old"}`, jobOptions{})
	addJob(t, pool, name, `{"n":"fresh"}`, jobOptions{})
	old, _ := q.Claim(ctx, ids, byID)
	fresh, _ := q.Claim(ctx, ids, byID)
	if old == nil || fresh == nil {
		t.Fatal("claims")
	}
	if _, err := pool.Exec(ctx, `update graphile_worker._private_jobs set locked_at = now() - interval '5 hours', locked_by = 'dead-pool' where id = $1`, old.ID); err != nil {
		t.Fatal(err)
	}
	if err := q.ResetLocked(ctx); err != nil {
		t.Fatal(err)
	}
	if row := readJob(t, pool, old.ID); row.LockedBy != nil || row.LockedAt != nil {
		t.Fatalf("a lock older than four hours survived: %+v", row)
	}
	if row := readJob(t, pool, fresh.ID); row.LockedBy == nil {
		t.Fatalf("a fresh lock was cleared: %+v", row)
	}
}

func TestEnsureTasksIsIdempotent(t *testing.T) {
	pool := testPool(t)
	name := task(t, pool)
	q := NewQueue(pool, "wq1-tasks")
	first, err := q.EnsureTasks(context.Background(), []string{name})
	if err != nil {
		t.Fatal(err)
	}
	second, err := q.EnsureTasks(context.Background(), []string{name})
	if err != nil || fmt.Sprint(first) != fmt.Sprint(second) || len(first) != 1 {
		t.Fatalf("task ids changed between calls: %v %v (%v)", first, second, err)
	}
	if _, err := q.EnsureTasks(context.Background(), nil); err == nil {
		t.Fatal("no tasks must be refused")
	}
}

func TestErrorTextIsNeverEmptyAndSafeForText(t *testing.T) {
	if got := errorText(""); got != "Non error or error without message thrown." {
		t.Fatalf("empty error text = %q", got)
	}
	if got := errorText("a\x00b"); got != "a\uFFFDb" {
		t.Fatalf("NUL must become U+FFFD, got %q", got)
	}
}

func TestForeignLocksSeesOnlyOtherWorkersOnOwnedTasks(t *testing.T) {
	pool := testPool(t)
	mine, other := task(t, pool), task(t, pool)+".other"
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `delete from graphile_worker._private_jobs where task_id in (select id from graphile_worker._private_tasks where identifier = $1)`, other)
	})
	ts := NewQueue(pool, "worker-ts-abc")
	_, tsIDs, tsByID := queueFor(t, pool, mine, "worker-ts-abc")
	_, otherIDs, otherByID := queueFor(t, pool, other, "worker-ts-abc")
	addJob(t, pool, mine, `{"n":1}`, jobOptions{})
	addJob(t, pool, mine, `{"n":2}`, jobOptions{})
	addJob(t, pool, other, `{}`, jobOptions{})
	ctx := context.Background()
	foreignJob, _ := ts.Claim(ctx, tsIDs, tsByID)
	goJob, _ := NewQueue(pool, "rakazo-go-worker-1").Claim(ctx, tsIDs, tsByID)
	if foreignJob == nil || goJob == nil {
		t.Fatal("claims")
	}
	if unrelated, _ := ts.Claim(ctx, otherIDs, otherByID); unrelated == nil {
		t.Fatal("claim of the unrelated task")
	}
	locks, err := NewQueue(pool, "rakazo-go-worker-2").ForeignLocks(ctx, []string{mine}, "rakazo-go-worker-")
	if err != nil {
		t.Fatal(err)
	}
	if len(locks) != 1 || locks[0].JobID != foreignJob.ID || locks[0].LockedBy != "worker-ts-abc" || locks[0].Identifier != mine {
		t.Fatalf("foreign locks = %+v, want only the TypeScript worker's job of the owned task", locks)
	}
}

// A claimer that meets a row another claimer is locking moves on instead of waiting for it:
// without `skip locked` two workers would queue behind one another on the same job.
func TestClaimSkipsAJobAnotherClaimerHasLocked(t *testing.T) {
	pool := testPool(t)
	name := task(t, pool)
	q, ids, byID := queueFor(t, pool, name, "rakazo-go-worker-skip")
	addJob(t, pool, name, `{"n":1}`, jobOptions{priority: -10})
	addJob(t, pool, name, `{"n":2}`, jobOptions{})
	ctx := context.Background()
	holder, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer holder.Rollback(ctx)
	var lockedID int64
	if err := holder.QueryRow(ctx, `select id from graphile_worker._private_jobs where task_id = any($1::int[]) order by priority, run_at limit 1 for update`, ids).Scan(&lockedID); err != nil {
		t.Fatal(err)
	}
	within, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	job, err := q.Claim(within, ids, byID)
	if err != nil || job == nil {
		t.Fatalf("Claim = %v, %v; it must take the unlocked job, not wait for the locked one", job, err)
	}
	if job.ID == lockedID {
		t.Fatal("claimed the row another transaction holds")
	}
}

// A named queue another claimer is locking is skipped the same way, so its jobs are not claimed
// out from under the worker that holds the queue.
func TestClaimSkipsANamedQueueAnotherClaimerHasLocked(t *testing.T) {
	pool := testPool(t)
	name := task(t, pool)
	q, ids, byID := queueFor(t, pool, name, "rakazo-go-worker-skipq")
	addJob(t, pool, name, `{"n":1}`, jobOptions{queue: name + ".q"})
	ctx := context.Background()
	holder, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer holder.Rollback(ctx)
	if _, err := holder.Exec(ctx, `select id from graphile_worker._private_job_queues where queue_name = $1 for update`, name+".q"); err != nil {
		t.Fatal(err)
	}
	within, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	job, err := q.Claim(within, ids, byID)
	if err != nil || job != nil {
		t.Fatalf("Claim = %v, %v; a queue being locked elsewhere must be skipped without waiting", job, err)
	}
}

// lockedAgo is a fixture helper: lock a job (or a named queue) as another pool, that long ago.
func lockedAgo(t *testing.T, pool *pgxpool.Pool, sql string, args ...any) {
	t.Helper()
	if _, err := pool.Exec(context.Background(), sql, args...); err != nil {
		t.Fatalf("lock: %v", err)
	}
}

func jobState(t *testing.T, pool *pgxpool.Pool, id int64) (lockedBy *string, runAt time.Time, attempts int) {
	t.Helper()
	if err := pool.QueryRow(context.Background(), `select locked_by, run_at, attempts from graphile_worker._private_jobs where id = $1`, id).Scan(&lockedBy, &runAt, &attempts); err != nil {
		t.Fatalf("read job: %v", err)
	}
	return lockedBy, runAt, attempts
}

// The sweep frees locks older than four hours only: a live worker's hour-old lock must survive, or a
// second worker would claim and run the same row.
func TestResetLockedFreesOnlyLocksOlderThanFourHours(t *testing.T) {
	pool := testPool(t)
	name := task(t, pool)
	old, fresh := task(t, pool), task(t, pool)
	addJob(t, pool, name, `{"n":1}`, jobOptions{})
	addJob(t, pool, old, `{"n":1}`, jobOptions{})
	addJob(t, pool, fresh, `{"n":1}`, jobOptions{})
	ctx := context.Background()
	var oldID, freshID int64
	if err := pool.QueryRow(ctx, `select id from graphile_worker._private_jobs where task_id = (select id from graphile_worker._private_tasks where identifier = $1)`, old).Scan(&oldID); err != nil {
		t.Fatal(err)
	}
	if err := pool.QueryRow(ctx, `select id from graphile_worker._private_jobs where task_id = (select id from graphile_worker._private_tasks where identifier = $1)`, fresh).Scan(&freshID); err != nil {
		t.Fatal(err)
	}
	// The old one also sits far in the past, so the run_at clamp is observable.
	lockedAgo(t, pool, `update graphile_worker._private_jobs set locked_by = 'worker-gone', locked_at = now() - interval '5 hours', run_at = now() - interval '3 hours', attempts = 1 where id = $1`, oldID)
	// A locked named queue, old and fresh.
	queueLock := fmt.Sprintf("%s.q", name)
	addJob(t, pool, name, `{"n":2}`, jobOptions{queue: queueLock})
	if _, err := pool.Exec(ctx, `update graphile_worker._private_job_queues set locked_by = 'worker-gone', locked_at = now() - interval '5 hours' where queue_name = $1`, queueLock); err != nil {
		t.Fatal(err)
	}
	defer func() {
		_, _ = pool.Exec(context.Background(), `delete from graphile_worker._private_job_queues where queue_name = $1`, queueLock)
	}()
	lockedAgo(t, pool, `update graphile_worker._private_jobs set locked_by = 'worker-live', locked_at = now() - interval '1 hour', attempts = 1 where id = $1`, freshID)

	before := time.Now()
	if err := NewQueue(pool, "rakazo-go-worker-sweep").ResetLocked(ctx); err != nil {
		t.Fatal(err)
	}
	if lockedBy, runAt, attempts := jobState(t, pool, oldID); lockedBy != nil || attempts != 1 {
		t.Fatalf("a five-hour-old lock = %v (attempts %d); the sweep must free it", *lockedBy, attempts)
	} else if runAt.Before(before.Add(-2 * time.Second)) {
		t.Fatalf("run_at = %v; an old lock's run_at must be clamped to now", runAt)
	}
	if lockedBy, _, _ := jobState(t, pool, freshID); lockedBy == nil || *lockedBy != "worker-live" {
		t.Fatalf("an hour-old lock = %v; the sweep must leave a live worker's lock alone", lockedBy)
	}
	var queueLocked *string
	if err := pool.QueryRow(ctx, `select locked_by from graphile_worker._private_job_queues where queue_name = $1`, queueLock).Scan(&queueLocked); err != nil {
		t.Fatal(err)
	}
	if queueLocked != nil {
		t.Fatalf("the queue's lock = %v; the sweep frees old queue locks too", *queueLocked)
	}
}

// Return must free the job's named queue, like graphile's returnJobs: otherwise the queue stays
// locked until the four-hour sweep and its other jobs never run.
func TestReturnFreesItsNamedQueue(t *testing.T) {
	pool := testPool(t)
	name := task(t, pool)
	queueName := name + ".q"
	defer func() {
		_, _ = pool.Exec(context.Background(), `delete from graphile_worker._private_job_queues where queue_name = $1`, queueName)
	}()
	q, ids, byID := queueFor(t, pool, name, "rakazo-go-worker-returnq")
	addJob(t, pool, name, `{"n":1}`, jobOptions{queue: queueName})
	addJob(t, pool, name, `{"n":2}`, jobOptions{queue: queueName})
	ctx := context.Background()
	first, err := q.Claim(ctx, ids, byID)
	if err != nil || first == nil {
		t.Fatalf("claim = %v, %v", first, err)
	}
	if returned, err := q.Return(ctx, first, time.Minute); err != nil || !returned {
		t.Fatalf("Return = %v, %v", returned, err)
	}
	var lockedBy *string
	if err := pool.QueryRow(ctx, `select locked_by from graphile_worker._private_job_queues where queue_name = $1`, queueName).Scan(&lockedBy); err != nil {
		t.Fatal(err)
	}
	if lockedBy != nil {
		t.Fatalf("the queue is still locked by %v after Return", *lockedBy)
	}
	// And the proof that matters: the queue's other job can be claimed again straight away.
	second, err := NewQueue(pool, "rakazo-go-worker-returnq2").Claim(ctx, ids, byID)
	if err != nil || second == nil {
		t.Fatalf("a returned named queue must be claimable again: %v, %v", second, err)
	}
	if _, err := NewQueue(pool, "rakazo-go-worker-returnq2").Complete(ctx, second); err != nil {
		t.Fatal(err)
	}
}

// RetryNoSoonerThan touches only a job this pool holds.
func TestRetryNoSoonerThanIgnoresAnotherPool(t *testing.T) {
	pool := testPool(t)
	name := task(t, pool)
	q, ids, byID := queueFor(t, pool, name, "rakazo-go-worker-retry")
	addJob(t, pool, name, `{"n":1}`, jobOptions{})
	ctx := context.Background()
	job, err := q.Claim(ctx, ids, byID)
	if err != nil || job == nil {
		t.Fatalf("claim = %v, %v", job, err)
	}
	_, runAtBefore, _ := jobState(t, pool, job.ID)
	if err := NewQueue(pool, "rakazo-go-worker-other").RetryNoSoonerThan(ctx, job, time.Hour); err != nil {
		t.Fatal(err)
	}
	if _, runAtAfter, _ := jobState(t, pool, job.ID); !runAtAfter.Equal(runAtBefore) {
		t.Fatalf("run_at moved to %v by a pool that does not hold the job (was %v)", runAtAfter, runAtBefore)
	}
	if err := q.RetryNoSoonerThan(ctx, job, time.Hour); err != nil {
		t.Fatal(err)
	}
	if _, runAtAfter, _ := jobState(t, pool, job.ID); runAtAfter.Before(time.Now().Add(50 * time.Minute)) {
		t.Fatalf("run_at = %v; the holding pool's delay must apply", runAtAfter)
	}
}

// SchemaRevision is the number the consumer's SQL was written against, and Revision reads the
// number the installed library recorded. A fixture installed by graphile-worker 0.18.0 has 20
// migration rows (ids 1..20); a constant that drifts from that, in either direction, fails here
// instead of silently refusing (or accepting) a database at startup.
func TestSchemaRevisionIsTheOneTheInstalledLibraryRecorded(t *testing.T) {
	pool := testPool(t)
	var highest, rows int
	if err := pool.QueryRow(context.Background(), `select coalesce(max(id), 0), count(*) from graphile_worker.migrations`).Scan(&highest, &rows); err != nil {
		t.Fatal(err)
	}
	if SchemaRevision != highest || SchemaRevision != rows {
		t.Fatalf("SchemaRevision = %d; the fixture's migrations have max id %d and %d rows (graphile-worker 0.18.0 ships 20)", SchemaRevision, highest, rows)
	}
	got, err := NewQueue(pool, "rakazo-go-worker-revision").Revision(context.Background())
	if err != nil || got != SchemaRevision {
		t.Fatalf("Revision = %d, %v; want %d", got, err, SchemaRevision)
	}
}

// -check resolves the tasks it names without registering them: LookupTasks leaves the task table
// as it found it, where EnsureTasks inserts the identifier.
func TestLookupTasksRegistersNothing(t *testing.T) {
	pool := testPool(t)
	name := task(t, pool)
	q := NewQueue(pool, "rakazo-go-worker-lookup")
	found, err := q.LookupTasks(context.Background(), []string{name})
	if err != nil || len(found) != 0 {
		t.Fatalf("LookupTasks of an unregistered task = %v, %v; want empty", found, err)
	}
	count := func() int {
		var n int
		if err := pool.QueryRow(context.Background(), `select count(*) from graphile_worker._private_tasks where identifier = $1`, name).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	if count() != 0 {
		t.Fatal("LookupTasks registered the task")
	}
	ensured, err := q.EnsureTasks(context.Background(), []string{name})
	if err != nil || len(ensured) != 1 || count() != 1 {
		t.Fatalf("EnsureTasks = %v, %v (rows %d); it must register the task", ensured, err, count())
	}
	found, err = q.LookupTasks(context.Background(), []string{name})
	if err != nil || len(found) != 1 {
		t.Fatalf("LookupTasks of a registered task = %v, %v", found, err)
	}
}
