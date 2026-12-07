package graphile

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/wtf8"
)

// Job is one claimed row of graphile_worker._private_jobs, with the task's
// identifier joined in (graphile-worker's `Job`, interfaces.d.ts). Attempts is
// the count after this claim.
type Job struct {
	ID             int64
	QueueID        *int32
	TaskID         int32
	TaskIdentifier string
	Payload        json.RawMessage
	Priority       int16
	RunAt          time.Time
	Attempts       int16
	MaxAttempts    int16
	LastError      *string
	CreatedAt      time.Time
	UpdatedAt      time.Time
	Key            *string
	LockedAt       *time.Time
	LockedBy       *string
	Revision       int32
}

// Queue is graphile-worker 0.18.0's worker-side SQL (dist/sql/getJobs.js,
// completeJobs.js, failJobs.js, returnJobs.js, resetLockedAt.js, and
// taskIdentifiers.js) for the `graphile_worker` schema and database migration
// 20 that pnpm-lock.yaml pins.
//
// The statements are the library's own, with one job per call (batchSize 1,
// no forbidden flags, database time, named-queue strategy 2). Every statement
// that finishes a job is guarded by `locked_by = <this pool>`; graphile's
// completeJob is not (it deletes by id), so a handler that outlived a forced
// release cannot delete a job another worker has since claimed.
//
// None of these tables is written by Prisma, so the write-boundary audit
// (internal/db/writeaudit_test.go) does not model them; each statement says so.
// The one free-text value, last_error, is cleaned with wtf8.SanitizeText the way
// every other text the Go service stores is.
type Queue struct {
	pool *pgxpool.Pool
	// poolID is graphile's `workerPool.id`: the locked_by of every row this
	// process holds.
	poolID string
}

// NewQueue wraps a pool. poolID names the process in locked_by and must be
// unique among live workers.
func NewQueue(pool *pgxpool.Pool, poolID string) *Queue {
	return &Queue{pool: pool, poolID: poolID}
}

// PoolID is the value this queue writes to locked_by.
func (q *Queue) PoolID() string { return q.poolID }

// jobColumns is `returning *` of _private_jobs without the generated is_available
// and the flags the service does not use.
const jobColumns = `jobs.id, jobs.job_queue_id, jobs.task_id, jobs.payload::text, jobs.priority, jobs.run_at,
	jobs.attempts, jobs.max_attempts, jobs.last_error, jobs.created_at, jobs.updated_at, jobs.key,
	jobs.locked_at, jobs.locked_by, jobs.revision`

// getJobSQL is getJobs.js constructQuery(1, false, false, schema) with strategy 2:
// lock the available named queues first, then take the first due job.
const getJobSQL = `with j as (
  select jobs.job_queue_id, jobs.priority, jobs.run_at, jobs.id
    from graphile_worker._private_jobs as jobs
    where jobs.is_available = true
    and run_at <= now()
    and task_id = any($2::int[])
    and (
      jobs.job_queue_id is null
      or
      jobs.job_queue_id in (
        select id
        from graphile_worker._private_job_queues as job_queues
        where job_queues.is_available = true
        for update
        skip locked
      )
    )
    order by priority asc, run_at asc
    limit 1
    for update
    skip locked
),
q as (
  update graphile_worker._private_job_queues as job_queues
    set
      locked_by = $1::text,
      locked_at = now()
    from j
    where job_queues.id = j.job_queue_id
)
  update graphile_worker._private_jobs as jobs
    set
      attempts = jobs.attempts + 1,
      locked_by = $1::text,
      locked_at = now()
    from j
    where jobs.id = j.id
    returning ` + jobColumns

