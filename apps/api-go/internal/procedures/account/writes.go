package account

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/local"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/validate"
)

// ParseAdoptTimezone mirrors z.object({ timezone: TimeZoneSchema }).
func ParseAdoptTimezone(raw orpc.Input) (string, *orpc.Error) {
	object, issues := validate.Decode(raw.Raw, nil)
	if issues != nil {
		return "", validate.Fail(issues)
	}
	zone, problems := validate.TimeZone(validate.Path{"timezone"}, object.Field("timezone"))
	if problems != nil {
		return "", validate.Fail(problems)
	}
	return zone, nil
}

// AdoptTimezone implements preferences.adoptTimezone (account.ts:273-280): save the detected zone
// only while the account has none, so a concurrent explicit save always wins, and answer `me`.
//
// The answer is read in the same transaction: a deployment whose `me` Go cannot reproduce is
// declined with the update rolled back, and TypeScript makes the one, conditional write.
func AdoptTimezone(
	ctx context.Context,
	database *db.DB,
	deployment *shared.Deployment,
	actor db.Actor,
	raw orpc.Input,
) (any, *orpc.Error) {
	zone, failure := ParseAdoptTimezone(raw)
	if failure != nil {
		return nil, failure
	}
	if Declines(deployment) {
		return nil, local.ErrDecline
	}
	var me any
	err := database.Tenant(ctx, actor, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE "user" SET timezone = $1, "updatedAt" = $2
			WHERE id = $3 AND timezone IS NULL`, append(db.Data(zone, now()), actor.UserID)...); err != nil {
			return err
		}
		var err error
		me, err = MeInTx(ctx, tx, deployment, actor)
		return err
	})
	if errors.Is(err, local.ErrDecline) {
		return nil, local.ErrDecline
	}
	if err != nil {
		return nil, shared.Failure(err)
	}
	return me, nil
}

func now() time.Time { return time.Now().UTC().Truncate(time.Millisecond) }
