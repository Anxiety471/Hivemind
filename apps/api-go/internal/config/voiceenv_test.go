package config

import "testing"

func TestLoadVoiceEnvReadsTheSwitchesTheTypeScriptReads(t *testing.T) {
	lookup := func(values map[string]string) func(string) (string, bool) {
		return func(name string) (string, bool) { value, ok := values[name]; return value, ok }
	}
	say := func(path string) bool { return path == "/usr/bin/say" }
	for _, test := range []struct {
		name   string
		env    map[string]string
		goos   string
		expect VoiceEnv
	}{
		{"defaults", nil, "linux", VoiceEnv{}},
		{"private only on the exact string true", map[string]string{"MCP_ALLOW_PRIVATE_ENDPOINT": "true"}, "linux", VoiceEnv{AllowPrivateEndpoint: true}},
		{"TRUE is not true", map[string]string{"MCP_ALLOW_PRIVATE_ENDPOINT": "TRUE"}, "linux", VoiceEnv{}},
		{"1 is not true", map[string]string{"MCP_ALLOW_PRIVATE_ENDPOINT": "1"}, "linux", VoiceEnv{}},
		{"public hosts are off only for 0", map[string]string{"RAKAZO_OPENAI_COMPAT_ALLOW_PUBLIC": "0"}, "linux", VoiceEnv{PublicHostsDisabled: true}},
		{"false does not turn them off", map[string]string{"RAKAZO_OPENAI_COMPAT_ALLOW_PUBLIC": "false"}, "linux", VoiceEnv{}},
		{"empty does not turn them off", map[string]string{"RAKAZO_OPENAI_COMPAT_ALLOW_PUBLIC": ""}, "linux", VoiceEnv{}},
		{"scripted runtime", map[string]string{"AGENT_RUNTIME": "scripted"}, "linux", VoiceEnv{ScriptedRuntime: true}},
		{"Scripted is another runtime", map[string]string{"AGENT_RUNTIME": "Scripted"}, "linux", VoiceEnv{}},
		{"say counts on darwin", nil, "darwin", VoiceEnv{MacOSSay: true}},
		{"say on linux does not count", nil, "linux", VoiceEnv{}},
	} {
		if got := loadVoiceEnv(lookup(test.env), test.goos, say); got != test.expect {
			t.Errorf("%s: %+v, want %+v", test.name, got, test.expect)
		}
	}
	if loadVoiceEnv(lookup(nil), "darwin", func(string) bool { return false }).MacOSSay {
		t.Error("darwin without the binary must not count")
	}
}
