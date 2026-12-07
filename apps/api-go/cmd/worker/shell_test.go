package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"os"
	"os/exec"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/graphile"
)

// These tests run this package's own binary (the test binary re-executed with
// RAKAZO_WORKER_AS_MAIN=1, so main() is the real entry point) against the fixture database with a
// minimal environment: DATABASE_URL and ENCRYPTION_KEY, and nothing else. A worker that needs the
// API's auth or origin settings would refuse to start here.
//
// They own the run.forget-secrets rows of the fixture queue (deleted before and after), so, like the
// rest of the suite, they are meant to run with `go test -p 1`.

const (
	asMainEnv     = "RAKAZO_WORKER_AS_MAIN"
	shellTask     = "run.forget-secrets"
	testEncKey    = "worker-shell-test-encryption-key-0123456789"
	startupBudget = 60 * time.Second
)

func TestMain(m *testing.M) {
	if os.Getenv(asMainEnv) == "1" {
		main()
		return
	}
	os.Exit(m.Run())
}

func fixtureURL(t *testing.T) string {
	t.Helper()
	url := os.Getenv("RAKAZO_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("set RAKAZO_TEST_DATABASE_URL to the fixture database to run the worker shell tests")
	}
	return url
}

func fixturePool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	pool, err := pgxpool.New(context.Background(), fixtureURL(t))
	if err != nil {
		t.Fatalf("open fixture pool: %v", err)
	}
	t.Cleanup(pool.Close)
	return pool
}

// resetTask removes every job and the registration of run.forget-secrets, now and when the test ends.
func resetTask(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()
	wipe := func() {
		ctx := context.Background()
		_, _ = pool.Exec(ctx, `delete from graphile_worker._private_jobs where task_id in (select id from graphile_worker._private_tasks where identifier = $1)`, shellTask)
		_, _ = pool.Exec(ctx, `delete from graphile_worker._private_tasks where identifier = $1`, shellTask)
	}
	wipe()
	t.Cleanup(wipe)
}

func scalar(t *testing.T, pool *pgxpool.Pool, sql string, args ...any) int {
	t.Helper()
	var n int
	if err := pool.QueryRow(context.Background(), sql, args...).Scan(&n); err != nil {
		t.Fatalf("%s: %v", sql, err)
	}
	return n
}

type outcome struct {
	code           int
	stdout, stderr string
}

// minimalEnv is the whole environment of the worker process.
func minimalEnv(t *testing.T, overrides map[string]string) []string {
	t.Helper()
	env := map[string]string{asMainEnv: "1", "DATABASE_URL": fixtureURL(t), "ENCRYPTION_KEY": testEncKey}
	for name, value := range overrides {
		env[name] = value
	}
	var list []string
	for name, value := range env {
		if value != "" {
			list = append(list, name+"="+value)
		}
	}
	return list
}

func runWorker(t *testing.T, overrides map[string]string, args ...string) outcome {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), startupBudget)
	defer cancel()
	cmd := exec.CommandContext(ctx, os.Args[0], args...)
	cmd.Env = minimalEnv(t, overrides)
	var stdout, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	err := cmd.Run()
	code := 0
	var exit *exec.ExitError
	if errors.As(err, &exit) {
		code = exit.ExitCode()
	} else if err != nil {
		t.Fatalf("run worker %v: %v", args, err)
	}
	return outcome{code: code, stdout: stdout.String(), stderr: stderr.String()}
}

func TestListTasksNamesWhatTheBinaryImplements(t *testing.T) {
	got := runWorker(t, nil, "-list-tasks")
	if got.code != 0 || strings.TrimSpace(got.stdout) != shellTask {
		t.Fatalf("-list-tasks = %+v", got)
	}
}

