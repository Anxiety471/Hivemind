// Command jobsproof is the Go side of the W-Q1 proof. tools/wq1-proof.mts drives it
// over JSON lines: each request line is answered by one response line. It is a test
// driver, not a service, and must only be pointed at a fixture database.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"os"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/contentcrypto"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/effects"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/events"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/graphile"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/jobs"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/secretstore"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/worker"
)

type request struct {
	ID int    `json:"id"`
	Op string `json:"op"`

	// construct / enqueue
	Case  *constructorCase  `json:"case"`
	Cases []constructorCase `json:"cases"`

	// consume
	Task        string `json:"task"`
	ForMs       int    `json:"forMs"`
	Concurrency int    `json:"concurrency"`
	Real        bool   `json:"real"`

	// forget
	RunID         string `json:"runId"`
	Now           string `json:"now"`
	ExpireAfterMs int64  `json:"expireAfterMs"`
}

type response struct {
	ID       int             `json:"id"`
	OK       bool            `json:"ok,omitempty"`
	Error    string          `json:"error,omitempty"`
	Job      *jobView        `json:"job,omitempty"`
	Jobs     []jobView       `json:"jobs,omitempty"`
	Calls    []int           `json:"calls,omitempty"`
	Spans    []span          `json:"spans,omitempty"`
	Executed int             `json:"executed,omitempty"`
	Returned string          `json:"returned,omitempty"`
	Raw      json.RawMessage `json:"raw,omitempty"`
}

// span is when one handler call ran, in Unix milliseconds.
type span struct {
	N     int   `json:"n"`
	Start int64 `json:"start"`
	End   int64 `json:"end"`
}

// jobView is BackgroundJob as the TypeScript constructors return it.
type jobView struct {
	Name        string         `json:"name"`
	Payload     map[string]any `json:"payload"`
	AvailableAt *string        `json:"availableAt"`
	ReplaceKey  *string        `json:"replaceKey"`
	MaxAttempts *int           `json:"maxAttempts"`
	QueueName   *string        `json:"queueName"`
}

func view(job jobs.Job) jobView {
	out := jobView{Name: job.Name, Payload: job.Payload}
	if !job.RunAt.IsZero() {
		text := job.RunAt.UTC().Format("2006-01-02T15:04:05.000Z")
		out.AvailableAt = &text
	}
	if job.ReplaceKey != "" {
		out.ReplaceKey = &job.ReplaceKey
	}
	if job.MaxAttempts > 0 {
		out.MaxAttempts = &job.MaxAttempts
	}
	if job.QueueName != "" {
		out.QueueName = &job.QueueName
	}
	return out
}

func main() {
	ctx := context.Background()
	connectionString := os.Getenv("DATABASE_URL")
	if connectionString == "" {
		fmt.Fprintln(os.Stderr, "DATABASE_URL is required")
		os.Exit(2)
	}
	database, err := db.Open(ctx, connectionString, "rakazo-jobs-proof")
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(2)
	}
	defer database.Close()
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	env := &environment{database: database, logger: logger}
	if err := env.setup(ctx); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(2)
	}
	defer env.close()

	scanner := bufio.NewScanner(os.Stdin)
	scanner.Buffer(make([]byte, 1<<20), 1<<20)
	encoder := json.NewEncoder(os.Stdout)
	for scanner.Scan() {
		var in request
		if err := json.Unmarshal(scanner.Bytes(), &in); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(2)
		}
		out := env.handle(ctx, in)
		out.ID = in.ID
		if err := encoder.Encode(out); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(2)
		}
	}
}

type environment struct {
	database *db.DB
	logger   *slog.Logger
	ring     *contentcrypto.KeyRing
	vault    *secretstore.Persistence
	signals  *effects.Notifier
	closers  []func()
}

func (e *environment) close() {
	for _, closer := range e.closers {
		closer()
	}
}

func (e *environment) setup(ctx context.Context) error {
	masters, err := contentcrypto.MasterKeysFromEnv(os.Getenv)
	if err != nil {
		return err
	}
	provider, err := contentcrypto.NewLocalKeyProvider(masters)
	if err != nil {
		return err
	}
	store, err := contentcrypto.OpenPgSpaceKeyStore(ctx, e.database)
	if err != nil {
		return err
	}
	e.closers = append(e.closers, store.Close)
	e.ring = contentcrypto.NewKeyRing(provider, store, contentcrypto.KeyRingOptions{
		EncryptWrites: os.Getenv("CONTENT_ENCRYPTION") != "off",
	})
	secrets, err := secretstore.NewStore(os.Getenv("ENCRYPTION_KEY"))
	if err != nil {
		return err
	}
	e.signals = effects.NewNotifier(e.database, e.logger)
	writer := secretstore.NewWriter(secrets, secretstore.NewNotifier(&secretstore.PGPublisher{DB: e.database, Logger: e.logger}))
	e.vault = secretstore.NewPersistence(e.database, writer)
	return nil
}

