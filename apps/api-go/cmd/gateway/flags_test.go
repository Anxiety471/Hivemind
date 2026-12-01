package main

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"strings"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/config"
)

// The startup line names the derived flags and nothing that could be a secret or an address.
func TestDeploymentFlagsLogBooleansAndACountOnly(t *testing.T) {
	var deployment config.Config
	deployment.MeEnv.BillingConfigured = true
	deployment.Messaging.Installs = false
	deployment.MeEnv.AdminEmails = []string{"admin@secret.example", "second@secret.example"}

	deployment.Voice.PublicHostsDisabled = true
	deployment.Voice.ScriptedRuntime = true

	var out bytes.Buffer
	logDeploymentFlags(slog.New(slog.NewJSONHandler(&out, nil)), deployment)

	if strings.Contains(out.String(), "secret.example") || strings.Contains(out.String(), "admin@") {
		t.Fatalf("an admin address reached the log: %s", out.String())
	}
	var line map[string]any
	if err := json.Unmarshal(out.Bytes(), &line); err != nil {
		t.Fatal(err)
	}
	if line["billingConfigured"] != true || line["slackInstalls"] != false || line["adminListCount"] != float64(2) ||
		line["voiceScripted"] != true || line["voicePrivateEndpoints"] != false || line["voicePublicHosts"] != false || line["voiceMacOS"] != false {
		t.Fatalf("line = %v", line)
	}
	for key := range line {
		switch key {
		case "time", "level", "msg", "billingConfigured", "slackInstalls", "adminListCount",
			"voiceScripted", "voicePrivateEndpoints", "voicePublicHosts", "voiceMacOS":
		default:
			t.Errorf("unexpected field %q", key)
		}
	}
}
