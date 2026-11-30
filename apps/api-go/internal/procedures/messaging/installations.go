package messaging

// messaging.installations.list (apps/api/src/routes/messaging.ts:19-28): the Slack workspaces the
// caller installed, and whether a teammate's workspace in this Space accepts the caller's
// personal DM link. Both reads are runAsSystem in TypeScript
// (packages/adapters/src/messaging/messaging-installations.ts:195-233), so they run in a system
// transaction here and are filtered by the same predicates.

import (
	"context"

	"github.com/jackc/pgx/v5"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
)

// slackProvider is SlackInstallProvider.provider: the only install provider installedMessaging
// builds.
const slackProvider = "slack"

// Installation is MessagingInstallationSummarySchema.
type Installation struct {
	ID            string `json:"id"`
	Provider      string `json:"provider"`
	WorkspaceName string `json:"workspaceName"`
	BotID         string `json:"botId"`
	BotName       string `json:"botName"`
}

// InstallationsStatus is MessagingInstallationsStatusSchema.
type InstallationsStatus struct {
	Available             bool           `json:"available"`
	PersonalLinkAvailable bool           `json:"personalLinkAvailable"`
	Installations         []Installation `json:"installations"`
}

// InstallationsList implements messaging.installations.list. A deployment without Slack workspace
// installs (no client id, secret, signing secret and API_URL: config.MessagingConfig.Installs)
// answers an empty, unavailable status without reading the database.
func InstallationsList(ctx context.Context, database *db.DB, deployment shared.Deployment, actor db.Actor) (any, *orpc.Error) {
	if !deployment.Messaging.Installs {
		return InstallationsStatus{Installations: []Installation{}}, nil
	}
	status := InstallationsStatus{Available: true, Installations: []Installation{}}
	err := database.System(ctx, "list a user's messaging workspaces", func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT i.id, i.provider, i."workspaceName", i."botId", b.name
			FROM messaging_installations i JOIN bots b ON b.id = i."botId"
			WHERE i.provider = $1 AND i."userId" = $2
			  AND EXISTS (SELECT 1 FROM space_members m WHERE m."spaceId" = i."spaceId" AND m."userId" = $2)
			ORDER BY i."createdAt" ASC`, slackProvider, actor.UserID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var row Installation
			if err := rows.Scan(&row.ID, &row.Provider, &row.WorkspaceName, &row.BotID, &row.BotName); err != nil {
				return err
			}
			status.Installations = append(status.Installations, row)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		// A teammate's installation counts once it is active: its bot is still in the Space, not
		// archived, and its installer is still a member (activeRow, messaging-installations.ts:326).
		return tx.QueryRow(ctx, `SELECT EXISTS (
			SELECT 1 FROM messaging_installations i
			WHERE i.provider = $1 AND i."spaceId" = $2 AND i."userId" <> $3
			  AND EXISTS (SELECT 1 FROM space_members m WHERE m."spaceId" = i."spaceId" AND m."userId" = $3)
			  AND EXISTS (SELECT 1 FROM bots b WHERE b.id = i."botId" AND b."spaceId" = i."spaceId"
			              AND b."userId" = i."userId" AND b."archivedAt" IS NULL)
			  AND EXISTS (SELECT 1 FROM space_members m WHERE m."spaceId" = i."spaceId" AND m."userId" = i."userId"))`,
			slackProvider, actor.SpaceID, actor.UserID).Scan(&status.PersonalLinkAvailable)
	})
	if err != nil {
		return nil, shared.Failure(err)
	}
	return status, nil
}
