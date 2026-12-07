package worker

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/effects"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/events"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/messageblocks"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/runs"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/secretstore"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/wtf8"
)

// expireStuckRun is expireStuckRun (packages/db/src/runs/expire-stuck-run.ts) for a run
// waiting on an answer, inside a transaction that already holds the thread lock. It
// returns nil when the run moved on since it was read.
//
// Two follow-ups of the TypeScript transaction are not ported. Each is detected before
// anything is written, and the transaction is rolled back with a declined error:
//
//   - unclaimed steering messages, which createPendingSteeringRun turns into a
//     continuation run (the ported step 13);
//   - a stopped notice for a user with push registrations, which ExpoPushProvider
//     delivers.
//
// With neither present those steps write nothing in TypeScript either: no steering row
// names the run, and no registration means nothing to deliver.
func (h *ForgetSecrets) expireStuckRun(
	ctx context.Context,
	tx pgx.Tx,
	canceller runs.Canceller,
	state *secretstore.State,
	run candidate,
) (*expiry, error) {
	var status string
	var updatedAt time.Time
	err := tx.QueryRow(ctx, `SELECT status, "updatedAt" FROM runs WHERE id = $1`, run.ID).Scan(&status, &updatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("fence run: %w", err)
	}
	// The episode clock: a newer claim or answer changes updatedAt and must win.
	if status != "waiting_input" || !updatedAt.Equal(run.UpdatedAt) {
		return nil, nil
	}
	if err := h.declineUnported(ctx, tx, run); err != nil {
		return nil, err
	}

	at := h.now().UTC().Truncate(time.Millisecond)
	cancelled, err := tx.Exec(ctx, `
		UPDATE runs SET status = 'cancelled', error = $2, "completedAt" = $3,
			"leaseOwner" = NULL, "leaseExpiresAt" = NULL, "updatedAt" = now()
		WHERE id = $1 AND status = 'waiting_input' AND "updatedAt" = $4`,
		append(append([]any{run.ID}, db.Data(stoppedText, at)...), updatedAt)...)
	if err != nil {
		return nil, fmt.Errorf("cancel run: %w", err)
	}
	if cancelled.RowsAffected() != 1 {
		return nil, nil
	}
	if err := canceller.ClearEndedState(ctx, tx, []string{run.ID}, state); err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `
		UPDATE attempts SET status = 'cancelled', "finishedAt" = $2
		WHERE "runId" = $1 AND status IN ('running', 'waiting_input', 'waiting_takeover')`,
		append([]any{run.ID}, db.Data(at)...)...); err != nil {
		return nil, fmt.Errorf("cancel attempts: %w", err)
	}
	if err := cancelTaskWithoutSibling(ctx, tx, run); err != nil {
		return nil, err
	}

	blocks := []map[string]any{{"kind": "meta", "text": stoppedText}}
	messageID, err := h.createSystemMessage(ctx, tx, run, blocks)
	if err != nil {
		return nil, err
	}
	if _, err := events.AppendTx(ctx, tx, h.Ring, events.Input{
		SpaceID: run.SpaceID, ThreadID: run.ThreadID, BotID: run.BotID,
		Type: "thread.message.created",
		Payload: map[string]any{
			"messageId": messageID, "role": "system", "blocks": messageblocks.JSONValue(blocks),
		},
	}); err != nil {
		return nil, err
	}
	cancelledEvent, err := events.AppendTx(ctx, tx, h.Ring, events.Input{
		SpaceID: run.SpaceID, ThreadID: run.ThreadID, BotID: run.BotID,
		Type: "run.cancelled", RunID: run.ID, Payload: map[string]any{},
	})
	if err != nil {
		return nil, err
	}
	if err := runs.DeleteTransientRunEvents(ctx, tx, []string{run.ID}); err != nil {
		return nil, err
	}
	// expireComputerExecutionLeases: an expiry in 1970 is how a lease is let go.
	if _, err := tx.Exec(ctx, `UPDATE computer_execution_leases SET "expiresAt" = $2, "updatedAt" = now() WHERE "runId" = $1`,
		append([]any{run.ID}, db.Data(time.Unix(0, 0).UTC())...)...); err != nil {
		return nil, fmt.Errorf("expire computer leases: %w", err)
	}
	return &expiry{seq: cancelledEvent.Seq}, nil
}

