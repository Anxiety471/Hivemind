package worker

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"strconv"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/contentcrypto"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/effects"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/graphile"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/runs"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/secretstore"
)

func openDB(t *testing.T) *db.DB {
	t.Helper()
	url := os.Getenv("RAKAZO_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("set RAKAZO_TEST_DATABASE_URL to the fixture database to run worker tests")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	database, err := db.Open(ctx, url, "rakazo-worker-tests")
	if err != nil {
		t.Fatalf("open database: %v", err)
	}
	t.Cleanup(database.Close)
	return database
}

type published struct {
	mu    sync.Mutex
	calls []int32
}

func (p *published) PublishThread(_ context.Context, _ string, cursor int32, _ string) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.calls = append(p.calls, cursor)
	return nil
}

type scene struct {
	database                                  *db.DB
	handler                                   *ForgetSecrets
	published                                 *published
	signals                                   *effects.Notifier
	userID, otherID, spaceID, botID, threadID string
	runID, taskID                             string
	now                                       time.Time
}

type sceneOptions struct {
	status         string
	notifyOnFinish bool
	groupID        bool
	updatedAgo     time.Duration
	secrets        []string // secret kinds with the %s replaced by the run id
	attempt        bool
}

// newScene seeds one user, a second Space member, a bot, a thread and one run.
func newScene(t *testing.T, options sceneOptions) *scene {
	t.Helper()
	database := openDB(t)
	suffix := strconv.FormatInt(time.Now().UnixNano(), 36)
	s := &scene{
		database: database, published: &published{},
		userID: "u-wk-" + suffix, otherID: "u2-wk-" + suffix, spaceID: "sp-wk-" + suffix,
		botID: "bot-wk-" + suffix, threadID: "th-wk-" + suffix, now: time.Now().UTC().Truncate(time.Millisecond),
	}
	if options.status == "" {
		options.status = "waiting_input"
	}
	ctx := context.Background()
	err := database.System(ctx, "seed worker scene", func(tx pgx.Tx) error {
		orgID := "org-wk-" + suffix
		var groupID any
		if options.groupID {
			groupID = "grp-wk-" + suffix
		}
		steps := []struct {
			sql  string
			args []any
		}{
			{`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES ($1, 'Worker User', $2, true, now(), now())`, []any{s.userID, s.userID + "@example.test"}},
			{`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES ($1, 'Other User', $2, true, now(), now())`, []any{s.otherID, s.otherID + "@example.test"}},
			{`INSERT INTO organization (id, name, slug, "createdAt") VALUES ($1, 'Worker Org', $2, now())`, []any{orgID, orgID}},
			{`INSERT INTO spaces (id, "organizationId", name, "isDefault", "createdAt") VALUES ($1, $2, 'Worker Space', true, now())`, []any{s.spaceID, orgID}},
			{`INSERT INTO member (id, "organizationId", "userId", role, "createdAt") VALUES ($1, $2, $3, 'owner', now())`, []any{"m1-" + suffix, orgID, s.userID}},
			{`INSERT INTO member (id, "organizationId", "userId", role, "createdAt") VALUES ($1, $2, $3, 'member', now())`, []any{"m2-" + suffix, orgID, s.otherID}},
			{`INSERT INTO bots (id, "spaceId", "userId", name, color, "notifyOnFinish", "createdAt", "updatedAt") VALUES ($1, $2, $3, 'Worker Bot', 'blue', $4, now(), now())`, []any{s.botID, s.spaceID, s.userID, options.notifyOnFinish}},
		}
		for _, step := range steps {
			if _, err := tx.Exec(ctx, step.sql, step.args...); err != nil {
				return err
			}
		}
		if options.groupID {
			if _, err := tx.Exec(ctx, `INSERT INTO chat_groups (id, "spaceId", "userId", name, "createdAt", "updatedAt") VALUES ($1, $2, $3, 'Group', now(), now())`,
				groupID, s.spaceID, s.userID); err != nil {
				return err
			}
		}
		if _, err := tx.Exec(ctx, `INSERT INTO threads (id, "spaceId", "userId", "botId", "groupId", "nextMessageSeq", "nextEventSeq", "createdAt")
			VALUES ($1, $2, $3, $4, $5, 1, 1, now())`, s.threadID, s.spaceID, s.userID, s.botID, groupID); err != nil {
			return err
		}
		created, err := runs.Create(ctx, tx, runs.CreateInput{
			SpaceID: s.spaceID, BotID: s.botID, ThreadID: s.threadID, UserID: s.userID,
			Prompt: "ask me", Trigger: "user", Status: options.status, TaskStatus: "running",
		})
		if err != nil {
			return err
		}
		s.runID, s.taskID = created.RunID, created.TaskID
		if _, err := tx.Exec(ctx, `UPDATE runs SET "updatedAt" = $2 WHERE id = $1`, s.runID, s.now.Add(-options.updatedAgo)); err != nil {
			return err
		}
		if options.attempt {
			if _, err := tx.Exec(ctx, `INSERT INTO attempts (id, "runId", fence, status, "startedAt") VALUES ($1, $2, 1, 'waiting_input', now())`, "at-"+suffix, s.runID); err != nil {
				return err
			}
		}
		for index, kind := range options.secrets {
			resolved := kind + s.runID
			if kind == "run-login:" {
				resolved += ":site"
			}
			if _, err := tx.Exec(ctx, `INSERT INTO secrets (id, "userId", "spaceId", kind, ciphertext, "createdAt") VALUES ($1, $2, $3, $4, 'plain', now())`,
				"sec"+strconv.Itoa(index)+"-"+suffix, s.userID, s.spaceID, resolved); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatalf("seed scene: %v", err)
	}
	t.Cleanup(func() {
		_ = database.System(context.Background(), "clean worker scene", func(tx pgx.Tx) error {
			_, err := tx.Exec(context.Background(), `DELETE FROM spaces WHERE id = $1`, s.spaceID)
			if err == nil {
				_, err = tx.Exec(context.Background(), `DELETE FROM "user" WHERE id = ANY($1::text[])`, []string{s.userID, s.otherID})
			}
			_, _ = tx.Exec(context.Background(), `DELETE FROM graphile_worker._private_jobs WHERE key = $1`, "run.forget-secrets:"+s.runID)
			return err
		})
	})
	store, err := secretstore.NewStore("worker-test-encryption-key-0123456789")
	if err != nil {
		t.Fatal(err)
	}
	writer := secretstore.NewWriter(store, nil)
	s.handler = &ForgetSecrets{
		DB: database, Ring: contentcrypto.NoEncryptionKeyRing(),
		Vault: secretstore.NewPersistence(database, writer), Events: s.published,
		Now: func() time.Time { return s.now }, ExpireAfter: 24 * time.Hour,
	}
	return s
}

func (s *scene) job() *graphile.Job {
	return &graphile.Job{TaskIdentifier: RunForgetSecretsTask,
		Payload: []byte(`{"runId":"` + s.runID + `","__rakazoLog":{"v":1,"correlation":{"jobId":"j","traceId":"t"}}}`)}
}

type runView struct {
	status, errText string
	completed       bool
	leaseCleared    bool
}

func (s *scene) run(t *testing.T) runView {
	t.Helper()
	var v runView
	var errText *string
	var completed *time.Time
	err := s.database.System(context.Background(), "read run", func(tx pgx.Tx) error {
		return tx.QueryRow(context.Background(), `SELECT status, error, "completedAt", "leaseOwner" IS NULL AND "leaseExpiresAt" IS NULL FROM runs WHERE id = $1`, s.runID).
			Scan(&v.status, &errText, &completed, &v.leaseCleared)
	})
	if err != nil {
		t.Fatal(err)
	}
	if errText != nil {
		v.errText = *errText
	}
	v.completed = completed != nil
	return v
}

func (s *scene) count(t *testing.T, sql string, args ...any) int {
	t.Helper()
	var n int
	if err := s.database.System(context.Background(), "count", func(tx pgx.Tx) error {
		return tx.QueryRow(context.Background(), sql, args...).Scan(&n)
	}); err != nil {
		t.Fatal(err)
	}
	return n
}

func (s *scene) queuedJob(t *testing.T) (time.Time, bool) {
	t.Helper()
	var at time.Time
	err := s.database.System(context.Background(), "read job", func(tx pgx.Tx) error {
		return tx.QueryRow(context.Background(), `SELECT run_at FROM graphile_worker._private_jobs WHERE key = $1`, "run.forget-secrets:"+s.runID).Scan(&at)
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return time.Time{}, false
	}
	if err != nil {
		t.Fatal(err)
	}
	return at, true
}

// A run that is not waiting is neither expired nor looked at again later, whatever its age: a
// requeue for a run that moved on would keep a dead job in the queue until the window passes.
func TestForgetSecretsDoesNotRequeueARunThatIsNotWaiting(t *testing.T) {
	s := newScene(t, sceneOptions{status: "queued", updatedAgo: time.Hour, secrets: []string{"run-secret:"}})
	if err := s.handler.Task(context.Background(), s.job()); err != nil {
		t.Fatal(err)
	}
	if _, queued := s.queuedJob(t); queued {
		t.Fatal("a run that is not waiting was queued for a later check")
	}
	if v := s.run(t); v.status != "queued" {
		t.Fatalf("run = %+v; only a waiting run is touched", v)
	}
}

// The wait becomes due between the first look and the end of the handler: the first clock read says
// "1 s early", every later one "1 s late". The decision is taken once, so the job is requeued for the
// moment it came due rather than ending with the wait neither expired nor looked at again (the code
// before 6421330d5 read the clock twice and lost the job here).
func TestForgetSecretsDecidesOnceWhenTheWaitComesDueMidHandler(t *testing.T) {
	for _, holds := range []bool{true, false} {
		secrets := []string{"mcp-token:"}
		if holds {
			secrets = []string{"run-secret:"}
		}
		s := newScene(t, sceneOptions{updatedAgo: 24*time.Hour - time.Second, attempt: true, secrets: secrets})
		var reads atomic.Int32
		base := s.now
		s.handler.Now = func() time.Time {
			if reads.Add(1) == 1 {
				return base
			}
			return base.Add(2 * time.Second)
		}
		if err := s.handler.Task(context.Background(), s.job()); err != nil {
			t.Fatal(err)
		}
		_, queued := s.queuedJob(t)
		if v := s.run(t); v.status != "waiting_input" || !queued {
			t.Fatalf("holds=%v: status %s, requeued %v; a wait that was not due at the read is requeued, not lost", holds, v.status, queued)
		}
		if reads.Load() != 1 {
			t.Fatalf("holds=%v: the clock was read %d times; the due decision is taken once", holds, reads.Load())
		}
	}
}

func TestForgetSecretsDoesNothingForAMissingOrMovedOnRun(t *testing.T) {
	s := newScene(t, sceneOptions{status: "queued", updatedAgo: 48 * time.Hour, secrets: []string{"run-secret:"}})
	if err := s.handler.Task(context.Background(), s.job()); err != nil {
		t.Fatal(err)
	}
	if v := s.run(t); v.status != "queued" {
		t.Fatalf("run = %+v; only a waiting run is touched", v)
	}
	if n := s.count(t, `SELECT count(*) FROM secrets WHERE "userId" = $1`, s.userID); n != 1 {
		t.Fatalf("secrets = %d, want 1 kept", n)
	}
	gone := &graphile.Job{TaskIdentifier: RunForgetSecretsTask, Payload: []byte(`{"runId":"no-such-run"}`)}
	if err := s.handler.Task(context.Background(), gone); err != nil {
		t.Fatalf("a run that is gone ends the job: %v", err)
	}
	for _, bad := range []string{`{}`, `{"runId":""}`, `{"runId":3}`, `[]`, `"x"`} {
		if err := s.handler.Task(context.Background(), &graphile.Job{Payload: []byte(bad)}); err == nil {
			t.Fatalf("payload %s must fail the job", bad)
		}
	}
}

func TestForgetSecretsRequeuesAWaitThatIsNotDueYet(t *testing.T) {
	s := newScene(t, sceneOptions{updatedAgo: 2 * time.Hour, secrets: []string{"run-secret:"}})
	if err := s.handler.Task(context.Background(), s.job()); err != nil {
		t.Fatal(err)
	}
	at, ok := s.queuedJob(t)
	want := s.now.Add(-2 * time.Hour).Add(24 * time.Hour)
	if !ok || !at.Equal(want) {
		t.Fatalf("queued job at %v (found %v), want %v", at, ok, want)
	}
	if v := s.run(t); v.status != "waiting_input" {
		t.Fatalf("run = %+v; a wait that is not due stays", v)
	}
}

func TestForgetSecretsLeavesADueWaitWithoutItsOwnSecrets(t *testing.T) {
	s := newScene(t, sceneOptions{updatedAgo: 48 * time.Hour, secrets: []string{"mcp-token:", "run-secret-other:"}})
	if err := s.handler.Task(context.Background(), s.job()); err != nil {
		t.Fatal(err)
	}
	if v := s.run(t); v.status != "waiting_input" {
		t.Fatalf("run = %+v; a question holding nothing of its own stays open", v)
	}
	if _, queued := s.queuedJob(t); queued {
		t.Fatal("a run that holds no secrets is not checked again")
	}
}

func TestForgetSecretsEndsADueWaitThatHoldsItsOwnSecrets(t *testing.T) {
	s := newScene(t, sceneOptions{updatedAgo: 48 * time.Hour, attempt: true,
		secrets: []string{"run-secret:", "run-code:", "run-code-spent:", "run-login:", "mcp-token:"}})
	if err := s.handler.Task(context.Background(), s.job()); err != nil {
		t.Fatal(err)
	}
	v := s.run(t)
	if v.status != "cancelled" || v.errText != stoppedText || !v.completed || !v.leaseCleared {
		t.Fatalf("run = %+v", v)
	}
	if n := s.count(t, `SELECT count(*) FROM secrets WHERE "userId" = $1`, s.userID); n != 1 {
		t.Fatalf("secrets left = %d; the run's four go and the unrelated one stays", n)
	}
	if n := s.count(t, `SELECT count(*) FROM attempts WHERE "runId" = $1 AND status = 'cancelled' AND "finishedAt" IS NOT NULL`, s.runID); n != 1 {
		t.Fatalf("cancelled attempts = %d", n)
	}
	if n := s.count(t, `SELECT count(*) FROM tasks WHERE id = $1 AND status = 'cancelled'`, s.taskID); n != 1 {
		t.Fatal("the task is cancelled with its only run")
	}
	if n := s.count(t, `SELECT count(*) FROM messages WHERE "threadId" = $1 AND role = 'system' AND "clientNonce" = $2 AND "botId" = $3 AND seq = 1`,
		s.threadID, "stuck-expired:"+s.runID, s.botID); n != 1 {
		t.Fatal("the status line is not in the thread")
	}
	if n := s.count(t, `SELECT "nextMessageSeq" FROM threads WHERE id = $1`, s.threadID); n != 2 {
		t.Fatalf("nextMessageSeq = %d, want 2", n)
	}
	if n := s.count(t, `SELECT count(*) FROM thread_reads WHERE "threadId" = $1 AND unread AND "lastReadSeq" = 0`, s.threadID); n != 2 {
		t.Fatalf("unread members = %d, want both", n)
	}
	if n := s.count(t, `SELECT count(*) FROM events WHERE "threadId" = $1 AND type IN ('thread.message.created', 'run.cancelled')`, s.threadID); n != 2 {
		t.Fatalf("events = %d, want the message and the cancel", n)
	}
	s.published.mu.Lock()
	calls := append([]int32(nil), s.published.calls...)
	s.published.mu.Unlock()
	if len(calls) != 1 || calls[0] != 2 {
		t.Fatalf("thread cursor published %v, want [2] (the run.cancelled event)", calls)
	}
	// A second delivery finds the run cancelled.
	if err := s.handler.Task(context.Background(), s.job()); err != nil {
		t.Fatal(err)
	}
	if n := s.count(t, `SELECT count(*) FROM messages WHERE "threadId" = $1`, s.threadID); n != 1 {
		t.Fatalf("messages = %d; the expiry must be idempotent", n)
	}
}

func TestForgetSecretsKeepsTheTaskWhileASiblingRunIsActive(t *testing.T) {
	s := newScene(t, sceneOptions{updatedAgo: 48 * time.Hour, secrets: []string{"run-secret:"}})
	if err := s.database.System(context.Background(), "sibling", func(tx pgx.Tx) error {
		_, err := tx.Exec(context.Background(), `INSERT INTO runs (id, "spaceId", "botId", "threadId", "taskId", "userId", status, trigger, "createdAt", "updatedAt")
			SELECT $1, "spaceId", "botId", "threadId", "taskId", "userId", 'queued', 'user', now(), now() FROM runs WHERE id = $2`, s.runID+"-sib", s.runID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.handler.Task(context.Background(), s.job()); err != nil {
		t.Fatal(err)
	}
	if n := s.count(t, `SELECT count(*) FROM tasks WHERE id = $1 AND status = 'cancelled'`, s.taskID); n != 0 {
		t.Fatal("the task must stay while another of its runs is active")
	}
}

func TestForgetSecretsDeclinesPendingSteeringWithoutWriting(t *testing.T) {
	s := newScene(t, sceneOptions{updatedAgo: 48 * time.Hour, attempt: true, secrets: []string{"run-secret:"}})
	if err := s.database.System(context.Background(), "steering", func(tx pgx.Tx) error {
		if _, err := tx.Exec(context.Background(), `INSERT INTO messages (id, "threadId", seq, role, blocks, "createdAt") VALUES ('m-st-'||$1, $2, 0, 'user', '[]'::jsonb, now())`, s.runID, s.threadID); err != nil {
			return err
		}
		_, err := tx.Exec(context.Background(), `INSERT INTO steering_messages (id, "messageId", "botId", "userId", "createdAt") VALUES ('st-'||$1, 'm-st-'||$1, $2, $3, now())`, s.runID, s.botID, s.userID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	err := s.handler.Task(context.Background(), s.job())
	var back *graphile.ReturnError
	if !errors.As(err, &back) || back.Reason != DeclinedSteering || back.Delay != 30*time.Second {
		t.Fatalf("Task = %v, want the steering decline", err)
	}
	if v := s.run(t); v.status != "waiting_input" {
		t.Fatalf("run = %+v; a declined job writes nothing", v)
	}
	if n := s.count(t, `SELECT count(*) FROM secrets WHERE "userId" = $1`, s.userID); n != 1 {
		t.Fatal("a declined job must not drop secrets")
	}
	if n := s.count(t, `SELECT count(*) FROM messages WHERE "threadId" = $1 AND role = 'system'`, s.threadID); n != 0 {
		t.Fatal("a declined job must not post the status line")
	}
	if n := s.count(t, `SELECT "nextMessageSeq" FROM threads WHERE id = $1`, s.threadID); n != 1 {
		t.Fatalf("nextMessageSeq = %d; the rollback must undo the advance", n)
	}
}

func TestForgetSecretsDeclinesAPushOnlyWhenTheUserHasRegistrations(t *testing.T) {
	s := newScene(t, sceneOptions{updatedAgo: 48 * time.Hour, notifyOnFinish: true, secrets: []string{"run-secret:"}})
	if err := s.database.System(context.Background(), "registration", func(tx pgx.Tx) error {
		_, err := tx.Exec(context.Background(), `INSERT INTO push_registrations ("userId", "tokenDigest", "sessionId", ciphertext, "updatedAt") VALUES ($1, $2, 'sess', 'x', now())`, s.userID, "dg-"+s.runID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	err := s.handler.Task(context.Background(), s.job())
	var back *graphile.ReturnError
	if !errors.As(err, &back) || back.Reason != DeclinedPush || back.Delay != 30*time.Second {
		t.Fatalf("Task = %v, want the push decline", err)
	}
	if v := s.run(t); v.status != "waiting_input" {
		t.Fatalf("run = %+v", v)
	}
	// Without the registration the notice has nothing to deliver, and the run ends.
	if err := s.database.System(context.Background(), "unregister", func(tx pgx.Tx) error {
		_, err := tx.Exec(context.Background(), `DELETE FROM push_registrations WHERE "userId" = $1`, s.userID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.handler.Task(context.Background(), s.job()); err != nil {
		t.Fatal(err)
	}
	if v := s.run(t); v.status != "cancelled" {
		t.Fatalf("run = %+v", v)
	}
}

func TestExpireStuckRunLosesToANewerEpisode(t *testing.T) {
	s := newScene(t, sceneOptions{updatedAgo: 48 * time.Hour, secrets: []string{"run-secret:"}})
	stale := candidate{ID: s.runID, Status: "waiting_input", UpdatedAt: s.now.Add(-49 * time.Hour), SpaceID: s.spaceID,
		ThreadID: s.threadID, BotID: s.botID, UserID: s.userID, TaskID: s.taskID}
	state := s.handler.Vault.NewState()
	var result *expiry
	err := runs.ThreadLockTransaction(context.Background(), s.database, db.Actor{UserID: s.userID, SpaceID: s.spaceID}, s.threadID,
		func(ctx context.Context, tx pgx.Tx) error {
			var err error
			result, err = s.handler.expireStuckRun(ctx, tx, runs.Canceller{Ring: s.handler.Ring, Vault: s.handler.Vault}, state, stale)
			return err
		})
	if err != nil || result != nil {
		t.Fatalf("expireStuckRun = %v, %v; a run answered since it was read is not cancelled", result, err)
	}
	if v := s.run(t); v.status != "waiting_input" {
		t.Fatalf("run = %+v", v)
	}
}

func TestWaitExpireAfterFollowsTheEnvironmentRule(t *testing.T) {
	day := 24 * time.Hour
	for raw, want := range map[string]time.Duration{
		"": day, "  ": day, "abc": day, "59999": day, "60000": time.Minute, "3600000": time.Hour,
		"2592000000": 30 * day, "2592000001": day, "Infinity": day, "1e6": 1000 * time.Second, "0x10000": 65536 * time.Millisecond,
		" 120000 ": 2 * time.Minute, "-5": day, "1_000": day,
	} {
		if got := WaitExpireAfter(raw); got != want {
			t.Errorf("WaitExpireAfter(%q) = %v, want %v", raw, got, want)
		}
	}
}

func TestUnwrapReadsBothStoredShapes(t *testing.T) {
	sidecar, c, err := Unwrap([]byte(`{"runId":"r","__rakazoLog":{"v":1,"correlation":{"jobId":"j","traceId":"t","parentSpanId":"p"}}}`))
	if err != nil || string(sidecar) != `{"runId":"r"}` || c == nil || c.JobID != "j" || c.TraceID != "t" || c.ParentSpanID != "p" {
		t.Fatalf("sidecar = %s %+v %v", sidecar, c, err)
	}
	nested, c, err := Unwrap([]byte(`{"v":1,"correlation":{"jobId":"j","traceId":"t"},"payload":[1,2]}`))
	if err != nil || string(nested) != `[1,2]` || c == nil {
		t.Fatalf("envelope = %s %+v %v", nested, c, err)
	}
	for _, plain := range []string{`{"runId":"r"}`, `{"runId":"r","__rakazoLog":{"v":2}}`, `[1]`, `"x"`, `{"v":1,"correlation":{"jobId":1,"traceId":"t"},"payload":1}`} {
		got, c, err := Unwrap([]byte(plain))
		if err != nil || c != nil || string(got) != plain {
			t.Fatalf("Unwrap(%s) = %s %+v %v; an unmarked payload is returned as is", plain, got, c, err)
		}
	}
}

// With notices off (and not a group thread) the stopped run sends nothing, so a user who has a push
// registration is not declined: the run must end. (A decline here would return the job every 30 s
// forever, review W-Q1 P2-3.)
func TestForgetSecretsExpiresWhenNoticesAreOffEvenWithARegistration(t *testing.T) {
	s := newScene(t, sceneOptions{updatedAgo: 48 * time.Hour, notifyOnFinish: false, secrets: []string{"run-secret:"}})
	if err := s.database.System(context.Background(), "registration", func(tx pgx.Tx) error {
		_, err := tx.Exec(context.Background(), `INSERT INTO push_registrations ("userId", "tokenDigest", "sessionId", ciphertext, "updatedAt") VALUES ($1, $2, 'sess', 'x', now())`, s.userID, "dg-"+s.runID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.handler.Task(context.Background(), s.job()); err != nil {
		t.Fatalf("Task = %v; with notices off nothing is pushed, so the job must not be declined", err)
	}
	if v := s.run(t); v.status != "cancelled" {
		t.Fatalf("run = %+v; the wait must end", v)
	}
}

// A spent code (run-code-spent:<runId>) is one of the run's own secrets: the wait ends.
func TestForgetSecretsCountsASpentCodeAsItsOwnSecret(t *testing.T) {
	s := newScene(t, sceneOptions{updatedAgo: 48 * time.Hour, secrets: []string{"run-code-spent:"}})
	if err := s.handler.Task(context.Background(), s.job()); err != nil {
		t.Fatalf("Task = %v", err)
	}
	if v := s.run(t); v.status != "cancelled" {
		t.Fatalf("run = %+v; a run holding only a spent code still expires", v)
	}
	if n := s.count(t, `SELECT count(*) FROM secrets WHERE "userId" = $1`, s.userID); n != 0 {
		t.Fatalf("secrets = %d; the run's own secrets (a spent code included) are dropped", n)
	}
}

// A wait that is a few minutes past its window ends: the due test is updatedAt + window, not a
// coarser rule that would requeue it again.
func TestForgetSecretsExpiresAWaitJustPastItsWindow(t *testing.T) {
	s := newScene(t, sceneOptions{updatedAgo: 24*time.Hour + 30*time.Minute, secrets: []string{"run-secret:"}})
	if err := s.handler.Task(context.Background(), s.job()); err != nil {
		t.Fatalf("Task = %v", err)
	}
	if v := s.run(t); v.status != "cancelled" {
		t.Fatalf("run = %+v; 24h30m is past a 24 h window", v)
	}
}

// The expiry expires the run's computer leases and deletes its transient events, like
// expireStuckRun's expireComputerExecutionLeases and transientRunEventsWhere.
func TestForgetSecretsExpiresLeasesAndDeletesTransientEvents(t *testing.T) {
	s := newScene(t, sceneOptions{updatedAgo: 48 * time.Hour, secrets: []string{"run-secret:"}})
	if err := s.database.System(context.Background(), "lease and event", func(tx pgx.Tx) error {
		if _, err := tx.Exec(context.Background(), `INSERT INTO computers (id, "spaceId", "userId", kind, "updatedAt", "scopeKey", "homeKey")
			VALUES ($1, $2, $3, 'local', now(), $1, $1)`, "pc-"+s.runID, s.spaceID, s.userID); err != nil {
			return err
		}
		if _, err := tx.Exec(context.Background(), `INSERT INTO computer_execution_leases (id, "computerId", "botId", "runId", fence, "expiresAt", "createdAt", "updatedAt")
			VALUES ($1, $2, $3, $4, 1, now() + interval '1 hour', now(), now())`,
			"lease-"+s.runID, "pc-"+s.runID, s.botID, s.runID); err != nil {
			return err
		}
		_, err := tx.Exec(context.Background(), `INSERT INTO events (id, "spaceId", "threadId", "botId", seq, type, payload)
			VALUES ($1, $2, $3, $4, 900, 'thread.progress', '{}'::jsonb)`, "ev-"+s.runID, s.spaceID, s.threadID, s.botID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.database.System(context.Background(), "event run", func(tx pgx.Tx) error {
		_, err := tx.Exec(context.Background(), `UPDATE events SET "runId" = $2 WHERE id = $1`, "ev-"+s.runID, s.runID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.handler.Task(context.Background(), s.job()); err != nil {
		t.Fatalf("Task = %v", err)
	}
	var expiresAt time.Time
	if err := s.database.System(context.Background(), "read lease", func(tx pgx.Tx) error {
		return tx.QueryRow(context.Background(), `SELECT "expiresAt" FROM computer_execution_leases WHERE "runId" = $1`, s.runID).Scan(&expiresAt)
	}); err != nil {
		t.Fatal(err)
	}
	if !expiresAt.Equal(time.Unix(0, 0).UTC()) {
		t.Fatalf("lease expiresAt = %v; the expiry ends it at the epoch", expiresAt)
	}
	if n := s.count(t, `SELECT count(*) FROM events WHERE "runId" = $1 AND type = 'thread.progress'`, s.runID); n != 0 {
		t.Fatalf("transient events = %d; the expiry deletes them", n)
	}
}

// signalWatcher listens on rakazo_events the way the realtime fan-out does and keeps every
// {"topic","payload"} envelope the scene's own topics produce.
type signalWatcher struct {
	conn *pgx.Conn
}

func (s *scene) watchSignals(t *testing.T) *signalWatcher {
	t.Helper()
	conn, err := pgx.Connect(context.Background(), os.Getenv("RAKAZO_TEST_DATABASE_URL"))
	if err != nil {
		t.Fatalf("listen connection: %v", err)
	}
	t.Cleanup(func() { _ = conn.Close(context.Background()) })
	if _, err := conn.Exec(context.Background(), `LISTEN rakazo_events`); err != nil {
		t.Fatalf("LISTEN: %v", err)
	}
	notifier := effects.NewNotifier(s.database, nil)
	s.handler.Signals = notifier
	s.signals = notifier
	return &signalWatcher{conn: conn}
}

// collect drains what arrived for the topics of this scene: topic -> payloads.
func (w *signalWatcher) collect(t *testing.T, signals *effects.Notifier, topics ...string) map[string][]string {
	t.Helper()
	signals.Wait()
	want := map[string]bool{}
	for _, topic := range topics {
		want[topic] = true
	}
	got := map[string][]string{}
	for {
		ctx, cancel := context.WithTimeout(context.Background(), 400*time.Millisecond)
		n, err := w.conn.WaitForNotification(ctx)
		cancel()
		if err != nil {
			return got
		}
		var envelope struct{ Topic, Payload string }
		if err := json.Unmarshal([]byte(n.Payload), &envelope); err != nil {
			t.Fatalf("envelope %q: %v", n.Payload, err)
		}
		if want[envelope.Topic] {
			got[envelope.Topic] = append(got[envelope.Topic], envelope.Payload)
		}
	}
}

// The expiry tells the Space its runs changed and, with notices on, tells the person: the frames
// are the only effect a user sees without reloading, so they are asserted, not just the rows.
func TestForgetSecretsPublishesTheSpaceChangeAndTheChatAlert(t *testing.T) {
	s := newScene(t, sceneOptions{updatedAgo: 48 * time.Hour, notifyOnFinish: true, secrets: []string{"run-secret:"}})
	watcher := s.watchSignals(t)
	if err := s.handler.Task(context.Background(), s.job()); err != nil {
		t.Fatalf("Task = %v", err)
	}
	got := watcher.collect(t, s.signals, "space-changes:"+s.spaceID, "chat-alerts:"+s.userID)
	if frames := got["space-changes:"+s.spaceID]; len(frames) != 1 || frames[0] != "runs" {
		t.Fatalf("space-changes frames = %q, want one \"runs\"", frames)
	}
	frames := got["chat-alerts:"+s.userID]
	if len(frames) != 1 {
		t.Fatalf("chat-alerts frames = %q, want exactly one", frames)
	}
	var alert chatAlert
	if err := json.Unmarshal([]byte(frames[0]), &alert); err != nil {
		t.Fatalf("alert %q: %v", frames[0], err)
	}
	if alert.SpaceID != s.spaceID || alert.BotID != s.botID || alert.ThreadID != s.threadID || alert.Kind == "" || alert.Body != stoppedText {
		t.Fatalf("alert = %+v, want this scene's space/bot/thread and the stopped text", alert)
	}
}

// With notices off the Space still hears that its runs changed; nobody gets an alert.
func TestForgetSecretsSendsNoChatAlertWhenNoticesAreOff(t *testing.T) {
	s := newScene(t, sceneOptions{updatedAgo: 48 * time.Hour, notifyOnFinish: false, secrets: []string{"run-secret:"}})
	watcher := s.watchSignals(t)
	if err := s.handler.Task(context.Background(), s.job()); err != nil {
		t.Fatalf("Task = %v", err)
	}
	got := watcher.collect(t, s.signals, "space-changes:"+s.spaceID, "chat-alerts:"+s.userID)
	if len(got["space-changes:"+s.spaceID]) != 1 {
		t.Fatalf("space-changes frames = %q, want one", got["space-changes:"+s.spaceID])
	}
	if frames := got["chat-alerts:"+s.userID]; len(frames) != 0 {
		t.Fatalf("chat-alerts frames = %q, want none with notices off", frames)
	}
}
