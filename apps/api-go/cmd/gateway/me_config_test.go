package main

import (
	"bytes"
	"encoding/json"
	"os"
	"reflect"
	"strings"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/config"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/tsoracle"
)

// meEnvFixture is internal/config/testdata/me-env.json: what the TypeScript API's own loadEnv
// derives from each environment (tools/me-env-fixture.mts).
type meEnvFixture struct {
	Base  map[string]string `json:"base"`
	Cases []struct {
		Name  string            `json:"name"`
		Env   map[string]string `json:"env"`
		Boots bool              `json:"boots"`
		Error string            `json:"error"`
		Me    struct {
			MaxUploadSizeBytes             int64           `json:"maxUploadSizeBytes"`
			MaxFileUploadSizeBytes         int64           `json:"maxFileUploadSizeBytes"`
			MaxAttachmentsPerMessage       int             `json:"maxAttachmentsPerMessage"`
			NavLinks                       json.RawMessage `json:"navLinks"`
			MobileApp                      json.RawMessage `json:"mobileApp"`
			DriveURL                       *string         `json:"driveUrl"`
			WebOrigin                      string          `json:"webOrigin"`
			DeploymentLabs                 []string        `json:"deploymentLabs"`
			ComputerSettingsEnabled        bool            `json:"computerSettingsEnabled"`
			DesktopHostChoiceEnabled       bool            `json:"desktopHostChoiceEnabled"`
			SandboxProvider                string          `json:"sandboxProvider"`
			AgentRuntime                   string          `json:"agentRuntime"`
			McpStdioAvailable              bool            `json:"mcpStdioAvailable"`
			AdminEmails                    []string        `json:"adminEmails"`
			PhoneCallsEnabled              bool            `json:"phoneCallsEnabled"`
			DefaultProvider                string          `json:"defaultProvider"`
			DefaultModel                   string          `json:"defaultModel"`
			DeploymentModelConfigured      bool            `json:"deploymentModelConfigured"`
			DeploymentModelHostCredentials bool            `json:"deploymentModelHostCredentials"`
		} `json:"me"`
		Conditions struct {
			Billing   bool   `json:"billing"`
			Analytics bool   `json:"analytics"`
			Apns      string `json:"apns"`
			Wallet    string `json:"wallet"`
		} `json:"conditions"`
	} `json:"cases"`
}

