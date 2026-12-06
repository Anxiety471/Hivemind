// Command gateway fronts the Rakazo API's /rpc surface. Slice 0 proxies every
// procedure to the TypeScript API unchanged.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/auth"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/buildid"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/config"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/contentcrypto"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/drive"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/effects"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/events"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/filestore"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/gateway"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/local"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/push"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/routes"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/secretstore"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/taskdetect"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/taskqueue"
)

func main() {
	listen := flag.String("listen", "127.0.0.1:3200", "address to listen on")
	upstream := flag.String("upstream", "http://127.0.0.1:3100", "TypeScript API base URL")
	routesPath := flag.String("routes", "", "routing table (JSON); empty proxies everything")
	buildIDFile := flag.String("build-id-file", "", "file holding the deployed web build id")
	flag.Parse()

	logger := slog.New(slog.NewJSONHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelInfo}))
	slog.SetDefault(logger)

	target, err := url.Parse(*upstream)
	if err != nil || target.Host == "" || (target.Scheme != "http" && target.Scheme != "https") {
		logger.Error("invalid upstream URL", "upstream", *upstream)
		os.Exit(1)
	}
	if target.User != nil {
		logger.Error("upstream URL must not carry credentials", "upstream", target.Redacted())
		os.Exit(1)
	}

	store := routes.NewStore(*routesPath)
	if err := store.Load(); err != nil {
		logger.Error("load routes failed", "routes", *routesPath, "error", err)
		os.Exit(1)
	}

	wantsLocal := store.HasLocal()
	// A vault procedure may be routed even when no other local procedure is; its store key is
	// read only for that, so a proxy-only table still starts without ENCRYPTION_KEY.
	wantsVault := false
	for _, name := range procedures.VaultProcedures() {
		if mode := store.ProcedureMode(name); mode == routes.Shadow || mode == routes.Go {
			wantsVault = true
			break
		}
	}
	secretsReady := os.Getenv("DATABASE_URL") != "" && os.Getenv("BETTER_AUTH_SECRET") != ""
	bgCtx, cancelBg := context.WithCancel(context.Background())
	defer cancelBg()
	var localServer *local.Server
	var driveHandler http.Handler
	var taskDetector *taskdetect.Service
	var taskQueue *taskqueue.Service
	if secretsReady {
		server, dHandler, detector, queueSvc, closeDatabase, err := setupLocal(*buildIDFile, wantsVault, logger)
		if err != nil {
			if wantsLocal {
				logger.Error("cannot serve local procedures", "error", err)
				os.Exit(1)
			}
			logger.Warn("local procedures unavailable; serving proxy routes only", "error", err)
		} else {
			localServer = server
			driveHandler = dHandler
			taskDetector = detector
			taskQueue = queueSvc
			if taskQueue != nil {
				taskQueue.Start(bgCtx)
			}
			defer closeDatabase()
			logger.Info("local procedures ready", "procedures", server.Count())
		}
	} else if wantsLocal {
		logger.Error("the routing table needs local procedures but DATABASE_URL/BETTER_AUTH_SECRET are unset")
		os.Exit(1)
	}

	handler := gateway.New(gateway.Options{
		Upstream:     target,
		Routes:       store,
		Logger:       logger,
		Local:        localServer,
		TaskDetector: taskDetector,
		TaskQueue:    taskQueue,
		Drive:        driveHandler,
	})
	server := &http.Server{
		Addr:              *listen,
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       2 * time.Minute,
		MaxHeaderBytes:    1 << 20,
		// No ReadTimeout/WriteTimeout: uploads and event streams are long-lived.
	}

	hup := make(chan os.Signal, 1)
	signal.Notify(hup, syscall.SIGHUP)
	go func() {
		for range hup {
			if err := store.Reload(); err != nil {
				logger.Error("routes reload failed; keeping the previous table", "error", err)
				continue
			}
			logger.Info("routes reloaded", "routes", store.Len())
		}
	}()

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	drained := make(chan struct{})
	go func() {
		defer close(drained)
		signal := <-stop
		logger.Info("shutting down", "signal", signal.String())
		// Streams can outlive a deploy; give ordinary requests a moment, then cut.
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := server.Shutdown(ctx); err != nil {
			_ = server.Close()
		}
	}()

	logger.Info("gateway listening", "addr", *listen, "upstream", target.Redacted(), "routes", store.Len())
	if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		logger.Error("server failed", "error", err)
		os.Exit(1)
	}
	// ListenAndServe returns as soon as shutdown starts. Wait for in-flight requests to finish
	// (a write may be mid-transaction) and for background signals to go out before the pool closes.
	<-drained
	cancelBg()
	if taskQueue != nil {
		taskQueue.Wait()
	}
	if localServer != nil {
		localServer.Wait()
	}
}

