package worker

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/contentcrypto"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/effects"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/events"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/graphile"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/jobs"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/secretstore"
)

// RunForgetSecretsTask is the task identifier of the job.
const RunForgetSecretsTask = "run.forget-secrets"

const (
	// defaultWaitExpireAfter is STUCK_WORK_EXPIRE_AFTER_MS's default
	// (packages/core/src/runs/stuck-work.ts:10): a question whose run holds its own
	// login or code waits this long before it ends.
	defaultWaitExpireAfter = 24 * time.Hour
	minWaitExpireAfter     = time.Minute
	maxWaitExpireAfter     = 30 * 24 * time.Hour

	// DeclineDelay is how long a job this process declined stays out of its own
	// queue. The owner of the unported case (the TypeScript worker, until it stops
	// listing the task) takes it in that time.
	DeclineDelay = 30 * time.Second
)

// WaitExpireAfter is waitExpireAfterMs: STUCK_WORK_EXPIRE_AFTER_MS in
// milliseconds, or 24 hours when it is blank, not a number, or outside one
// minute to thirty days.
func WaitExpireAfter(raw string) time.Duration {
	millis, ok := parseMillis(raw)
	if !ok {
		return defaultWaitExpireAfter
	}
	value := time.Duration(millis * float64(time.Millisecond))
	if value < minWaitExpireAfter || value > maxWaitExpireAfter {
		return defaultWaitExpireAfter
	}
	return value
}

// ForgetSecrets runs run.forget-secrets: a question that stays open while its run
// holds a login or code it took for itself ends once it has waited long enough, the
// way a stuck wait ends (expireRunSecrets, packages/adapters/src/secrets/
// run-secrets-expiry.ts).
type ForgetSecrets struct {
	DB     *db.DB
	Ring   *contentcrypto.KeyRing
	Vault  *secretstore.Persistence
	Events events.Publisher
	// Signals publishes the Space and chat-alert signals; it may be nil in a test.
	Signals *effects.Notifier
	Logger  *slog.Logger
	Now     func() time.Time
	// ExpireAfter is waitExpireAfterMs() as of process start.
	ExpireAfter time.Duration
}

// Declined is an expiry this port does not yet carry out. It is raised before any
// write and turns into graphile.ReturnError, so the job is handed back with its
// attempt uncounted for the process that can do it.
type declined struct{ reason string }

func (d *declined) Error() string { return "declined: " + d.reason }

// Reasons a job is declined. Each names a TypeScript behavior with no Go port yet.
const (
	// DeclinedSteering: unclaimed steering messages would start a follow-up run
	// (createPendingSteeringRun), which the Go service cannot create.
	DeclinedSteering = "pending steering needs a continuation run (createPendingSteeringRun is not ported)"
	// DeclinedPush: the stopped notice would be pushed to the user's devices
	// (ExpoPushProvider.deliver is not ported).
	DeclinedPush = "the stopped notice needs an Expo push (push delivery is not ported)"
)

// Task is the graphile task function.
func (h *ForgetSecrets) Task(ctx context.Context, job *graphile.Job) error {
	payload, correlation, err := ParseRunPayload(job.Payload)
	if err != nil {
		return err
	}
	logger := h.logger().With("job.type", RunForgetSecretsTask, "run.id", payload.RunID)
	if correlation != nil {
		logger = logger.With("job.id", correlation.JobID, "trace.id", correlation.TraceID)
	}
	later, err := h.expireWaitHoldingSecrets(ctx, logger, payload.RunID)
	var back *declined
	switch {
	case errors.As(err, &back):
		return &graphile.ReturnError{Delay: DeclineDelay, Reason: back.reason}
	case err != nil:
		return err
	}
	if later.IsZero() {
		return nil
	}
	return h.requeue(ctx, payload.RunID, later)
}

func (h *ForgetSecrets) logger() *slog.Logger {
	if h.Logger != nil {
		return h.Logger
	}
	return slog.Default()
}

func (h *ForgetSecrets) now() time.Time {
	if h.Now != nil {
		return h.Now()
	}
	return time.Now()
}

// requeue is `deps.jobs.enqueue(runForgetSecretsJob(runId, later))`: the one
// pending cleanup of the run moves to when the wait comes due.
func (h *ForgetSecrets) requeue(ctx context.Context, runID string, due time.Time) error {
	return h.DB.System(ctx, "queue the next check that a waiting run forgets its secrets", func(tx pgx.Tx) error {
		return jobs.EnqueueIn(ctx, tx, jobs.RunForgetSecrets(runID, due))
	})
}

// candidate is STUCK_CANDIDATE_SELECT.
type candidate struct {
	ID        string
	Status    string
	UpdatedAt time.Time
	SpaceID   string
	ThreadID  string
	BotID     string
	UserID    string
	TaskID    string
	BotName   string
	Notify    bool
	GroupID   *string
}

