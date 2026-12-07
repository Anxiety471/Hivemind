// Package account ports the account-level reads: `me` (meDto, apps/api/src/routes/
// shared.ts). bootstrap reuses Me as well.
//
// me is a deployment-aware read: most of its fields come straight from rows, but the
// model defaults, computer host, Labs, menu links, mobile app links, admin list and upload
// limits come from the process environment, which is this unit's, not the TypeScript API's.
// This port answers only what its own configuration can reproduce exactly and declines the
// request (local.ErrDecline, before anything is written) when the TypeScript answer depends on
// something it cannot see: pi-ai's host-credential table, an unconfirmable RAKAZO_NAV_LINKS,
// MOBILE_APP_*, DRIVE_URL or upload variable, the billing adapter (funding read, access grants),
// a stored email zod's `.email()` refuses, or an account row that is gone.
package account

import (
	"context"
	"errors"
	"regexp"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/local"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/labs"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/modelcredentials"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/models"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
)

// MeView is MeSchema (packages/contracts/src/account/me.ts:14) as meDto fills it. Fields the
// schema makes optional are always sent, as meDto sends them.
type MeView struct {
	MaxUploadSizeBytes       int64            `json:"maxUploadSizeBytes"`
	MaxFileUploadSizeBytes   int64            `json:"maxFileUploadSizeBytes"`
	DriveURL                 string           `json:"driveUrl,omitempty"`
	AppURL                   string           `json:"appUrl,omitempty"`
	MaxAttachmentsPerMessage int              `json:"maxAttachmentsPerMessage"`
	Labs                     []string         `json:"labs"`
	LabsAvailable            []string         `json:"labsAvailable"`
	TicketBoardEnabled       bool             `json:"ticketBoardEnabled"`
	PhoneCallsEnabled        bool             `json:"phoneCallsEnabled"`
	NavLinks                 []shared.NavLink `json:"navLinks"`
	MobileApp                shared.MobileApp `json:"mobileApp"`
	UserID                   string           `json:"userId"`
	Email                    string           `json:"email"`
	Name                     string           `json:"name"`
	SpaceID                  string           `json:"spaceId"`
	IsDeploymentOwner        bool             `json:"isDeploymentOwner"`
	IsAdmin                  bool             `json:"isAdmin"`
	NeedsModel               bool             `json:"needsModel"`
	DefaultProvider          string           `json:"defaultProvider"`
	DefaultModel             string           `json:"defaultModel"`
	HostCredentialProvider   *string          `json:"hostCredentialProvider"`
	HostCredentialSource     *string          `json:"hostCredentialSource"`
	ComputerHost             *string          `json:"computerHost"`
	CanChooseHostComputer    bool             `json:"canChooseHostComputer"`
	SandboxProvider          string           `json:"sandboxProvider"`
	ComputerSettingsEnabled  bool             `json:"computerSettingsEnabled"`
	McpStdioEnabled          bool             `json:"mcpStdioEnabled"`
	AvatarStyle              string           `json:"avatarStyle"`
	BotAvatarSet             string           `json:"botAvatarSet"`
	Timezone                 *string          `json:"timezone"`
	Locale                   *string          `json:"locale"`
	BillingEnabled           bool             `json:"billingEnabled"`
	NeedsSignupSurvey        bool             `json:"needsSignupSurvey"`
	PaymentWalletProvider    *PaymentWallet   `json:"paymentWalletProvider"`
}

// PaymentWallet is MeSchema's paymentWalletProvider: the deployment's wallet, when it has one.
type PaymentWallet struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type userRow struct {
	email         string
	name          string
	emailVerified bool
	timezone      *string
	locale        *string
	botAvatarSet  string
	labs          []string
}

type deploymentRow struct {
	defaultModelProvider   *string
	defaultModelID         *string
	computerHost           *string
	computerProvider       *string
	computerProviderCipher *string
}

// declines reports whether this deployment's own configuration cannot reproduce the TypeScript
// answer for any account: an environment value TypeScript reads in a way this process does not
// carry (the *Unknown flags the gateway logs at start-up), or a billing deployment, whose `me`
// reads the billing adapter (status applies access grants, hostedModelCredits reads funding).
func declines(config *shared.MeConfig) bool {
	return config.DeploymentModelHostCredentialsUnknown || config.NavLinksUnknown ||
		config.AttachmentsUnknown || config.UploadsUnknown || config.MobileAppUnknown ||
		config.DriveURLUnknown || config.BillingConfigured
}

// Declines reports whether every `me` on this deployment is handed to TypeScript, so a caller that
// embeds it (the app bootstrap) can decide before it reads anything.
func Declines(deployment *shared.Deployment) bool { return declines(&deployment.Me) }

