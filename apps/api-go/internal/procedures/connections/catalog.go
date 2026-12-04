package connections

import (
	"context"

	"github.com/jackc/pgx/v5"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/local"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/validate"
)

// Catalog implements connections.catalog (apps/api/src/routes/connections.ts:98-137) for a
// deployment with no integration provider, where every managed provider is an empty proxy: the
// registry's two (composio, pipedream: ConfiguredIntegrationProvider) each resolve their provider
// from an integration_provider_configs row or from the environment's own credentials
// (integration-provider-settings.ts:217-219, run-runtime.ts:175-195), find none, and answer `[]`
// with no reconnect refs, so nothing is reconciled and the handler returns `[]`.
//
// The request is DECLINED to TypeScript, before anything is read, when the environment holds
// either provider's credentials, and after the input parse and one read when a row exists: the
// catalog then comes from the provider, and the handler may update the member's connections. The
// connectorId and query take no part in the empty answer.
func Catalog(ctx context.Context, database *db.DB, services shared.ServicesConfig, actor db.Actor, raw orpc.Input) (any, *orpc.Error) {
	if services.ComposioConfigured || services.PipedreamConfigured {
		return nil, local.ErrDecline
	}
	if issues := catalogInput(raw); issues != nil {
		return nil, validate.Fail(issues)
	}
	configured := false
	err := database.Tenant(ctx, actor, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM integration_provider_configs WHERE id IN ('composio', 'pipedream'))`).Scan(&configured)
	})
	if err != nil {
		return nil, shared.Failure(err)
	}
	if configured {
		return nil, local.ErrDecline
	}
	return []any{}, nil
}

// catalogInput is z.object({ query: z.string().optional(), connectorId: z.string().optional() })
// (packages/contracts/src/integrations/integrations-rpc.ts:170-172): the issues come in key order.
func catalogInput(raw orpc.Input) []validate.Issue {
	object, issues := validate.Decode(raw.Raw, nil)
	if issues != nil {
		return issues
	}
	for _, key := range []string{"query", "connectorId"} {
		if value := object.Field(key); value != validate.Undefined {
			_, problems := validate.String(validate.Path{key}, value, validate.StringRules{})
			issues = append(issues, problems...)
		}
	}
	return issues
}
