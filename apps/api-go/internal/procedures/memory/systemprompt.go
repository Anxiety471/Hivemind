package memory

// memory.systemPrompt and memory.setSystemPrompt (apps/api/src/routes/memory.ts:76-89,251-267):
// the Space's system-prompt addition and a preview of the built-in prompt it extends.

import (
	"context"
	"os"

	"github.com/jackc/pgx/v5"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/validate"
)

// labFeatures is LAB_FEATURES (packages/contracts/src/labs.ts:4).
var labFeatures = []string{"board", "code", "codeFirst"}

// SystemPromptView is SpaceSystemPromptSchema.
type SystemPromptView struct {
	BasePromptPreview string `json:"basePromptPreview"`
	Append            string `json:"append"`
	HasHostAppend     bool   `json:"hasHostAppend"`
}

func contains(values []string, wanted string) bool {
	for _, value := range values {
		if value == wanted {
			return true
		}
	}
	return false
}

// resolveLabs is resolveLabs (packages/contracts/src/labs.ts:18-24): this release's features that
// the account stored or the deployment turns on for everyone.
func resolveLabs(stored, deployment []string) []string {
	resolved := []string{}
	for _, feature := range labFeatures {
		if contains(stored, feature) || contains(deployment, feature) {
			resolved = append(resolved, feature)
		}
	}
	return resolved
}

// viewFor is spaceSystemPromptView: the preview the account's Labs select, the Space's addition,
// and whether the deployment adds operator instructions.
func viewFor(storedLabs, deploymentLabs []string, append string) SystemPromptView {
	labs := resolveLabs(storedLabs, deploymentLabs)
	codeModeEnabled := contains(labs, "code")
	return SystemPromptView{
		BasePromptPreview: PromptPreview(contains(labs, "board"), codeModeEnabled, contains(labs, "codeFirst")),
		Append:            append,
		HasHostAppend:     operatorInstruction(),
	}
}

// operatorInstruction is operatorInstruction (packages/adapters/src/runs/assembly/operator-instructions.ts:10-21):
// RAKAZO_RUN_INSTRUCTIONS_FILE, read per call, contributes only when it holds non-blank text.
func operatorInstruction() bool {
	path := validate.JSTrim(os.Getenv("RAKAZO_RUN_INSTRUCTIONS_FILE"))
	if path == "" {
		return false
	}
	body, err := os.ReadFile(path)
	if err != nil {
		return false
	}
	return validate.JSTrim(string(body)) != ""
}

// SystemPrompt implements memory.systemPrompt: the Space's addition and the preview, for a Space
// that may be gone (an empty addition, as space?.systemPromptAppend ?? "" reads).
func SystemPrompt(ctx context.Context, database *db.DB, deployment shared.Deployment, actor db.Actor) (any, *orpc.Error) {
	var append string
	var labs []string
	err := database.Tenant(ctx, actor, func(tx pgx.Tx) error {
		err := tx.QueryRow(ctx, `SELECT coalesce("systemPromptAppend", '') FROM spaces WHERE id = $1`, actor.SpaceID).Scan(&append)
		if err != nil && err != pgx.ErrNoRows {
			return err
		}
		err = tx.QueryRow(ctx, `SELECT labs FROM "user" WHERE id = $1`, actor.UserID).Scan(&labs)
		if err != nil && err != pgx.ErrNoRows {
			return err
		}
		return nil
	})
	if err != nil {
		return nil, shared.Failure(err)
	}
	return viewFor(labs, deployment.Me.DeploymentLabs, append), nil
}

// parseSetSystemPrompt mirrors z.object({append: z.string().max(8000)}); unknown keys are
// stripped, as a non-strict zod object does.
func parseSetSystemPrompt(raw orpc.Input) (string, *orpc.Error) {
	object, issues := validate.Decode(raw.Raw, nil)
	if issues != nil {
		return "", validate.Fail(issues)
	}
	append, issues := validate.String(validate.Path{"append"}, object.Field("append"), validate.StringRules{Max: 8000})
	if issues != nil {
		return "", validate.Fail(issues)
	}
	return append, nil
}

// SetSystemPrompt implements memory.setSystemPrompt: the trimmed addition is stored, blank as
// SQL NULL, and the same view memory.systemPrompt answers is returned for the new value.
func SetSystemPrompt(ctx context.Context, database *db.DB, deployment shared.Deployment, actor db.Actor, raw orpc.Input) (any, *orpc.Error) {
	addition, failure := parseSetSystemPrompt(raw)
	if failure != nil {
		return nil, failure
	}
	trimmed := validate.JSTrim(addition)
	var stored string
	var labs []string
	err := database.Tenant(ctx, actor, func(tx pgx.Tx) error {
		err := tx.QueryRow(ctx, `UPDATE spaces SET "systemPromptAppend" = NULLIF($2, '') WHERE id = $1
			RETURNING coalesce("systemPromptAppend", '')`,
			append([]any{actor.SpaceID}, db.Data(trimmed)...)...).Scan(&stored)
		if err == pgx.ErrNoRows {
			// Prisma's update on a missing row is P2025, a fault, not an isolation answer.
			return errSpaceGone
		}
		if err != nil {
			return err
		}
		err = tx.QueryRow(ctx, `SELECT labs FROM "user" WHERE id = $1`, actor.UserID).Scan(&labs)
		if err != nil && err != pgx.ErrNoRows {
			return err
		}
		return nil
	})
	if err != nil {
		return nil, shared.Failure(err)
	}
	return viewFor(labs, deployment.Me.DeploymentLabs, stored), nil
}

var errSpaceGone = &spaceGoneError{}

type spaceGoneError struct{}

func (*spaceGoneError) Error() string { return "the Space no longer exists" }
