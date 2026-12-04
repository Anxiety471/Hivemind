package procedures

import (
	"context"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/local"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/commitchecks"
)

// commitChecksProcedures is Lane T: the one read of the commit checks a thread's links point at.
func commitChecksProcedures(database *db.DB) []local.Procedure {
	return []local.Procedure{
		{Name: "commitChecks.list", ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				parsed, failure := commitchecks.Parse(input)
				if failure != nil {
					return nil, failure
				}
				return commitchecks.List(ctx, database, actor, parsed)
			}},
	}
}