// declineUnported refuses, before any write, the two follow-ups this port does not carry.
func (h *ForgetSecrets) declineUnported(ctx context.Context, tx pgx.Tx, run candidate) error {
	var steering bool
	// discardAnsweredSteering, the release of this run's steering and createPendingSteeringRun
	// all act on a steering row that names this run or no run: none means all three are no-ops.
	if err := tx.QueryRow(ctx, `
		SELECT EXISTS (
			SELECT 1 FROM steering_messages s
			JOIN messages m ON m.id = s."messageId"
			WHERE s."botId" = $1 AND m."threadId" = $2 AND (s."runId" IS NULL OR s."runId" = $3))`,
		run.BotID, run.ThreadID, run.ID).Scan(&steering); err != nil {
		return fmt.Errorf("read steering: %w", err)
	}
	if steering {
		return &declined{reason: DeclinedSteering}
	}
	if !run.noticesEnabled() {
		return nil
	}
	var registered bool
	err := h.DB.InSystem(ctx, tx, func() error {
		return tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM push_registrations WHERE "userId" = $1)`, run.UserID).Scan(&registered)
	})
	if err != nil {
		return fmt.Errorf("read push registrations: %w", err)
	}
	if registered {
		return &declined{reason: DeclinedPush}
	}
	return nil
}

// cancelTaskWithoutSibling cancels the run's task unless another of its runs is still active.
func cancelTaskWithoutSibling(ctx context.Context, tx pgx.Tx, run candidate) error {
	var sibling bool
	if err := tx.QueryRow(ctx, `
		SELECT EXISTS (SELECT 1 FROM runs WHERE "taskId" = $1 AND id <> $2 AND status = ANY($3::text[]))`,
		run.TaskID, run.ID, runs.ActiveStatuses).Scan(&sibling); err != nil {
		return fmt.Errorf("read sibling runs: %w", err)
	}
	if sibling {
		return nil
	}
	if _, err := tx.Exec(ctx, `UPDATE tasks SET status = 'cancelled', "updatedAt" = now() WHERE id = $1`, run.TaskID); err != nil {
		return fmt.Errorf("cancel task: %w", err)
	}
	return nil
}

// createSystemMessage is createThreadMessageInTransaction for the expiry's status line
// (packages/db/src/threads/messages.ts:219): the thread's sequence moves first, every
// member's chat becomes unread, and the message is written with its blocks sealed and its
// nonce set, so the same expiry cannot post the line twice.
func (h *ForgetSecrets) createSystemMessage(ctx context.Context, tx pgx.Tx, run candidate, blocks []map[string]any) (string, error) {
	var nextSeq int32
	var spaceID string
	err := tx.QueryRow(ctx, `UPDATE threads SET "nextMessageSeq" = "nextMessageSeq" + 1
		WHERE id = $1 RETURNING "nextMessageSeq", "spaceId"`, run.ThreadID).Scan(&nextSeq, &spaceID)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", errThreadGone
	}
	if err != nil {
		return "", fmt.Errorf("advance thread sequence: %w", err)
	}
	seq := nextSeq - 1
	// markThreadUnreadForMembers: a bot's message is new to everyone in the Space.
	err = h.DB.InSystem(ctx, tx, func() error {
		_, err := tx.Exec(ctx, `
			INSERT INTO thread_reads ("threadId", "userId", "spaceId", unread, "lastReadSeq")
			SELECT $1, m."userId", m."spaceId", true, $3::int
			FROM space_members m
			WHERE m."spaceId" = $2 AND m."userId" <> $4
			ON CONFLICT ("threadId", "userId") DO UPDATE SET unread = true`,
			append(append(append(db.Data(run.ThreadID), spaceID), db.Data(seq-1)...), "")...)
		return err
	})
	if err != nil {
		return "", fmt.Errorf("mark thread unread: %w", err)
	}
	id := effects.NewID()
	sealed, err := h.Ring.SealRow(ctx, "Message", map[string]any{
		"id": id, "threadId": run.ThreadID, "blocks": messageblocks.JSONValue(blocks),
	})
	if err != nil {
		return "", err
	}
	body, err := wtf8.Marshal(sealed["blocks"])
	if err != nil {
		return "", fmt.Errorf("store message blocks: %w", err)
	}
	_, err = tx.Exec(ctx, `INSERT INTO messages
		(id, "threadId", seq, role, blocks, "searchTokens", "botId", "clientNonce", "createdAt")
		VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9)`,
		db.Data(id, run.ThreadID, seq, "system", db.JSONText(string(body)), sealed["searchTokens"],
			run.BotID, stuckExpiredNonce(run.ID), h.now().UTC().Truncate(time.Millisecond))...)
	if err != nil {
		return "", fmt.Errorf("write status message: %w", err)
	}
	return id, nil
}

// errThreadGone is a thread that disappeared under the lock.
var errThreadGone = errors.New("worker: thread not found")
