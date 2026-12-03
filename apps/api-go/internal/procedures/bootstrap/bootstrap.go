// Package bootstrap ports the app's first read, `bootstrap` (apps/api/src/routes/spaces.ts:297): the
// account (`me`), the Space navigation, the archived bots and groups, and, for the bot the caller
// is looking at, its thread snapshot and routines. It adds nothing of its own to what each piece
// already answers; it assembles them the way the TypeScript handler does.
//
// Three rules keep the assembly exact (design §68):
//
//   - Every piece keeps its own transaction, as in TypeScript, where each Prisma call is its own
//     checkout and only threadSnapshot opens a transaction (with its FOR SHARE lock on the thread).
//     Nothing here spans pieces, so a bootstrap never holds more than one pooled connection: the
//     pool is four connections for the whole process and a fan-out like Promise.all would take it.
//   - The pieces run in TypeScript's order: me, navigation, the archived bots and groups; then the
//     two "other Space" lookups; then the thread snapshot and the routines. The snapshot therefore
//     reads at least as late as the navigation it comes with.
//   - A decline is whole. Whatever `me` cannot answer exactly hands the whole call to TypeScript,
//     and it is decided before anything else is read: a deployment whose configuration declines
//     every `me` is handed over before the input is even parsed.
package bootstrap

import (
	"context"
	"encoding/json"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/local"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/account"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/bots"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/botsections"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/groups"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/routines"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/spaces"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/threads"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/validate"
)

// Result is AppBootstrapSchema (packages/contracts/src/account/me.ts:101), fields in its order.
// `thread` is null and `routines` empty when the Space has no open bot to look at.
type Result struct {
	Me             any                   `json:"me"`
	Bots           []bots.Bot            `json:"bots"`
	Groups         []groups.Group        `json:"groups"`
	BotSections    []botsections.Section `json:"botSections"`
	ArchivedBots   any                   `json:"archivedBots"`
	ArchivedGroups any                   `json:"archivedGroups"`
	Thread         any                   `json:"thread"`
	Routines       any                   `json:"routines"`
	Spaces         []spaces.SpaceEntry   `json:"spaces"`
	FirstBotDue    bool                  `json:"firstBotDue"`
	// BotSpaceID and GroupSpaceID are left out, not null, when they do not apply.
	BotSpaceID   *string `json:"botSpaceId,omitempty"`
	GroupSpaceID *string `json:"groupSpaceId,omitempty"`
}

// Input is `z.object({ botId: Id.optional(), groupId: Id.optional() })` (account-rpc.ts:63).
type Input struct {
	BotID, GroupID string
}

// ParseInput mirrors that schema: each id, when present, is a string of at least one character;
// unknown keys are dropped, and both ids may be given or neither.
func ParseInput(raw orpc.Input) (Input, *orpc.Error) {
	object, issues := validate.Decode(raw.Raw, nil)
	if issues != nil {
		return Input{}, validate.Fail(issues)
	}
	var parsed Input
	var found []validate.Issue
	for _, field := range []struct {
		key  string
		into *string
	}{{"botId", &parsed.BotID}, {"groupId", &parsed.GroupID}} {
		value, present := object.Get(field.key)
		if !present {
			continue
		}
		text, problems := validate.String(validate.Path{field.key}, value, validate.StringRules{Min: 1})
		found = append(found, problems...)
		if problems == nil {
			*field.into = text
		}
	}
	if found != nil {
		return Input{}, validate.Fail(found)
	}
	return parsed, nil
}

// Bootstrap implements `bootstrap`; see the package comment.
func Bootstrap(
	ctx context.Context,
	database *db.DB,
	deployment *shared.Deployment,
	actor db.Actor,
	raw orpc.Input,
) (any, *orpc.Error) {
	if account.Declines(deployment) {
		return nil, local.ErrDecline
	}
	input, failure := ParseInput(raw)
	if failure != nil {
		return nil, failure
	}

	// Stage one, in the order the handler starts them. `me` is first: its declines (a nil vault
	// with a stored model choice, an account row that is gone, an address zod refuses) are read
	// results, and nothing below has written anything either way.
	me, failure := account.Me(ctx, database, deployment, actor)
	if failure != nil {
		return nil, failure
	}
	navigation, failure := spaces.Load(ctx, database, deployment, actor)
	if failure != nil {
		return nil, failure
	}
	archivedBots, failure := bots.ListArchivedBots(ctx, database, *deployment, actor)
	if failure != nil {
		return nil, failure
	}
	archivedGroups, failure := groups.ListArchived(ctx, database, *deployment, actor)
	if failure != nil {
		return nil, failure
	}
	current := navigation.Current

	// The bot asked for must be one of the current Space's open bots; any other id is looked for in
	// the caller's other Spaces, and the same for a group.
	var requested *bots.Bot
	if input.BotID != "" {
		for index := range current.Bots {
			if current.Bots[index].ID == input.BotID {
				requested = &current.Bots[index]
				break
			}
		}
	}
	result := Result{
		Me:             me,
		Bots:           current.Bots,
		Groups:         current.Groups,
		BotSections:    current.BotSections,
		ArchivedBots:   archivedBots,
		ArchivedGroups: archivedGroups,
		Thread:         nil,
		Routines:       []routines.Routine{},
		Spaces:         navigation.Spaces,
		FirstBotDue:    navigation.FirstBotDue,
	}
	if input.BotID != "" && requested == nil {
		spaceID, failure := otherSpaceOfBot(ctx, database, actor, input.BotID)
		if failure != nil {
			return nil, failure
		}
		result.BotSpaceID = spaceID
	}
	if input.GroupID != "" && !hasGroup(current.Groups, input.GroupID) {
		spaceID, failure := otherSpaceOfGroup(ctx, database, actor, input.GroupID)
		if failure != nil {
			return nil, failure
		}
		result.GroupSpaceID = spaceID
	}

	// Stage two: the thread and routines of the bot asked for, else the first open one.
	var active *bots.Bot
	switch {
	case requested != nil:
		active = requested
	case len(current.Bots) > 0:
		active = &current.Bots[0]
	}
	if active == nil {
		return result, nil
	}
	target, err := json.Marshal(map[string]string{"botId": active.ID})
	if err != nil {
		return nil, orpc.Internal()
	}
	thread, failure := threads.Get(ctx, database, *deployment, actor, orpc.Input{Raw: target})
	if failure != nil {
		return nil, failure
	}
	list, failure := routines.ForBot(ctx, database, actor, active.ID)
	if failure != nil {
		return nil, failure
	}
	result.Thread, result.Routines = thread, list
	return result, nil
}

func hasGroup(list []groups.Group, id string) bool {
	for _, group := range list {
		if group.ID == id {
			return true
		}
	}
	return false
}
