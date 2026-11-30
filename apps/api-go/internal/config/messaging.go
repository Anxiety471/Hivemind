package config

// The deployment environment `messaging.status` reports (messaging.ts:50-72): which chat
// platforms this deployment mounts, their line addresses, whether unknown senders may sign
// themselves up, and whether a surface exists at all. TypeScript composes this once at startup
// from `messagingPlatformsFromEnv` and `installedMessaging` (app.ts:417-432); the gateway reads
// the same unit environment file, so the same rules answer the same way.
//
// The table and every rule are pinned by testdata/messaging-platforms.json, generated from the
// TypeScript composition by tools/messagingplatforms-fixture.mts: a platform added there, a
// credential renamed, or a surface rule changed fails the Go guard.

import (
	"fmt"
	"regexp"
	"sort"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/validate"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/whatwgurl"
)

// MessagingConfig is the deps.messaging snapshot messaging.status answers from.
type MessagingConfig struct {
	Enabled bool
	// Providers are the mounted platform ids in mount order (sendblue, slack, teams, whatsapp,
	// telegram, its named bots, lark, photon, its named projects).
	Providers []string
	// Addresses is the line a link code is sent to, by provider; only sendblue reaches people
	// through one number.
	Addresses map[string]string
	// OpenSignup is MESSAGING_OPEN_SIGNUP === "true" (an exact string, not trimmed).
	OpenSignup bool
	// Installs is Boolean(deps.messagingInstallations): Slack workspace installs are configured
	// (installedMessaging built its MessagingInstallations), which messaging.installations.list
	// reports as `available`.
	Installs bool
}

// defaultMessagingAPIURL is env.apiUrl's fallback when API_URL is unset (env.ts:289).
const defaultMessagingAPIURL = "http://127.0.0.1:3100"

var (
	photonNamedProject = regexp.MustCompile(`^PHOTON_PROJECT_ID_([A-Z0-9]+)$`)
	telegramNamedToken = regexp.MustCompile(`^TELEGRAM_BOT_TOKEN_([A-Z0-9]+)$`)
)

// namedMount is one extra provider a platform's named() hook mounts.
type namedMount struct {
	name  string
	value string
}

// messagingPlatform is one entry of messagingPlatforms, in the order definitions mount.
type messagingPlatform struct {
	provider string
	// required are the bindings marked required: the platform mounts when all are present after
	// the trim messagingEnvFromProcess applies.
	required []string
	// named mounts extra providers from <PREFIX>_<NAME> variables, in name order.
	named func(env map[string]string) []namedMount
}

// messagingPlatforms is messagingPlatforms (messaging-platforms.ts:18-26) in its declaration
// order: sendblue, slack, teams, whatsapp, telegram, lark, photon.
var messagingPlatforms = []messagingPlatform{
	{provider: "sendblue", required: []string{"SENDBLUE_API_KEY_ID", "SENDBLUE_API_SECRET", "SENDBLUE_SIGNING_SECRET", "SENDBLUE_PHONE_NUMBER"}},
	{provider: "slack", required: []string{"SLACK_BOT_TOKEN", "SLACK_SIGNING_SECRET"}},
	{provider: "teams", required: []string{"TEAMS_APP_ID", "TEAMS_APP_PASSWORD", "TEAMS_APP_TENANT_ID"}},
	{provider: "whatsapp", required: []string{"WHATSAPP_ACCESS_TOKEN", "WHATSAPP_PHONE_NUMBER_ID", "WHATSAPP_APP_SECRET", "WHATSAPP_VERIFY_TOKEN"}},
	{provider: "telegram", required: []string{"TELEGRAM_BOT_TOKEN", "TELEGRAM_WEBHOOK_SECRET_TOKEN"}, named: telegramNamed},
	{provider: "lark", required: []string{"LARK_APP_ID", "LARK_APP_SECRET", "LARK_VERIFICATION_TOKEN"}},
	{provider: "photon", required: []string{"PHOTON_PROJECT_ID", "PHOTON_PROJECT_SECRET"}, named: photonNamed},
}

// clean is messagingEnvFromProcess's clean(): the ECMAScript trim, with a blank value unset.
func clean(value string) (string, bool) {
	trimmed := validate.JSTrim(value)
	return trimmed, trimmed != ""
}

func cleaned(env map[string]string, key string) (string, bool) {
	value, ok := env[key]
	if !ok {
		return "", false
	}
	return clean(value)
}

func requiredAll(env map[string]string, keys []string) bool {
	for _, key := range keys {
		if _, ok := cleaned(env, key); !ok {
			return false
		}
	}
	return true
}

// photonNamed is photonProjectsFromEnv (photon-messaging.ts:71-86): PHOTON_PROJECT_ID_<NAME>
// with PHOTON_PROJECT_SECRET_<NAME>, the lowercased name naming provider `photon-<name>`.
func photonNamed(env map[string]string) []namedMount {
	var found []namedMount
	for key, value := range env {
		groups := photonNamedProject.FindStringSubmatch(key)
		if groups == nil {
			continue
		}
		projectID, ok := clean(value)
		if !ok {
			continue
		}
		if _, ok := cleaned(env, "PHOTON_PROJECT_SECRET_"+groups[1]); !ok {
			continue
		}
		found = append(found, namedMount{name: jsLowerASCII(groups[1]), value: projectID})
	}
	return sortedNamed(found)
}

