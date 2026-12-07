// Command worker is the Go consumer of the graphile-worker queue the TypeScript
// worker also reads. It runs only the job types it is told to own, and refuses to
// start while the TypeScript worker still holds a job of one of them.
//
// It is a shell: nothing installs or starts it. Ownership of a job type moves in
// two steps by hand (design.md section 73): the TypeScript worker stops listing the
// identifier, then this binary is started with it in -tasks.
package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/config"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/contentcrypto"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/effects"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/events"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/graphile"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/secretstore"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/worker"
)

// poolPrefix starts every locked_by this binary writes, so the startup check can tell
// its own earlier run from another worker's.
const poolPrefix = "rakazo-go-worker-"

func main() {
	var (
		tasks       = flag.String("tasks", os.Getenv("RAKAZO_WORKER_TASKS"), "comma-separated job types to own (required); see -list-tasks")
		concurrency = flag.Int("concurrency", envInt("RAKAZO_WORKER_CONCURRENCY", 4), "jobs in flight at once")
		pollMs      = flag.Int("poll-ms", envInt("RAKAZO_WORKER_POLL_MS", 500), "milliseconds an idle worker waits between asking for work")
		graceMs     = flag.Int("shutdown-grace-ms", envInt("RAKAZO_WORKER_SHUTDOWN_GRACE_MS", 30_000), "milliseconds running jobs get to finish after SIGTERM before they are failed and released")
		poolID      = flag.String("pool-id", "", "locked_by value; default is generated and unique per process. Two live processes must never share one: each would delete the other's terminal writes")
		check       = flag.Bool("check", false, "validate the configuration and the ownership check, print the plan, and exit without claiming anything")
		list        = flag.Bool("list-tasks", false, "print the job types this binary implements, then exit")
	)
	flag.Parse()
	handlers := worker.Handlers{}
	if *list {
		fmt.Println(strings.Join(handlers.Identifiers(), "\n"))
		return
	}
	logger := slog.New(slog.NewJSONHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelInfo}))
	slog.SetDefault(logger)
	owned, err := parseTasks(*tasks, handlers.Identifiers())
	if err == nil {
		err = run(logger, owned, runOptions{
			concurrency: *concurrency, poll: time.Duration(*pollMs) * time.Millisecond,
			grace: time.Duration(*graceMs) * time.Millisecond, poolID: *poolID, check: *check,
		})
	}
	if err != nil {
		logger.Error("worker.failed", "error", err.Error())
		os.Exit(1)
	}
}

// parseTasks is the ownership list: non-empty, known, and without repeats.
func parseTasks(raw string, implemented []string) ([]string, error) {
	known := map[string]bool{}
	for _, name := range implemented {
		known[name] = true
	}
	var owned []string
	seen := map[string]bool{}
	for _, name := range strings.Split(raw, ",") {
		name = strings.TrimSpace(name)
		if name == "" || seen[name] {
			continue
		}
		if !known[name] {
			return nil, fmt.Errorf("task %q is not implemented in Go (implemented: %s)", name, strings.Join(implemented, ", "))
		}
		seen[name] = true
		owned = append(owned, name)
	}
	if len(owned) == 0 {
		return nil, errors.New("no tasks to own: pass -tasks or RAKAZO_WORKER_TASKS (a worker that owns nothing would claim nothing)")
	}
	sort.Strings(owned)
	return owned, nil
}

type runOptions struct {
	concurrency int
	poll, grace time.Duration
	poolID      string
	check       bool
	// recordedRevision maps the migration number read from graphile_worker.migrations; nil keeps it.
	// Tests use it to present a revision the shared fixture schema cannot be put into.
	recordedRevision func(int) int
}