func TestCheckRunsWithOnlyTheDatabaseAndTheEncryptionKey(t *testing.T) {
	resetTask(t, fixturePool(t))
	got := runWorker(t, nil, "-check", "-tasks", shellTask)
	if got.code != 0 {
		t.Fatalf("-check exit %d with only DATABASE_URL and ENCRYPTION_KEY set: %s", got.code, got.stderr)
	}
	var plan struct {
		Tasks []string `json:"tasks"`
	}
	if err := json.Unmarshal([]byte(got.stdout), &plan); err != nil || len(plan.Tasks) != 1 || plan.Tasks[0] != shellTask {
		t.Fatalf("plan = %q (%v)", got.stdout, err)
	}
	// The text an operator follows at 3 a.m. says what is true: the TS task list changes only on a restart.
	for _, want := range []string{"RESTART the TypeScript worker", "only then stop this worker"} {
		if !strings.Contains(got.stderr, want) {
			t.Errorf("hand-over text lacks %q:\n%s", want, got.stderr)
		}
	}
	if strings.Contains(got.stderr, "5 s") {
		t.Errorf("hand-over text still offers a 5 s reload: %s", got.stderr)
	}
}

func TestCheckRefusesWithoutTheDatabaseOrTheEncryptionKey(t *testing.T) {
	pool := fixturePool(t)
	resetTask(t, pool)
	// An empty override is dropped from the environment by minimalEnv.
	for name, want := range map[string]string{"DATABASE_URL": "DATABASE_URL is required", "ENCRYPTION_KEY": "ENCRYPTION_KEY"} {
		got := runWorker(t, map[string]string{name: ""}, "-check", "-tasks", shellTask)
		if got.code != 1 || !strings.Contains(got.stderr, want) {
			t.Errorf("without %s: exit %d, stderr %s", name, got.code, got.stderr)
		}
	}
}

func TestRefusesAConfigurationItCannotRunWith(t *testing.T) {
	resetTask(t, fixturePool(t))
	cases := []struct {
		name string
		args []string
		want string
	}{
		{"no tasks", []string{"-check"}, "no tasks to own"},
		{"a task this binary does not implement", []string{"-check", "-tasks", "run.continue"}, "not implemented"},
		{"concurrency 0", []string{"-check", "-tasks", shellTask, "-concurrency", "0"}, "concurrency 0"},
		{"a pool id without the binary's prefix", []string{"-check", "-tasks", shellTask, "-pool-id", "worker-abc"}, "must start with"},
	}
	for _, c := range cases {
		got := runWorker(t, nil, c.args...)
		if got.code != 1 || !strings.Contains(got.stderr, c.want) {
			t.Errorf("%s: exit %d, stderr %s", c.name, got.code, got.stderr)
		}
	}
}

// GRAPHILE_WORKER_SCHEMA is read the way the library reads it, so any value other than the exact
// default names a different schema there and is refused here: nothing is trimmed or folded.
func TestOnlyTheExactDefaultSchemaIsAccepted(t *testing.T) {
	resetTask(t, fixturePool(t))
	for _, schema := range []string{"other", "Graphile_Worker", " graphile_worker", "graphile_worker ", " "} {
		got := runWorker(t, map[string]string{"GRAPHILE_WORKER_SCHEMA": schema}, "-check", "-tasks", shellTask)
		if got.code != 1 || !strings.Contains(got.stderr, "GRAPHILE_WORKER_SCHEMA") {
			t.Errorf("schema %q: exit %d, stderr %s", schema, got.code, got.stderr)
		}
	}
	if got := runWorker(t, map[string]string{"GRAPHILE_WORKER_SCHEMA": "graphile_worker"}, "-check", "-tasks", shellTask); got.code != 0 {
		t.Errorf("the default schema name was refused: %s", got.stderr)
	}
}

// -check claims nothing and registers nothing: the task table and the job table are as it found them.
func TestCheckWritesNothing(t *testing.T) {
	pool := fixturePool(t)
	resetTask(t, pool)
	if got := runWorker(t, nil, "-check", "-tasks", shellTask); got.code != 0 {
		t.Fatalf("-check: %s", got.stderr)
	}
	if n := scalar(t, pool, `select count(*) from graphile_worker._private_tasks where identifier = $1`, shellTask); n != 0 {
		t.Fatalf("-check registered the task (%d rows)", n)
	}
}

