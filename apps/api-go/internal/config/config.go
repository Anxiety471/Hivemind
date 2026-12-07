// Package config reads the deployment environment the ported procedures need.
package config

import (
	"errors"
	"fmt"
	"math"
	"net/url"
	"os"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/contentcrypto"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/effects"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/jstext"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/local"
)

// Config is the process configuration.
type Config struct {
	DatabaseURL        string
	AuthSecret         []byte
	AuthURL            string
	WebOrigin          string
	APIURL             string
	ExtraOrigins       []string
	SignupAllowlist    []string
	OIDCBypass         bool
	CookieDomain       string
	MaxUploadBytes     int64
	MaxFileUploadBytes int64
	DataDir            string
	ObjectStorage      *ObjectStorageConfig
	Minimums           map[string]string
	TrustedOrigins     []string
	ClientIP           *effects.ClientIPResolver
	ClientIPHeader     string
	// EmailDelivery is whether the API sends email, which TypeScript derives from the same
	// variables (configuredEmailProvider, or the development emulator): an invitee must then
	// have verified their address.
	EmailDelivery bool
	// InboundEmailDomain is env.inboundEmail.domain for bots.emailAddress*: the lowercased
	// INBOUND_EMAIL_DOMAIN, empty when the server receives no email.
	InboundEmailDomain string
	// MaxComputersPerUser is the raw SANDBOX_MAX_COMPUTERS_PER_USER the restore procedures
	// resolve per call.
	MaxComputersPerUser string
	// ContentEncryption is CONTENT_ENCRYPTION (resolveContentEncryption): on seals new content,
	// off stores plaintext but still decrypts existing ciphertext.
	ContentEncryption bool
	// MasterKeys wrap each Space's data keys (ENCRYPTION_MASTER_KEYS first, then the key derived
	// from ENCRYPTION_KEY). Read at startup so a process that serves encrypted content cannot run
	// without material.
	MasterKeys []contentcrypto.MasterKey
	// BoardLab is TICKET_BOARD_ENABLED: the Labs board feature turned on for every account
	// (packages/adapters/src/runs/labs-env.ts).
	BoardLab bool
	// CodeModeLab, CodeFirstLab, DocModeLab and DataModeLab are CODE_MODE_ENABLED,
	// CODE_FIRST_ENABLED, DOC_MODE_ENABLED and DATA_MODE_ENABLED: the code, codeFirst, doc and
	// data Labs features turned on for every account (packages/adapters/src/runs/labs-env.ts).
	CodeModeLab  bool
	CodeFirstLab bool
	DocModeLab   bool
	DataModeLab  bool
	// PhoneCallsEnabled is PHONE_CALLS_ENABLED (phoneCallSettings, call-request.ts:5).
	PhoneCallsEnabled bool
	// PhoneCallRingSeconds is PHONE_CALL_RING_SECONDS: a positive Number(), else 45.
	PhoneCallRingSeconds float64
	// RedisURL is the optional REDIS_URL connection string for task queue dispatch,
	// retry scheduling, and stalled-bot bump coordination.
	RedisURL string
	// TaskBumpInterval controls how often the stalled-bot ticket sweeper runs (min 30s).
	TaskBumpInterval time.Duration
	// TaskBumpIdle is how long an open todo/doing ticket sits without updates before an idle worker bot is bumped.
	TaskBumpIdle time.Duration
	// TaskBumpCooldown is the minimum time between automatic bumps for the same ticket and bot.
	TaskBumpCooldown time.Duration
	// TaskQueueMaxAttempts caps delivery retries before a dispatch job moves to the dead-letter list.
	TaskQueueMaxAttempts int
	// DefaultModel is the deployment's main model (resolveDeploymentModel): what runs when a
	// member chose none, and whether its key or host credentials are present.
	DefaultModelProvider   string
	DefaultModel           string
	DefaultModelConfigured bool
	// ApprovalModel is the environment's Auto Review checker (resolveAutoReviewChecker), and
	// ApprovalModelConfigured is isAutoReviewCheckerConfigured({}).
	ApprovalModelProvider   string
	ApprovalModel           string
	ApprovalModelConfigured bool
	// DeploymentModelHostCredentials is resolveDeploymentModel's hostCredentials, and
	// DeploymentModelHostCredentialsUnknown is set when the TypeScript answer depends on
	// pi-ai's own environment table: `me` declines rather than guess.
	DeploymentModelHostCredentials        bool
	DeploymentModelHostCredentialsUnknown bool
	// ModelDefaultsDerived is set by Load once the model fields above were derived from the
	// environment: a Config built any other way holds none of them, and what rests on them
	// (autoReview.get) declines.
	ModelDefaultsDerived bool
	// MeEnv holds what `me` answers from beyond the model defaults: labs, menu links,
	// computer settings, admin emails, billing and upload limits (loadMeEnv).
	MeEnv meEnv
	// Messaging is the deps.messaging snapshot messaging.status reports: the platforms this
	// unit's environment mounts, their addresses, and whether open signup is on.
	Messaging MessagingConfig
	// Voice is what voice.catalog reads from the environment (loadVoiceEnv).
	Voice VoiceEnv
	// Services is which optional outside services the environment configures (loadServicesEnv).
	Services ServicesEnv
}

