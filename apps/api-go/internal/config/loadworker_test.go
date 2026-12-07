package config

import (
	"strings"
	"testing"
)

// workerEnv sets exactly the variables a job consumer needs and blanks everything a request-serving
// process would also require, so a regression that makes LoadWorker ask for more fails here.
func workerEnv(t *testing.T, set map[string]string) {
	t.Helper()
	for _, name := range []string{
		"DATABASE_URL", "ENCRYPTION_KEY", "ENCRYPTION_MASTER_KEYS", "MASTER_KEY_PROVIDER", "CONTENT_ENCRYPTION",
		"NODE_ENV", "RAKAZO_ALLOW_DEV_SECRETS", "BETTER_AUTH_SECRET", "BETTER_AUTH_URL", "WEB_ORIGIN", "APP_URL",
	} {
		t.Setenv(name, "")
	}
	for name, value := range set {
		t.Setenv(name, value)
	}
}

func TestLoadWorkerNeedsOnlyTheDatabaseAndTheEncryptionKey(t *testing.T) {
	workerEnv(t, map[string]string{"DATABASE_URL": "postgres://worker@db/rakazo", "ENCRYPTION_KEY": "worker-test-encryption-key-0123456789"})
	loaded, err := LoadWorker()
	if err != nil {
		t.Fatalf("LoadWorker = %v; a worker serves no requests, so no auth or origin settings are required", err)
	}
	if loaded.DatabaseURL != "postgres://worker@db/rakazo" {
		t.Fatalf("DatabaseURL = %q", loaded.DatabaseURL)
	}
	if !loaded.ContentEncryption {
		t.Fatal("ContentEncryption = false; unset means on, as Load decides it")
	}
	if len(loaded.MasterKeys) != 1 || loaded.MasterKeys[0].ID != "env" {
		t.Fatalf("MasterKeys = %+v, want the key derived from ENCRYPTION_KEY (id env)", loaded.MasterKeys)
	}
}

func TestLoadWorkerReadsTheMasterKeysTheSpaceKeysAreWrappedWith(t *testing.T) {
	workerEnv(t, map[string]string{
		"DATABASE_URL": "postgres://worker@db/rakazo", "ENCRYPTION_KEY": "worker-test-encryption-key-0123456789",
		"ENCRYPTION_MASTER_KEYS": "k1:" + strings.Repeat("ab", 32), "CONTENT_ENCRYPTION": "off",
	})
	loaded, err := LoadWorker()
	if err != nil {
		t.Fatal(err)
	}
	ids := []string{}
	for _, key := range loaded.MasterKeys {
		ids = append(ids, key.ID)
	}
	if strings.Join(ids, ",") != "k1,env" {
		t.Fatalf("master key ids = %v, want the configured k1 first and the derived env after it", ids)
	}
	if loaded.ContentEncryption {
		t.Fatal("ContentEncryption = true; CONTENT_ENCRYPTION=off turns it off")
	}
}

func TestLoadWorkerRefusesWhatItCannotRunWith(t *testing.T) {
	good := map[string]string{"DATABASE_URL": "postgres://worker@db/rakazo", "ENCRYPTION_KEY": "worker-test-encryption-key-0123456789"}
	cases := []struct {
		name   string
		change map[string]string
		want   string
	}{
		{"no database", map[string]string{"DATABASE_URL": " "}, "DATABASE_URL is required"},
		{"no encryption key", map[string]string{"ENCRYPTION_KEY": ""}, "ENCRYPTION_KEY is required"},
		{"unsupported key provider", map[string]string{"MASTER_KEY_PROVIDER": "kms"}, "MASTER_KEY_PROVIDER"},
		{"bad content encryption", map[string]string{"CONTENT_ENCRYPTION": "maybe"}, "CONTENT_ENCRYPTION"},
		{"bad master key list", map[string]string{"ENCRYPTION_MASTER_KEYS": "no-colon"}, "ENCRYPTION_MASTER_KEYS"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			env := map[string]string{}
			for name, value := range good {
				env[name] = value
			}
			for name, value := range c.change {
				env[name] = value
			}
			workerEnv(t, env)
			if _, err := LoadWorker(); err == nil || !strings.Contains(err.Error(), c.want) {
				t.Fatalf("LoadWorker = %v, want an error naming %q", err, c.want)
			}
		})
	}
}