func run(logger *slog.Logger, owned []string, options runOptions) error {
	if options.concurrency < 1 || options.concurrency > 64 {
		return fmt.Errorf("concurrency %d is outside 1 to 64", options.concurrency)
	}
	if options.poolID == "" {
		generated, err := newPoolID()
		if err != nil {
			return err
		}
		options.poolID = generated
	}
	if !strings.HasPrefix(options.poolID, poolPrefix) {
		return fmt.Errorf("pool id %q must start with %q so the ownership check can recognise this binary's locks", options.poolID, poolPrefix)
	}
	// Exactly as the library reads it (`process.env.GRAPHILE_WORKER_SCHEMA || "graphile_worker"`):
	// a padded value would name a different schema there, so it is refused rather than trimmed.
	if schema := os.Getenv("GRAPHILE_WORKER_SCHEMA"); schema != "" && schema != "graphile_worker" {
		return fmt.Errorf("GRAPHILE_WORKER_SCHEMA %q is not supported: this consumer's SQL names graphile_worker explicitly", schema)
	}
	deployment, err := config.LoadWorker()
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	root, err := db.Open(ctx, deployment.DatabaseURL, "rakazo-worker-go")
	if err != nil {
		return err
	}
	defer root.Close()
	connections := int32(options.concurrency + 2)
	handlerDB, err := root.NewPool(ctx, connections, "rakazo-worker-go-jobs")
	if err != nil {
		return err
	}
	defer handlerDB.Close()
	if err := handlerDB.StartupCheck(ctx); err != nil {
		return err
	}
	queueDB, err := root.NewPool(ctx, connections, "rakazo-worker-go-queue")
	if err != nil {
		return err
	}
	defer queueDB.Close()

	ring, closeRing, err := contentRing(ctx, root, deployment, logger)
	if err != nil {
		return err
	}
	defer closeRing()
	vault, err := secretVault(handlerDB, logger)
	if err != nil {
		return err
	}
	signals := effects.NewNotifier(handlerDB, logger)
	defer signals.Wait()
	expireAfter := worker.WaitExpireAfter(os.Getenv("STUCK_WORK_EXPIRE_AFTER_MS"))
	handlers := worker.Handlers{ForgetSecrets: &worker.ForgetSecrets{
		DB: handlerDB, Ring: ring, Vault: vault, Signals: signals, Logger: logger,
		Events: &events.PGPublisher{Pool: handlerDB.Pool}, ExpireAfter: expireAfter,
	}}
	if err := handlers.Check(); err != nil {
		return err
	}
	tasks := map[string]graphile.TaskFunc{}
	for name, task := range handlers.Tasks() {
		if contains(owned, name) {
			tasks[name] = task
		}
	}

	queue := graphile.NewQueue(queueDB.Pool, options.poolID)
	revision, err := queue.Revision(ctx)
	if err != nil {
		return err
	}
	if options.recordedRevision != nil {
		revision = options.recordedRevision(revision)
	}
	if revision != graphile.SchemaRevision {
		return fmt.Errorf("graphile_worker schema revision %d, but this consumer's SQL targets %d (graphile-worker 0.18.0); let the TypeScript worker migrate it first", revision, graphile.SchemaRevision)
	}
	if options.check {
		// A check writes nothing: the tasks are resolved read-only, so -check leaves the queue as it found it.
		if _, err := queue.LookupTasks(ctx, owned); err != nil {
			return err
		}
	} else if _, err := queue.EnsureTasks(ctx, owned); err != nil {
		return err
	}
	foreign, err := queue.ForeignLocks(ctx, owned, poolPrefix)
	if err != nil {
		return err
	}
	if len(foreign) > 0 {
		return fmt.Errorf("ownership not handed over: %d job(s) of %s are locked by another worker (first: job %d held by %s since %s); stop the other worker listing these tasks and let its jobs finish",
			len(foreign), strings.Join(owned, ", "), foreign[0].JobID, foreign[0].LockedBy, foreign[0].LockedAt.Format(time.RFC3339))
	}
	plan := map[string]any{
		"poolId": options.poolID, "tasks": owned, "concurrency": options.concurrency,
		"pollMs": options.poll.Milliseconds(), "shutdownGraceMs": options.grace.Milliseconds(),
		"waitExpireAfterMs": expireAfter.Milliseconds(),
	}
	if options.check {
		encoded, _ := json.Marshal(plan)
		fmt.Println(string(encoded))
		fmt.Fprintln(os.Stderr, handOver)
		return nil
	}

	runner, err := graphile.New(graphile.Config{
		Pool: queueDB.Pool, Tasks: tasks, Concurrency: options.concurrency,
		PollInterval: options.poll, PoolID: options.poolID, Logger: logger, ShutdownGrace: options.grace,
	})
	if err != nil {
		return err
	}
	logger.Info("worker.starting", "plan", plan)
	return runner.Run(ctx)
}