// setupLocal opens the database and builds the local procedure server. It is
// called whenever the deployment's secrets are present, even if every route is
// still proxy, so a SIGHUP cutover can use it without a restart.
func setupLocal(buildIDFile string, wantsVault bool, logger *slog.Logger) (*local.Server, http.Handler, *taskdetect.Service, *taskqueue.Service, func(), error) {
	deployment, err := config.Load()
	if err != nil {
		return nil, nil, nil, nil, nil, err
	}
	startup, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	database, err := db.Open(startup, deployment.DatabaseURL, "rakazo-api-go")
	if err != nil {
		return nil, nil, nil, nil, nil, err
	}
	if err := database.StartupCheck(startup); err != nil {
		database.Close()
		return nil, nil, nil, nil, nil, err
	}
	logDeploymentFlags(logger, deployment)
	sessions := auth.New(database, auth.Config{
		Secret:          deployment.AuthSecret,
		AuthURL:         deployment.AuthURL,
		SignupAllowlist: deployment.SignupAllowlist,
		OIDCBypass:      deployment.OIDCBypass,
		CookieDomain:    deployment.CookieDomain,
		// afterDeleteSession (apps/api/src/app.ts:616-624): a deleted session takes
		// its push registrations and call devices with it.
		AfterDeleteSession: func(ctx context.Context, userID, sessionID string) {
			if err := push.EndSession(ctx, database, userID, sessionID); err != nil {
				logger.Error("push token removal failed", "error", err, "userId", userID, "sessionId", sessionID)
			}
		},
	})
	ring, closeRing, err := contentRing(startup, database, deployment, logger)
	if err != nil {
		database.Close()
		return nil, nil, nil, nil, nil, err
	}
	blobStore, err := filestore.NewDeploymentStore(deployment, ring)
	if err != nil {
		closeRing()
		database.Close()
		return nil, nil, nil, nil, nil, err
	}
	// The credential store is built only when a vault procedure is routed: reading its key is a
	// startup failure otherwise, and a proxy-only table must start without it (Lane F).
	var vault *shared.SecretVault
	if wantsVault {
		builtVault, err := buildSecretVault(database, logger)
		if err != nil {
			closeRing()
			database.Close()
			return nil, nil, nil, nil, nil, err
		}
		vault = builtVault
	}
	organizerVault := vault
	if organizerVault == nil {
		if optionalVault, optErr := buildSecretVault(database, logger); optErr != nil {
			logger.Debug("drive upload organizer vault unavailable", "error", optErr)
		} else {
			organizerVault = optionalVault
		}
	}
	// One runner per process: the middleware publishes its own roster/Space signals through
	// it, and the procedures publish thread cursors, organization and board changes through
	// the same notifier, so Wait() covers every signal either side started.
	effectsRunner := effects.NewRunner(database, logger)
	driveSvc := drive.NewService(
		database,
		blobStore,
		effectsRunner.Signals(),
		deployment.MaxFileUploadBytes,
		deployment.MaxUploadBytes,
		logger,
	)
	driveSvc.SetOrganizer(drive.NewOrganizer(
		driveSvc,
		database,
		blobStore,
		newMainModelResolver(database, shared.Deployment{Vault: organizerVault}),
		logger,
	))
	driveHTTP := drive.NewHTTPHandler(driveSvc, sessions, drive.HTTPConfig{
		WebOrigin:      deployment.WebOrigin,
		TrustedOrigins: deployment.TrustedOrigins,
		ClientIP:       deployment.ClientIP,
		ClientIPHeader: deployment.ClientIPHeader,
		Logger:         logger,
	})
	// One listener on rakazo_events serves every event stream this process answers.
	realtime := events.NewFanout(database.Pool.Config().ConnConfig, logger)
	// The queue is built before the procedures so a ticket move or comment can wake workers on it.
	var queueStore taskqueue.QueueStore
	if deployment.RedisURL != "" {
		redisStore, redisErr := taskqueue.OpenRedis(startup, deployment.RedisURL, taskqueue.DefaultKeyPrefix)
		if redisErr != nil {
			logger.Warn("redis task queue unavailable; falling back to in-memory queue", "error", redisErr)
			queueStore = taskqueue.NewMemoryStore(nil)
		} else {
			queueStore = redisStore
			logger.Info("redis task queue connected")
		}
	} else {
		queueStore = taskqueue.NewMemoryStore(nil)
	}
	queueSvc := taskqueue.New(taskqueue.Config{
		Store:        queueStore,
		DB:           database,
		Signals:      effectsRunner.Signals(),
		BoardLab:     deployment.BoardLab,
		Logger:       logger,
		MaxAttempts:  deployment.TaskQueueMaxAttempts,
		BumpInterval: deployment.TaskBumpInterval,
		BumpIdle:     deployment.TaskBumpIdle,
		BumpCooldown: deployment.TaskBumpCooldown,
	})
	webBuild := buildid.New(buildIDFile, buildid.Settle, nil)
	server := local.New(database, sessions, buildProcedures(database, deployment, shared.Deployment{
		Content:  ring,
		Events:   &events.PGPublisher{Pool: database.Pool},
		Realtime: realtime,
		Signals:  effectsRunner.Signals(),
		Audit:    effectsRunner.Recorder(),
		Waker:    queueSvc,
		Drive:    driveSvc,
		Vault:    vault,
	}), local.Config{
		BuildID:        webBuild.Current(),
		Minimums:       deployment.Minimums,
		MaxUploadBytes: deployment.MaxUploadBytes,
		ClientIP:       deployment.ClientIP,
		ClientIPHeader: deployment.ClientIPHeader,
		WebOrigin:      deployment.WebOrigin,
		TrustedOrigins: deployment.TrustedOrigins,
		Logger:         logger,
		Effects:        effectsRunner,
	})
	// The web build rewrites the id file after this process starts; follow it so answers keep naming
	// the build the web server serves.
	stopBuild := buildid.Follow(webBuild, time.Second, server.SetBuildID, logger)
	detector := &taskdetect.Service{
		DB:       database,
		BoardLab: deployment.BoardLab,
		Content:  ring,
		Signals:  effectsRunner.Signals(),
		Waker:    queueSvc,
		Logger:   logger,
	}
	driveRoutes := http.NewServeMux()
	driveRoutes.Handle("/api/v1/files", driveHTTP)
	driveRoutes.Handle("/api/v1/files/", driveHTTP)
	if deployment.MeEnv.DriveURL != "" {
		driveRoutes.Handle(auth.DriveOpenPath, sessions.DriveOpen(deployment.MeEnv.DriveURL))
	}
	return server, driveRoutes, detector, queueSvc, func() {
		stopBuild()
		driveSvc.Wait()
		_ = queueSvc.Close()
		realtime.Close()
		closeRing()
		database.Close()
	}, nil
}

