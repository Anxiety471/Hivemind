package config

import (
	"encoding/json"
	"os"
	"testing"
)

// The deployment-model tables are TypeScript's registry, entry by entry.
func TestDeploymentProviderTablesMatchTheRegistry(t *testing.T) {
	raw, err := os.ReadFile("testdata/me-env.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Providers []struct {
			ID         string `json:"id"`
			Deployment *struct {
				KeyEnv       string `json:"keyEnv"`
				DefaultModel string `json:"defaultModel"`
			} `json:"deployment"`
		} `json:"providers"`
	}
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	seen := 0
	for _, provider := range fixture.Providers {
		keyEnv, hasKey := deploymentKeyEnv[provider.ID]
		model, hasModel := deploymentDefaultModel[provider.ID]
		if provider.Deployment == nil {
			if hasKey || hasModel {
				t.Errorf("%s: Go has a deployment entry TypeScript lacks", provider.ID)
			}
			continue
		}
		seen++
		if keyEnv != provider.Deployment.KeyEnv || model != provider.Deployment.DefaultModel {
			t.Errorf("%s: Go %q/%q, TypeScript %q/%q", provider.ID, keyEnv, model, provider.Deployment.KeyEnv, provider.Deployment.DefaultModel)
		}
	}
	if seen != len(deploymentKeyEnv) || seen != len(deploymentDefaultModel) {
		t.Errorf("TypeScript has %d deployment providers, Go %d/%d", seen, len(deploymentKeyEnv), len(deploymentDefaultModel))
	}
}