func loadMeEnvFixture(t *testing.T) (meEnvFixture, []byte) {
	t.Helper()
	raw, err := os.ReadFile("../../internal/config/testdata/me-env.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture meEnvFixture
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	return fixture, raw
}

// The checked-in fixture is what TypeScript says today.
func TestMeEnvFixtureIsCurrent(t *testing.T) {
	_, raw := loadMeEnvFixture(t)
	generated := tsoracle.Generate(t, "apps/api-go/tools/me-env-fixture.mts")
	if !bytes.Equal(bytes.TrimSpace(generated), bytes.TrimSpace(raw)) {
		t.Fatal("internal/config/testdata/me-env.json is stale: regenerate with tools/me-env-fixture.mts")
	}
}

// Load plus meConfig, run over every environment TypeScript was asked about, must give `me` what
// loadEnv gives meDto, wherever the port does not flag itself unsure. A flag that stands for a
// feature the constants decline on may only err toward "on".
func TestMeConfigMatchesTypeScriptEnvironment(t *testing.T) {
	fixture, _ := loadMeEnvFixture(t)
	names := map[string]bool{}
	for name := range fixture.Base {
		names[name] = true
	}
	for _, entry := range fixture.Cases {
		for name := range entry.Env {
			names[name] = true
		}
	}
	for _, entry := range fixture.Cases {
		t.Run(entry.Name, func(t *testing.T) {
			for name := range names {
				t.Setenv(name, "")
				_ = os.Unsetenv(name)
			}
			for name, value := range fixture.Base {
				t.Setenv(name, value)
			}
			for name, value := range entry.Env {
				t.Setenv(name, value)
			}
			deployment, err := config.Load()
			if !entry.Boots {
				// TypeScript does not start here: the port may answer or refuse, but a value it
				// cannot confirm must be flagged.
				if err != nil {
					return
				}
				me := meConfig(deployment)
				for variable, flagged := range map[string]bool{
					"MAX_UPLOAD_SIZE_MB":          me.UploadsUnknown,
					"MAX_FILE_UPLOAD_SIZE_MB":     me.UploadsUnknown,
					"MAX_ATTACHMENTS_PER_MESSAGE": me.AttachmentsUnknown,
					"MOBILE_APP_":                 me.MobileAppUnknown,
				} {
					if strings.Contains(entry.Error, variable) && !flagged {
						t.Errorf("TypeScript refuses to start (%s) but %s is not flagged", entry.Error, variable)
					}
				}
				return
			}
			if err != nil {
				t.Fatalf("Load: %v", err)
			}
			me := meConfig(deployment)
			want := entry.Me

			if me.UploadsUnknown || me.AttachmentsUnknown || me.MobileAppUnknown {
				t.Fatalf("flagged unknown on a value TypeScript starts with: uploads=%v attachments=%v mobile=%v",
					me.UploadsUnknown, me.AttachmentsUnknown, me.MobileAppUnknown)
			}
			check := func(field string, got, expected any) {
				if !reflect.DeepEqual(got, expected) {
					t.Errorf("%s = %#v, TypeScript %#v", field, got, expected)
				}
			}
			check("maxUploadSizeBytes", me.MaxUploadBytes, want.MaxUploadSizeBytes)
			check("maxFileUploadSizeBytes", me.MaxFileUploadBytes, want.MaxFileUploadSizeBytes)
			check("maxAttachmentsPerMessage", me.MaxAttachmentsPerMessage, want.MaxAttachmentsPerMessage)
			check("deploymentLabs", nilToEmpty(me.DeploymentLabs), nilToEmpty(want.DeploymentLabs))
			check("computerSettingsEnabled", me.ComputerSettingsEnabled, want.ComputerSettingsEnabled)
			check("desktopHostChoiceEnabled", me.DesktopHostChoiceEnabled, want.DesktopHostChoiceEnabled)
			check("sandboxProvider", me.SandboxProvider, want.SandboxProvider)
			check("agentRuntime", me.AgentRuntime, want.AgentRuntime)
			check("mcpStdioEnabled", me.McpStdioEnabled, want.McpStdioAvailable)
			check("adminEmails", nilToEmpty(me.AdminEmails), nilToEmpty(want.AdminEmails))
			check("phoneCallsEnabled", deployment.PhoneCallsEnabled, want.PhoneCallsEnabled)

			mobile, err := json.Marshal(me.MobileApp)
			if err != nil {
				t.Fatal(err)
			}
			var compact bytes.Buffer
			if err := json.Compact(&compact, want.MobileApp); err != nil {
				t.Fatal(err)
			}
			check("mobileApp", string(mobile), compact.String())

			if !me.DriveURLUnknown {
				wantDrive, wantApp := "", ""
				if want.DriveURL != nil {
					wantDrive, wantApp = *want.DriveURL, want.WebOrigin
				}
				check("driveUrl", me.DriveURL, wantDrive)
				check("appUrl", me.AppURL, wantApp)
			} else if want.DriveURL != nil {
				// Unknown is for http hosts this port cannot prove private: never a https origin.
				if strings.HasPrefix(*want.DriveURL, "https://") {
					t.Errorf("driveUrl flagged unknown for %s", *want.DriveURL)
				}
			}
			if !me.NavLinksUnknown {
				got, err := json.Marshal(me.NavLinks)
				if err != nil {
					t.Fatal(err)
				}
				var gotLinks, wantLinks any
				if err := json.Unmarshal(got, &gotLinks); err != nil {
					t.Fatal(err)
				}
				if err := json.Unmarshal(want.NavLinks, &wantLinks); err != nil {
					t.Fatal(err)
				}
				check("navLinks", normalizeLinks(gotLinks), normalizeLinks(wantLinks))
			}
			if !me.DeploymentModelHostCredentialsUnknown {
				check("defaultProvider", me.DeploymentProvider, want.DefaultProvider)
				check("defaultModel", me.DeploymentModel, want.DefaultModel)
				check("deploymentModelConfigured", me.DeploymentModelConfigured, want.DeploymentModelConfigured)
				check("deploymentModelHostCredentials", me.DeploymentModelHostCredentials, want.DeploymentModelHostCredentials)
			} else if want.DeploymentModelConfigured && want.DeploymentModelHostCredentials {
				t.Logf("host credentials flagged unknown for %s/%s", want.DefaultProvider, want.DefaultModel)
			}

			// Constants: a feature TypeScript has on must read as on here.
			if want, got := entry.Conditions.Billing, me.BillingConfigured; want && !got {
				t.Errorf("billing on in TypeScript, off here")
			}
			if entry.Conditions.Analytics && !deployment.MeEnv.AnalyticsActive {
				t.Errorf("analytics client in TypeScript, none here")
			}
			if entry.Conditions.Apns != "none" && !deployment.MeEnv.WorkActivities {
				t.Errorf("APNs work activities (%s) in TypeScript, none here", entry.Conditions.Apns)
			}
			if entry.Conditions.Wallet != "none" && me.PaymentWalletProvider != entry.Conditions.Wallet {
				t.Errorf("wallet = %s, TypeScript %s", me.PaymentWalletProvider, entry.Conditions.Wallet)
			}
		})
	}
}

func nilToEmpty(values []string) []string {
	if values == nil {
		return []string{}
	}
	return values
}

// normalizeLinks makes a missing `trusted` read as false, the way MeSchema defaults it.
func normalizeLinks(value any) any {
	links, ok := value.([]any)
	if !ok {
		return value
	}
	for _, link := range links {
		if object, ok := link.(map[string]any); ok {
			if _, has := object["trusted"]; !has {
				object["trusted"] = false
			}
		}
	}
	return links
}
