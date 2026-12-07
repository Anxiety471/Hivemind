// Package autoreview ports autoReview.get (apps/api/src/routes/account.ts:363-366, over
// loadAutoReviewSettings, account.ts:678-733).
package autoreview

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/local"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/approvalrules"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/modelcredentials"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/spacesettings"
)

// Settings is ActionAutoReviewSettingsSchema, in the schema's key order (the router answers the
// parsed output).
type Settings struct {
	Mode             string `json:"mode"`
	Enabled          bool   `json:"enabled"`
	CheckerAvailable bool   `json:"checkerAvailable"`
	SkipApprovals    bool   `json:"skipApprovals"`
}

// roleChoice is the part of a stored approval-role row the availability check reads.
type roleChoice struct {
	provider     string
	credentialID string
}

// declined stops the read before an answer Go cannot give.
var declined = errors.New("autoReview.get: declined")

// Get implements autoReview.get: the member's Auto Review preference as it applies in the Space (or
// the copy asked for), and whether a checker can run for them.
//
// checkerAvailable is TypeScript's: with no model of the member's own for the approval purpose, the
// deployment's checker runs on the environment's key (CheckerConfigured) or on the member's own
// connection to its provider; with models of their own, any of them having a connection, the
// deployment's checker running on the environment's key, or hosted model credits for one of their
// providers. Every input of that is a startup flag (shared.AutoReviewConfig) or a read of the
// member's rows, so it is answered here. A call is DECLINED to TypeScript, before anything is read,
// when the configuration is not one this port derives (AutoReviewConfig.Known), and after the reads
// the one case of hosted credits that is not a member's own organization's (a guest of the Space,
// whose credits are those of their own organization: organizationForMember).
func Get(ctx context.Context, database *db.DB, config shared.AutoReviewConfig, actor db.Actor, raw orpc.Input) (any, *orpc.Error) {
	if !config.Known {
		return nil, local.ErrDecline
	}
	requested, failure := approvalrules.ParseScopeInput(raw)
	if failure != nil {
		return nil, failure
	}
	var settings Settings
	err := database.Tenant(ctx, actor, func(tx pgx.Tx) error {
		var err error
		settings, err = loadSettings(ctx, tx, config, actor, requested)
		return err
	})
	if errors.Is(err, declined) {
		return nil, local.ErrDecline
	}
	if err != nil {
		return nil, shared.Failure(err)
	}
	return settings, nil
}

// loadSettings is loadAutoReviewSettings over an open transaction: the preference in the copy that
// applies (or the one asked for) and whether a checker can run. It returns declined when the answer
// is TypeScript's, so a caller that also writes can roll the write back.
func loadSettings(ctx context.Context, tx pgx.Tx, config shared.AutoReviewConfig, actor db.Actor, requested string) (Settings, error) {
	var settings Settings
	// The account page judges the account's approval model; a Space, the one that applies there.
	roleScope := ""
	if requested == "account" {
		roleScope = "account"
	}
	primary, backups, err := approvalRole(ctx, tx, actor, roleScope)
	if err != nil {
		return settings, err
	}
	enabled, skip, err := preference(ctx, tx, actor, requested)
	if err != nil {
		return settings, err
	}
	settings.Enabled, settings.SkipApprovals = enabled, skip
	settings.Mode = "auto"
	switch {
	case skip:
		settings.Mode = "never"
	case !enabled:
		settings.Mode = "ask"
	}
	settings.CheckerAvailable, err = checkerAvailable(ctx, tx, config, actor, primary, backups)
	return settings, err
}

// approvalRole is appliedModelRole(prisma, actor, "approval", requested) (packages/db/src/models/
// model-roles.ts:89-96, 100-116): the member's own ordered models for the approval purpose in the
// copy that applies, the one at position 0 first and the rest as the backups. Stored values are
// read as saved: nothing here trims or schema-checks a row.
func approvalRole(ctx context.Context, tx pgx.Tx, actor db.Actor, requested string) (*roleChoice, []roleChoice, error) {
	target, err := spacesettings.Target(ctx, tx, actor, "models", requested)
	if err != nil {
		return nil, nil, err
	}
	query := `SELECT provider, "credentialId", "position" FROM user_model_role_choices
		WHERE "userId" = $1 AND role = 'approval' ORDER BY "position" ASC`
	args := []any{actor.UserID}
	if target == "space" {
		query = `SELECT provider, "credentialId", "position" FROM space_model_role_choices
			WHERE "userId" = $1 AND "spaceId" = $2 AND role = 'approval' ORDER BY "position" ASC`
		args = []any{actor.UserID, actor.SpaceID}
	}
	rows, err := tx.Query(ctx, query, args...)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	var primary *roleChoice
	backups := []roleChoice{}
	for rows.Next() {
		var choice roleChoice
		var credentialID *string
		var position int
		if err := rows.Scan(&choice.provider, &credentialID, &position); err != nil {
			return nil, nil, err
		}
		if credentialID != nil {
			choice.credentialID = *credentialID
		}
		switch {
		case position == 0:
			primary = &choice
		case position > 0:
			backups = append(backups, choice)
		}
	}
	return primary, backups, rows.Err()
}