func buildSecretVault(database *db.DB, logger *slog.Logger) (*shared.SecretVault, error) {
	provider := strings.TrimSpace(os.Getenv("SECRET_STORE"))
	if provider != "" && provider != "encrypted" {
		return nil, fmt.Errorf(
			"SECRET_STORE %q is not supported by the Go credential store: only \"encrypted\"", provider)
	}
	key, err := secretstore.ResolveEncryptionKey(os.Getenv)
	if err != nil {
		return nil, err
	}
	store, err := secretstore.NewStore(key)
	if err != nil {
		return nil, err
	}
	writer := secretstore.NewWriter(store, secretstore.NewNotifier(
		&secretstore.PGPublisher{DB: database, Logger: logger}))
	return &shared.SecretVault{
		Writer:      writer,
		Persistence: secretstore.NewPersistence(database, writer),
	}, nil
}

// contentRing builds the Space key ring. A provider this build cannot use, a missing master
// key or a stored key no master key unwraps stops startup: serving encrypted procedures with
// a ring that cannot open rows would turn every memory read into a 500, silently (apps/api/src/
// app.ts:342-346 logs the last case at startup for the same reason).
func contentRing(ctx context.Context, database *db.DB, deployment config.Config, logger *slog.Logger) (*contentcrypto.KeyRing, func(), error) {
	provider, err := contentcrypto.NewLocalKeyProvider(deployment.MasterKeys)
	if err != nil {
		return nil, nil, err
	}
	store, err := contentcrypto.OpenPgSpaceKeyStore(ctx, database)
	if err != nil {
		return nil, nil, err
	}
	ring := contentcrypto.NewKeyRing(provider, store, contentcrypto.KeyRingOptions{
		EncryptWrites: deployment.ContentEncryption,
	})
	if unreadable := ring.UnreadableMasterKeys(ctx); len(unreadable) > 0 {
		logger.Error("stored space keys need master keys that are not configured", "masterKeyIds", unreadable)
	}
	return ring, store.Close, nil
}

