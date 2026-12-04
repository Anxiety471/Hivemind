package config

import "github.com/Anxiety471/Hivemind/apps/api-go/internal/jstext"

// ServicesEnv is which optional outside services this deployment has, from the variables the
// TypeScript API reads to decide the same thing. The procedures that answer a constant only
// while a service is absent (computer.homeVersions, connections.catalog; Lane W) decline to
// TypeScript when a flag is set, so a flag errs toward "configured": it may be set where
// TypeScript would not use the service, never unset where it would.
type ServicesEnv struct {
	// ObjectStorageConfigured is createObjectStorage(env) !== undefined
	// (packages/adapters/src/storage/create-object-storage.ts): OBJECT_STORAGE_BUCKET is not
	// blank after String.trim, which is what makes createAgentHomeStore keep homes in object
	// storage (ObjectAgentHomeStore) and so what lets computer.homeVersions list versions.
	ObjectStorageConfigured bool
	// ComposioConfigured is isComposioEnabled(env.composioApiKey) (composio-connector.ts:67):
	// COMPOSIO_API_KEY is not the empty string, untrimmed, as env.ts passes it on. TypeScript
	// also turns it off under VITEST=true|1; this does not, so a test runtime reads as
	// configured and the procedure declines.
	ComposioConfigured bool
	// PipedreamConfigured is isPipedreamEnabled(pipedreamConfigFromEnv(env))
	// (pipedream-connector.ts:59-96): PIPEDREAM_CLIENT_ID, PIPEDREAM_CLIENT_SECRET and
	// PIPEDREAM_PROJECT_ID all non-blank after trim (apps/api/src/env.ts:338-340). The remaining
	// operands (the environment name, the identity secret, which is ENCRYPTION_KEY) are always
	// truthy in a process that started, and VITEST is ignored as above.
	PipedreamConfigured bool
}

// loadServicesEnv derives ServicesEnv from the environment.
func loadServicesEnv(lookup func(string) (string, bool)) ServicesEnv {
	present := func(name string) bool { return jstext.Trim(lookupValue(lookup, name)) != "" }
	return ServicesEnv{
		ObjectStorageConfigured: present("OBJECT_STORAGE_BUCKET"),
		ComposioConfigured:      lookupValue(lookup, "COMPOSIO_API_KEY") != "",
		PipedreamConfigured: present("PIPEDREAM_CLIENT_ID") && present("PIPEDREAM_CLIENT_SECRET") &&
			present("PIPEDREAM_PROJECT_ID"),
	}
}
