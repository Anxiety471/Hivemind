package paymentwallet

import (
	"context"
	"errors"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/local"
)

// resolvePaymentWalletProvider: blank and unknown values are none, and the kind is the id
// describe() reports.
func TestProviderResolution(t *testing.T) {
	for input, want := range map[string]string{
		"": "", "none": "", "other": "", " link ": "link", "LINK": "link",
		"emulator": "emulator", "\tEmulator\n": "emulator",
	} {
		if got := provider(input); got != want {
			t.Errorf("provider(%q) = %q, want %q", input, got, want)
		}
	}
}

// paymentWallet.disconnect forgets a stored reference, so without a secret store it declines
// before the row is read: TypeScript would announce a deletion Go cannot make.
func TestDisconnectDeclinesWithoutASecretStore(t *testing.T) {
	got, failure := Disconnect(context.Background(), nil, nil, db.Actor{UserID: "u1"}, "none")
	if got != nil || !errors.Is(failure, local.ErrDecline) {
		t.Fatalf("Disconnect = %v, %v; want a decline", got, failure)
	}
}
