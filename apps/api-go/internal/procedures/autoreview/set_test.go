package autoreview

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

// autoReview.set's input is settingsScopeInput.extend({ mode, enabled, skipApprovals }), all
// optional; the corpus in internal/procedures/ra1inputs is the shipped schema's own answers.
func TestParseSetTakesTheOptionalParts(t *testing.T) {
	for _, raw := range []string{"{}", `{"scope":"account"}`, `{"mode":"never"}`, `{"enabled":true}`, `{"skipApprovals":false}`} {
		if _, failure := ParseSet(orpc.Input{Raw: json.RawMessage(raw)}); failure != nil {
			t.Errorf("%s: %v", raw, failure)
		}
	}
	for _, raw := range []string{`{"mode":"sometimes"}`, `{"enabled":"true"}`, `{"scope":"everything"}`} {
		failure := func() *orpc.Error { _, f := ParseSet(orpc.Input{Raw: json.RawMessage(raw)}); return f }()
		if failure == nil || failure.Code != "BAD_REQUEST" {
			t.Errorf("%s: failure = %v, want a refusal", raw, failure)
		}
	}
}

// A deployment whose auto-review configuration this port cannot read answers nothing, and it
// declines before it touches the database (none is given here) or the input.
func TestSetDeclinesAnUnknownDeploymentBeforeWriting(t *testing.T) {
	for _, raw := range []string{`{"scope":"account","mode":"never"}`, `{}`, `{"mode":"sometimes"}`} {
		got, failure := Set(context.Background(), nil, shared.AutoReviewConfig{}, db.Actor{},
			orpc.Input{Raw: json.RawMessage(raw)})
		if got != nil || !errors.Is(failure, local.ErrDecline) {
			t.Errorf("%s: Set = %v, %v; want a decline", raw, got, failure)
		}
	}
}
