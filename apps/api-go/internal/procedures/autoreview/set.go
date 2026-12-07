package autoreview

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/effects"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/local"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/spacesettings"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/validate"
)

// setInput is autoReview.set's input: the optional scope and the preference to store, either as a
// mode or as the older pair of flags.
type setInput struct {
	Scope         string
	Mode          string
	Enabled       *bool
	SkipApprovals *bool
}

// ParseSet mirrors settingsScopeInput.extend({ mode: ApprovalMode.optional(), enabled:
// z.boolean().optional(), skipApprovals: z.boolean().optional() }).
func ParseSet(raw orpc.Input) (setInput, *orpc.Error) {
	var input setInput
	object, issues := validate.Decode(raw.Raw, nil)
	if issues != nil {
		return input, validate.Fail(issues)
	}
	var found []validate.Issue
	scope, problems := spacesettings.ParseScope(object)
	found = append(found, problems...)
	input.Scope = scope
	if value := object.Field("mode"); value != validate.Undefined {
		mode, problems := validate.Enum(validate.Path{"mode"}, value, "never", "auto", "ask")
		found = append(found, problems...)
		input.Mode = mode
	}
	if value := object.Field("enabled"); value != validate.Undefined {
		enabled, problems := validate.Boolean(validate.Path{"enabled"}, value)
		found = append(found, problems...)
		input.Enabled = &enabled
	}
	if value := object.Field("skipApprovals"); value != validate.Undefined {
		skip, problems := validate.Boolean(validate.Path{"skipApprovals"}, value)
		found = append(found, problems...)
		input.SkipApprovals = &skip
	}
	if found != nil {
		return setInput{}, validate.Fail(found)
	}
	return input, nil
}

// preference is the stored form the call asks for: the mode when one was sent (Auto is enabled,
// Never ask skips), otherwise each flag that was.
func (input setInput) preference() (enabled, skip *bool) {
	if input.Mode != "" {
		isEnabled, isSkip := input.Mode == "auto", input.Mode == "never"
		return &isEnabled, &isSkip
	}
	return input.Enabled, input.SkipApprovals
}

// Set implements autoReview.set (account.ts:367-377 over saveAutoReviewPreference,
// approval-settings.ts:137): store the preference in the copy that applies (or the one asked for)
// and answer the settings as autoReview.get would. A first save fills whatever it does not name
// from the defaults (enabled, do not skip).
//
// The answer is read inside the same transaction, so a deployment Go cannot answer for is declined
// with the write rolled back: TypeScript then makes the one write.
func Set(ctx context.Context, database *db.DB, config shared.AutoReviewConfig, actor db.Actor, raw orpc.Input) (any, *orpc.Error) {
	if !config.Known {
		return nil, local.ErrDecline
	}
	input, failure := ParseSet(raw)
	if failure != nil {
		return nil, failure
	}
	enabled, skip := input.preference()
	var settings Settings
	err := database.Tenant(ctx, actor, func(tx pgx.Tx) error {
		if err := savePreference(ctx, tx, actor, input.Scope, enabled, skip); err != nil {
			return err
		}
		var err error
		settings, err = loadSettings(ctx, tx, config, actor, input.Scope)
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

// savePreference is saveAutoReviewPreference: lock the membership, resolve the copy, then upsert
// with the defaults for the fields the call does not name.
func savePreference(ctx context.Context, tx pgx.Tx, actor db.Actor, requested string, enabled, skip *bool) error {
	if err := spacesettings.Lock(ctx, tx, actor); err != nil {
		return err
	}
	target, err := spacesettings.Target(ctx, tx, actor, "confirmations", requested)
	if err != nil {
		return err
	}
	createEnabled, createSkip := true, false
	if enabled != nil {
		createEnabled = *enabled
	}
	if skip != nil {
		createSkip = *skip
	}
	at := time.Now().UTC().Truncate(time.Millisecond)
	// The update names only the fields the call sent, as Prisma's `update` does. Parameters after
	// the insert's fixed ones are the update's own, in this order: enabled, skipApprovals,
	// updatedAt.
	var fixed []any
	var table, conflict, insertColumns string
	if target == "account" {
		fixed = []any{actor.UserID, createEnabled, createSkip, at, at}
		table, conflict = "user_action_auto_review_preferences", `("userId")`
		insertColumns = `("userId", enabled, "skipApprovals", "createdAt", "updatedAt")`
	} else {
		fixed = []any{effects.NewID(), actor.SpaceID, actor.UserID, createEnabled, createSkip, at, at}
		table, conflict = "action_auto_review_preferences", `("spaceId", "userId")`
		insertColumns = `(id, "spaceId", "userId", enabled, "skipApprovals", "createdAt", "updatedAt")`
	}
	args := fixed
	var updates []string
	if enabled != nil {
		args = append(args, *enabled)
		updates = append(updates, "enabled = $"+itoa(len(args)))
	}
	if skip != nil {
		args = append(args, *skip)
		updates = append(updates, `"skipApprovals" = $`+itoa(len(args)))
	}
	args = append(args, at)
	updates = append(updates, `"updatedAt" = $`+itoa(len(args)))
	placeholders := make([]string, len(fixed))
	for index := range fixed {
		placeholders[index] = "$" + itoa(index+1)
	}
	// writeaudit:dynamic INSERT/UPDATE of the caller's own preference; every argument is a value
	_, err = tx.Exec(ctx, `INSERT INTO `+table+` `+insertColumns+`
		VALUES (`+strings.Join(placeholders, ", ")+`) ON CONFLICT `+conflict+` DO UPDATE SET `+strings.Join(updates, ", "), args...)
	return err
}

func itoa(value int) string {
	if value == 0 {
		return "0"
	}
	var digits [8]byte
	at := len(digits)
	for value > 0 {
		at--
		digits[at] = byte('0' + value%10)
		value /= 10
	}
	return string(digits[at:])
}
