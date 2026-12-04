package procedures

import (
	"context"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/local"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/voice"
)

// voiceProcedures is Lane R: the voice reads. voice.voices answers what needs no provider call
// and declines the rest to TypeScript.
func voiceProcedures(database *db.DB, deployment shared.Deployment) []local.Procedure {
	return []local.Procedure{
		{Name: "voice.status", ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return voice.GetStatus(ctx, database, actor, input)
			}},
		{Name: "voice.credentials", ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return voice.GetCredentials(ctx, database, deployment, actor, input)
			}},
		{Name: "voice.catalog", ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, _ orpc.Input) (any, *orpc.Error) {
				return voice.Catalog(ctx, database, deployment, actor)
			}},
		{Name: "voice.voices", ReadOnly: true, MayDecline: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return voice.Voices(ctx, database, deployment, actor, input)
			}},
	}
}