// deploymentModel is the deployment's own main model when it has a usable key or host
// credentials; nil means resolveDeploymentModel reports it unconfigured, and the deploy
// default then names nothing.
func deploymentModel(provider, model string, configured bool) *shared.ModelSelection {
	if !configured {
		return nil
	}
	return &shared.ModelSelection{Provider: provider, ModelID: model}
}

// autoReviewConfig is what autoReview.get reads from the environment: the checker the deployment
// names, whether the environment alone runs it, and the deployment's own model. It is unknown (the
// call is declined) for a configuration Load did not derive, and while TypeScript's answer rests on
// pi-ai's table of keyless host credentials.
func autoReviewConfig(deployment config.Config) shared.AutoReviewConfig {
	return shared.AutoReviewConfig{
		Known:                deployment.ModelDefaultsDerived && !deployment.DeploymentModelHostCredentialsUnknown,
		CheckerProvider:      deployment.ApprovalModelProvider,
		CheckerConfigured:    deployment.ApprovalModelConfigured,
		DeploymentProvider:   deployment.DefaultModelProvider,
		DeploymentConfigured: deployment.DefaultModelConfigured,
	}
}

// deploymentLabs is deploymentLabsFromEnv: LAB_FEATURES this deployment turns on for every
// account, in the order of packages/contracts/src/labs.ts.
func deploymentLabs(board, code, codeFirst, doc, data bool) []string {
	labs := []string{}
	if board {
		labs = append(labs, "board")
	}
	if code {
		labs = append(labs, "code")
	}
	if codeFirst {
		labs = append(labs, "codeFirst")
	}
	if doc {
		labs = append(labs, "doc")
	}
	if data {
		labs = append(labs, "data")
	}
	return labs
}

// buildProcedures registers the procedures the gateway serves: the runtime pieces main builds at
// startup (the content key ring, the realtime fan-out, the task queue, the vault ...) in `runtime`,
// with the deployment's configuration laid over them (withConfig). It is the one place main gets its
// procedures from, and its own function so a test builds the same deployment from a configuration
// (w_flags_test.go).
func buildProcedures(database *db.DB, deployment config.Config, runtime shared.Deployment) []local.Procedure {
	return procedures.All(database, withConfig(runtime, deployment))
}

// withConfig is `runtime` with every field derived from the configuration filled in.
func withConfig(runtime shared.Deployment, deployment config.Config) shared.Deployment {
	runtime.WebOrigin = strings.TrimRight(deployment.WebOrigin, "/")
	runtime.EmailDelivery = deployment.EmailDelivery
	runtime.InboundEmailDomain = deployment.InboundEmailDomain
	runtime.MaxComputersPerUser = deployment.MaxComputersPerUser
	runtime.BoardLab = deployment.BoardLab
	runtime.PhoneCallsEnabled = deployment.PhoneCallsEnabled
	runtime.PhoneCallRingSeconds = deployment.PhoneCallRingSeconds
	runtime.DefaultModel = deploymentModel(deployment.DefaultModelProvider, deployment.DefaultModel,
		deployment.DefaultModelConfigured)
	runtime.ApprovalModel = &shared.ModelSelection{
		Provider: deployment.ApprovalModelProvider,
		ModelID:  deployment.ApprovalModel,
	}
	runtime.ApprovalModelConfigured = deployment.ApprovalModelConfigured
	runtime.Me = meConfig(deployment)
	runtime.Conditional = shared.ConditionalConfig{
		BillingConfigured:     deployment.MeEnv.BillingConfigured,
		AnalyticsActive:       deployment.MeEnv.AnalyticsActive,
		WorkActivities:        deployment.MeEnv.WorkActivities,
		PaymentWalletProvider: deployment.MeEnv.PaymentWalletProvider,
	}
	runtime.Services = servicesConfig(deployment)
	runtime.AutoReview = autoReviewConfig(deployment)
	runtime.Voice = shared.VoiceConfig{
		AllowPrivateEndpoint: deployment.Voice.AllowPrivateEndpoint,
		PublicHostsDisabled:  deployment.Voice.PublicHostsDisabled,
		ScriptedRuntime:      deployment.Voice.ScriptedRuntime,
		MacOSSay:             deployment.Voice.MacOSSay,
	}
	runtime.Messaging = shared.MessagingConfig{
		Enabled:    deployment.Messaging.Enabled,
		Providers:  deployment.Messaging.Providers,
		Addresses:  deployment.Messaging.Addresses,
		OpenSignup: deployment.Messaging.OpenSignup,
		Installs:   deployment.Messaging.Installs,
	}
	return runtime
}

