package config

import "testing"

// installedMessaging composes the Slack install provider with `new URL(path, config.apiUrl)`
// (messaging-composition.ts:41): an API_URL the WHATWG parser cannot use as a base throws
// during the TypeScript app's startup, so the shared-environment gateway must refuse it too.
func TestMessagingStatusRejectsAnUnusableAPIURLForSlackInstalls(t *testing.T) {
	slack := map[string]string{
		"SLACK_CLIENT_ID":      "client-id",
		"SLACK_CLIENT_SECRET":  "client-secret",
		"SLACK_SIGNING_SECRET": "signing-secret",
	}
	for _, apiURL := range []string{"", " ", "not a url", "/relative", "http://"} {
		env := map[string]string{"API_URL": apiURL}
		for key, value := range slack {
			env[key] = value
		}
		if _, err := MessagingStatus(env, true); err == nil {
			t.Errorf("API_URL %q must be refused when Slack installs are configured", apiURL)
		}
	}
	for _, apiURL := range []string{"https://api.example.test", "http://127.0.0.1:3100/base", "https://api.example.test/path?x=1"} {
		env := map[string]string{"API_URL": apiURL}
		for key, value := range slack {
			env[key] = value
		}
		if _, err := MessagingStatus(env, true); err != nil {
			t.Errorf("API_URL %q must be accepted: %v", apiURL, err)
		}
	}
	// No Slack install: the URL never reaches new URL, so it is not this procedure's business.
	if _, err := MessagingStatus(map[string]string{"API_URL": " "}, true); err != nil {
		t.Errorf("API_URL without Slack installs must not be rejected: %v", err)
	}
}
