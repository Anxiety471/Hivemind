package threads

// threads.helperGet (apps/api/src/routes/threads.ts:329-332, resolveHelperThread in
// apps/api/src/threads/helper-thread.ts:13-41): a background helper's own thread as a bot
// target, found from the card that started it, and read with threads.get's snapshot.

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/validate"
)

// parseHelperGet mirrors z.object({ messageId: Id }); a non-strict object strips unknown keys.
func parseHelperGet(raw orpc.Input) (string, *orpc.Error) {
	object, issues := validate.Decode(raw.Raw, nil)
	if issues != nil {
		return "", validate.Fail(issues)
	}
	messageID, issues := validate.String(validate.Path{"messageId"}, object.Field("messageId"),
		validate.StringRules{Min: 1})
	if issues != nil {
		return "", validate.Fail(issues)
	}
	return messageID, nil
}

// HelperGet implements threads.helperGet.
func HelperGet(
	ctx context.Context,
	database *db.DB,
	deployment shared.Deployment,
	actor db.Actor,
	raw orpc.Input,
) (any, *orpc.Error) {
	messageID, failure := parseHelperGet(raw)
	if failure != nil {
		return nil, failure
	}
	var result map[string]any
	err := locked(ctx, database, actor, func(ctx context.Context, tx pgx.Tx) error {
		snapshot := snapshotReader{ctx: ctx, tx: tx, ring: deployment.Content, viewer: actor.UserID}
		target, err := snapshot.helperTarget(actor, messageID)
		if err != nil {
			return err
		}
		result, err = snapshot.botSnapshot(target)
		return err
	})
	if err != nil {
		return nil, shared.Failure(err)
	}
	return result, nil
}

// helperTarget is resolveHelperThread: the earliest helper run started from the card, then its
// bot including archived, since the helper may have been archived after it started.
func (s snapshotReader) helperTarget(actor db.Actor, messageID string) (botTarget, error) {
	var threadID string
	var helperBotID *string
	err := s.tx.QueryRow(s.ctx, `SELECT t.id, t."helperBotId"
		FROM runs r JOIN threads t ON t.id = r."threadId"
		WHERE r."spaceId" = $1 AND r.trigger = $2 AND r."sourceMessageId" = $3
			AND t."spaceId" = $1 AND t."helperBotId" IS NOT NULL
		ORDER BY r."createdAt" ASC, r.id ASC
		LIMIT 1`, actor.SpaceID, helperTrigger, messageID).Scan(&threadID, &helperBotID)
	if errors.Is(err, pgx.ErrNoRows) {
		return botTarget{}, errIsolation
	}
	if err != nil {
		return botTarget{}, err
	}
	var target botTarget
	var computerID *string
	err = s.tx.QueryRow(s.ctx, `SELECT id, name, "spaceId", "computerId" FROM bots
		WHERE id = $1 AND "spaceId" = $2`, *helperBotID, actor.SpaceID).
		Scan(&target.ID, &target.Name, &target.SpaceID, &computerID)
	if errors.Is(err, pgx.ErrNoRows) {
		return botTarget{}, errIsolation
	}
	if err != nil {
		return botTarget{}, err
	}
	target.ThreadID = threadID
	if computerID != nil {
		target.ComputerID = *computerID
	}
	return target, nil
}
