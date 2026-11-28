package approvalrules

// approvalRules.remove (apps/api/src/routes/account.ts:329-334; removeApprovalRule,
// packages/db/src/bots/approval-settings.ts:103-116): delete the rule from the copy that applies
// (or the one asked for), under the member's settings lock.
//
// The security event the authed middleware records carries the caller's `id`, which the schema
// only bounds to a non-empty string. A value the TypeScript redactor could rewrite is handed to
// the TypeScript API instead (local.ErrDecline) before anything is written, exactly as
// mcp.servers.remove does with its caller-chosen id.

import (
	"context"

	"github.com/jackc/pgx/v5"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/effects"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/local"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/spacesettings"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/validate"
)

type removeInput struct {
	id    string
	scope string
}

// parseRemove mirrors settingsScopeInput.extend({id: Id}); unknown keys are stripped.
func parseRemove(raw orpc.Input) (removeInput, *orpc.Error) {
	var input removeInput
	object, issues := validate.Decode(raw.Raw, nil)
	if issues != nil {
		return input, validate.Fail(issues)
	}
	// settingsScopeInput.extend({id}) validates scope before id; issue order is part of the body.
	var found []validate.Issue
	input.scope, issues = spacesettings.ParseScope(object)
	found = append(found, issues...)
	input.id, issues = validate.String(validate.Path{"id"}, object.Field("id"), validate.StringRules{Min: 1})
	found = append(found, issues...)
	if found != nil {
		return removeInput{}, validate.Fail(found)
	}
	return input, nil
}

// Remove implements approvalRules.remove.
func Remove(ctx context.Context, database *db.DB, actor db.Actor, raw orpc.Input) (any, *orpc.Error) {
	input, failure := parseRemove(raw)
	if failure != nil {
		return nil, failure
	}
	if !effects.AuditedMetadataServable(input.id) {
		return nil, local.ErrDecline
	}
	err := database.Tenant(ctx, actor, func(tx pgx.Tx) error {
		if err := spacesettings.Lock(ctx, tx, actor); err != nil {
			return err
		}
		target, err := spacesettings.Target(ctx, tx, actor, "confirmations", input.scope)
		if err != nil {
			return err
		}
		if target == "account" {
			// deleteMany: a rule outside the caller's account copy is simply not there.
			_, err = tx.Exec(ctx, `DELETE FROM user_action_approval_rules WHERE id = $1 AND "userId" = $2`,
				input.id, actor.UserID)
			return err
		}
		_, err = tx.Exec(ctx, `DELETE FROM action_approval_rules
			WHERE id = $1 AND "spaceId" = $2 AND "createdByUserId" = $3`,
			input.id, actor.SpaceID, actor.UserID)
		return err
	})
	if err != nil {
		return nil, shared.Failure(err)
	}
	return map[string]any{"ok": true}, nil
}