// servicesConfig is which outside services the deployment lacks, from config.ServicesEnv's
// "configured" verdicts: shared.ServicesConfig carries absences, so a service the environment
// configures is one the procedures decline on.
func servicesConfig(deployment config.Config) shared.ServicesConfig {
	return shared.ServicesConfig{
		ObjectStorageAbsent: !deployment.Services.ObjectStorageConfigured,
		ComposioAbsent:      !deployment.Services.ComposioConfigured,
		PipedreamAbsent:     !deployment.Services.PipedreamConfigured,
	}
}

// meConfig is the environment `me` answers from: config.Config as shared.MeConfig. It is its own
// function so a test can run the real Load over an environment and compare the result with what
// TypeScript derives from it (me_config_test.go).
func meConfig(deployment config.Config) shared.MeConfig {
	return shared.MeConfig{
		DeploymentProvider:                    deployment.DefaultModelProvider,
		DeploymentModel:                       deployment.DefaultModel,
		DeploymentModelConfigured:             deployment.DefaultModelConfigured,
		DeploymentModelHostCredentials:        deployment.DeploymentModelHostCredentials,
		DeploymentModelHostCredentialsUnknown: deployment.DeploymentModelHostCredentialsUnknown,
		DeploymentLabs:                        deploymentLabs(deployment.BoardLab, deployment.CodeModeLab, deployment.CodeFirstLab, deployment.DocModeLab, deployment.DataModeLab),
		NavLinks:                              navLinks(deployment.MeEnv.NavLinks),
		NavLinksUnknown:                       deployment.MeEnv.NavLinksUnknown,
		MobileApp:                             mobileApp(deployment.MeEnv.MobileApp),
		MobileAppUnknown:                      deployment.MeEnv.MobileAppUnknown,
		DriveURL:                              deployment.MeEnv.DriveURL,
		DriveURLUnknown:                       deployment.MeEnv.DriveURLUnknown,
		AppURL:                                driveAppURL(deployment.MeEnv.DriveURL, deployment.WebOrigin),
		ComputerSettingsEnabled:               deployment.MeEnv.ComputerSettingsEnabled,
		DesktopHostChoiceEnabled:              deployment.MeEnv.DesktopHostChoiceEnabled,
		SandboxProvider:                       deployment.MeEnv.SandboxProvider,
		AgentRuntime:                          deployment.MeEnv.AgentRuntime,
		McpStdioEnabled:                       deployment.MeEnv.McpStdioEnabled && len(deployment.MeEnv.McpStdioAllowedCommands) > 0,
		AdminEmails:                           deployment.MeEnv.AdminEmails,
		MaxUploadBytes:                        deployment.MeEnv.MaxUploadBytes,
		MaxFileUploadBytes:                    deployment.MeEnv.MaxFileUploadBytes,
		MaxAttachmentsPerMessage:              deployment.MeEnv.MaxAttachmentsPerMessage,
		AttachmentsUnknown:                    deployment.MeEnv.AttachmentsUnknown,
		UploadsUnknown:                        deployment.MeEnv.UploadsUnknown,
		BillingConfigured:                     deployment.MeEnv.BillingConfigured,
		PaymentWalletProvider:                 deployment.MeEnv.PaymentWalletProvider,
	}
}