// handOver is what an operator follows when moving a task between the two workers. The
// TypeScript worker fixes its task list when it launches its runner, so changing the ownership
// row does nothing to a running one: only a restart makes it stop (or start) listing a task.
const handOver = "hand-over order (design.md 73a): " +
	"1) set worker_ownership owner='go' for each task; " +
	"2) RESTART the TypeScript worker: its task list is fixed per runner launch, so until it restarts it keeps claiming the task, and its drain can take up to JOB_DRAIN_TIMEOUT_MS; " +
	"3) run this check until no job of the task is locked by another pool; " +
	"4) start this worker. " +
	"Rollback: set the row back to 'ts', RESTART the TypeScript worker so it lists the task again, and only then stop this worker (SIGTERM releases its jobs); stopping this worker first leaves the task with no consumer. " +
	"The ownership cache is not a safety property; the restart is."

// newPoolID is a locked_by value no other process shares.
func newPoolID() (string, error) {
	host, _ := os.Hostname()
	var random [4]byte
	if _, err := rand.Read(random[:]); err != nil {
		return "", fmt.Errorf("pool id: %w", err)
	}
	return fmt.Sprintf("%s%s-%d-%s", poolPrefix, host, os.Getpid(), hex.EncodeToString(random[:])), nil
}

// secretVault is the gateway's credential store wiring (cmd/gateway buildSecretVault):
// the handler drops a run's stored secrets, so it needs the same encrypted store.
func secretVault(database *db.DB, logger *slog.Logger) (*secretstore.Persistence, error) {
	provider := strings.TrimSpace(os.Getenv("SECRET_STORE"))
	if provider != "" && provider != "encrypted" {
		return nil, fmt.Errorf("SECRET_STORE %q is not supported by the Go credential store: only \"encrypted\"", provider)
	}
	key, err := secretstore.ResolveEncryptionKey(os.Getenv)
	if err != nil {
		return nil, err
	}
	store, err := secretstore.NewStore(key)
	if err != nil {
		return nil, err
	}
	writer := secretstore.NewWriter(store, secretstore.NewNotifier(&secretstore.PGPublisher{DB: database, Logger: logger}))
	return secretstore.NewPersistence(database, writer), nil
}

// contentRing is the gateway's Space key ring (cmd/gateway contentRing).
func contentRing(ctx context.Context, database *db.DB, deployment config.Config, logger *slog.Logger) (*contentcrypto.KeyRing, func(), error) {
	provider, err := contentcrypto.NewLocalKeyProvider(deployment.MasterKeys)
	if err != nil {
		return nil, nil, err
	}
	store, err := contentcrypto.OpenPgSpaceKeyStore(ctx, database)
	if err != nil {
		return nil, nil, err
	}
	ring := contentcrypto.NewKeyRing(provider, store, contentcrypto.KeyRingOptions{EncryptWrites: deployment.ContentEncryption})
	if unreadable := ring.UnreadableMasterKeys(ctx); len(unreadable) > 0 {
		logger.Error("worker.master_keys_missing", "masterKeyIds", unreadable)
	}
	return ring, store.Close, nil
}

func contains(values []string, want string) bool {
	for _, value := range values {
		if value == want {
			return true
		}
	}
	return false
}

func envInt(name string, fallback int) int {
	if value, err := strconv.Atoi(strings.TrimSpace(os.Getenv(name))); err == nil {
		return value
	}
	return fallback
}
