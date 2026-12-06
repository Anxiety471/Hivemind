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
	deployment.MeEnv.MobileAppUnknown = true
	deployment.MeEnv.MobileApp = []config.MobileLink{{Platform: "ios", Target: "https://apps.example/secret"}}
	deployment.MeEnv.DriveURL = "https://drive.secret.example"
	deployment.MeEnv.WorkActivities = true
	deployment.MeEnv.PaymentWalletProvider = "link"
	deployment.Services.ComposioConfigured = true
	deployment.ModelDefaultsDerived = true
	deployment.ApprovalModelProvider = "checker-provider"
	deployment.ApprovalModelConfigured = true
	deployment.DefaultModelProvider = "deployment-provider"
	deployment.DefaultModelConfigured = false

	var out bytes.Buffer
	logDeploymentFlags(slog.New(slog.NewJSONHandler(&out, nil)), deployment)

	if strings.Contains(out.String(), "secret.example") || strings.Contains(out.String(), "admin@") ||
		strings.Contains(out.String(), "drive.secret") || strings.Contains(out.String(), "apps.example") {
		t.Fatalf("an admin address reached the log: %s", out.String())
	}
	var line map[string]any
	if err := json.Unmarshal(out.Bytes(), &line); err != nil {
		t.Fatal(err)
	}
	if line["billingConfigured"] != true || line["slackInstalls"] != false || line["adminListCount"] != float64(2) ||
		line["voiceScripted"] != true || line["voicePrivateEndpoints"] != false || line["voicePublicHosts"] != false || line["voiceMacOS"] != false ||
		line["meMobileAppUnknown"] != true || line["meNavLinksUnknown"] != false || line["meMobileLinks"] != float64(1) ||
		line["meDriveURLSet"] != true || line["workActivities"] != true || line["analyticsActive"] != false ||
		line["paymentWalletProvider"] != "link" ||
		line["objectStorageConfigured"] != false || line["composioConfigured"] != true || line["pipedreamConfigured"] != false ||
		line["autoReviewKnown"] != true || line["autoReviewCheckerProvider"] != "checker-provider" ||
		line["autoReviewCheckerConfigured"] != true || line["deploymentModelProvider"] != "deployment-provider" ||
		line["deploymentModelConfigured"] != false {
		t.Fatalf("line = %v", line)
	}
	for key := range line {
		switch key {
		case "time", "level", "msg", "billingConfigured", "slackInstalls", "adminListCount",
			"voiceScripted", "voicePrivateEndpoints", "voicePublicHosts", "voiceMacOS",
			"meNavLinksUnknown", "meAttachmentsUnknown", "meUploadsUnknown", "meMobileAppUnknown",
			"meDriveURLUnknown", "meHostCredentialsUnknown", "meMobileLinks", "meDriveURLSet",
			"analyticsActive", "workActivities", "paymentWalletProvider",
			"objectStorageConfigured", "composioConfigured", "pipedreamConfigured",
			"autoReviewKnown", "autoReviewCheckerProvider", "autoReviewCheckerConfigured",
			"deploymentModelProvider", "deploymentModelConfigured":
		default:
			t.Errorf("unexpected field %q", key)
		}
	}
}

// autoReviewKnown is the flag the procedure declines on, not whether Load derived the model fields: a
// deployment whose model authenticates from the host, and a Config nothing derived, both log false.
func TestDeploymentFlagsLogAutoReviewKnownAsTheProcedureSeesIt(t *testing.T) {
	for name, deployment := range map[string]config.Config{
		"derived":                       {ModelDefaultsDerived: true},
		"host credentials unknown":      {ModelDefaultsDerived: true, DeploymentModelHostCredentialsUnknown: true},
		"not derived":                   {},
		"not derived, host credentials": {DeploymentModelHostCredentialsUnknown: true},
	} {
		var out bytes.Buffer
		logDeploymentFlags(slog.New(slog.NewJSONHandler(&out, nil)), deployment)
		var line map[string]any
		if err := json.Unmarshal(out.Bytes(), &line); err != nil {
			t.Fatal(err)
		}
		want := name == "derived"
		if line["autoReviewKnown"] != want {
			t.Errorf("%s: autoReviewKnown = %v, want %v", name, line["autoReviewKnown"], want)
		}
	}
}