// telegramNamed is telegramBotsFromEnv (telegram-messaging.ts:75-89).
func telegramNamed(env map[string]string) []namedMount {
	var found []namedMount
	for key, value := range env {
		groups := telegramNamedToken.FindStringSubmatch(key)
		if groups == nil {
			continue
		}
		token, ok := clean(value)
		if !ok {
			continue
		}
		if _, ok := cleaned(env, "TELEGRAM_WEBHOOK_SECRET_TOKEN_"+groups[1]); !ok {
			continue
		}
		found = append(found, namedMount{name: jsLowerASCII(groups[1]), value: token})
	}
	return sortedNamed(found)
}

// jsLowerASCII is the lowercasing these names need: the pattern admits only A-Z and 0-9.
func jsLowerASCII(text string) string {
	lowered := []byte(text)
	for index, character := range lowered {
		if character >= 'A' && character <= 'Z' {
			lowered[index] = character + ('a' - 'A')
		}
	}
	return string(lowered)
}

// sortedNamed is the projects.sort((a, b) => a.name.localeCompare(b.name)) both hooks apply.
// The names are [a-z0-9]+, where ICU's root collation and byte order agree.
func sortedNamed(found []namedMount) []namedMount {
	sort.Slice(found, func(left, right int) bool { return found[left].name < found[right].name })
	return found
}

// MessagingStatus composes the deps.messaging snapshot from the deployment environment, the way
// app.ts:417-432 does. deploymentModelConfigured is env.deploymentModelConfigured: open signup
// needs a model every provisioned account can run.
func MessagingStatus(env map[string]string, deploymentModelConfigured bool) (MessagingConfig, error) {
	_, hasSlackClientID := cleaned(env, "SLACK_CLIENT_ID")
	_, hasSlackClientSecret := cleaned(env, "SLACK_CLIENT_SECRET")
	slackSigningSecret, _ := cleaned(env, "SLACK_SIGNING_SECRET")
	apiURL, ok := env["API_URL"]
	if !ok {
		apiURL = defaultMessagingAPIURL
	}
	// installedMessaging refuses a half-configured Slack install (messaging-composition.ts:21-31);
	// the TypeScript API cannot start with one, so neither may the gateway that shares its env.
	if (hasSlackClientID || hasSlackClientSecret) &&
		(!hasSlackClientID || !hasSlackClientSecret || slackSigningSecret == "" || apiURL == "") {
		return MessagingConfig{}, fmt.Errorf("Slack workspace installs require client ID, client secret, signing secret and API_URL")
	}

	// The platforms the environment mounts, already through the slack filter app.ts:417-420
	// applies when Slack workspace installs take over that provider.
	var platforms []string
	addresses := map[string]string{}
	for _, platform := range messagingPlatforms {
		mounted := requiredAll(env, platform.required)
		if mounted {
			platforms = append(platforms, platform.provider)
			if platform.provider == "sendblue" {
				address, _ := cleaned(env, "SENDBLUE_PHONE_NUMBER")
				addresses[platform.provider] = address
			}
		}
		if platform.named != nil {
			seen := map[string]bool{}
			// The default mount owns its own value: a named entry reusing it is skipped.
			if mounted {
				if platform.provider == "telegram" {
					token, _ := cleaned(env, "TELEGRAM_BOT_TOKEN")
					seen[token] = true
				} else if platform.provider == "photon" {
					project, _ := cleaned(env, "PHOTON_PROJECT_ID")
					seen[project] = true
				}
			}
			for _, extra := range platform.named(env) {
				if seen[extra.value] {
					continue
				}
				seen[extra.value] = true
				platforms = append(platforms, platform.provider+"-"+extra.name)
			}
		}
	}
	filtered := platforms[:0]
	for _, provider := range platforms {
		if provider == "slack" && hasSlackClientID {
			continue
		}
		filtered = append(filtered, provider)
	}
	platforms = filtered

	openSignup := env["MESSAGING_OPEN_SIGNUP"] == "true"
	// isMessagingSurfaceEnabled: at least one platform, and open signup only with a model.
	legacy := len(platforms) > 0 && (!openSignup || deploymentModelConfigured)
	installs := hasSlackClientID && hasSlackClientSecret && slackSigningSecret != "" && apiURL != ""
	if installs {
		// installedMessaging builds the install redirect through `new URL(path, config.apiUrl)`
		// (messaging-composition.ts:41); a relative or unparseable API_URL throws during the
		// TypeScript app's composition, so the gateway refuses to start with it too.
		if _, err := whatwgurl.ParseRef("/api/v1/messaging/install/slack/callback", apiURL); err != nil {
			return MessagingConfig{}, fmt.Errorf("Slack workspace installs require API_URL to be an absolute URL: %w", err)
		}
	}

	result := MessagingConfig{Addresses: map[string]string{}, Providers: []string{}, OpenSignup: openSignup, Installs: installs}
	if installs {
		// InstalledMessagingSurface.platforms (installed-messaging-surface.ts:41-52): the
		// fallback's platforms without slack, then the install provider's slack.
		if legacy {
			for _, provider := range platforms {
				if provider != "slack" {
					result.Providers = append(result.Providers, provider)
				}
			}
			for provider, address := range addresses {
				result.Addresses[provider] = address
			}
		}
		result.Providers = append(result.Providers, "slack")
		result.Enabled = true
		return result, nil
	}
	if legacy {
		result.Providers = append(result.Providers, platforms...)
		for provider, address := range addresses {
			result.Addresses[provider] = address
		}
		result.Enabled = true
	}
	return result, nil
}