// Load reads the environment. Only a build that serves procedures needs the
// secrets, so a proxy-only gateway starts without them.
func Load() (Config, error) {
	config := Config{
		DatabaseURL: jstext.Trim(os.Getenv("DATABASE_URL")),
		AuthURL:     jstext.Trim(os.Getenv("BETTER_AUTH_URL")),
		WebOrigin:   jstext.Trim(os.Getenv("WEB_ORIGIN")),
		APIURL:      jstext.Trim(os.Getenv("API_URL")),
	}
	if config.DatabaseURL == "" {
		return Config{}, fmt.Errorf("DATABASE_URL is required to serve procedures")
	}
	secret := os.Getenv("BETTER_AUTH_SECRET")
	if jstext.Trim(secret) == "" {
		return Config{}, fmt.Errorf("BETTER_AUTH_SECRET is required to serve procedures")
	}
	config.AuthSecret = []byte(secret)
	if config.WebOrigin == "" {
		return Config{}, fmt.Errorf("WEB_ORIGIN is required to serve procedures")
	}
	if config.AuthURL == "" {
		config.AuthURL = config.WebOrigin
	}
	if config.APIURL == "" {
		config.APIURL = "http://127.0.0.1:3100"
	}
	config.ExtraOrigins = splitList(os.Getenv("RAKAZO_EXTRA_AUTH_ORIGINS"))
	config.SignupAllowlist = splitList(os.Getenv("SIGNUP_ALLOWLIST"))
	config.CookieDomain = strings.TrimPrefix(jstext.Lower(jstext.Trim(os.Getenv("COOKIE_DOMAIN"))), ".")
	config.OIDCBypass = os.Getenv("OIDC_ALLOW_SIGNUP_BYPASS") == "true" && jstext.Trim(os.Getenv("OIDC_ISSUER")) != ""
	config.MaxUploadBytes = uploadBytes(os.Getenv("MAX_UPLOAD_SIZE_MB"))
	config.MaxFileUploadBytes = fileUploadBytes(os.Getenv("MAX_FILE_UPLOAD_SIZE_MB"), config.MaxUploadBytes)
	config.DataDir = jstext.Trim(os.Getenv("DATA_DIR"))
	if config.DataDir == "" {
		config.DataDir = "./data"
	}
	objectStorage, err := objectStorageFromEnv(os.Getenv)
	if err != nil {
		return Config{}, err
	}
	config.ObjectStorage = objectStorage
	config.EmailDelivery = emailDelivery(os.Getenv)
	config.InboundEmailDomain = jstext.Lower(jstext.Trim(os.Getenv("INBOUND_EMAIL_DOMAIN")))
	config.MaxComputersPerUser = jstext.Trim(os.Getenv("SANDBOX_MAX_COMPUTERS_PER_USER"))

	// A process that serves content reads these before listening: an unsupported key provider or
	// missing master keys must stop startup rather than turn every encrypted read into a 500
	// (apps/api/src/app.ts:296-301, packages/adapters/src/key-provider-factory.ts:24-42).
	if _, err := keyProviderName(os.Getenv); err != nil {
		return Config{}, err
	}
	encryption, err := contentEncryptionEnabled(os.Getenv)
	if err != nil {
		return Config{}, err
	}
	config.ContentEncryption = encryption
	keys, err := contentcrypto.MasterKeysFromEnv(os.Getenv)
	if err != nil {
		return Config{}, err
	}
	config.MasterKeys = keys
	config.BoardLab = os.Getenv("TICKET_BOARD_ENABLED") == "true"
	config.CodeModeLab = os.Getenv("CODE_MODE_ENABLED") == "true"
	config.CodeFirstLab = os.Getenv("CODE_FIRST_ENABLED") == "true"
	config.DocModeLab = os.Getenv("DOC_MODE_ENABLED") == "true"
	config.DataModeLab = os.Getenv("DATA_MODE_ENABLED") == "true"
	config.PhoneCallsEnabled = os.Getenv("PHONE_CALLS_ENABLED") == "true"
	config.PhoneCallRingSeconds = positiveNumber(os.Getenv("PHONE_CALL_RING_SECONDS"), 45)
	config.RedisURL = jstext.Trim(os.Getenv("REDIS_URL"))
	config.TaskBumpInterval = max(durationSeconds(os.Getenv("TASK_BUMP_INTERVAL_SEC"), 60), 30*time.Second)
	config.TaskBumpIdle = durationSeconds(os.Getenv("TASK_BUMP_IDLE_SEC"), 300)
	config.TaskBumpCooldown = durationSeconds(os.Getenv("TASK_BUMP_COOLDOWN_SEC"), 900)
	config.TaskQueueMaxAttempts = positiveInt(os.Getenv("TASK_QUEUE_MAX_ATTEMPTS"), 5)
	defaults := resolveModelDefaults(os.Getenv)
	config.ModelDefaultsDerived = true
	config.DefaultModelProvider = defaults.provider
	config.DefaultModel = defaults.model
	config.DefaultModelConfigured = defaults.configured
	config.DeploymentModelHostCredentials = defaults.hostCredentials
	config.DeploymentModelHostCredentialsUnknown = defaults.hostCredentialsUnknown
	config.ApprovalModelProvider = defaults.approvalProvider
	config.ApprovalModel = defaults.approvalModel
	config.ApprovalModelConfigured = defaults.approvalConfigured
	config.MeEnv = loadMeEnv(os.LookupEnv)
	config.Voice = loadVoiceEnv(os.LookupEnv, runtime.GOOS, executable)
	config.Services = loadServicesEnv(os.LookupEnv)
	messaging, err := MessagingStatus(environment(os.Environ()), config.DefaultModelConfigured)
	if err != nil {
		return Config{}, err
	}
	config.Messaging = messaging

	minimums, err := local.ParseMinimums(os.Getenv("RAKAZO_MIN_CLIENT_BUILD"))
	if err != nil {
		return Config{}, err
	}
	config.Minimums = minimums

	origins := []string{config.WebOrigin, config.APIURL, config.AuthURL}
	origins = append(origins, config.ExtraOrigins...)
	// The native clients' app scheme and Expo web dev servers, as the API trusts them.
	origins = append(origins,
		"rakazo://",
		"http://localhost:8081",
		"http://127.0.0.1:8081",
		"http://localhost:19006",
		"http://127.0.0.1:19006",
	)
	config.TrustedOrigins = origins

	// Built before anything listens, so a bad TRUSTED_PROXIES entry stops startup.
	trusted := effects.ParseTrustedProxies(os.Getenv("TRUSTED_PROXIES"))
	if len(trusted) == 0 {
		trusted = effects.DefaultTrustedProxies()
	}
	resolver, err := effects.NewClientIPResolver(trusted)
	if err != nil {
		return Config{}, err
	}
	config.ClientIP = resolver
	config.ClientIPHeader = jstext.Lower(jstext.Trim(os.Getenv("CLIENT_IP_HEADER")))
	if config.ClientIPHeader == "" {
		config.ClientIPHeader = "x-forwarded-for"
	}
	return config, nil
}

