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
		CheckerModel:         "checker-model",
		CheckerConfigured:    true,
		DeploymentProvider:   "deployment-provider",
		DeploymentConfigured: false,
	}
	if got != want {
		t.Fatalf("%+v, want %+v", got, want)
	}
	flipped := autoReviewConfig(config.Config{ApprovalModelConfigured: false, DefaultModelConfigured: true})
	if flipped.CheckerConfigured || !flipped.DeploymentConfigured {
		t.Fatalf("the two configured flags are not kept apart: %+v", flipped)
	}
}

// The answer rests on a key table this port does not carry while the host-credentials flag is set:
// the configuration is then not known, and autoReview.get declines.
func TestAutoReviewConfigIsUnknownWhenTheHostCredentialsAre(t *testing.T) {
	if autoReviewConfig(config.Config{DeploymentModelHostCredentialsUnknown: true}).Known {
		t.Fatal("a configuration whose answer rests on pi-ai's key table is known")
	}
	if !autoReviewConfig(config.Config{}).Known {
		t.Fatal("a configuration with nothing unknown is not known")
	}
}

// withConfig lays the derived auto-review configuration over the runtime, whatever the runtime held.
func TestWithConfigCarriesTheAutoReviewConfiguration(t *testing.T) {
	configuration := config.Config{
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
	if failure := serve(t, config.Config{}); failure == nil || failure.Code != "BAD_REQUEST" {
		t.Errorf("a known configuration: %v, want the input refusal", failure)
	}
	if failure := serve(t, config.Config{DeploymentModelHostCredentialsUnknown: true}); failure != local.ErrDecline {
		t.Errorf("host credentials unknown: %v, want a decline", failure)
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
