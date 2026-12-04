package config

import (
	"os"
)

// VoiceEnv is what decides which voice providers Settings offers: the variables
// packages/adapters/src/voice and apps/api/src/env.ts read for voice.catalog.
type VoiceEnv struct {
	// AllowPrivateEndpoint is env.mcpAllowPrivateEndpoint: MCP_ALLOW_PRIVATE_ENDPOINT === "true".
	AllowPrivateEndpoint bool
	// PublicHostsDisabled is !openAiCompatAllowPublicHosts(): RAKAZO_OPENAI_COMPAT_ALLOW_PUBLIC === "0".
	PublicHostsDisabled bool
	// ScriptedRuntime is scriptedVoiceEnabled(): AGENT_RUNTIME === "scripted".
	ScriptedRuntime bool
	// MacOSSay is macOsSayAvailable(): an executable /usr/bin/say on darwin.
	MacOSSay bool
}

// sayBinary is the macOS speech binary macOsSayAvailable checks.
const sayBinary = "/usr/bin/say"

// loadVoiceEnv reads the voice variables. say reports whether an executable is at a path.
func loadVoiceEnv(lookup func(string) (string, bool), goos string, say func(string) bool) VoiceEnv {
	return VoiceEnv{
		AllowPrivateEndpoint: lookupIs(lookup, "MCP_ALLOW_PRIVATE_ENDPOINT", "true"),
		PublicHostsDisabled:  lookupIs(lookup, "RAKAZO_OPENAI_COMPAT_ALLOW_PUBLIC", "0"),
		ScriptedRuntime:      lookupIs(lookup, "AGENT_RUNTIME", "scripted"),
		MacOSSay:             goos == "darwin" && say(sayBinary),
	}
}

func executable(path string) bool {
	info, err := os.Stat(path)
	return err == nil && !info.IsDir() && info.Mode().Perm()&0o111 != 0
}
