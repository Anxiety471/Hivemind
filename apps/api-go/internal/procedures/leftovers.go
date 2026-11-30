package procedures

import (
	"context"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/local"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/accessgrants"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/constants"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/memorycfg"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/spacesettings"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/trustedlinksites"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/validate"
)

// leftovers is Lane Q: the procedures that need no infrastructure beyond what exists.
func leftovers(database *db.DB, deployment shared.Deployment) []local.Procedure {
	var procedures []local.Procedure
	procedures = append(procedures,
		local.Procedure{Name: "accessGrants.list", ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, _ orpc.Input) (any, *orpc.Error) {
				return accessgrants.List(ctx, database, deployment, actor)
			}},
		local.Procedure{Name: "accessGrants.create",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return accessgrants.Create(ctx, database, deployment, actor, input)
			}},
		local.Procedure{Name: "accessGrants.revoke",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return accessgrants.Revoke(ctx, database, deployment, actor, input)
			}},
	)
	procedures = append(procedures, local.Procedure{Name: "spaceSettings.setOverride",
		Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
			return spacesettings.SetOverride(ctx, database, deployment.Vault, actor, input)
		}})
	procedures = append(procedures, local.Procedure{Name: "memory.disconnectProvider",
		Serve: func(ctx context.Context, actor db.Actor, _ orpc.Input) (any, *orpc.Error) {
			return memorycfg.Disconnect(ctx, database, deployment.Vault, actor)
		}})
	procedures = append(procedures, local.Procedure{Name: "trustedLinkSites.trust",
		Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
			return trustedlinksites.Trust(ctx, database, actor, input)
		}})
	// Constant answers and always-FORBIDDEN handlers (internal/procedures/constants).
	procedures = append(procedures,
		local.Procedure{Name: "capabilities.sourcePresets", ReadOnly: true,
			Serve: func(context.Context, db.Actor, orpc.Input) (any, *orpc.Error) { return constants.SourcePresets() }},
		local.Procedure{Name: "memory.providers", ReadOnly: true,
			Serve: func(context.Context, db.Actor, orpc.Input) (any, *orpc.Error) { return constants.MemoryProviders() }},
	)
	for _, forbidden := range []struct {
		name  string
		parse func(orpc.Input) []validate.Issue
	}{
		{"deployment.get", nil},
		{"deployment.update", constants.DeploymentUpdate},
		{"integrationSetup.save", constants.IntegrationProviderConfig},
		{"security.events", constants.SecurityEvents},
		{"updater.status", nil},
		{"updater.check", constants.UpdaterRequest},
		{"updater.apply", constants.UpdaterRequest},
		{"computer.releaseInterrupted", constants.ReleaseInterrupted},
	} {
		parse := forbidden.parse
		procedures = append(procedures, local.Procedure{Name: forbidden.name, ReadOnly: true,
			Serve: func(_ context.Context, _ db.Actor, input orpc.Input) (any, *orpc.Error) {
				return constants.Forbidden(parse, input)
			}})
	}
	return procedures
}