// navLinks converts the parsed RAKAZO_NAV_LINKS to the wire shape `me` returns.
func navLinks(links []config.NavLink) []shared.NavLink {
	converted := make([]shared.NavLink, len(links))
	for index, link := range links {
		converted[index] = shared.NavLink{
			ID: link.ID, Label: link.Label, Path: link.Path, Trusted: link.Trusted,
		}
	}
	return converted
}

// mobileApp converts env.mobileApp, keeping TypeScript's key order.
func mobileApp(links []config.MobileLink) shared.MobileApp {
	converted := make(shared.MobileApp, len(links))
	for index, link := range links {
		converted[index] = shared.MobileLink{Platform: link.Platform, Target: link.Target}
	}
	return converted
}

// driveAppURL is the web origin the Drive app links back to; it is sent only where a Drive app runs.
func driveAppURL(driveURL, webOrigin string) string {
	if driveURL == "" {
		return ""
	}
	return strings.TrimRight(webOrigin, "/")
}

// logDeploymentFlags reports what the gateway derived from its own environment for the procedures
// that read deployment configuration: whether model credits (billing) are configured, whether
// Slack workspace installs are, how many admin addresses are listed, and the four voice
// catalog switches (scripted runtime, private endpoints, public self-hosted hosts, macOS speech). The unit's environment is
// not the TypeScript API's, so an operator compares these with `me` and `messaging.status` before
// routing accessGrants or messaging.installations.list. Booleans, a count and the model provider ids, never a value.
func logDeploymentFlags(logger *slog.Logger, deployment config.Config) {
	logger.Info("deployment flags derived from the environment", deploymentFlagFields(deployment)...)
}

func deploymentFlagFields(deployment config.Config) []any {
	autoReview := autoReviewConfig(deployment)
	return []any{
		"billingConfigured", deployment.MeEnv.BillingConfigured,
		"slackInstalls", deployment.Messaging.Installs,
		"adminListCount", len(deployment.MeEnv.AdminEmails),
		"voiceScripted", deployment.Voice.ScriptedRuntime,
		"voicePrivateEndpoints", deployment.Voice.AllowPrivateEndpoint,
		"voicePublicHosts", !deployment.Voice.PublicHostsDisabled,
		"voiceMacOS", deployment.Voice.MacOSSay,
		// `me` declines while any *Unknown flag is true, and the Lane U constants decline while
		// their feature is on: the operator confirms these against the TypeScript unit before
		// routing either. mobileLinks and driveURLSet show whether MOBILE_APP_* and DRIVE_URL
		// reached this unit at all (the TypeScript unit reads them from a drop-in this one may lack).
		"meNavLinksUnknown", deployment.MeEnv.NavLinksUnknown,
		"meAttachmentsUnknown", deployment.MeEnv.AttachmentsUnknown,
		"meUploadsUnknown", deployment.MeEnv.UploadsUnknown,
		"meMobileAppUnknown", deployment.MeEnv.MobileAppUnknown,
		"meDriveURLUnknown", deployment.MeEnv.DriveURLUnknown,
		"meHostCredentialsUnknown", deployment.DeploymentModelHostCredentialsUnknown,
		"meMobileLinks", len(deployment.MeEnv.MobileApp),
		"meDriveURLSet", deployment.MeEnv.DriveURL != "",
		"analyticsActive", deployment.MeEnv.AnalyticsActive,
		"workActivities", deployment.MeEnv.WorkActivities,
		"paymentWalletProvider", deployment.MeEnv.PaymentWalletProvider,
		// computer.homeVersions and connections.catalog answer their empty list only while these
		// are false, and decline to TypeScript otherwise (Lane W).
		"objectStorageConfigured", deployment.Services.ObjectStorageConfigured,
		"composioConfigured", deployment.Services.ComposioConfigured,
		"pipedreamConfigured", deployment.Services.PipedreamConfigured,
		// autoReview.get answers only while autoReviewKnown is true, from these values (the
		// TypeScript API reads the same environment on every call): the operator compares them with
		// what rakazo-api runs with before routing it. Provider ids are not secrets.
		"autoReviewKnown", autoReview.Known,
		"autoReviewCheckerProvider", autoReview.CheckerProvider,
		"autoReviewCheckerConfigured", autoReview.CheckerConfigured,
		"deploymentModelProvider", autoReview.DeploymentProvider,
		"deploymentModelConfigured", autoReview.DeploymentConfigured,
	}
}