// Me implements `me`. It declines (local.ErrDecline) when its configuration cannot
// reproduce the TypeScript answer exactly; see the package comment. Every decline is a return
// value of a read: nothing has been written when it is taken.
func Me(
	ctx context.Context,
	database *db.DB,
	deployment *shared.Deployment,
	actor db.Actor,
) (any, *orpc.Error) {
	if declines(&deployment.Me) {
		return nil, local.ErrDecline
	}
	var me any
	err := database.Tenant(ctx, actor, func(tx pgx.Tx) error {
		var err error
		me, err = MeInTx(ctx, tx, deployment, actor)
		return err
	})
	if errors.Is(err, pgx.ErrNoRows) || errors.Is(err, local.ErrDecline) {
		// findUniqueOrThrow on an account that is gone, or a decline: TypeScript's answer.
		return nil, local.ErrDecline
	}
	if err != nil {
		return nil, shared.Failure(err)
	}
	return me, nil
}

// MeInTx is Me over an open transaction, so a write that answers with `me` (preferences.adoptTimezone)
// can decline with its write rolled back. It returns local.ErrDecline where Me does.
func MeInTx(
	ctx context.Context,
	tx pgx.Tx,
	deployment *shared.Deployment,
	actor db.Actor,
) (any, error) {
	config := &deployment.Me
	if declines(config) {
		return nil, local.ErrDecline
	}
	var row userRow
	var settings *deploymentRow
	var admin bool
	var main *models.RoleChoice
	if err := tx.QueryRow(ctx, `SELECT u.email, u.name, u."emailVerified", u.timezone, u.locale,
			u."botAvatarSet", u.labs
		FROM "user" u WHERE u.id = $1`, actor.UserID).
		Scan(&row.email, &row.name, &row.emailVerified, &row.timezone, &row.locale,
			&row.botAvatarSet, &row.labs); err != nil {
		return nil, err
	}
	loaded, err := readDeploymentSettings(ctx, tx)
	if err != nil {
		return nil, err
	}
	settings = loaded
	admin = shared.IsAdmin(config.AdminEmails, row.email, row.emailVerified)
	primary, err := models.AppliedPrimary(ctx, tx, actor, "main")
	if err != nil {
		return nil, err
	}
	if primary != nil {
		if deployment.Vault == nil {
			// The connection's presence can depend on its secret (a compatible server's
			// model list), and the TypeScript side always reads it with one.
			return nil, local.ErrDecline
		}
		vault, err := shared.VaultDeps(deployment.Vault)
		if err != nil {
			return nil, local.ErrDecline
		}
		connected, err := modelcredentials.ConnectedModelCredential(
			ctx, tx, vault, actor, primary.Provider, primary.ModelID, primary.CredentialID,
		)
		if err != nil {
			return nil, err
		}
		if connected {
			main = primary
		}
	}

	resolvedLabs := labs.Resolve(row.labs, config.DeploymentLabs)
	sandboxProvider := effectiveSandboxProvider(settings, config.SandboxProvider)

	provider, model := defaultModel(main, settings, config)
	hostProvider, hostSource := hostCredentials(main, settings, config)

	me := MeView{
		MaxUploadSizeBytes:       config.MaxUploadBytes,
		MaxFileUploadSizeBytes:   config.MaxFileUploadBytes,
		DriveURL:                 config.DriveURL,
		AppURL:                   config.AppURL,
		MaxAttachmentsPerMessage: config.MaxAttachmentsPerMessage,
		Labs:                     resolvedLabs,
		LabsAvailable:            labs.Available(config.DeploymentLabs),
		TicketBoardEnabled:       labs.Has(resolvedLabs, "board"),
		PhoneCallsEnabled:        deployment.PhoneCallsEnabled,
		NavLinks:                 config.NavLinks,
		MobileApp:                config.MobileApp,
		UserID:                   actor.UserID,
		Email:                    row.email,
		Name:                     row.name,
		SpaceID:                  actor.SpaceID,
		IsDeploymentOwner:        false,
		IsAdmin:                  admin,
		NeedsModel:               config.AgentRuntime != "scripted" && main == nil && !hasDeployment(config),
		DefaultProvider:          canonicalProvider(provider),
		DefaultModel:             model,
		HostCredentialProvider:   hostProvider,
		HostCredentialSource:     hostSource,
		ComputerHost:             computerHostFor(settings, sandboxProvider),
		CanChooseHostComputer:    config.DesktopHostChoiceEnabled && sandboxProvider == "docker",
		SandboxProvider:          sandboxProvider,
		ComputerSettingsEnabled:  config.ComputerSettingsEnabled,
		McpStdioEnabled:          admin && config.McpStdioEnabled,
		AvatarStyle:              "organic",
		BotAvatarSet:             resolveAvatarSet(row.botAvatarSet),
		Timezone:                 row.timezone,
		Locale:                   row.locale,
		// A billing deployment declines above, so billing is off here: billingEnabled is
		// Boolean(deps.billing) and the survey is only asked of billing deployments.
		BillingEnabled:        false,
		NeedsSignupSurvey:     false,
		PaymentWalletProvider: paymentWallet(config.PaymentWalletProvider),
	}
	if me.NavLinks == nil {
		me.NavLinks = []shared.NavLink{}
	}
	if me.MobileApp == nil {
		me.MobileApp = shared.MobileApp{}
	}
	if !emailPattern.MatchString(me.Email) || me.UserID == "" || me.SpaceID == "" {
		// The TypeScript router fails its output parse; its failure is the answer.
		return nil, local.ErrDecline
	}
	return me, nil
}

