package bootstrap

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
)

// groupMemberMin is GROUP_MEMBER_MIN (packages/contracts/src/spaces/groups.ts:19): a group with
// fewer open bots than this is listed as archived in its own Space, not opened as a chat.
const groupMemberMin = 2

// otherSpaceOfBot is otherSpaceOfBot (apps/api/src/bots/bot-space.ts:7): the other Space, among
// those the caller belongs to in any organization and that are not being deleted, that holds one
// of the caller's own open bots. A bot that is archived, someone else's, in the current Space or
// in no Space of theirs is not found, and that is not an error. Runs as system, as TypeScript's
// does, because the bot is in a Space the request is not acting in.
func otherSpaceOfBot(ctx context.Context, database *db.DB, actor db.Actor, botID string) (*string, *orpc.Error) {
	var spaceID *string
	err := database.System(ctx, "find which of the caller's Spaces holds their bot", func(tx pgx.Tx) error {
		var found string
		err := tx.QueryRow(ctx, `SELECT b."spaceId" FROM bots b
			JOIN spaces s ON s.id = b."spaceId"
			WHERE b.id = $1 AND b."userId" = $2 AND b."archivedAt" IS NULL AND b."spaceId" <> $3
				AND s."deletingAt" IS NULL
				AND EXISTS (SELECT 1 FROM space_members m WHERE m."spaceId" = s.id AND m."userId" = $2)
			LIMIT 1`, botID, actor.UserID, actor.SpaceID).Scan(&found)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		spaceID = &found
		return nil
	})
	if err != nil {
		return nil, shared.Failure(err)
	}
	return spaceID, nil
}

// otherSpaceOfGroup is otherSpaceOfGroup (bot-space.ts:31): the same, for a group the caller can
// open, which is one with at least two open bots in it (with fewer, its own Space lists it as
// archived, so the lookup answers as it would for a group that does not exist). The group need not
// be the caller's own, only in a Space they belong to.
func otherSpaceOfGroup(ctx context.Context, database *db.DB, actor db.Actor, groupID string) (*string, *orpc.Error) {
	var spaceID *string
	err := database.System(ctx, "find which of the caller's Spaces holds a group", func(tx pgx.Tx) error {
		var found string
		var open int
		err := tx.QueryRow(ctx, `SELECT g."spaceId",
				(SELECT count(*) FROM chat_group_members m JOIN bots b ON b.id = m."botId"
					WHERE m."groupId" = g.id AND b."archivedAt" IS NULL)
			FROM chat_groups g
			JOIN spaces s ON s.id = g."spaceId"
			WHERE g.id = $1 AND g."archivedAt" IS NULL AND g."spaceId" <> $2
				AND s."deletingAt" IS NULL
				AND EXISTS (SELECT 1 FROM space_members x WHERE x."spaceId" = s.id AND x."userId" = $3)
			LIMIT 1`, groupID, actor.SpaceID, actor.UserID).Scan(&found, &open)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if open >= groupMemberMin {
			spaceID = &found
		}
		return nil
	})
	if err != nil {
		return nil, shared.Failure(err)
	}
	return spaceID, nil
}
