package modelcredentials

import (
	"context"

	"github.com/jackc/pgx/v5"
)

// HasCredentialFor is whether findModelCredential(prisma, scope, provider, modelId) finds a
// connection (packages/db/src/models/model-credentials.ts:240-283), which is all a caller that only
// asks "is one connected" needs: a connection preference always names a credential of the provider,
// so the answer is non-null exactly when the member has a credential whose stored provider id is one
// of the provider's (an Azure OpenAI connection answers for either of its two ids). The model id
// only chooses which connection comes back, never whether one does.
func HasCredentialFor(ctx context.Context, tx pgx.Tx, userID, provider string) (bool, error) {
	var found bool
	err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM user_model_credentials
		WHERE "userId" = $1 AND provider = ANY($2))`, userID, storedProviderIDs(provider)).Scan(&found)
	return found, err
}

// HasCredentialID is whether findModelCredentialById(prisma, scope, credentialId) finds the
// connection (model-credentials.ts:311-326): one of the member's own, whatever its provider.
func HasCredentialID(ctx context.Context, tx pgx.Tx, userID, credentialID string) (bool, error) {
	var found bool
	err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM user_model_credentials
		WHERE id = $1 AND "userId" = $2)`, credentialID, userID).Scan(&found)
	return found, err
}

// HasCredentialExactly is a connection of the member's whose stored provider id is exactly
// `provider`, with no alias widening (userModelCredential.findFirst({ where: { userId, provider } })).
func HasCredentialExactly(ctx context.Context, tx pgx.Tx, userID, provider string) (bool, error) {
	var found bool
	err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM user_model_credentials
		WHERE "userId" = $1 AND provider = $2)`, userID, provider).Scan(&found)
	return found, err
}
