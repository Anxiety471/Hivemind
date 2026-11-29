package messaging

// messaging.status (apps/api/src/routes/messaging.ts:50-72): the deployment's chat surface and
// the caller's linked identities. The surface half is deps.messaging, composed at startup from
// the unit's own environment (config.MessagingStatus); the identities are the account's, looked
// up across Spaces the way acrossChatIdentities does.

import (
	"context"

	"github.com/jackc/pgx/v5"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
)

// Status is MessagingStatusSchema.
type Status struct {
	Enabled    bool              `json:"enabled"`
	Providers  []string          `json:"providers"`
	Addresses  map[string]string `json:"addresses"`
	OpenSignup bool              `json:"openSignup"`
	Identities []Identity        `json:"identities"`
}

// StatusOf implements messaging.status.
func StatusOf(ctx context.Context, database *db.DB, deployment shared.Deployment, actor db.Actor) (any, *orpc.Error) {
	config := deployment.Messaging
	status := Status{
		Enabled:    config.Enabled,
		Providers:  append([]string{}, config.Providers...),
		Addresses:  map[string]string{},
		OpenSignup: config.OpenSignup,
		Identities: []Identity{},
	}
	for provider, address := range config.Addresses {
		status.Addresses[provider] = address
	}
	err := database.Tenant(ctx, actor, func(tx pgx.Tx) error {
		return inSystem(ctx, database, tx, func() error {
			rows, err := tx.Query(ctx, `SELECT m.id, m.provider, m.address, m."botId", coalesce(b.name, '')
				FROM messaging_identities m LEFT JOIN bots b ON b.id = m."botId"
				WHERE m."userId" = $1 ORDER BY m."createdAt" ASC`, actor.UserID)
			if err != nil {
				return err
			}
			defer rows.Close()
			for rows.Next() {
				var identity Identity
				if err := rows.Scan(&identity.ID, &identity.Provider, &identity.Address, &identity.BotID, &identity.BotName); err != nil {
					return err
				}
				status.Identities = append(status.Identities, identity)
			}
			return rows.Err()
		})
	})
	if err != nil {
		return nil, shared.Failure(err)
	}
	return status, nil
}