// environment is os.Environ as a lookup table, for the composition rules that scan the whole
// environment rather than named variables (the named Telegram bots and Photon projects). A key
// repeated later in the list wins, as getenv does.
func environment(entries []string) map[string]string {
	values := make(map[string]string, len(entries))
	for _, entry := range entries {
		for index := 0; index < len(entry); index++ {
			if entry[index] == '=' {
				values[entry[:index]] = entry[index+1:]
				break
			}
		}
	}
	return values
}

// keyProviderName is the MASTER_KEY_PROVIDER check (packages/adapters/src/key-provider-factory.ts:24-42):
// empty and "local" wrap Space keys here; any other provider needs a key manager this build does not
// have, and a deployment that keeps one must not start and quietly wrap keys with the local master keys.
func keyProviderName(getenv func(string) string) (string, error) {
	provider := jstext.Trim(getenv("MASTER_KEY_PROVIDER"))
	switch provider {
	case "", "local":
		return "local", nil
	default:
		return "", fmt.Errorf(
			"MASTER_KEY_PROVIDER %q is not supported by this build: only \"local\" master keys unwrap Space keys",
			provider,
		)
	}
}

// contentEncryptionEnabled is resolveContentEncryption (packages/core/src/node/secrets-guard.ts:35-41):
// CONTENT_ENCRYPTION "on"/"off"; unset means on outside a development secret setup.
func contentEncryptionEnabled(getenv func(string) string) (bool, error) {
	switch jstext.Lower(jstext.Trim(getenv("CONTENT_ENCRYPTION"))) {
	case "on":
		return true, nil
	case "off":
		return false, nil
	case "":
		return getenv("NODE_ENV") != "development" && getenv("RAKAZO_ALLOW_DEV_SECRETS") != "1", nil
	default:
		return false, errors.New(`CONTENT_ENCRYPTION must be "on" or "off".`)
	}
}