// Claim takes the next due job whose task is in taskIDs, or reports none.
func (q *Queue) Claim(ctx context.Context, taskIDs []int32, identifiers map[int32]string) (*Job, error) {
	if len(taskIDs) == 0 {
		return nil, errors.New("graphile: no tasks to claim")
	}
	var job Job
	var payload string
	// writeaudit:dynamic graphile_worker rows are not Prisma writes; poolID is process-generated and taskIDs is an int array filter
	err := q.pool.QueryRow(ctx, getJobSQL, append(db.Data(q.poolID), taskIDs)...).Scan(
		&job.ID, &job.QueueID, &job.TaskID, &payload, &job.Priority, &job.RunAt,
		&job.Attempts, &job.MaxAttempts, &job.LastError, &job.CreatedAt, &job.UpdatedAt, &job.Key,
		&job.LockedAt, &job.LockedBy, &job.Revision,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("claim job: %w", err)
	}
	job.Payload = json.RawMessage(payload)
	job.TaskIdentifier = identifiers[job.TaskID]
	return &job, nil
}

// completeSQL is completeJobs.js for one job, queue or not: delete the row, and
// free its named queue if this pool held it. It reports whether the row was
// deleted, which is false when the lock was lost.
const completeSQL = `with j as (
  delete from graphile_worker._private_jobs as jobs
  where id = $1::bigint and locked_by = $2::text
  returning job_queue_id
), q as (
  update graphile_worker._private_job_queues as job_queues
  set locked_by = null, locked_at = null
  from j
  where job_queues.id = j.job_queue_id and job_queues.locked_by = $2::text
)
select count(*) from j`

// Complete deletes a finished job. It returns false when this pool no longer
// holds the lock (the job was released, reset or replaced), in which case
// nothing changed.
func (q *Queue) Complete(ctx context.Context, job *Job) (bool, error) {
	var deleted int
	// writeaudit:dynamic graphile_worker rows are not Prisma writes; both arguments are filters
	if err := q.pool.QueryRow(ctx, completeSQL, job.ID, q.poolID).Scan(&deleted); err != nil {
		return false, fmt.Errorf("complete job %d: %w", job.ID, err)
	}
	return deleted == 1, nil
}

// failSQL is failJobs.js failJobs for one job. The retry lands at
// greatest(now(), run_at) + e^min(attempts, 10) seconds; attempts is the count
// already incremented by the claim.
const failSQL = `with j as (
  update graphile_worker._private_jobs as jobs
  set
    last_error = $2::text,
    run_at = greatest(now(), run_at) + (exp(least(attempts, 10)) * interval '1 second'),
    locked_by = null,
    locked_at = null
  where id = $1::bigint and locked_by = $3::text
  returning *
), q as (
  update graphile_worker._private_job_queues as job_queues
  set locked_by = null, locked_at = null
  from j
  where job_queues.id = j.job_queue_id and job_queues.locked_by = $3::text
)
select count(*) from j`

// Fail records the error, unlocks the job and schedules the retry with
// graphile's exponential backoff. Once attempts reach max_attempts the row is
// no longer available and is never claimed again. It returns false when the
// lock was already lost.
func (q *Queue) Fail(ctx context.Context, job *Job, message string) (bool, error) {
	var failed int
	// writeaudit:dynamic graphile_worker rows are not Prisma writes; message is cleaned by errorText
	if err := q.pool.QueryRow(ctx, failSQL, append(append([]any{job.ID}, db.Data(errorText(message))...), q.poolID)...).Scan(&failed); err != nil {
		return false, fmt.Errorf("fail job %d: %w", job.ID, err)
	}
	return failed == 1, nil
}

// retryNoSoonerSQL is the TS host's RetryJobLaterError handling
// (wakeup.ts launchRunner): move run_at to at least now()+delay before the
// failure, so graphile's backoff is added on top of it.
const retryNoSoonerSQL = `update graphile_worker._private_jobs
set run_at = greatest(run_at, now() + $2::int * interval '1 millisecond')
where id = $1::bigint and locked_by = $3::text`

