package integration

import (
	"context"
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/needsyou"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/tickets"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/taskdetect"
)

// The apply is the Go half of the run tool's `syncTasksViaGoOrLocal`: when this service answers, the
// TypeScript local branch (packages/adapters/src/tasks/task-detect.ts:140-257, createTicket and
// updateTicket) does not run, and with it syncNeedsYouBackup (ticket-tools.ts:577, 763) and the
// notifier's triage (ticket-changes.ts:75). These tests drive the apply over the TypeScript oracle
// (tools/needsyou-fixture.mts) and read the graphile job rows it leaves.

type oracleFile struct {
	Now        int64 `json:"now"`
	Candidates []struct {
		Name        string          `json:"name"`
		Status      string          `json:"status"`
		Title       string          `json:"title"`
		Description *string         `json:"description"`
		Decision    json.RawMessage `json:"decision"`
		Ops         []struct {
			Op                  string         `json:"op"`
			Name                string         `json:"name"`
			Payload             map[string]any `json:"payload"`
			AvailableAtOffsetMs *int64         `json:"availableAtOffsetMs"`
			ReplaceKey          *string        `json:"replaceKey"`
			MaxAttempts         *int           `json:"maxAttempts"`
			QueueName           *string        `json:"queueName"`
			Key                 string         `json:"key"`
		} `json:"ops"`
	} `json:"candidates"`
}

type jobRow struct {
	Task        string
	Payload     map[string]any
	MaxAttempts int
	RunAt       time.Time
	Queue       *string
}

func jobByKey(t *testing.T, database *db.DB, key string) (jobRow, bool) {
	t.Helper()
	var row jobRow
	var payload []byte
	found := false
	err := database.System(context.Background(), "test read job", func(tx pgx.Tx) error {
		err := tx.QueryRow(context.Background(),
			`SELECT t.identifier, j.payload::text, j.max_attempts, j.run_at, q.queue_name
			   FROM graphile_worker._private_jobs j
			   JOIN graphile_worker._private_tasks t ON t.id = j.task_id
			   LEFT JOIN graphile_worker._private_job_queues q ON q.id = j.job_queue_id
			  WHERE j.key = $1`, key).
			Scan(&row.Task, &payload, &row.MaxAttempts, &row.RunAt, &row.Queue)
		if err == pgx.ErrNoRows {
			return nil
		}
		found = err == nil
		return err
	})
	if err != nil {
		t.Fatalf("read job %s: %v", key, err)
	}
	if found {
		if err := json.Unmarshal(payload, &row.Payload); err != nil {
			t.Fatalf("job payload %s: %v", payload, err)
		}
	}
	return row, found
}

func removeJobs(t *testing.T, database *db.DB, keys ...string) {
	t.Helper()
	t.Cleanup(func() {
		_ = database.System(context.Background(), "test clean jobs", func(tx pgx.Tx) error {
			for _, key := range keys {
				if _, err := tx.Exec(context.Background(), `SELECT graphile_worker.remove_job($1)`, key); err != nil {
					return err
				}
			}
			return nil
		})
	})
}