// A job of an owned task that another pool has locked means the hand-over has not finished.
func TestCheckRefusesWhileAnotherWorkerHoldsAJobOfTheTask(t *testing.T) {
	pool := fixturePool(t)
	resetTask(t, pool)
	ctx := context.Background()
	if _, err := pool.Exec(ctx, `select graphile_worker.add_job($1, '{"runId":"shell-foreign"}'::json)`, shellTask); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `update graphile_worker._private_jobs set locked_by = 'worker-ts-demo', locked_at = now(), attempts = 1 where task_id in (select id from graphile_worker._private_tasks where identifier = $1)`, shellTask); err != nil {
		t.Fatal(err)
	}
	got := runWorker(t, nil, "-check", "-tasks", shellTask)
	if got.code != 1 || !strings.Contains(got.stderr, "ownership not handed over") || !strings.Contains(got.stderr, "worker-ts-demo") {
		t.Fatalf("exit %d, stderr %s", got.code, got.stderr)
	}
}

// A live worker registers its task, completes real jobs, and exits 0 on SIGTERM.
func TestLiveWorkerCompletesJobsAndExitsCleanlyOnSIGTERM(t *testing.T) {
	pool := fixturePool(t)
	resetTask(t, pool)
	ctx := context.Background()
	for _, id := range []string{"shell-no-run-1", "shell-no-run-2", "shell-no-run-3"} {
		if _, err := pool.Exec(ctx, `select graphile_worker.add_job($1, json_build_object('runId', $2::text))`, shellTask, id); err != nil {
			t.Fatal(err)
		}
	}
	cmd := exec.Command(os.Args[0], "-tasks", shellTask, "-poll-ms", "100", "-shutdown-grace-ms", "3000")
	cmd.Env = minimalEnv(t, nil)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	exited := make(chan error, 1)
	go func() { exited <- cmd.Wait() }()
	t.Cleanup(func() { _ = cmd.Process.Kill() })
	pending := func() int {
		return scalar(t, pool, `select count(*) from graphile_worker._private_jobs j join graphile_worker._private_tasks k on k.id = j.task_id where k.identifier = $1`, shellTask)
	}
	deadline := time.Now().Add(startupBudget)
	for pending() != 0 {
		select {
		case err := <-exited:
			t.Fatalf("worker exited early: %v\n%s", err, stderr.String())
		default:
		}
		if time.Now().After(deadline) {
			t.Fatalf("%d job(s) still pending:\n%s", pending(), stderr.String())
		}
		time.Sleep(100 * time.Millisecond)
	}
	if n := scalar(t, pool, `select count(*) from graphile_worker._private_tasks where identifier = $1`, shellTask); n != 1 {
		t.Fatalf("a live worker registers the task it consumes; rows = %d", n)
	}
	if err := cmd.Process.Signal(syscall.SIGTERM); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-exited:
		if err != nil {
			t.Fatalf("SIGTERM: %v\n%s", err, stderr.String())
		}
	case <-time.After(20 * time.Second):
		t.Fatal("the worker did not exit after SIGTERM")
	}
}

// A schema revision the consumer's SQL was not written for stops the start, in either direction.
// The wrong number cannot be staged in the shared schema, so the number read is replaced.
func TestRefusesASchemaRevisionItWasNotWrittenFor(t *testing.T) {
	t.Setenv("DATABASE_URL", fixtureURL(t))
	t.Setenv("ENCRYPTION_KEY", testEncKey)
	logger := slog.New(slog.NewJSONHandler(&bytes.Buffer{}, nil))
	options := func(revision int) runOptions {
		return runOptions{concurrency: 1, check: true, poll: time.Second, grace: time.Second,
			recordedRevision: func(int) int { return revision }}
	}
	for _, revision := range []int{0, 19, 21} {
		err := run(logger, []string{shellTask}, options(revision))
		if err == nil || !strings.Contains(err.Error(), "schema revision") {
			t.Errorf("revision %d: run = %v, want a refusal naming the schema revision", revision, err)
		}
	}
	if err := run(logger, []string{shellTask}, options(graphile.SchemaRevision)); err != nil {
		t.Errorf("the revision this consumer was written for was refused: %v", err)
	}
	if err := run(logger, []string{shellTask}, runOptions{concurrency: 1, check: true, poll: time.Second, grace: time.Second}); err != nil {
		t.Errorf("the fixture's own revision was refused: %v", err)
	}
}