func (e *environment) handle(ctx context.Context, in request) response {
	switch in.Op {
	case "construct":
		job, err := build(*in.Case)
		if err != nil {
			return response{Error: err.Error()}
		}
		out := view(job)
		return response{OK: true, Job: &out}
	case "enqueue":
		job, err := build(*in.Case)
		if err != nil {
			return response{Error: err.Error()}
		}
		err = e.database.System(ctx, "enqueue a proof job", func(tx pgx.Tx) error { return jobs.EnqueueIn(ctx, tx, job) })
		return response{OK: err == nil, Error: errorText(err)}
	case "enqueueMany":
		batch := make([]jobs.Job, 0, len(in.Cases))
		for _, one := range in.Cases {
			job, err := build(one)
			if err != nil {
				return response{Error: err.Error()}
			}
			batch = append(batch, job)
		}
		err := e.database.System(ctx, "enqueue a proof batch", func(tx pgx.Tx) error { return jobs.EnqueueManyIn(ctx, tx, batch) })
		return response{OK: err == nil, Error: errorText(err)}
	case "consume":
		return e.consume(ctx, in)
	case "forget":
		return e.forget(ctx, in)
	}
	return response{Error: "unknown op " + in.Op}
}

func errorText(err error) string {
	if err == nil {
		return ""
	}
	return err.Error()
}

// consume runs a graphile runner for forMs milliseconds. A job's payload names what
// the handler does: {"mode":"fail"} fails it, anything else completes it; {"n":k} is
// recorded in claim order; {"sleepMs":m} holds the job that long. With real set, the
// task is the run.forget-secrets handler itself, counted.
func (e *environment) consume(ctx context.Context, in request) response {
	var mu sync.Mutex
	var calls []int
	var spans []span
	executed := 0
	handler := func(_ context.Context, job *graphile.Job) error {
		payload, _, err := worker.Unwrap(job.Payload)
		if err != nil {
			return err
		}
		var body struct {
			Mode    string `json:"mode"`
			N       int    `json:"n"`
			SleepMs int    `json:"sleepMs"`
		}
		_ = json.Unmarshal(payload, &body)
		started := time.Now().UnixMilli()
		mu.Lock()
		calls = append(calls, body.N)
		mu.Unlock()
		if body.SleepMs > 0 {
			time.Sleep(time.Duration(body.SleepMs) * time.Millisecond)
		}
		mu.Lock()
		spans = append(spans, span{N: body.N, Start: started, End: time.Now().UnixMilli()})
		mu.Unlock()
		if body.Mode == "fail" {
			return fmt.Errorf("boom")
		}
		return nil
	}
	if in.Real {
		forget := e.forgetHandler(time.Time{}, 24*time.Hour)
		handler = func(ctx context.Context, job *graphile.Job) error {
			mu.Lock()
			executed++
			mu.Unlock()
			return forget.Task(ctx, job)
		}
	}
	runner, err := graphile.New(graphile.Config{
		Pool: e.database.Pool, Tasks: map[string]graphile.TaskFunc{in.Task: handler},
		Concurrency: max(in.Concurrency, 1), PollInterval: 50 * time.Millisecond,
		PoolID: fmt.Sprintf("rakazo-go-worker-proof-%d", time.Now().UnixNano()), Logger: e.logger,
		ShutdownGrace: 10 * time.Second,
	})
	if err != nil {
		return response{Error: err.Error()}
	}
	runCtx, cancel := context.WithTimeout(ctx, time.Duration(in.ForMs)*time.Millisecond)
	defer cancel()
	if err := runner.Run(runCtx); err != nil {
		return response{Error: err.Error()}
	}
	e.signals.Wait()
	mu.Lock()
	defer mu.Unlock()
	return response{OK: true, Calls: calls, Spans: spans, Executed: executed}
}

func (e *environment) forgetHandler(now time.Time, expireAfter time.Duration) *worker.ForgetSecrets {
	handler := &worker.ForgetSecrets{
		DB: e.database, Ring: e.ring, Vault: e.vault, Events: &events.PGPublisher{Pool: e.database.Pool},
		Signals: e.signals, Logger: e.logger, ExpireAfter: expireAfter,
	}
	if !now.IsZero() {
		handler.Now = func() time.Time { return now }
	}
	return handler
}

// forget runs the run.forget-secrets handler once, as the job would, at the given instant.
func (e *environment) forget(ctx context.Context, in request) response {
	var now time.Time
	if in.Now != "" {
		parsed, err := time.Parse(time.RFC3339Nano, in.Now)
		if err != nil {
			return response{Error: err.Error()}
		}
		now = parsed
	}
	handler := e.forgetHandler(now, time.Duration(in.ExpireAfterMs)*time.Millisecond)
	payload, _ := json.Marshal(map[string]any{
		"runId":       in.RunID,
		"__rakazoLog": map[string]any{"v": 1, "correlation": map[string]any{"jobId": "proof", "traceId": "proof"}},
	})
	err := handler.Task(ctx, &graphile.Job{TaskIdentifier: worker.RunForgetSecretsTask, Payload: payload})
	e.signals.Wait()
	var back *graphile.ReturnError
	if asReturn(err, &back) {
		return response{OK: true, Returned: back.Reason}
	}
	return response{OK: err == nil, Error: errorText(err)}
}
