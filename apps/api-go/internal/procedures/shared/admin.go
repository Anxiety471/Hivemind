package shared

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/publicsuffix"
)

// IsAdmin is isAdmin (apps/api/src/auth/admins.ts:7): listed in RAKAZO_ADMIN_EMAILS with a
// verified address. The address is lowered the way JavaScript does, which differs from Go's
// strings.ToLower for U+0130: a look-alike of an admin's address must not match.
func IsAdmin(admins []string, email string, verified bool) bool {
	if len(admins) == 0 || !verified {
		return false
	}
	lowered := publicsuffix.LowerJS(email)
	for _, admin := range admins {
		if admin == lowered {
			return true
		}
	}
	return false
}

// ActorIsAdmin is isAdmin(deps, userId): the actor's own account is read, and an account that
// is gone is no admin.
func ActorIsAdmin(ctx context.Context, database *db.DB, deployment Deployment, actor db.Actor) (bool, error) {
	if len(deployment.Me.AdminEmails) == 0 {
		return false, nil
	}
	var email string
	var verified bool
	err := database.Tenant(ctx, actor, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT email, "emailVerified" FROM "user" WHERE id = $1`, actor.UserID).
			Scan(&email, &verified)
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return IsAdmin(deployment.Me.AdminEmails, email, verified), nil
}