// owner is the `run` owner of the TypeScript handler: the Space and user the job
// acts for. A run that is gone ends the job.
func (h *ForgetSecrets) owner(ctx context.Context, runID string) (db.Actor, bool, error) {
	var actor db.Actor
	found := false
	err := h.DB.System(ctx, "find the tenant a background job acts for", func(tx pgx.Tx) error {
		err := tx.QueryRow(ctx, `SELECT "userId", "spaceId" FROM runs WHERE id = $1`, runID).Scan(&actor.UserID, &actor.SpaceID)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		found = err == nil
		return err
	})
	return actor, found, err
}

// expireWaitHoldingSecrets is expireWaitHoldingSecrets
// (packages/adapters/src/runs/lifecycle/stuck-work.ts:335): when to look again while
// the run is still waiting and younger than the expiry, or zero.
func (h *ForgetSecrets) expireWaitHoldingSecrets(ctx context.Context, logger *slog.Logger, runID string) (time.Time, error) {
	actor, found, err := h.owner(ctx, runID)
	if err != nil || !found {
		return time.Time{}, err
	}
	var run candidate
	var holds bool
	var due time.Time
	err = h.DB.Tenant(ctx, actor, func(tx pgx.Tx) error {
		read, err := loadCandidate(ctx, tx, runID)
		if err != nil || read == nil {
			return err
		}
		run = *read
		if run.Status != "waiting_input" { // the one status guard; a run that moved on has nothing to expire or requeue
			return nil
		}
		if wake := run.UpdatedAt.Add(h.ExpireAfter); wake.After(h.now()) {
			due = wake
			return nil
		}
		holds, err = holdsOwnSecrets(ctx, tx, run)
		return err
	})
	if err != nil {
		return time.Time{}, err
	}
	// A run that is gone or no longer waiting leaves due zero and holds false, so it ends here.
	if !due.IsZero() {
		return due, nil
	}
	if !holds {
		return time.Time{}, nil
	}
	return time.Time{}, h.expireOne(ctx, logger, actor, run)
}

func loadCandidate(ctx context.Context, tx pgx.Tx, runID string) (*candidate, error) {
	var run candidate
	err := tx.QueryRow(ctx, `
		SELECT r.id, r.status, r."updatedAt", r."spaceId", r."threadId", r."botId", r."userId", r."taskId",
		       b.name, b."notifyOnFinish", t."groupId"
		FROM runs r
		JOIN bots b ON b.id = r."botId"
		JOIN threads t ON t.id = r."threadId"
		WHERE r.id = $1`, runID).Scan(&run.ID, &run.Status, &run.UpdatedAt, &run.SpaceID, &run.ThreadID,
		&run.BotID, &run.UserID, &run.TaskID, &run.BotName, &run.Notify, &run.GroupID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read run %s: %w", runID, err)
	}
	return &run, nil
}

// holdsOwnSecrets is runHoldsOwnSecrets (packages/db/src/runs/run-secrets.ts:93):
// any answer, code or login the run kept only for itself.
func holdsOwnSecrets(ctx context.Context, tx pgx.Tx, run candidate) (bool, error) {
	var holds bool
	err := tx.QueryRow(ctx, `
		SELECT EXISTS (
			SELECT 1 FROM secrets s
			WHERE s."userId" = $2 AND s."spaceId" = $3
			  AND (s.kind IN ('run-secret:' || $1, 'run-code:' || $1, 'run-code-spent:' || $1)
			       OR starts_with(s.kind, 'run-login:' || $1 || ':')))`,
		run.ID, run.UserID, run.SpaceID).Scan(&holds)
	if err != nil {
		return false, fmt.Errorf("read run secrets: %w", err)
	}
	return holds, nil
}

// noticesEnabled is stuck-work.ts:163: a group thread, or a bot that tells its owner
// when it finishes, gets told the run stopped.
func (c candidate) noticesEnabled() bool { return c.GroupID != nil || c.Notify }

// stoppedText is stuckWorkStatusMessage("waiting_input").
const stoppedText = "Stopped. This was still waiting for an answer."

// stuckExpiredNonce is stuckWorkExpiredNonce.
func stuckExpiredNonce(runID string) string { return "stuck-expired:" + runID }

// chatAlert is the ChatAlert publishChatAlert sends: key order is the schema's.
type chatAlert struct {
	Kind     string `json:"kind"`
	Title    string `json:"title"`
	Body     string `json:"body"`
	SpaceID  string `json:"spaceId"`
	BotID    string `json:"botId"`
	ThreadID string `json:"threadId"`
	GroupID  string `json:"groupId,omitempty"`
}

func (a chatAlert) marshal() string {
	body, err := json.Marshal(a)
	if err != nil {
		panic("worker: chat alert is not JSON: " + err.Error())
	}
	return string(body)
}