// requireBackupMatches asserts the backup job row (or its absence) against what TypeScript's
// syncNeedsYouBackup asked the publisher for, and the direct triage job against the rule.
func requireBackupMatches(t *testing.T, database *db.DB, name, spaceID, ticketID string, now time.Time,
	ops []struct {
		Op                  string         `json:"op"`
		Name                string         `json:"name"`
		Payload             map[string]any `json:"payload"`
		AvailableAtOffsetMs *int64         `json:"availableAtOffsetMs"`
		ReplaceKey          *string        `json:"replaceKey"`
		MaxAttempts         *int           `json:"maxAttempts"`
		QueueName           *string        `json:"queueName"`
		Key                 string         `json:"key"`
	}) {
	t.Helper()
	if len(ops) != 1 {
		t.Fatalf("%s: oracle has %d ops", name, len(ops))
	}
	op := ops[0]
	backup, backupFound := jobByKey(t, database, needsyou.BackupKey(ticketID))
	direct, directFound := jobByKey(t, database, needsyou.DirectKey(ticketID))
	if op.Op == "cancel" {
		if op.Key != "needs-you-triage:ticket-1" {
			t.Fatalf("%s: oracle cancels %q", name, op.Key)
		}
		if backupFound || directFound {
			t.Errorf("%s: not a candidate, but backup=%v direct=%v left queued", name, backupFound, directFound)
		}
		return
	}
	if !backupFound {
		t.Fatalf("%s: TypeScript enqueues the backup job, Go left none", name)
	}
	if backup.Task != op.Name {
		t.Errorf("%s: task %q, TypeScript %q", name, backup.Task, op.Name)
	}
	if op.ReplaceKey == nil || *op.ReplaceKey != "needs-you-triage:ticket-1" {
		t.Errorf("%s: oracle key %v", name, op.ReplaceKey)
	}
	wantPayload := map[string]any{"spaceId": spaceID, "ticketId": ticketID}
	if op.Payload["spaceId"] != "space-1" || op.Payload["ticketId"] != "ticket-1" || len(op.Payload) != 2 {
		t.Errorf("%s: oracle payload %v", name, op.Payload)
	}
	log, ok := backup.Payload["__rakazoLog"].(map[string]any)
	if !ok || log["v"] != float64(1) {
		t.Errorf("%s: payload carries no correlation envelope: %v", name, backup.Payload)
	}
	delete(backup.Payload, "__rakazoLog")
	if got, _ := json.Marshal(backup.Payload); string(got) != mustJSON(wantPayload) {
		t.Errorf("%s: payload %s, want %s", name, got, mustJSON(wantPayload))
	}
	if op.MaxAttempts == nil || backup.MaxAttempts != *op.MaxAttempts {
		t.Errorf("%s: max_attempts %d, TypeScript %v", name, backup.MaxAttempts, op.MaxAttempts)
	}
	if op.AvailableAtOffsetMs == nil || !backup.RunAt.Equal(now.Add(time.Duration(*op.AvailableAtOffsetMs)*time.Millisecond)) {
		t.Errorf("%s: run_at %s, TypeScript offset %v from %s", name, backup.RunAt, op.AvailableAtOffsetMs, now)
	}
	if backup.Queue != nil || op.QueueName != nil {
		t.Errorf("%s: queue %v, TypeScript %v", name, backup.Queue, op.QueueName)
	}
	if !directFound || direct.Task != "ticket.needs-you-triage" || direct.MaxAttempts != 1 {
		t.Errorf("%s: direct triage job = %+v found=%v", name, direct, directFound)
	}
}

func mustJSON(value any) string {
	encoded, err := json.Marshal(value)
	if err != nil {
		panic(err)
	}
	return string(encoded)
}

func loadNeedsYouOracle(t *testing.T) oracleFile {
	t.Helper()
	raw, err := os.ReadFile("../needsyou/testdata/needsyou-oracle.json")
	if err != nil {
		t.Fatal(err)
	}
	var value oracleFile
	if err := json.Unmarshal(raw, &value); err != nil {
		t.Fatal(err)
	}
	return value
}

func seedBoard(t *testing.T, database *db.DB, spaceID, suffix string) string {
	t.Helper()
	id := "bd-" + suffix
	exec(t, database, `INSERT INTO boards (id, "spaceId", name, "ticketPrefix", "nextNumber", "createdAt", "updatedAt")
		VALUES ($1, $2, 'Board', 'RAK', 2, now(), now())`, id, spaceID)
	return id
}

