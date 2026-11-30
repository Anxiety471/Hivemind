package integration

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/needsyou"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/boards"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/tickets"
)

// The ticket writes are updateTicket, createTicket, decideTicket and commentTicket in
// packages/adapters/src/tasks/ticket-tools.ts. The first three call syncNeedsYouBackup in their
// transaction (577, 763, 938); all four then reach the change notifier's triageTicket
// (ticket-changes.ts:75). These tests drive the Go procedures over the same TypeScript oracle as
// the task-detect apply and read the graphile job rows.

const staleBackup = `SELECT graphile_worker.add_job('ticket.needs-you-triage', json_build_object('spaceId', $1::text, 'ticketId', $2::text),
	run_at => now() + interval '1 day', max_attempts => 9, job_key => $3::text)`

type ticketFixture struct {
	database *db.DB
	actor    db.Actor
	lab      shared.Deployment
	spaceID  string
	userID   string
	boardID  string
}

func newTicketFixture(t *testing.T) ticketFixture {
	t.Helper()
	database := openTestDB(t)
	s := seed(t, database)
	lab := shared.Deployment{BoardLab: true}
	actor := db.Actor{UserID: s.UserID, SpaceID: s.Space1}
	board, failure := boards.Get(context.Background(), database, lab, actor)
	if failure != nil {
		t.Fatalf("open board: %v", failure)
	}
	return ticketFixture{database: database, actor: actor, lab: lab, spaceID: s.Space1, userID: s.UserID, boardID: board.(boards.Board).ID}
}

// seedTicket inserts a ticket row exactly as an oracle row describes, with a stale backup queued.
func (f ticketFixture) seedTicket(t *testing.T, id string, number int, status, title string, description *string, decision any) {
	t.Helper()
	exec(t, f.database, `INSERT INTO tickets (id, "boardId", "spaceId", number, title, description, status, priority,
		"createdByUserId", "createdAt", "updatedAt", decision) VALUES ($1, $2, $3, $4, $5, $6, $7, 'normal', $8, now(), now(), $9::jsonb)`,
		id, f.boardID, f.spaceID, number, title, description, status, f.userID, decision)
	exec(t, f.database, staleBackup, f.spaceID, id, needsyou.BackupKey(id))
}

// TestTicketUpdateAndMoveRecordTheNeedsYouJobs: a write that leaves a ticket waiting on the person
// replaces the stale backup with one due 30 s on and queues the immediate triage; any other write
// drops the backup, as syncNeedsYouBackup does for the same row.
func TestTicketUpdateAndMoveRecordTheNeedsYouJobs(t *testing.T) {
	f := newTicketFixture(t)
	oracle := loadNeedsYouOracle(t)
	ctx := context.Background()
	var cleanup []string
	ran := 0
	for index, entry := range oracle.Candidates {
		if entry.Status == "bogus" {
			continue
		}
		decision := any(nil)
		if string(entry.Decision) != "null" {
			decision = string(entry.Decision)
		}
		for step, write := range []string{"update", "move"} {
			id := fmt.Sprintf("tk-%s-%s-%d-%d", write, f.userID, index, step)
			cleanup = append(cleanup, needsyou.BackupKey(id), needsyou.DirectKey(id))
			f.seedTicket(t, id, index*2+step+1, entry.Status, entry.Title, entry.Description, decision)
			before := time.Now()
			var failure any
			if write == "update" {
				_, err := tickets.Update(ctx, f.database, f.lab, f.actor, jsonInput(`{"id":"`+id+`","priority":"high"}`))
				if err != nil {
					failure = err
				}
			} else {
				_, err := tickets.Move(ctx, f.database, f.lab, f.actor, jsonInput(`{"id":"`+id+`","status":"`+entry.Status+`"}`))
				if err != nil {
					failure = err
				}
			}
			if failure != nil {
				t.Fatalf("%s/%s: %v", write, entry.Name, failure)
			}
			// run_at is the write's own clock plus 30 s: it falls between the clock before and after.
			requireBackupMatches(t, f.database, write+"/"+entry.Name, f.spaceID, id, before, time.Since(before)+time.Second, entry.Ops)
			ran++
		}
	}
	removeJobs(t, f.database, cleanup...)
	if ran < 80 {
		t.Fatalf("only %d cases ran", ran)
	}
}

