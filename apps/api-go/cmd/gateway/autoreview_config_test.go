package main

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/config"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/local"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
)

// autoReviewConfig carries each environment-derived value to the field autoReview.get reads it
// from; every value here differs from the others, so a swapped pair shows.
func TestAutoReviewConfigCarriesEachValue(t *testing.T) {
	got := autoReviewConfig(config.Config{
		ModelDefaultsDerived:    true,
		ApprovalModelProvider:   "checker-provider",
		ApprovalModel:           "checker-model",
		ApprovalModelConfigured: true,
		DefaultModelProvider:    "deployment-provider",
		DefaultModel:            "deployment-model",
		DefaultModelConfigured:  false,
	})
	want := shared.AutoReviewConfig{
		Known:                true,
		CheckerProvider:      "checker-provider",
		CheckerConfigured:    true,
		DeploymentProvider:   "deployment-provider",
		DeploymentConfigured: false,
	}
	if got != want {
		t.Fatalf("%+v, want %+v", got, want)
	}
	flipped := autoReviewConfig(config.Config{ModelDefaultsDerived: true, ApprovalModelConfigured: false, DefaultModelConfigured: true})
	if flipped.CheckerConfigured || !flipped.DeploymentConfigured {
		t.Fatalf("the two configured flags are not kept apart: %+v", flipped)
	}
}

// The answer rests on the model fields Load derives, and on a key table this port does not carry
// while the host-credentials flag is set: without the first, or with the second, the configuration is
// not known and autoReview.get declines. A configuration built by hand is the first.
func TestAutoReviewConfigIsKnownOnlyWhenLoadDerivedItAndNothingRestsOnTheKeyTable(t *testing.T) {
	for _, c := range []struct {
		name          string
		configuration config.Config
		known         bool
	}{
		{"built by hand", config.Config{}, false},
		{"built by hand, flag clear", config.Config{ApprovalModelConfigured: true, DefaultModelConfigured: true}, false},
		{"derived", config.Config{ModelDefaultsDerived: true}, true},
		{"derived, resting on the key table", config.Config{ModelDefaultsDerived: true, DeploymentModelHostCredentialsUnknown: true}, false},
		{"not derived, resting on the key table", config.Config{DeploymentModelHostCredentialsUnknown: true}, false},
	} {
		if got := autoReviewConfig(c.configuration).Known; got != c.known {
			t.Errorf("%s: known = %v, want %v", c.name, got, c.known)
		}
	}
}

// withConfig lays the derived auto-review configuration over the runtime, whatever the runtime held.
func TestWithConfigCarriesTheAutoReviewConfiguration(t *testing.T) {
	configuration := config.Config{
		ModelDefaultsDerived:    true,
		ApprovalModelProvider:   "checker-provider",
		ApprovalModel:           "checker-model",
		ApprovalModelConfigured: true,
		DefaultModelProvider:    "deployment-provider",
		DefaultModelConfigured:  true,
	}
	built := withConfig(shared.Deployment{AutoReview: shared.AutoReviewConfig{CheckerProvider: "stale"}}, configuration)
	if built.AutoReview != autoReviewConfig(configuration) || !built.AutoReview.Known {
		t.Fatalf("%+v, want %+v", built.AutoReview, autoReviewConfig(configuration))
	}
}

// The deployment the gateway serves from reaches autoReview.get with its configuration: an invalid
// body tells the outcomes apart without a database. A known configuration refuses the input itself
// (BAD_REQUEST); one resting on pi-ai's key table declines before reading it; and a deployment built
// without the configuration (the zero value, which is not known) declines too.
func TestBuiltDeploymentServesAutoReviewFromItsConfiguration(t *testing.T) {
	serve := func(t *testing.T, configuration config.Config) *orpc.Error {
		t.Helper()
		for _, procedure := range buildProcedures(nil, configuration, shared.Deployment{}) {
			if procedure.Name == "autoReview.get" {
				answer, failure := procedure.Serve(context.Background(), db.Actor{}, orpc.Input{Raw: json.RawMessage(`{"scope":1}`)})
				if answer != nil {
					t.Fatalf("autoReview.get answered %v for an invalid body", answer)
				}
				return failure
			}
		}
		t.Fatal("autoReview.get is not registered")
		return nil
	}
	if failure := serve(t, config.Config{ModelDefaultsDerived: true}); failure == nil || failure.Code != "BAD_REQUEST" {
		t.Errorf("a known configuration: %v, want the input refusal", failure)
	}
	if failure := serve(t, config.Config{ModelDefaultsDerived: true, DeploymentModelHostCredentialsUnknown: true}); failure != local.ErrDecline {
		t.Errorf("host credentials unknown: %v, want a decline", failure)
	}
	if failure := serve(t, config.Config{}); failure != local.ErrDecline {
		t.Errorf("a configuration Load did not derive: %v, want a decline", failure)
	}
	if failure := (func() *orpc.Error {
		for _, procedure := range procedures.All(nil, shared.Deployment{}) {
			if procedure.Name == "autoReview.get" {
				_, failure := procedure.Serve(context.Background(), db.Actor{}, orpc.Input{Raw: json.RawMessage(`{"scope":1}`)})
				return failure
			}
		}
		return nil
	})(); failure != local.ErrDecline {
		t.Errorf("a deployment with no configuration: %v, want a decline", failure)
	}
}