// TestTaskDetectApplyCreateRecordsTheNeedsYouJobs creates a ticket through the apply for every
// oracle row it can reach (the statuses the apply accepts, no stored decision but a pending one).
func TestTaskDetectApplyCreateRecordsTheNeedsYouJobs(t *testing.T) {
	database := openTestDB(t)
	s := seed(t, database)
	oracle := loadNeedsYouOracle(t)
	now := time.UnixMilli(oracle.Now).UTC()
	service := &taskdetect.Service{DB: database, BoardLab: true, Now: func() time.Time { return now }}
	ctx := context.Background()
	var cleanup []string
	removeJobs(t, database)
	ran := 0
	for index, entry := range oracle.Candidates {
		var decision *tickets.TicketDecisionInput
		switch {
		case string(entry.Decision) == "null":
		case strings.HasSuffix(entry.Name, "-pending"):
			decision = &tickets.TicketDecisionInput{Question: "Ship it?", Options: []string{"Yes", "No", "Later"}, Recommended: "Yes"}
		default:
			continue
		}
		switch entry.Status {
		case "todo", "doing", "review", "blocked", "done":
		default:
			continue
		}
		bot := "bot-nc" + s.UserID + "-" + string(rune('a'+index%26)) + time.Now().Format("150405.000000")[7:]
		addBot(t, database, bot, s.Space1, s.UserID, "Detector")
		action := taskdetect.Action{Op: "create", Title: entry.Title, Description: entry.Description, Status: entry.Status, Decision: decision}
		applied, err := service.Apply(ctx, taskdetect.ApplyRequest{SpaceID: s.Space1, UserID: s.UserID, BotID: bot, Actions: []taskdetect.Action{action}})
		if err != nil || len(applied.Created) != 1 {
			t.Fatalf("%s: apply = %+v %v", entry.Name, applied, err)
		}
		id := applied.Created[0].ID
		cleanup = append(cleanup, needsyou.BackupKey(id), needsyou.DirectKey(id))
		requireBackupMatches(t, database, "create/"+entry.Name, s.Space1, id, now, entry.Ops)
		ran++
	}
	removeJobs(t, database, cleanup...)
	if ran < 15 {
		t.Fatalf("only %d create cases ran", ran)
	}
}

// TestTaskDetectApplyUpdateSyncsTheBackup updates a ticket seeded from every oracle row, with a
// stale backup job queued first: a candidate's job is replaced (due 30 s from the write), anything
// else loses it, exactly as syncNeedsYouBackup does.
func TestTaskDetectApplyUpdateSyncsTheBackup(t *testing.T) {
	database := openTestDB(t)
	s := seed(t, database)
	oracle := loadNeedsYouOracle(t)
	now := time.UnixMilli(oracle.Now).UTC()
	service := &taskdetect.Service{DB: database, BoardLab: true, Now: func() time.Time { return now }}
	ctx := context.Background()
	boardID := seedBoard(t, database, s.Space1, s.UserID)
	bot := "bot-nu-" + s.UserID
	addBot(t, database, bot, s.Space1, s.UserID, "Detector")
	var cleanup []string
	ran := 0
	for index, entry := range oracle.Candidates {
		switch entry.Status {
		case "todo", "doing", "review", "blocked":
		default:
			continue // the apply only reaches open tickets
		}
		id := "tk-nu-" + s.UserID + "-" + entry.Name
		decision := any(nil)
		if string(entry.Decision) != "null" {
			decision = string(entry.Decision)
		}
		exec(t, database, `INSERT INTO tickets (id, "boardId", "spaceId", number, title, description, status, priority,
			"assigneeBotId", "ownerBotId", "workerBotIds", "createdByUserId", "createdAt", "updatedAt", decision)
			VALUES ($1, $2, $3, $4, $5, $6, $7, 'normal', $8, $8, ARRAY[$8]::text[], $9, now(), now(), $10::jsonb)`,
			id, boardID, s.Space1, index+1, entry.Title, entry.Description, entry.Status, bot, s.UserID, decision)
		cleanup = append(cleanup, needsyou.BackupKey(id), needsyou.DirectKey(id))
		// A stale backup, due far later, that the write must replace or drop.
		exec(t, database, `SELECT graphile_worker.add_job('ticket.needs-you-triage', json_build_object('spaceId', $1::text, 'ticketId', $2::text),
			run_at => now() + interval '1 day', max_attempts => 9, job_key => $3::text)`, s.Space1, id, needsyou.BackupKey(id))
		applied, err := service.Apply(ctx, taskdetect.ApplyRequest{SpaceID: s.Space1, UserID: s.UserID, BotID: bot,
			Actions: []taskdetect.Action{{Op: "update", TicketID: id, Priority: "high"}}})
		if err != nil || len(applied.Updated) != 1 {
			t.Fatalf("%s: apply = %+v %v", entry.Name, applied, err)
		}
		requireBackupMatches(t, database, "update/"+entry.Name, s.Space1, id, now, entry.Ops)
		ran++
	}
	removeJobs(t, database, cleanup...)
	if ran < 20 {
		t.Fatalf("only %d update cases ran", ran)
	}
}

