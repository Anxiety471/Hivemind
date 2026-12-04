package main

import (
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/config"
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
