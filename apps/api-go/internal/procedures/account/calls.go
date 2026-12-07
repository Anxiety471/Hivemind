package account

import (
	"context"
	"errors"
	"regexp"

	"github.com/jackc/pgx/v5"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/local"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/validate"
)

// callClientNoncePrefix is CALL_CLIENT_NONCE_PREFIX (call-nonce.ts:9): every message on a call
// carries it, and the request itself carries the call's id followed by ":request".
const callClientNoncePrefix = "call:"

// uuidPattern is z.string().uuid() in zod 4 (the same rule notifications.registerCallPush uses).
const uuidPatternSource = `/^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/`

var uuidPattern = regexp.MustCompile(`^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$`)

// ParseDeclineIncomingCall mirrors z.object({ callId: z.string().uuid() }).
func ParseDeclineIncomingCall(raw orpc.Input) (string, *orpc.Error) {
	object, issues := validate.Decode(raw.Raw, nil)
	if issues != nil {
		return "", validate.Fail(issues)
	}
	callID, problems := validate.String(validate.Path{"callId"}, object.Field("callId"), validate.StringRules{})
	if problems != nil {
		return "", validate.Fail(problems)
	}
	if !uuidPattern.MatchString(callID) {
		return "", validate.Fail([]validate.Issue{{
			"origin": "string", "code": "invalid_format", "format": "uuid", "pattern": uuidPatternSource,
			"path": validate.Path{"callId"}.Raw(), "message": "Invalid UUID",
		}})
	}
	return callID, nil
}

// DeclineIncomingCall implements notifications.declineIncomingCall (account.ts:462-495): a locked
// device names only the call, so the request message is found by its nonce across the owner's own
// one-to-one threads, and the ringing call is settled as declined.
//
// Go answers the cases that write nothing: calls are off (NOT_FOUND), or no request message
// belongs to this member (NOT_FOUND). Settling a ring writes the message's blocks, appends
// thread.message.updated and pushes the dismissal to the member's devices; Go has no push sender
// and answers no such call, so it declines with nothing written and TypeScript settles it.
func DeclineIncomingCall(
	ctx context.Context,
	database *db.DB,
	deployment *shared.Deployment,
	actor db.Actor,
	raw orpc.Input,
) (any, *orpc.Error) {
	callID, failure := ParseDeclineIncomingCall(raw)
	if failure != nil {
		return nil, failure
	}
	if !deployment.PhoneCallsEnabled {
		return nil, orpc.NotFound("Not Found")
	}
	found := false
	// The read is the whole document: a locked device may be viewing another Space, so it runs as
	// the system over the message's thread, which must be the caller's own one-to-one chat.
	err := database.System(ctx, "decline the signed-in call owner's incoming call", func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT true FROM messages m
			JOIN threads t ON t.id = m."threadId"
			JOIN bots b ON b.id = t."botId"
			WHERE m."clientNonce" = $1 AND m.role = 'bot' AND t."userId" = $2 AND t."groupId" IS NULL
				AND b."userId" = $2
			LIMIT 1`, callClientNoncePrefix+callID+":request", actor.UserID).Scan(&found)
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, orpc.NotFound("Not Found")
	}
	if err != nil {
		return nil, shared.Failure(err)
	}
	return nil, local.ErrDecline
}