// emailDelivery is `Boolean(deps.email)` (apps/api/src/app.ts:422-434): a provider chosen by
// EMAIL_PROVIDER (SMTP_URL alone chooses smtp, as packages/adapters/src/email-provider.ts:18
// does), or the emulator outside production. TypeScript refuses to start for a provider it
// does not know, so any value but "none" counts as configured: the stricter reading.
func emailDelivery(getenv func(string) string) bool {
	provider := jstext.Trim(getenv("EMAIL_PROVIDER"))
	if provider == "" {
		if jstext.Trim(getenv("SMTP_URL")) != "" {
			provider = "smtp"
		} else {
			provider = "none"
		}
	}
	if provider != "none" {
		return true
	}
	return getenv("EMAIL_EMULATOR") == "true" && getenv("NODE_ENV") != "production"
}

func splitList(raw string) []string {
	var values []string
	for _, entry := range strings.Split(raw, ",") {
		if entry = jstext.Trim(entry); entry != "" {
			values = append(values, entry)
		}
	}
	return values
}

// ObjectStorageConfig holds optional S3-compatible object storage settings.
type ObjectStorageConfig struct {
	Protocol        string
	Bucket          string
	Endpoint        string
	Region          string
	AccessKeyID     string
	SecretAccessKey string
	Prefix          string
	PathStyle       bool
}

func uploadBytes(raw string) int64 {
	if value, err := strconv.Atoi(jstext.Trim(raw)); err == nil && value > 0 {
		return int64(value) * 1024 * 1024
	}
	return 10 * 1024 * 1024
}

func fileUploadBytes(raw string, maxUploadBytes int64) int64 {
	const defaultBytes = 250 * 1024 * 1024
	const ceilingBytes = 2000 * 1024 * 1024
	if value, err := strconv.Atoi(jstext.Trim(raw)); err == nil && value > 0 {
		limit := int64(value) * 1024 * 1024
		if limit > ceilingBytes {
			return ceilingBytes
		}
		return limit
	}
	if maxUploadBytes > defaultBytes {
		if maxUploadBytes > ceilingBytes {
			return ceilingBytes
		}
		return maxUploadBytes
	}
	return defaultBytes
}