// preference is findAutoReviewPreference with its stored-form defaults (enabled true, skipApprovals
// false) for a member who never saved one.
func preference(ctx context.Context, tx pgx.Tx, actor db.Actor, requested string) (bool, bool, error) {
	target, err := spacesettings.Target(ctx, tx, actor, "confirmations", requested)
	if err != nil {
		return false, false, err
	}
	query := `SELECT enabled, "skipApprovals" FROM user_action_auto_review_preferences WHERE "userId" = $1`
	args := []any{actor.UserID}
	if target == "space" {
		query = `SELECT enabled, "skipApprovals" FROM action_auto_review_preferences WHERE "spaceId" = $1 AND "userId" = $2`
		args = []any{actor.SpaceID, actor.UserID}
	}
	var enabled, skip bool
	if err := tx.QueryRow(ctx, query, args...).Scan(&enabled, &skip); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return true, false, nil
		}
		return false, false, err
	}
	return enabled, skip, nil
}

// checkerAvailable is loadAutoReviewSettings' checkerAvailable: see Get.
func checkerAvailable(
	ctx context.Context,
	tx pgx.Tx,
	config shared.AutoReviewConfig,
	actor db.Actor,
	primary *roleChoice,
	backups []roleChoice,
) (bool, error) {
	// The deployment's checker leads when the member chose no primary of their own.
	deploymentChecker := primary == nil
	var memberChoices []roleChoice
	if primary != nil {
		memberChoices = append(memberChoices, *primary)
	}
	memberChoices = append(memberChoices, backups...)
	if len(memberChoices) == 0 {
		// The deployment's checker runs on its own configuration or on the member's key for it.
		if config.CheckerConfigured || config.CheckerProvider == "scripted" || config.CheckerProvider == "" {
			return config.CheckerConfigured, nil
		}
		return modelcredentials.HasCredentialExactly(ctx, tx, actor.UserID, config.CheckerProvider)
	}
	for _, choice := range memberChoices {
		var found bool
		var err error
		if choice.credentialID != "" {
			found, err = modelcredentials.HasCredentialID(ctx, tx, actor.UserID, choice.credentialID)
		} else {
			found, err = modelcredentials.HasCredentialFor(ctx, tx, actor.UserID, choice.provider)
		}
		if err != nil {
			return false, err
		}
		if found {
			return true, nil
		}
	}
	if deploymentChecker && config.CheckerConfigured {
		return true, nil
	}
	seen := map[string]bool{}
	for _, choice := range memberChoices {
		if seen[choice.provider] {
			continue
		}
		seen[choice.provider] = true
		credits, err := hostedCredits(ctx, tx, config, actor, choice.provider)
		if err != nil {
			return false, err
		}
		if credits {
			return true, nil
		}
	}
	return false, nil
}

// hostedCredits is hasHostedModelCredits (packages/adapters/src/models/model-selection.ts:1112-1140):
// a server key serves a funded organization's member only for the deployment's own provider, and a
// connection of their own for that provider takes precedence over it. A Space the member is not a
// non-guest member of (a guest of someone's shared Space, paid for by their own organization:
// organizationForMember) is TypeScript's.
func hostedCredits(ctx context.Context, tx pgx.Tx, config shared.AutoReviewConfig, actor db.Actor, provider string) (bool, error) {
	if !config.DeploymentConfigured || config.DeploymentProvider != provider {
		return false, nil
	}
	var mode *string
	var balance *int64
	// A Space without a credit account has no mode and no balance, which is not paying.
	err := tx.QueryRow(ctx, `SELECT credits.mode, credits."balanceMicros"
		FROM spaces s LEFT JOIN model_credit_accounts credits ON credits."organizationId" = s."organizationId"
		WHERE s.id = $1 AND EXISTS (
			SELECT 1 FROM member m WHERE m."organizationId" = s."organizationId" AND m."userId" = $2 AND m.role <> 'guest')`,
		actor.SpaceID, actor.UserID).Scan(&mode, &balance)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, declined
	}
	if err != nil {
		return false, err
	}
	paying := (mode != nil && *mode == "credits") || (balance != nil && *balance > 0)
	if !paying {
		return false, nil
	}
	own, err := modelcredentials.HasCredentialFor(ctx, tx, actor.UserID, provider)
	return !own, err
}
