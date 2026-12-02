package account

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/local"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
)

type fixture struct {
	Providers []struct {
		ID                   string `json:"id"`
		HostCredentialSource string `json:"hostCredentialSource"`
	} `json:"providers"`
	Emails []struct {
		Email string `json:"email"`
		Valid bool   `json:"valid"`
	} `json:"emails"`
}

func loadFixture(t *testing.T) fixture {
	t.Helper()
	raw, err := os.ReadFile("../../config/testdata/me-env.json")
	if err != nil {
		t.Fatal(err)
	}
	var out fixture
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	return out
}

// hostCredentialSource names the credential kind TypeScript's provider registry gives.
func TestHostCredentialSourceMatchesTheRegistry(t *testing.T) {
	for _, provider := range loadFixture(t).Providers {
		if got := hostCredentialSource(provider.ID); got != provider.HostCredentialSource {
			t.Errorf("hostCredentialSource(%q) = %q, TypeScript %q", provider.ID, got, provider.HostCredentialSource)
		}
	}
}

// emailPattern accepts exactly the addresses zod's `.email()` accepts.
func TestEmailPatternMatchesZod(t *testing.T) {
	for _, entry := range loadFixture(t).Emails {
		if got := emailPattern.MatchString(entry.Email); got != entry.Valid {
			t.Errorf("%q: Go %v, zod %v", entry.Email, got, entry.Valid)
		}
	}
}

// A decline is taken before the database is touched: a nil DB would panic otherwise.
func TestMeDeclinesBeforeAnyRead(t *testing.T) {
	for name, mutate := range map[string]func(*shared.MeConfig){
		"host credentials": func(c *shared.MeConfig) { c.DeploymentModelHostCredentialsUnknown = true },
		"nav links":        func(c *shared.MeConfig) { c.NavLinksUnknown = true },
		"attachments":      func(c *shared.MeConfig) { c.AttachmentsUnknown = true },
		"uploads":          func(c *shared.MeConfig) { c.UploadsUnknown = true },
		"mobile app":       func(c *shared.MeConfig) { c.MobileAppUnknown = true },
		"drive url":        func(c *shared.MeConfig) { c.DriveURLUnknown = true },
		"billing":          func(c *shared.MeConfig) { c.BillingConfigured = true },
	} {
		t.Run(name, func(t *testing.T) {
			var deployment shared.Deployment
			mutate(&deployment.Me)
			got, failure := Me(context.Background(), nil, &deployment, db.Actor{})
			if got != nil || !errors.Is(failure, local.ErrDecline) {
				t.Fatalf("Me = %v, %v; want a decline", got, failure)
			}
		})
	}
}

// me.mobileApp keeps TypeScript's key order, and is an object when there is nothing to show.
func TestMobileAppJSON(t *testing.T) {
	for want, links := range map[string]shared.MobileApp{
		`{}`: nil,
		`{"ios":"https://a.test","android":"/api/account/mobile-app/android"}`: {{Platform: "ios", Target: "https://a.test"}, {Platform: "android", Target: "/api/account/mobile-app/android"}},
	} {
		got, err := json.Marshal(links)
		if err != nil || string(got) != want {
			t.Errorf("Marshal = %s, %v; want %s", got, err, want)
		}
	}
}

// The wallet `me` names is TypeScript's: id and display name from the shipped providers, for every
// environment in the oracle that configures one, and nothing for the rest.
func TestPaymentWalletMatchesTypeScript(t *testing.T) {
	raw, err := os.ReadFile("../../config/testdata/me-env.json")
	if err != nil {
		t.Fatal(err)
	}
	var oracle struct {
		Cases []struct {
			Name  string `json:"name"`
			Boots bool   `json:"boots"`
			Me    struct {
				Wallet *struct {
					ID   string `json:"id"`
					Name string `json:"name"`
				} `json:"paymentWalletProvider"`
			} `json:"me"`
			Conditions struct {
				Wallet string `json:"wallet"`
			} `json:"conditions"`
		} `json:"cases"`
	}
	if err := json.Unmarshal(raw, &oracle); err != nil {
		t.Fatal(err)
	}
	named := map[string]string{}
	for _, entry := range oracle.Cases {
		if !entry.Boots {
			continue
		}
		got := paymentWallet(entry.Conditions.Wallet)
		if entry.Me.Wallet == nil {
			if got != nil {
				t.Errorf("%s: Go names a wallet %+v, TypeScript none", entry.Name, got)
			}
			continue
		}
		named[entry.Me.Wallet.ID] = entry.Me.Wallet.Name
		if got == nil || got.ID != entry.Me.Wallet.ID || got.Name != entry.Me.Wallet.Name {
			t.Errorf("%s: wallet = %+v, TypeScript %+v", entry.Name, got, entry.Me.Wallet)
		}
	}
	if len(named) != 2 {
		t.Fatalf("the oracle configures %d wallets, want link and emulator: %v", len(named), named)
	}
}