func readDeploymentSettings(ctx context.Context, tx pgx.Tx) (*deploymentRow, error) {
	var row deploymentRow
	err := tx.QueryRow(ctx, `SELECT "defaultModelProvider", "defaultModelId", "computerHost",
			"computerProvider", "computerProviderCipher"
		FROM deployment_settings WHERE id = 'default'`).
		Scan(&row.defaultModelProvider, &row.defaultModelID, &row.computerHost,
			&row.computerProvider, &row.computerProviderCipher)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &row, nil
}

// defaultModel is meDto's defaultProvider/defaultModel: the member's connected main model,
// else the deployment's primary (deployment_settings over PI_DEFAULT_*).
func defaultModel(main *models.RoleChoice, settings *deploymentRow, config *shared.MeConfig) (string, string) {
	if main != nil {
		return main.Provider, main.ModelID
	}
	provider := config.DeploymentProvider
	if settings != nil && settings.defaultModelProvider != nil {
		provider = *settings.defaultModelProvider
	}
	model := ""
	if settings != nil {
		model = usableModelID(settings.defaultModelID)
	}
	if model == "" {
		model = usableModelID(&config.DeploymentModel)
	}
	if provider == "" || model == "" {
		return config.DeploymentProvider, config.DeploymentModel
	}
	return provider, model
}

// hostCredentials is hostCredentials(...) in meDto: the provider and credential kind shown
// only while the active default is the deployment's own, running on host credentials.
func hostCredentials(main *models.RoleChoice, settings *deploymentRow, config *shared.MeConfig) (*string, *string) {
	if main != nil || !config.DeploymentModelHostCredentials {
		return nil, nil
	}
	if settings != nil && settings.defaultModelProvider != nil && *settings.defaultModelProvider != "" {
		return nil, nil
	}
	provider := config.DeploymentProvider
	source := hostCredentialSource(provider)
	return &provider, &source
}

// hostCredentialSource is hostCredentialSource (packages/adapters/src/models/
// deployment-model.ts:16): the provider definition's hostCredentials.source, else "host".
func hostCredentialSource(provider string) string {
	switch provider {
	case "google-vertex":
		return "Google Cloud"
	case "amazon-bedrock":
		return "AWS IAM"
	case "claude-code":
		return "CLI"
	}
	return "host"
}

func hasDeployment(config *shared.MeConfig) bool {
	return config.DeploymentModelConfigured
}

// effectiveSandboxProvider is effectiveSandboxProvider (apps/api/src/computers/
// computer-provider-config.ts:384): the deployment's provider, unless Settings chose one.
func effectiveSandboxProvider(settings *deploymentRow, envProvider string) string {
	if envProvider == "desktop" || envProvider == "fake" {
		return envProvider
	}
	if settings != nil && settings.computerProvider != nil && *settings.computerProvider != "" &&
		settings.computerProviderCipher != nil && *settings.computerProviderCipher != "" {
		return *settings.computerProvider
	}
	return envProvider
}

// computerHostFor is computerHostFor: where computers run once Settings' choice applies.
func computerHostFor(settings *deploymentRow, sandboxProvider string) *string {
	if sandboxProvider == "desktop" {
		host := "this-mac"
		return &host
	}
	if sandboxProvider != "docker" || settings == nil || settings.computerHost == nil {
		return nil
	}
	if *settings.computerHost == "this-mac" || *settings.computerHost == "docker" {
		host := *settings.computerHost
		return &host
	}
	return nil
}

func paymentWallet(kind string) *PaymentWallet {
	switch kind {
	case "link":
		return &PaymentWallet{ID: "link", Name: "Link"}
	case "emulator":
		return &PaymentWallet{ID: "emulator", Name: "Emulator Wallet"}
	}
	return nil
}

// usableModelID is usableModelId (packages/contracts/src/models/model-connections.ts:46).
func usableModelID(value *string) string {
	if value == nil {
		return ""
	}
	trimmed := strings.TrimSpace(*value)
	if trimmed == "" || trimmed == "null" || trimmed == "undefined" {
		return ""
	}
	return trimmed
}

// canonicalProvider is canonicalPiProviderId (packages/contracts/src/models/
// model-provider.ts:17).
func canonicalProvider(provider string) string {
	if provider == "azure-openai-responses" {
		return "azure"
	}
	return provider
}

// resolveAvatarSet is resolveBotAvatarSet: the icon set new and unpinned bots wear.
func resolveAvatarSet(value string) string {
	if value == "rakazo" {
		return "rakazo"
	}
	return "organic"
}

// emailPattern is zod's `.email()` (zod 4.6.7 regexes.email), which MeSchema applies to the
// stored address on the way out.
var emailPattern = regexp.MustCompile(`^(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$`)
