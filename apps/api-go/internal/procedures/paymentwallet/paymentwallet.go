// Package paymentwallet ports paymentWallet.status and paymentWallet.disconnect
// (apps/api/src/routes/payment-wallet.ts:23,38 over packages/adapters/src/payments/
// payment-wallets.ts:192,342).
//
// A deployment with no wallet provider is the shape Go answers: TypeScript's currentWallet
// answers null without reading the row when deps.paymentWallet is unset, so status is
// "disconnected", and disconnect only drops the row (there is no provider to revoke with). With a
// provider configured, a connected wallet's disconnect revokes the credential with it, and a
// pending sign-in's status polls it; both are provider calls Go does not make, so the procedure
// declines with nothing written and TypeScript does the work.
package paymentwallet

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/local"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
)

// Status is PaymentWalletStatusSchema: `status` and the fields that status carries.
type Status struct {
	Status      string `json:"status"`
	ConnectedAt string `json:"connectedAt,omitempty"`
}

const isoMillis = "2006-01-02T15:04:05.000Z"

func trimLower(value string) string { return strings.ToLower(strings.TrimSpace(value)) }

// provider is resolvePaymentWalletProvider (payment-wallet-factory.ts:7): blank or unknown values
// are none. The name it returns is also the id describe() reports.
func provider(kind string) string {
	trimmed := trimLower(kind)
	if trimmed == "link" || trimmed == "emulator" {
		return trimmed
	}
	return ""
}

// StatusFor implements paymentWallet.status for a deployment whose wallet provider is `kind`.
func StatusFor(ctx context.Context, database *db.DB, actor db.Actor, kind string) (any, *orpc.Error) {
	configured := provider(kind)
	if configured == "" {
		// currentWallet: no provider, no row read.
		return Status{Status: "disconnected"}, nil
	}
	status := Status{Status: "disconnected"}
	decline := false
	err := database.Tenant(ctx, actor, func(tx pgx.Tx) error {
		var rowProvider, rowStatus string
		var connectedAt *time.Time
		err := tx.QueryRow(ctx, `SELECT provider, status, "connectedAt"
			FROM payment_wallets WHERE "userId" = $1`, actor.UserID).
			Scan(&rowProvider, &rowStatus, &connectedAt)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if rowProvider != configured {
			// A wallet for another provider counts as none (currentWallet).
			return nil
		}
		switch {
		case rowStatus == "connected" && connectedAt != nil:
			status = Status{Status: "connected", ConnectedAt: connectedAt.UTC().Format(isoMillis)}
		case rowStatus == "connecting":
			// A pending sign-in is advanced, expired, polled or, when it has no verification
			// window to speak of, removed by this read: all of them TypeScript's writes.
			decline = true
		}
		return nil
	})
	if err != nil {
		return nil, shared.Failure(err)
	}
	if decline {
		return nil, local.ErrDecline
	}
	return status, nil
}

// Disconnect implements paymentWallet.disconnect: end the sign-in, delete the row, and let the
// secret store forget the reference. With a provider configured and a connected wallet to revoke,
// it declines before the delete.
func Disconnect(ctx context.Context, database *db.DB, vault *shared.SecretVault, actor db.Actor, kind string) (any, *orpc.Error) {
	configured := provider(kind)
	secrets, err := shared.VaultDeps(vault)
	if err != nil {
		// TypeScript always has a secret store; without one the announcement cannot be made.
		return nil, local.ErrDecline
	}
	var dropped *string
	declined := false
	err = database.Tenant(ctx, actor, func(tx pgx.Tx) error {
		// Serializes credential changes for one member across API processes (advisoryLock's
		// "pair" form: hashtext(namespace), hashtext(key)).
		// writeaudit:dynamic transaction-scoped advisory lock; no row payload
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))`,
			"payment-wallet", actor.UserID); err != nil {
			return err
		}
		var rowProvider, rowStatus, ciphertext string
		err := tx.QueryRow(ctx, `SELECT provider, status, ciphertext FROM payment_wallets WHERE "userId" = $1`,
			actor.UserID).Scan(&rowProvider, &rowStatus, &ciphertext)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if err == nil {
			if configured != "" && rowProvider == configured && rowStatus == "connected" {
				// revokeBestEffort revokes a connected wallet's credential with the provider.
				declined = true
				return nil
			}
			dropped = &ciphertext
		}
		// writeaudit:dynamic DELETE of the caller's own wallet row; the argument is its owner id
		_, err = tx.Exec(ctx, `DELETE FROM payment_wallets WHERE "userId" = $1`, actor.UserID)
		return err
	})
	if declined {
		return nil, local.ErrDecline
	}
	if err != nil {
		return nil, shared.Failure(err)
	}
	// finishSecretCleanup: an inline reference is announced as gone (nothing is left behind).
	if dropped != nil {
		secrets.Writer.Delete(ctx, *dropped, "payment-wallet:"+actor.UserID)
	}
	return Status{Status: "disconnected"}, nil
}
