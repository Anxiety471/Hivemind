package main

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/config"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/local"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
)

// The startup line names each service flag Lane W's procedures decline on, with the value the
// configuration holds, so an operator can read it off the journal before routing them.
func TestDeploymentFlagFieldsReportServices(t *testing.T) {
	fields := func(services config.ServicesEnv) map[string]any {
		pairs := deploymentFlagFields(config.Config{Services: services})
		named := map[string]any{}
		for index := 0; index+1 < len(pairs); index += 2 {
			named[pairs[index].(string)] = pairs[index+1]
		}
		return named
	}
	for _, services := range []config.ServicesEnv{
		{},
		{ObjectStorageConfigured: true},
		{ComposioConfigured: true},
		{PipedreamConfigured: true},
		{ObjectStorageConfigured: true, ComposioConfigured: true, PipedreamConfigured: true},
	} {
		named := fields(services)
		for name, want := range map[string]bool{
			"objectStorageConfigured": services.ObjectStorageConfigured,
			"composioConfigured":      services.ComposioConfigured,
			"pipedreamConfigured":     services.PipedreamConfigured,
		} {
			got, present := named[name]
			if !present {
				t.Fatalf("the startup line has no %s", name)
			}
			if got != want {
				t.Errorf("%s = %v for %+v", name, got, services)
			}
		}
	}
}

// Each flag reaches the procedures as its own absence, in every combination: dropping one (a
// field left at its zero value, a field read from another's flag) fails here under `go test`, not
// only in the contract harness's variant runs.
func TestServicesConfigCarriesEachFlag(t *testing.T) {
	for bits := range 8 {
		services := config.ServicesEnv{
			ObjectStorageConfigured: bits&1 != 0,
			ComposioConfigured:      bits&2 != 0,
			PipedreamConfigured:     bits&4 != 0,
		}
		got := withConfig(shared.Deployment{}, config.Config{Services: services}).Services
		want := shared.ServicesConfig{
			ObjectStorageAbsent: !services.ObjectStorageConfigured,
			ComposioAbsent:      !services.ComposioConfigured,
			PipedreamAbsent:     !services.PipedreamConfigured,
		}
		if got != want {
			t.Errorf("%+v: got %+v, want %+v", services, got, want)
		}
	}
	// A deployment that configures nothing is the only one every service is absent for.
	if got := withConfig(shared.Deployment{}, config.Config{}).Services; got != (shared.ServicesConfig{ObjectStorageAbsent: true, ComposioAbsent: true, PipedreamAbsent: true}) {
		t.Errorf("empty configuration: %+v", got)
	}
}

// The deployment the gateway serves from is built by buildProcedures, the one place main gets its
// procedures from; this builds it from a configuration and runs the procedures. An invalid body
// tells the two outcomes apart without a database: a procedure whose service is configured
// declines before it reads the input, and one whose service is absent refuses the input itself
// (BAD_REQUEST). So every flag, alone and in combination, is seen to reach the procedure that
// depends on it, and a deployment built without the configuration (the zero value) is seen to
// decline.
func TestBuiltDeploymentFollowsEachConfiguredService(t *testing.T) {
	served := func(t *testing.T, services config.ServicesEnv, name, body string) *orpc.Error {
		t.Helper()
		for _, procedure := range buildProcedures(nil, config.Config{Services: services}, shared.Deployment{}) {
			if procedure.Name == name {
				answer, failure := procedure.Serve(context.Background(), db.Actor{}, orpc.Input{Raw: json.RawMessage(body)})
				if answer != nil {
					t.Fatalf("%s answered %v for an invalid body", name, answer)
				}
				return failure
			}
		}
		t.Fatalf("%s is not registered", name)
		return nil
	}
	for bits := range 8 {
		services := config.ServicesEnv{
			ObjectStorageConfigured: bits&1 != 0,
			ComposioConfigured:      bits&2 != 0,
			PipedreamConfigured:     bits&4 != 0,
		}
		for _, c := range []struct {
			procedure, body string
			declines        bool
		}{
			{"computer.homeVersions", `{}`, services.ObjectStorageConfigured},
			{"connections.catalog", `{"query":1}`, services.ComposioConfigured || services.PipedreamConfigured},
		} {
			failure := served(t, services, c.procedure, c.body)
			switch {
			case c.declines && failure != local.ErrDecline:
				t.Errorf("%+v %s: %v, want a decline", services, c.procedure, failure)
			case !c.declines && (failure == nil || failure.Code != "BAD_REQUEST"):
				t.Errorf("%+v %s: %v, want the input refusal", services, c.procedure, failure)
			}
		}
	}
}

// withConfig lays the configuration over the runtime pieces without touching them.
func TestWithConfigKeepsTheRuntimePieces(t *testing.T) {
	vault := &shared.SecretVault{}
	built := withConfig(shared.Deployment{Vault: vault}, config.Config{Services: config.ServicesEnv{ComposioConfigured: true}})
	if built.Vault != vault {
		t.Errorf("the runtime vault was replaced: %v", built.Vault)
	}
	if built.Services.ComposioAbsent || !built.Services.ObjectStorageAbsent || !built.Services.PipedreamAbsent {
		t.Errorf("services = %+v", built.Services)
	}
}