// TestTaskDetectApplyUnchangedLeavesTheJobs: a no-op update writes nothing, so it syncs nothing.
func TestTaskDetectApplyUnchangedLeavesTheJobs(t *testing.T) {
	database := openTestDB(t)
	s := seed(t, database)
	now := time.UnixMilli(1_800_000_000_000).UTC()
	service := &taskdetect.Service{DB: database, BoardLab: true, Now: func() time.Time { return now }}
	boardID := seedBoard(t, database, s.Space1, s.UserID)
	bot := "bot-nn-" + s.UserID
	addBot(t, database, bot, s.Space1, s.UserID, "Detector")
	id := "tk-nn-" + s.UserID
	exec(t, database, `INSERT INTO tickets (id, "boardId", "spaceId", number, title, status, priority, "assigneeBotId", "ownerBotId",
		"workerBotIds", "createdByUserId", "createdAt", "updatedAt") VALUES ($1, $2, $3, 1, 'Plain', 'doing', 'normal', $4, $4, ARRAY[$4]::text[], $5, now(), now())`,
		id, boardID, s.Space1, bot, s.UserID)
	removeJobs(t, database, needsyou.BackupKey(id), needsyou.DirectKey(id))
	exec(t, database, `SELECT graphile_worker.add_job('ticket.needs-you-triage', json_build_object('spaceId', $1::text, 'ticketId', $2::text),
		run_at => now() + interval '1 day', max_attempts => 9, job_key => $3::text)`, s.Space1, id, needsyou.BackupKey(id))
	applied, err := service.Apply(context.Background(), taskdetect.ApplyRequest{SpaceID: s.Space1, UserID: s.UserID, BotID: bot,
		Actions: []taskdetect.Action{{Op: "update", TicketID: id, Priority: "normal"}}})
	if err != nil || len(applied.Updated) != 0 || applied.Skipped != 1 {
		t.Fatalf("apply = %+v %v", applied, err)
	}
	if row, found := jobByKey(t, database, needsyou.BackupKey(id)); !found || row.MaxAttempts != 9 {
		t.Fatalf("an unchanged update touched the queued job: %+v found=%v", row, found)
	}
}

// TestTaskDetectApplyBatchSyncsAfterEachWrite: a ticket created blocked on the person and moved
// on in the same batch ends with no job, as TypeScript's create-then-updateTicket does.
func TestTaskDetectApplyBatchSyncsAfterEachWrite(t *testing.T) {
	database := openTestDB(t)
	s := seed(t, database)
	now := time.UnixMilli(1_800_000_000_000).UTC()
	service := &taskdetect.Service{DB: database, BoardLab: true, Now: func() time.Time { return now }}
	bot := "bot-nb-" + s.UserID
	addBot(t, database, bot, s.Space1, s.UserID, "Detector")
	ctx := context.Background()
	blocked := "Waiting on @owner"
	first, err := service.Apply(ctx, taskdetect.ApplyRequest{SpaceID: s.Space1, UserID: s.UserID, BotID: bot,
		Actions: []taskdetect.Action{{Op: "create", Title: "Batch ticket", Description: &blocked, Status: "blocked"}}})
	if err != nil || len(first.Created) != 1 {
		t.Fatalf("create = %+v %v", first, err)
	}
	id := first.Created[0].ID
	removeJobs(t, database, needsyou.BackupKey(id), needsyou.DirectKey(id))
	if _, found := jobByKey(t, database, needsyou.BackupKey(id)); !found {
		t.Fatal("a blocked ticket mentioning the owner got no backup job")
	}
	moved, err := service.Apply(ctx, taskdetect.ApplyRequest{SpaceID: s.Space1, UserID: s.UserID, BotID: bot,
		Actions: []taskdetect.Action{{Op: "update", TicketID: id, Status: "doing"}}})
	if err != nil || len(moved.Updated) != 1 {
		t.Fatalf("move = %+v %v", moved, err)
	}
	if _, found := jobByKey(t, database, needsyou.BackupKey(id)); found {
		t.Fatal("the backup job outlived the move to doing")
	}
}
