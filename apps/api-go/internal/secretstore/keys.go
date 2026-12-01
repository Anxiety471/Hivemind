package secretstore

import (
	"errors"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/jstext"
)

// DevEncryptionKeyPlaceholder is DEV_ENCRYPTION_KEY_PLACEHOLDER
// (packages/core/src/node/secrets-guard.ts:3): accepted only where dev secrets
// are allowed.
const DevEncryptionKeyPlaceholder = "dev-encryption-key"

// runtimeSecretsError is RUNTIME_SECRETS_ERROR (secrets-guard.ts:14-15).
const runtimeSecretsError = "Set BETTER_AUTH_SECRET and ENCRYPTION_KEY to long random strings " +
	"before starting Rakazo outside local development or tests."

// ResolveEncryptionKey is resolveEncryptionKey (env.ts:266-272,
// secrets-guard.ts:59-72): the raw ENCRYPTION_KEY value, untrimmed, with the
// development placeholder substituted only where dev secrets are allowed and
// refused otherwise. It is what a gateway should call before NewStore, so a
// service never seals values TypeScript would refuse to read.
func ResolveEncryptionKey(getenv func(string) string) (string, error) {
	value := getenv("ENCRYPTION_KEY")
	if jstext.Trim(value) == "" {
		if isDevSecretAllowed(getenv) {
			return DevEncryptionKeyPlaceholder, nil
		}
		return "", errors.New(runtimeSecretsError)
	}
	if !isDevSecretAllowed(getenv) && jstext.Trim(value) == DevEncryptionKeyPlaceholder {
		return "", errors.New(runtimeSecretsError)
	}
	return value, nil
}

// isDevSecretAllowed is isDevSecretAllowed (secrets-guard.ts:25-33).
func isDevSecretAllowed(getenv func(string) string) bool {
	if getenv("RAKAZO_ALLOW_DEV_SECRETS") == "1" {
		return true
	}
	if vitest := getenv("VITEST"); vitest == "true" || vitest == "1" {
		return true
	}
	nodeEnv := getenv("NODE_ENV")
	return nodeEnv == "development" || nodeEnv == "test"
}