// RetryNoSoonerThan postpones the job's next attempt by at least delay. Call it
// before Fail.
func (q *Queue) RetryNoSoonerThan(ctx context.Context, job *Job, delay time.Duration) error {
	millis := int32((delay + time.Millisecond - 1) / time.Millisecond)
	// writeaudit:dynamic graphile_worker rows are not Prisma writes; arguments are an id, an integer and a pool id
	if _, err := q.pool.Exec(ctx, retryNoSoonerSQL, append(append([]any{job.ID}, db.Data(millis)...), q.poolID)...); err != nil {
		return fmt.Errorf("postpone job %d: %w", job.ID, err)
	}
	return nil
}

// returnSQL is returnJobs.js for one job, plus a delay: give the job back as if
// it had not been claimed. The claim's attempt is not counted.
const returnSQL = `with j as (
  update graphile_worker._private_jobs as jobs
  set
    attempts = greatest(0, attempts - 1),
    run_at = greatest(run_at, now() + $3::int * interval '1 millisecond'),
    locked_by = null,
    locked_at = null
  where id = $1::bigint and locked_by = $2::text
  returning job_queue_id
), q as (
  update graphile_worker._private_job_queues as job_queues
  set locked_by = null, locked_at = null
  from j
  where job_queues.id = j.job_queue_id and job_queues.locked_by = $2::text
)
select count(*) from j`

// Return unlocks a job untouched: the attempt is not counted and the job is due
// again after delay. A handler that refuses work it must not do (before any
// write) uses it, so an unready worker cannot burn the job's retries.
//
// A returned job is claimable again even when attempts had reached max_attempts
// (one attempt is given back), which is graphile's behaviour for a job returned
// by a worker rather than failed. Do not pair a Return with a write. This handler
// declines before any write for that reason.
func (q *Queue) Return(ctx context.Context, job *Job, delay time.Duration) (bool, error) {
	millis := int32((delay + time.Millisecond - 1) / time.Millisecond)
	var returned int
	// writeaudit:dynamic graphile_worker rows are not Prisma writes; arguments are an id, a pool id and an integer
	if err := q.pool.QueryRow(ctx, returnSQL, append([]any{job.ID, q.poolID}, db.Data(millis)...)...).Scan(&returned); err != nil {
		return false, fmt.Errorf("return job %d: %w", job.ID, err)
	}
	return returned == 1, nil
}

// resetLockedSQL is resetLockedAt.js: free the locks of workers that died more
// than four hours ago.
const resetLockedSQL = `with j as (
update graphile_worker._private_jobs as jobs
set locked_at = null, locked_by = null, run_at = greatest(run_at, now())
where locked_at < now() - interval '4 hours'
)
update graphile_worker._private_job_queues as job_queues
set locked_at = null, locked_by = null
where locked_at < now() - interval '4 hours'`

// ResetLocked is graphile's periodic stale-lock sweep. It touches every
// worker's rows, so it is safe to run beside another worker's identical sweep.
func (q *Queue) ResetLocked(ctx context.Context) error {
	// writeaudit:dynamic graphile_worker rows are not Prisma writes; the statement has no arguments
	if _, err := q.pool.Exec(ctx, resetLockedSQL); err != nil {
		return fmt.Errorf("reset locked jobs: %w", err)
	}
	return nil
}

// EnsureTasks is taskIdentifiers.js getTaskDetails: register the identifiers
// this worker runs and return their ids.
func (q *Queue) EnsureTasks(ctx context.Context, identifiers []string) (map[int32]string, error) {
	if len(identifiers) == 0 {
		return nil, errors.New("graphile: no runnable tasks")
	}
	// writeaudit:dynamic graphile_worker rows are not Prisma writes; identifiers are code constants
	if _, err := q.pool.Exec(ctx, `insert into graphile_worker._private_tasks as tasks (identifier) select i from unnest($1::text[]) as u(i) where not exists (select 1 from graphile_worker._private_tasks as existing where existing.identifier = u.i) on conflict do nothing`, identifiers); err != nil {
		return nil, fmt.Errorf("register tasks: %w", err)
	}
	rows, err := q.pool.Query(ctx, `select id, identifier from graphile_worker._private_tasks as tasks where identifier = any($1::text[])`, identifiers)
	if err != nil {
		return nil, fmt.Errorf("load tasks: %w", err)
	}
	defer rows.Close()
	byID := make(map[int32]string, len(identifiers))
	for rows.Next() {
		var id int32
		var identifier string
		if err := rows.Scan(&id, &identifier); err != nil {
			return nil, fmt.Errorf("scan task: %w", err)
		}
		byID[id] = identifier
	}
	return byID, rows.Err()
}