// TestTicketCreateRecordsNoJobForATodoTicket: a created ticket starts in todo (or done, when a
// linked pull request already merged), which waits on nobody, so createTicket's sync only cancels.
func TestTicketCreateRecordsNoJobForATodoTicket(t *testing.T) {
	f := newTicketFixture(t)
	created, failure := tickets.Create(context.Background(), f.database, f.lab, f.actor,
		jsonInput(`{"title":"Needs @me","description":"blocked on you"}`))
	if failure != nil {
		t.Fatalf("create: %v", failure)
	}
	id := created.(tickets.Ticket).ID
	removeJobs(t, f.database, needsyou.BackupKey(id), needsyou.DirectKey(id))
	if _, found := jobByKey(t, f.database, needsyou.BackupKey(id)); found {
		t.Error("a todo ticket got a backup job")
	}
	if _, found := jobByKey(t, f.database, needsyou.DirectKey(id)); found {
		t.Error("a todo ticket got a direct triage job")
	}
}

// TestTicketDecideSettlesTheBackup: answering a decision moves a blocked ticket to todo, which
// leaves nothing to triage: the backup is cancelled (ticket-tools.ts:938).
func TestTicketDecideSettlesTheBackup(t *testing.T) {
	f := newTicketFixture(t)
	id := "tk-decide-" + f.userID
	pending := `{"question":"Ship it?","options":[{"id":"choice-1","label":"Yes","recommended":true},{"id":"choice-2","label":"No"},{"id":"choice-3","label":"Later"}]}`
	f.seedTicket(t, id, 1, "blocked", "Plain", nil, pending)
	removeJobs(t, f.database, needsyou.BackupKey(id), needsyou.DirectKey(id))
	if _, failure := tickets.Decide(context.Background(), f.database, f.lab, f.actor,
		jsonInput(`{"ticketId":"`+id+`","optionId":"choice-1"}`)); failure != nil {
		t.Fatalf("decide: %v", failure)
	}
	if _, found := jobByKey(t, f.database, needsyou.BackupKey(id)); found {
		t.Error("the backup outlived the answer")
	}
	if _, found := jobByKey(t, f.database, needsyou.DirectKey(id)); found {
		t.Error("an answered ticket got a direct triage job")
	}
}

// TestTicketCommentQueuesOnlyTheDirectTriage: commentTicket records no backup (it only reaches the
// notifier), so a queued backup is left as it is, and a candidate gets the immediate triage.
func TestTicketCommentQueuesOnlyTheDirectTriage(t *testing.T) {
	f := newTicketFixture(t)
	ctx := context.Background()
	candidate := "tk-comment-yes-" + f.userID
	plain := "tk-comment-no-" + f.userID
	f.seedTicket(t, candidate, 1, "blocked", "Waiting on @owner", nil, nil)
	f.seedTicket(t, plain, 2, "doing", "Waiting on @owner", nil, nil)
	removeJobs(t, f.database, needsyou.BackupKey(candidate), needsyou.DirectKey(candidate), needsyou.BackupKey(plain), needsyou.DirectKey(plain))
	for _, id := range []string{candidate, plain} {
		if _, failure := tickets.Comment(ctx, f.database, f.lab, f.actor, jsonInput(`{"ticketId":"`+id+`","body":"ping"}`)); failure != nil {
			t.Fatalf("comment %s: %v", id, failure)
		}
		if row, found := jobByKey(t, f.database, needsyou.BackupKey(id)); !found || row.MaxAttempts != 9 {
			t.Errorf("%s: a comment touched the queued backup: %+v found=%v", id, row, found)
		}
	}
	if row, found := jobByKey(t, f.database, needsyou.DirectKey(candidate)); !found || row.MaxAttempts != 1 || row.Task != needsyou.JobName {
		t.Errorf("candidate: direct job %+v found=%v", row, found)
	}
	if _, found := jobByKey(t, f.database, needsyou.DirectKey(plain)); found {
		t.Error("a ticket that waits on nobody got a direct triage job")
	}
}

// TestTicketWriteRollbackLeavesNoJob: the jobs commit with the write, so a refused write leaves
// the queue as it was.
func TestTicketWriteRollbackLeavesNoJob(t *testing.T) {
	f := newTicketFixture(t)
	id := "tk-rollback-" + f.userID
	f.seedTicket(t, id, 1, "doing", "Waiting on @owner", nil, nil)
	removeJobs(t, f.database, needsyou.BackupKey(id), needsyou.DirectKey(id))
	// An unknown worker bot is refused before the write.
	if _, failure := tickets.Update(context.Background(), f.database, f.lab, f.actor,
		jsonInput(`{"id":"`+id+`","status":"blocked","workerBotIds":["no-such-bot"]}`)); failure == nil {
		t.Fatal("the write was accepted")
	}
	if row, found := jobByKey(t, f.database, needsyou.BackupKey(id)); !found || row.MaxAttempts != 9 {
		t.Errorf("a refused write changed the backup: %+v found=%v", row, found)
	}
	if _, found := jobByKey(t, f.database, needsyou.DirectKey(id)); found {
		t.Error("a refused write queued a triage")
	}
}
