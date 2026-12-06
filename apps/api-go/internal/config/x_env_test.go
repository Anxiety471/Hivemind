package config

import (
	"bytes"
	"encoding/json"
	"os"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/tsoracle"
)

// xEnvFixture is testdata/x-env.json: what the TypeScript API derives from each environment for
// autoReview.get (tools/x-env-fixture.mts).
type xEnvFixture struct {
	Cases []xEnvCase `json:"cases"`
}

type xEnvCase struct {
	Name              string            `json:"name"`
	Env               map[string]string `json:"env"`
	Checker           *xEnvModel        `json:"checker"`
	CheckerConfigured bool              `json:"checkerConfigured"`
	Deployment        struct {
		Provider        string `json:"provider"`
		Model           string `json:"model"`
		Configured      bool   `json:"configured"`
		HostCredentials bool   `json:"hostCredentials"`
	} `json:"deployment"`
	// ReachedTable: resolveDeploymentModel asked pi-ai's table of host credentials, which reads
	// the process environment. TableSensitive: the answer moves with that environment.
	ReachedTable   bool `json:"reachedTable"`
	TableSensitive bool `json:"tableSensitive"`
}

type xEnvModel struct {
	Provider string `json:"provider"`
	Model    string `json:"model"`
}

func loadXEnvFixture(t *testing.T) (xEnvFixture, []byte) {
	t.Helper()
	raw, err := os.ReadFile("testdata/x-env.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture xEnvFixture
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	if len(fixture.Cases) < 1000 {
		t.Fatalf("x-env.json has %d cases", len(fixture.Cases))
	}
	return fixture, raw
}

// The checked-in fixture is what TypeScript says today.
func TestXEnvFixtureIsCurrent(t *testing.T) {
	_, raw := loadXEnvFixture(t)
	generated := tsoracle.Generate(t, "apps/api-go/tools/x-env-fixture.mts")
	if !bytes.Equal(bytes.TrimSpace(generated), bytes.TrimSpace(raw)) {
		t.Fatal("internal/config/testdata/x-env.json is stale: regenerate with tools/x-env-fixture.mts")
	}
}

// xEnvNames is every variable the fixture sets. A case's environment is exactly its own: the rest
// of this process's environment is cleared for the names it could have set.
var xEnvNames = []string{
	"PI_DEFAULT_PROVIDER", "PI_DEFAULT_MODEL", "PI_DEFAULT_CREDENTIALS",
	"OPENROUTER_API_KEY", "ANTHROPIC_API_KEY", "DEEPSEEK_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY",
	"RAKAZO_LOCAL_MODELS", "RAKAZO_AUTO_REVIEW_PROVIDER", "RAKAZO_AUTO_REVIEW_MODEL",
	"TYPESAFE_API_KEY", "AGENT_RUNTIME",
}

// xEnvView is the six answers and the flag the autoReview.get lane reads, however they are reached.
type xEnvView struct {
	checkerProvider   string
	checkerModel      string
	checkerConfigured bool
	provider          string
	model             string
	configured        bool
	hostCredentials   bool
	unknown           bool
}

// checkXEnvCase compares one case with TypeScript. Where TypeScript reached pi-ai's table the Go
// side may not answer the verdicts (it declines instead), but it must say so, and it must say so
// only then.
func checkXEnvCase(t *testing.T, entry xEnvCase, got xEnvView) {
	t.Helper()
	if entry.Checker == nil {
		t.Fatalf("TypeScript names no checker: resolveAutoReviewChecker returns null where Go always names one")
	}
	if got.checkerProvider != entry.Checker.Provider || got.checkerModel != entry.Checker.Model {
		t.Errorf("checker = %q/%q, TypeScript %q/%q", got.checkerProvider, got.checkerModel, entry.Checker.Provider, entry.Checker.Model)
	}
	if got.provider != entry.Deployment.Provider || got.model != entry.Deployment.Model {
		t.Errorf("deployment = %q/%q, TypeScript %q/%q", got.provider, got.model, entry.Deployment.Provider, entry.Deployment.Model)
	}
	if got.unknown != entry.ReachedTable {
		t.Errorf("unknown = %v, but TypeScript reached pi-ai's table: %v", got.unknown, entry.ReachedTable)
	}
	if entry.TableSensitive && !got.unknown {
		t.Errorf("TypeScript's answer moves with the process environment and Go answers anyway")
	}
	if got.unknown {
		// The verdicts are not Go's to give. What it holds instead is the keyless answer: no key
		// was given (the table is reached only without one) and no host credentials are claimed.
		if got.hostCredentials || got.configured {
			t.Errorf("unknown but claims configured=%v hostCredentials=%v", got.configured, got.hostCredentials)
		}
		return
	}
	if got.configured != entry.Deployment.Configured {
		t.Errorf("deployment configured = %v, TypeScript %v", got.configured, entry.Deployment.Configured)
	}
	if got.hostCredentials != entry.Deployment.HostCredentials {
		t.Errorf("hostCredentials = %v, TypeScript %v", got.hostCredentials, entry.Deployment.HostCredentials)
	}
	if got.checkerConfigured != entry.CheckerConfigured {
		t.Errorf("checker configured = %v, TypeScript %v", got.checkerConfigured, entry.CheckerConfigured)
	}
}

// resolveModelDefaults answers what TypeScript's checker and deployment model resolution answers,
// case by case.
func TestXEnvModelDefaultsMatchTypeScript(t *testing.T) {
	fixture, _ := loadXEnvFixture(t)
	var known, unknown, configured, unconfigured int
	for _, entry := range fixture.Cases {
		t.Run(entry.Name, func(t *testing.T) {
			defaults := resolveModelDefaults(func(name string) string { return entry.Env[name] })
			checkXEnvCase(t, entry, xEnvView{
				checkerProvider:   defaults.approvalProvider,
				checkerModel:      defaults.approvalModel,
				checkerConfigured: defaults.approvalConfigured,
				provider:          defaults.provider,
				model:             defaults.model,
				configured:        defaults.configured,
				hostCredentials:   defaults.hostCredentials,
				unknown:           defaults.hostCredentialsUnknown,
			})
		})
		if entry.ReachedTable {
			unknown++
			continue
		}
		known++
		if entry.CheckerConfigured {
			configured++
		} else {
			unconfigured++
		}
	}
	// The corpus must exercise both sides of each verdict, or the comparison proves nothing.
	if known < 1000 || unknown < 100 || configured < 100 || unconfigured < 100 {
		t.Errorf("corpus is lopsided: %d known, %d unknown, %d configured, %d unconfigured", known, unknown, configured, unconfigured)
	}
}

// Load fills the Config fields autoReviewConfig (cmd/gateway) maps from resolveModelDefaults,
// so the process environment reaches the same answers through it.
func TestXEnvLoadPopulatesTheAutoReviewFields(t *testing.T) {
	fixture, _ := loadXEnvFixture(t)
	t.Setenv("WEB_ORIGIN", "https://web.test")
	t.Setenv("API_URL", "https://api.test")
	t.Setenv("DATABASE_URL", "postgres://x@127.0.0.1:1/x")
	t.Setenv("BETTER_AUTH_SECRET", "test-secret-0123456789abcdef0123456789")
	t.Setenv("ENCRYPTION_KEY", "test-encryption-key-0123456789abcdef")
	for _, entry := range fixture.Cases {
		t.Run(entry.Name, func(t *testing.T) {
			for _, name := range xEnvNames {
				t.Setenv(name, entry.Env[name])
			}
			loaded, err := Load()
			if err != nil {
				t.Fatal(err)
			}
			if !loaded.ModelDefaultsDerived {
				t.Fatal("Load did not mark the model defaults derived")
			}
			checkXEnvCase(t, entry, xEnvView{
				checkerProvider:   loaded.ApprovalModelProvider,
				checkerModel:      loaded.ApprovalModel,
				checkerConfigured: loaded.ApprovalModelConfigured,
				provider:          loaded.DefaultModelProvider,
				model:             loaded.DefaultModel,
				configured:        loaded.DefaultModelConfigured,
				hostCredentials:   loaded.DeploymentModelHostCredentials,
				unknown:           loaded.DeploymentModelHostCredentialsUnknown,
			})
		})
	}
}

// Every environment variable a case sets is one the loaders above clear, so no case inherits a
// value from the process that runs the test.
func TestXEnvNamesCoverTheFixture(t *testing.T) {
	fixture, _ := loadXEnvFixture(t)
	known := map[string]bool{}
	for _, name := range xEnvNames {
		known[name] = true
	}
	for _, entry := range fixture.Cases {
		for name := range entry.Env {
			if !known[name] {
				t.Fatalf("%s sets %s, which xEnvNames does not clear", entry.Name, name)
			}
		}
	}
}
