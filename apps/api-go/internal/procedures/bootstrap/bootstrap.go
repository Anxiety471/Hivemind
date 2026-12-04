// Package bootstrap ports the app's first read, `bootstrap` (apps/api/src/routes/spaces.ts:297): the
// account (`me`), the Space navigation, the archived bots and groups, and, for the bot the caller
// is looking at, its thread snapshot and routines. It adds nothing of its own to what each piece
// already answers; it assembles them the way the TypeScript handler does.
//
// Four rules keep the assembly exact (design §68):
//
//   - Every piece keeps its own transaction, as in TypeScript, where each Prisma call is its own
//     checkout and only threadSnapshot opens a transaction (with its FOR SHARE lock on the thread).
//     Nothing here spans pieces, so a bootstrap never holds more than one pooled connection: the
//     pool is four connections for the whole process and a fan-out like Promise.all would take it.
//   - The pieces run in TypeScript's order: me, navigation, the archived bots and groups; then the
//     two "other Space" lookups; then the thread snapshot and the routines. The snapshot therefore
//     reads at least as late as the navigation it comes with.
//   - The output parse is last. TypeScript parses the answer only after the handler has returned, so
//     an error any piece throws beats a row the schema refuses, in whichever piece either is. The
//     pieces are read unparsed, the first refusal is kept, and it is answered once all are read.
//   - A decline is whole. Whatever `me` cannot answer exactly hands the whole call to TypeScript,
//     and it is decided before anything else is read: a deployment whose configuration declines
//     every `me` is handed over before the input is even parsed.
package bootstrap

import (
	"context"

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

	// The router parses the answer only after the handler has returned, so in TypeScript every
	// error a read throws beats every row the output schema refuses, whichever piece it is in. The
	// pieces are therefore read without their parse, the first refusal is kept, and it is answered
	// only once everything has been read (design §68.4).
	var invalid *orpc.Error
	refuse := func(failure *orpc.Error) {
		if invalid == nil {
			invalid = failure
		}
	}

	// Stage one, in the order the handler starts them. `me` is first: its declines (a nil vault
	// with a stored model choice, an account row that is gone, an address zod refuses) are read
	// results, and nothing below has written anything either way.
	me, failure := account.Me(ctx, database, deployment, actor)
	if failure != nil {
		return nil, failure
	}
	navigation, failure := spaces.Read(ctx, database, deployment, actor)
	if failure != nil {
		return nil, failure
	}
	refuse(spaces.Validate(navigation, actor))
	archivedBots, failure := bots.ArchivedRows(ctx, database, *deployment, actor)
	if failure != nil {
		return nil, failure
	}
	refuse(bots.ValidateRows(archivedBots))
	archivedGroups, failure := groups.ListRows(ctx, database, *deployment, actor, true)
	if failure != nil {
		return nil, failure
	}
	refuse(groups.ValidateGroups(archivedGroups))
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
		if invalid != nil {
			return nil, invalid
		}
		return result, nil
	}
	// The thread's own parse (ThreadSnapshotSchema) is part of the piece, so a refusal from it is
	// kept like the others; anything else it answers, a decline included, is thrown.
	thread, failure := threads.GetOpenBot(ctx, database, *deployment, actor, active.ID)
	if failure != nil {
		if !isRefusal(failure) {
			return nil, failure
		}
		refuse(failure)
	}
	list, failure := routines.ForBot(ctx, database, actor, active.ID)
	if failure != nil {
		if !isRefusal(failure) {
			return nil, failure
		}
		refuse(failure)
	}
	if invalid != nil {
		return nil, invalid
	}
	result.Thread, result.Routines = thread, list
	return result, nil
}

// isRefusal is the router's "Output validation failed", which the pieces that parse their own
// answer return from the same call that reads it.
func isRefusal(failure *orpc.Error) bool {
	return failure.Code == "INTERNAL_SERVER_ERROR" && failure.Message == shared.OutputInvalid().Message
}

func hasGroup(list []groups.Group, id string) bool {
	for _, group := range list {
		if group.ID == id {
			return true
		}
	}
	return false
}
