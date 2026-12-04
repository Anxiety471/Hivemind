package computer

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/local"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/validate"
)

// previewIdle is the `{ image: null }` computer.preview answers while there is no screen to
// capture.
var previewIdle = map[string]any{"image": nil}

// Preview implements computer.preview (apps/api/src/routes/computer.ts:747-770) for the one case
// that needs no sandbox: the bot's computer is missing, has no machine, or is not running, where
// TypeScript answers `{ image: null }` straight after repos.getBot. A running computer with a
// machine is captured through the sandbox provider (and may be gone, woken or checked against a
// waiting run), so that request is DECLINED to TypeScript; nothing has been written by then.
func Preview(ctx context.Context, database *db.DB, actor db.Actor, raw orpc.Input) (any, *orpc.Error) {
	botID, issues := previewInput(raw)
	if issues != nil {
		return nil, validate.Fail(issues)
	}
	idle := false
	err := database.Tenant(ctx, actor, func(tx pgx.Tx) error {
		var state, providerRef *string
		err := tx.QueryRow(ctx, `SELECT c.state, c."providerRef"
			FROM bots b LEFT JOIN computers c ON c.id = b."computerId"
			WHERE b.id = $1 AND b."spaceId" = $2 AND b."archivedAt" IS NULL`,
			botID, actor.SpaceID).Scan(&state, &providerRef)
		if errors.Is(err, pgx.ErrNoRows) {
			return shared.NotFound
		}
		if err != nil {
			return err
		}
		idle = idlePreview(state, providerRef)
		return nil
	})
	if err != nil {
		return nil, shared.Failure(err)
	}
	if !idle {
		return nil, local.ErrDecline
	}
	return previewIdle, nil
}

// previewInput is z.object({ botId: Id, runId: Id.optional() }) (packages/contracts/src/computers/
// computers-rpc.ts:107-114): the issues come in key order.
func previewInput(raw orpc.Input) (string, []validate.Issue) {
	object, issues := validate.Decode(raw.Raw, nil)
	if issues != nil {
		return "", issues
	}
	botID, issues := validate.String(validate.Path{"botId"}, object.Field("botId"), validate.StringRules{Min: 1})
	if value := object.Field("runId"); value != validate.Undefined {
		_, runIssues := validate.String(validate.Path{"runId"}, value, validate.StringRules{Min: 1})
		issues = append(issues, runIssues...)
	}
	return botID, issues
}

// idlePreview is `!computer?.providerRef || computer.state !== "running"` (computer.ts:750): a
// missing computer (nil state), a null or empty providerRef, or any state but running, the cases
// that answer without the sandbox. A providerRef of only spaces is a reference.
func idlePreview(state, providerRef *string) bool {
	return state == nil || providerRef == nil || *providerRef == "" || *state != "running"
}

// HomeVersions implements computer.homeVersions (routes/computer.ts:352-362) for a deployment
// without object storage, where versionedHomeStore finds no ObjectAgentHomeStore and every bot of
// the Space answers `[]` (a bot outside it is NOT_FOUND, as repos.getBot throws). With object
// storage configured the answer lists the stored versions, so the request is DECLINED before its
// input is read.
func HomeVersions(ctx context.Context, database *db.DB, services shared.ServicesConfig, actor db.Actor, raw orpc.Input) (any, *orpc.Error) {
	if services.ObjectStorageConfigured {
		return nil, local.ErrDecline
	}
	botID, issues := idInput(raw, "botId")
	if issues != nil {
		return nil, validate.Fail(issues)
	}
	err := database.Tenant(ctx, actor, func(tx pgx.Tx) error {
		var found bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM bots WHERE id = $1 AND "spaceId" = $2 AND "archivedAt" IS NULL)`,
			botID, actor.SpaceID).Scan(&found); err != nil {
			return err
		}
		if !found {
			return shared.NotFound
		}
		return nil
	})
	if err != nil {
		return nil, shared.Failure(err)
	}
	return []any{}, nil
}