// LookupTasks resolves the identifiers this worker owns without registering any: the read-only half
// of EnsureTasks, for `-check`. A missing identifier is absent from the map, which the caller treats
// as "no job of it can be claimed yet".
func (q *Queue) LookupTasks(ctx context.Context, identifiers []string) (map[int32]string, error) {
	rows, err := q.pool.Query(ctx, `select id, identifier from graphile_worker._private_tasks as tasks where identifier = any($1::text[])`, identifiers)
	if err != nil {
		return nil, fmt.Errorf("load tasks: %w", err)
	}
	defer rows.Close()
	byID := make(map[int32]string, len(identifiers))
	for rows.Next() {
		var id int32
		var identifier string
		if err := rows.Scan(&id, &identifier); err != nil {
			return nil, fmt.Errorf("scan task: %w", err)
		}
		byID[id] = identifier
	}
	return byID, rows.Err()
}

// SchemaRevision is the number of graphile-worker migrations this consumer's SQL was written
// against (0.18.0 ships 20). The TS side migrates the schema at startup, so a different number means
// the two sides disagree about the tables underneath them.
const SchemaRevision = 20

// Revision reads the queue schema's recorded migration number.
func (q *Queue) Revision(ctx context.Context) (int, error) {
	var revision int
	err := q.pool.QueryRow(ctx, `select coalesce(max(id), 0) from graphile_worker.migrations`).Scan(&revision)
	if err != nil {
		return 0, fmt.Errorf("read graphile_worker schema revision: %w", err)
	}
	return revision, nil
}

// errorText is the message graphile stores: never empty, and safe for text.
func errorText(message string) string {
	if message == "" {
		message = "Non error or error without message thrown."
	}
	return wtf8.SanitizeText(message)
}

// ForeignLock is a job of an owned task that another process holds.
type ForeignLock struct {
	JobID      int64
	Identifier string
	LockedBy   string
	LockedAt   time.Time
}

// foreignLocksSQL lists locked jobs of the given tasks whose holder's id does not
// start with the caller's own prefix.
const foreignLocksSQL = `select jobs.id, tasks.identifier, jobs.locked_by, jobs.locked_at
from graphile_worker._private_jobs as jobs
join graphile_worker._private_tasks as tasks on tasks.id = jobs.task_id
where tasks.identifier = any($1::text[])
  and jobs.locked_by is not null
  and not starts_with(jobs.locked_by, $2::text)
order by jobs.locked_at
limit 20`

// ForeignLocks is the startup ownership check: a task this process is about to own
// must have no job another worker (the TypeScript one, until it stops listing the
// task) is still running. A non-empty answer means the hand-over has not finished.
// ownPrefix is the start of every pool id this binary generates, so a crashed
// earlier run of itself is not foreign.
func (q *Queue) ForeignLocks(ctx context.Context, identifiers []string, ownPrefix string) ([]ForeignLock, error) {
	rows, err := q.pool.Query(ctx, foreignLocksSQL, identifiers, ownPrefix)
	if err != nil {
		return nil, fmt.Errorf("read foreign locks: %w", err)
	}
	defer rows.Close()
	var locks []ForeignLock
	for rows.Next() {
		var lock ForeignLock
		if err := rows.Scan(&lock.JobID, &lock.Identifier, &lock.LockedBy, &lock.LockedAt); err != nil {
			return nil, fmt.Errorf("scan foreign lock: %w", err)
		}
		locks = append(locks, lock)
	}
	return locks, rows.Err()
}