func objectStorageFromEnv(getenv func(string) string) (*ObjectStorageConfig, error) {
	bucket := jstext.Trim(getenv("OBJECT_STORAGE_BUCKET"))
	if bucket == "" {
		return nil, nil
	}
	protocol := jstext.Lower(jstext.Trim(getenv("OBJECT_STORAGE_PROTOCOL")))
	if protocol == "" {
		protocol = "s3"
	}
	if protocol != "s3" {
		return nil, fmt.Errorf(`OBJECT_STORAGE_PROTOCOL must be "s3"`)
	}
	accessKey := jstext.Trim(getenv("OBJECT_STORAGE_ACCESS_KEY_ID"))
	secretKey := jstext.Trim(getenv("OBJECT_STORAGE_SECRET_ACCESS_KEY"))
	if accessKey == "" || secretKey == "" {
		return nil, fmt.Errorf("OBJECT_STORAGE_ACCESS_KEY_ID and OBJECT_STORAGE_SECRET_ACCESS_KEY are required with OBJECT_STORAGE_BUCKET")
	}
	endpoint := jstext.Trim(getenv("OBJECT_STORAGE_ENDPOINT"))
	if endpoint != "" {
		parsed, err := url.Parse(endpoint)
		if err != nil || parsed.Host == "" || (parsed.Scheme != "http" && parsed.Scheme != "https") {
			return nil, fmt.Errorf("OBJECT_STORAGE_ENDPOINT must be an http(s) URL")
		}
	}
	pathStyleRaw := jstext.Lower(jstext.Trim(getenv("OBJECT_STORAGE_PATH_STYLE")))
	if pathStyleRaw != "" && pathStyleRaw != "true" && pathStyleRaw != "false" {
		return nil, fmt.Errorf(`OBJECT_STORAGE_PATH_STYLE must be "true" or "false"`)
	}
	region := jstext.Trim(getenv("OBJECT_STORAGE_REGION"))
	if region == "" {
		region = "us-east-1"
	}
	prefix := strings.Trim(jstext.Trim(getenv("OBJECT_STORAGE_PREFIX")), "/")
	return &ObjectStorageConfig{
		Protocol:        protocol,
		Bucket:          bucket,
		Endpoint:        endpoint,
		Region:          region,
		AccessKeyID:     accessKey,
		SecretAccessKey: secretKey,
		Prefix:          prefix,
		PathStyle:       pathStyleRaw == "true",
	}, nil
}

func durationSeconds(raw string, fallbackSec int) time.Duration {
	if value, err := strconv.Atoi(jstext.Trim(raw)); err == nil && value > 0 {
		return time.Duration(value) * time.Second
	}
	return time.Duration(fallbackSec) * time.Second
}

func positiveInt(raw string, fallback int) int {
	if value, err := strconv.Atoi(jstext.Trim(raw)); err == nil && value > 0 {
		return value
	}
	return fallback
}

// positiveNumber is phoneCallSettings' `positive`: Number(value), kept when it is a finite
// number above zero, otherwise the fallback.
func positiveNumber(raw string, fallback float64) float64 {
	value, ok := numberValue(raw)
	if !ok || math.IsInf(value, 0) || math.IsNaN(value) || value <= 0 {
		return fallback
	}
	return value
}

// numberValue is Number(text) for the forms a deployment variable holds: decimal and
// exponent notation, hexadecimal/binary/octal prefixes, and Infinity.
func numberValue(raw string) (float64, bool) {
	text := jstext.Trim(raw)
	if text == "" {
		return 0, true
	}
	switch {
	case strings.HasPrefix(text, "0x") || strings.HasPrefix(text, "0X"):
		value, err := strconv.ParseUint(text[2:], 16, 64)
		return float64(value), err == nil
	case strings.HasPrefix(text, "0b") || strings.HasPrefix(text, "0B"):
		value, err := strconv.ParseUint(text[2:], 2, 64)
		return float64(value), err == nil
	case strings.HasPrefix(text, "0o") || strings.HasPrefix(text, "0O"):
		value, err := strconv.ParseUint(text[2:], 8, 64)
		return float64(value), err == nil
	}
	switch text {
	case "Infinity", "+Infinity":
		return math.Inf(1), true
	case "-Infinity":
		return math.Inf(-1), true
	}
	value, err := strconv.ParseFloat(text, 64)
	if err != nil {
		return 0, false
	}
	return value, true
}

// LoadWorker reads only what a job consumer needs: the queue's database, the Space key ring, and
// the credential store's key. It deliberately does not require BETTER_AUTH_SECRET, WEB_ORIGIN or
// anything else that serving procedures needs, because a worker serves no requests (review W-Q1
// P2-1: `worker -check` used to fail without the API's auth configuration).
func LoadWorker() (Config, error) {
	config := Config{DatabaseURL: jstext.Trim(os.Getenv("DATABASE_URL"))}
	if config.DatabaseURL == "" {
		return Config{}, fmt.Errorf("DATABASE_URL is required to consume the job queue")
	}
	if _, err := keyProviderName(os.Getenv); err != nil {
		return Config{}, err
	}
	encryption, err := contentEncryptionEnabled(os.Getenv)
	if err != nil {
		return Config{}, err
	}
	config.ContentEncryption = encryption
	keys, err := contentcrypto.MasterKeysFromEnv(os.Getenv)
	if err != nil {
		return Config{}, err
	}
	config.MasterKeys = keys
	return config, nil
}
