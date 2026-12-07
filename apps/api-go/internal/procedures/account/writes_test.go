package account

import (
	"context"
	"encoding/json"
	"errors"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/local"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
)

// preferences.adoptTimezone writes only on a deployment whose `me` this port answers exactly; the
// decline is taken before the transaction opens, so no database is needed to prove it.
func TestAdoptTimezoneDeclinesAnUnknownMeBeforeWriting(t *testing.T) {
	deployment := &shared.Deployment{Me: shared.MeConfig{MobileAppUnknown: true}}
	got, failure := AdoptTimezone(context.Background(), nil, deployment, db.Actor{},
		orpc.Input{Raw: json.RawMessage(`{"timezone":"Asia/Tokyo"}`)})
	if got != nil || !errors.Is(failure, local.ErrDecline) {
		t.Fatalf("AdoptTimezone = %v, %v; want a decline", got, failure)
	}
}

// notifications.declineIncomingCall answers NOT_FOUND while the deployment does not enable calls,
// whatever the body says: the read before the decline is the environment, not the database.
func TestDeclineIncomingCallIsNotFoundWhileCallsAreOff(t *testing.T) {
	deployment := &shared.Deployment{PhoneCallsEnabled: false}
	got, failure := DeclineIncomingCall(context.Background(), nil, deployment, db.Actor{},
		orpc.Input{Raw: json.RawMessage(`{"callId":"0f3f1a5e-6c2d-4e7f-8a9b-0c1d2e3f4a5b"}`)})
	if got != nil || failure == nil || failure.Code != "NOT_FOUND" || failure.Message != "Not Found" {
		t.Fatalf("DeclineIncomingCall = %v, %v; want NOT_FOUND", got, failure)
	}
}
