package agentskills

import (
	"context"

	"github.com/jackc/pgx/v5"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
)

// SpaceSkills is ListWithContent's half that reads the Space's own skills, bodies included.
// routines.testRun passes DatabaseSpaceSkills; a test passes a reader with no user skills so the
// merge with the built-ins is exercised without a fixture database.
type SpaceSkills interface {
	ListSpaceSkills(ctx context.Context, actor db.Actor) ([]Skill, *orpc.Error)
}

// DatabaseSpaceSkills is the production SpaceSkills: the caller's skills read under their tenant
// settings, with the Spaces each one is listed for.
func DatabaseSpaceSkills(database *db.DB) SpaceSkills { return databaseSpaceSkills{database} }

type databaseSpaceSkills struct{ database *db.DB }

func (d databaseSpaceSkills) ListSpaceSkills(ctx context.Context, actor db.Actor) ([]Skill, *orpc.Error) {
	var rows []skillRow
	err := d.database.Tenant(ctx, actor, func(tx pgx.Tx) error {
		found, err := listRows(ctx, tx, actor)
		rows = found
		return err
	})
	if err != nil {
		return nil, shared.Failure(err)
	}
	userSkills := make([]Skill, 0, len(rows))
	for _, row := range rows {
		userSkills = append(userSkills, row.skill())
	}
	return userSkills, nil
}

// ListWithContent is agentSkills.listWithContent (apps/api/src/routes/memory.ts:
// agentSkills.listWithContent): the same merged catalog List serves, bodies included.
// routines.testRun expands `/Name` and `@Name` references against it.
func ListWithContent(ctx context.Context, spaceSkills SpaceSkills, actor db.Actor) ([]Skill, *orpc.Error) {
	userSkills, failure := spaceSkills.ListSpaceSkills(ctx, actor)
	if failure != nil {
		return nil, failure
	}
	return mergeBuiltinSkills(builtinCatalog(), userSkills), nil
}
