package procedures

import (
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/local"
	conditionalprocedures "github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/conditional"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
)

// conditional is Lane U: the procedures that answer a constant only while a feature is off, and
// decline to TypeScript while it is on. None of them touches the database.
func conditional(_ *db.DB, deployment shared.Deployment) []local.Procedure {
	return conditionalprocedures.Procedures(deployment.Conditional)
}
