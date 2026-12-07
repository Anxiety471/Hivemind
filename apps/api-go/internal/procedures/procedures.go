// Package procedures lists the procedures this build serves locally.
package procedures

import (
	"context"
	"log/slog"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/effects"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/local"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/account"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/agentsecrets"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/agentskills"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/approvalrules"
	artifacts "github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/artifactlist"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/auditevents"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/autoreview"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/availability"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/boards"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/bootstrap"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/bots"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/botsections"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/capabilities"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/computer"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/connections"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/drivefiles"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/externalconversations"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/groups"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/integrationsetup"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/livestream"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/marketplace"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/mcpassignments"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/mcpservers"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/memory"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/memorycfg"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/messaging"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/modelcredentials"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/models"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/onboarding"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/pages"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/paymentwallet"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/push"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/routines"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/runs"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/scratchpad"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/skills"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/spaces"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/spacesettings"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/spendinglimit"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/threads"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/tickets"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/trustedlinksites"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/usage"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/vaultactivity"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/vaultitems"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/vaultstore"
	runslib "github.com/Anxiety471/Hivemind/apps/api-go/internal/runs"
)

// HealthResult is os.health's output: the same two fields the TypeScript route answers.
type HealthResult struct {
	OK      bool   `json:"ok"`
	Version string `json:"version"`
}

// All returns every locally served procedure.
func All(database *db.DB, deployment shared.Deployment) []local.Procedure {
	procedures := []local.Procedure{
		{
			// os.health is the router's unauthenticated builder: no session, no actor.
			Name:     "health",
			ReadOnly: true,
			Public:   true,
			Serve: func(_ context.Context, _ db.Actor, _ orpc.Input) (any, *orpc.Error) {
				return HealthResult{OK: true, Version: "0.1.0"}, nil
			},
		},
		{
			// `me` is read on every page load. It declines (account.Me) when the answer depends on
			// something this process cannot see, so a decline must precede every side effect.
			Name:       "me",
			ReadOnly:   true,
			MayDecline: true,
			Serve: func(ctx context.Context, actor db.Actor, _ orpc.Input) (any, *orpc.Error) {
				return account.Me(ctx, database, &deployment, actor)
			},
		},
		{
			// `bootstrap` is the app's first read: `me`, the Space navigation, the archived lists, and the
			// thread and routines of the bot being opened. It is declined whole, before any read, when
			// `me` cannot be answered exactly (bootstrap.Bootstrap).
			Name:       "bootstrap",
			ReadOnly:   true,
			MayDecline: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return bootstrap.Bootstrap(ctx, database, &deployment, actor, input)
			},
		},
		{
			Name:     "availability.items",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, _ orpc.Input) (any, *orpc.Error) {
				return availability.Items(ctx, database, actor)
			},
		},
		{
			Name: "availability.set",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				parsed, failure := availability.ParseSet(input)
				if failure != nil {
					return nil, failure
				}
				result, failure := availability.Set(ctx, database, actor, parsed)
				if failure != nil {
					return nil, failure
				}
				return result, nil
			},
		},
		{
			Name: "availability.chooseForSpace",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				parsed, failure := availability.ParseChoose(input)
				if failure != nil {
					return nil, failure
				}
				if failure := availability.ChooseForSpace(ctx, database, actor, parsed); failure != nil {
					return nil, failure
				}
				return map[string]any{"ok": true}, nil
			},
		},
		{
			Name:     "trustedLinkSites.list",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, _ orpc.Input) (any, *orpc.Error) {
				return trustedlinksites.List(ctx, database, actor)
			},
		},
		{
			Name: "trustedLinkSites.remove",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return trustedlinksites.Remove(ctx, database, actor, input)
			},
		},
		{
			Name:     "spendingLimit.payments",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, _ orpc.Input) (any, *orpc.Error) {
				return spendinglimit.Payments(ctx, database, actor)
			},
		},
		{
			Name:     "spendingLimit.get",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, _ orpc.Input) (any, *orpc.Error) {
				return spendinglimit.Get(ctx, database, actor, slog.Default())
			},
		},
		{
			Name:     "botSections.list",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, _ orpc.Input) (any, *orpc.Error) {
				return botsections.List(ctx, database, actor)
			},
		},
		{
			Name:     "pages.list",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return pages.List(ctx, database, actor, input)
			},
		},
		{
			Name: "spendingLimit.set",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return spendinglimit.Set(ctx, database, actor, input, slog.Default())
			},
		},
		{
			Name: "botSections.create",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return botsections.Create(ctx, database, actor, input)
			},
		},
		{
			Name: "botSections.update",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return botsections.Update(ctx, database, actor, input)
			},
		},
		{
			Name: "botSections.remove",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return botsections.Remove(ctx, database, actor, input)
			},
		},
		{
			Name:     "messaging.status",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return messaging.StatusOf(ctx, database, deployment, actor)
			},
		},
		{
			Name:     "messaging.installations.list",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, _ orpc.Input) (any, *orpc.Error) {
				return messaging.InstallationsList(ctx, database, deployment, actor)
			},
		},
		{
			Name: "messaging.link.start",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return messaging.LinkStart(ctx, database, actor, input)
			},
		},
		{
			Name: "messaging.identities.setBot",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return messaging.SetBot(ctx, database, actor, input)
			},
		},
		{
			Name: "messaging.identities.unlink",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return messaging.Unlink(ctx, database, actor, input)
			},
		},
		{
			Name:     "messaging.channels.list",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return messaging.ChannelsList(ctx, database, actor, input)
			},
		},
		{
			Name: "messaging.channels.respond",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return messaging.ChannelsRespond(ctx, database, actor, input)
			},
		},
		{
			Name: "messaging.channels.leave",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return messaging.ChannelsLeave(ctx, database, actor, input)
			},
		},
		{
			Name:     "messaging.connections.list",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return messaging.ConnectionsList(ctx, database, actor, input)
			},
		},
		{
			Name: "messaging.connections.revoke",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return messaging.ConnectionsRevoke(ctx, database, actor, input)
			},
		},
		{
			Name:     "threads.head",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return threads.Head(ctx, database, actor, input)
			},
		},
		{
			Name:       "threads.get",
			ReadOnly:   true,
			MayDecline: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return threads.Get(ctx, database, deployment, actor, input)
			},
		},
		{
			Name:       "threads.helperGet",
			ReadOnly:   true,
			MayDecline: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return threads.HelperGet(ctx, database, deployment, actor, input)
			},
		},
		{
			Name:       "threads.messages",
			ReadOnly:   true,
			MayDecline: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return threads.Messages(ctx, database, deployment, actor, input)
			},
		},
		{
			Name: "threads.markRead",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return threads.MarkRead(ctx, database, actor, input)
			},
		},
		{
			Name: "threads.markUnread",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return threads.MarkUnread(ctx, database, actor, input)
			},
		},
		{
			Name: "threads.snooze",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return threads.Snooze(ctx, database, actor, input)
			},
		},
		{
			Name: "externalConversations.updatePolicy",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return externalconversations.UpdatePolicy(ctx, database, actor, input)
			},
		},
		{
			Name:     "scratchpad.list",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return scratchpad.List(ctx, database, actor, input)
			},
		},
		{
			Name: "scratchpad.create",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return scratchpad.Create(ctx, database, actor, input)
			},
		},
		{
			Name: "scratchpad.update",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return scratchpad.Update(ctx, database, actor, input)
			},
		},
		{
			Name: "scratchpad.remove",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return scratchpad.Remove(ctx, database, actor, input)
			},
		},
		{
			Name:     "approvalRules.list",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return approvalrules.List(ctx, database, actor, input)
			},
		},
		{
			Name:       "autoReview.get",
			ReadOnly:   true,
			MayDecline: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return autoreview.Get(ctx, database, deployment.AutoReview, actor, input)
			},
		},
		{
			// The write parses no preference it does not store, and answers the settings inside the same
			// transaction: a deployment whose settings Go cannot read exactly is declined with the write
			// rolled back (autoreview.Set).
			Name:       "autoReview.set",
			MayDecline: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return autoreview.Set(ctx, database, deployment.AutoReview, actor, input)
			},
		},
		{
			// Saves a detected zone only while the account has none, then answers `me`; both are declined
			// together, with the update rolled back, when `me` is TypeScript's (account.AdoptTimezone).
			Name:       "preferences.adoptTimezone",
			MayDecline: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return account.AdoptTimezone(ctx, database, &deployment, actor, input)
			},
		},
		{
			// Answers NOT_FOUND when calls are off or the call's request belongs to no thread of the
			// caller's; settling a ringing call writes and pushes, so that is TypeScript's
			// (account.DeclineIncomingCall).
			Name:       "notifications.declineIncomingCall",
			MayDecline: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return account.DeclineIncomingCall(ctx, database, &deployment, actor, input)
			},
		},
		{
			// A deployment with no wallet provider (the shape Go answers) reads one row at most and
			// writes nothing; a pending sign-in's poll is TypeScript's (paymentwallet.StatusFor).
			Name:       "paymentWallet.status",
			ReadOnly:   true,
			MayDecline: true,
			Serve: func(ctx context.Context, actor db.Actor, _ orpc.Input) (any, *orpc.Error) {
				return paymentwallet.StatusFor(ctx, database, actor, deployment.Me.PaymentWalletProvider)
			},
		},
		{
			// Drops the row and lets the secret store forget it; with a provider configured and a
			// connected wallet to revoke, it declines before the delete (paymentwallet.Disconnect).
			Name:       "paymentWallet.disconnect",
			MayDecline: true,
			Serve: func(ctx context.Context, actor db.Actor, _ orpc.Input) (any, *orpc.Error) {
				return paymentwallet.Disconnect(ctx, database, deployment.Vault, actor, deployment.Me.PaymentWalletProvider)
			},
		},
		{
			Name: "approvalRules.set",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return approvalrules.Set(ctx, database, actor, input)
			},
		},
		{
			Name:       "approvalRules.remove",
			MayDecline: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return approvalrules.Remove(ctx, database, actor, input)
			},
		},
		{
			Name:     "spaceSettings.overrides",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, _ orpc.Input) (any, *orpc.Error) {
				return spacesettings.Overrides(ctx, database, actor)
			},
		},
		{
			Name:     "connections.list",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, _ orpc.Input) (any, *orpc.Error) {
				return connections.List(ctx, database, actor)
			},
		},
		{
			Name: "connections.rename",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return connections.Rename(ctx, database, actor, input)
			},
		},
		{
			Name:     "capabilities.list",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, _ orpc.Input) (any, *orpc.Error) {
				return capabilities.List(ctx, database, actor, slog.Default())
			},
		},
		{
			Name:     "marketplace.submissions",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return marketplace.Submissions(ctx, database, deployment, actor, input)
			},
		},
		{
			Name:     "usage.list",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, _ orpc.Input) (any, *orpc.Error) {
				return usage.List(ctx, database, actor)
			},
		},
		{
			Name:     "usage.summary",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, _ orpc.Input) (any, *orpc.Error) {
				return usage.SummaryOf(ctx, database, actor)
			},
		},
		{
			Name:     "usage.breakdown",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return usage.Breakdown(ctx, database, actor, input)
			},
		},
		{
			Name:       "spaces.list",
			ReadOnly:   true,
			MayDecline: true,
			Serve: func(ctx context.Context, actor db.Actor, _ orpc.Input) (any, *orpc.Error) {
				return spaces.List(ctx, database, &deployment, actor)
			},
		},
		{
			Name:       "runs.list",
			ReadOnly:   true,
			MayDecline: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return runs.List(ctx, database, &deployment, actor, input)
			},
		},
		{
			Name:     "computer.updates",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, _ orpc.Input) (any, *orpc.Error) {
				return computer.Updates(ctx, database, actor)
			},
		},
		{
			Name:       "computer.preview",
			ReadOnly:   true,
			MayDecline: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return computer.Preview(ctx, database, actor, input)
			},
		},
		{
			Name:       "computer.homeVersions",
			ReadOnly:   true,
			MayDecline: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return computer.HomeVersions(ctx, database, deployment.Services, actor, input)
			},
		},
		{
			Name:       "connections.catalog",
			ReadOnly:   true,
			MayDecline: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return connections.Catalog(ctx, database, deployment.Services, actor, input)
			},
		},
		{
			Name:     "mcp.assignments.all",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, _ orpc.Input) (any, *orpc.Error) {
				return mcpassignments.All(ctx, database, actor)
			},
		},
		{
			Name:     "mcp.servers.list",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return mcpservers.List(ctx, database, deployment, actor, input)
			},
		},
		{
			Name:       "mcp.assignments.approve",
			MayDecline: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				var publisher runslib.Publisher
				if deployment.Signals != nil {
					publisher = deployment.Signals
				}
				return mcpassignments.Approve(ctx, database, deployment, publisher, actor, input)
			},
		},
		{
			Name:     "mcp.assignments.list",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return mcpassignments.List(ctx, database, actor, input)
			},
		},
		{
			Name:       "mcp.assignments.dismiss",
			MayDecline: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return mcpassignments.Dismiss(ctx, database, deployment, actor, input)
			},
		},
		{
			Name: "mcp.assignments.replace",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return mcpassignments.Replace(ctx, database, deployment, actor, input)
			},
		},
		{
			Name: "mcp.servers.agents",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return mcpservers.Agents(ctx, database, deployment, actor, input)
			},
		},
		{
			Name:       "mcp.servers.remove",
			MayDecline: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return mcpservers.Remove(ctx, database, deployment, actor, input)
			},
		},
		{
			Name:       "mcp.oauth.disconnect",
			MayDecline: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return mcpservers.Disconnect(ctx, database, deployment, actor, input)
			},
		},
		{
			Name:     "models.backups",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, _ orpc.Input) (any, *orpc.Error) {
				return models.Backups(ctx, database, actor)
			},
		},
		{
			Name:     "models.role",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return models.Role(ctx, database, &deployment, actor, input)
			},
		},
		{
			Name: "models.setRole",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return models.SetRole(ctx, database, &deployment, actor, input)
			},
		},
		{
			Name:     "models.credentials",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return modelcredentials.List(ctx, database, deployment, actor, input)
			},
		},
		{
			Name: "models.rename",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return models.Rename(ctx, database, actor, input)
			},
		},
		{
			Name: "pages.rename",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return pages.Rename(ctx, database, actor, input)
			},
		},
		{
			Name: "pages.pin",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return pages.Pin(ctx, database, actor, input)
			},
		},
		{
			Name:     "artifacts.list",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return artifacts.List(ctx, database, actor, input)
			},
		},
		{
			Name:     "artifacts.listSpace",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return artifacts.ListSpace(ctx, database, actor, input)
			},
		},
		{
			Name:     "artifacts.listVersions",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return artifacts.ListVersions(ctx, database, actor, input)
			},
		},
		{
			Name:     "bots.list",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, _ orpc.Input) (any, *orpc.Error) {
				return bots.ListBots(ctx, database, deployment, actor)
			},
		},
		{
			Name:     "bots.listArchived",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, _ orpc.Input) (any, *orpc.Error) {
				return bots.ListArchivedBots(ctx, database, deployment, actor)
			},
		},
		{
			Name:     "bots.get",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return bots.GetBot(ctx, database, deployment, actor, input)
			},
		},
		{
			Name: "bots.reorder",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return bots.Reorder(ctx, database, actor, input)
			},
		},
		{
			Name: "bots.restore",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return bots.Restore(ctx, database, actor, deployment, input)
			},
		},
		{
			Name:     "bots.removePreview",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return bots.RemovePreview(ctx, database, actor, input)
			},
		},
		{
			Name:     "bots.emailAddress",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return bots.EmailAddress(ctx, database, actor, deployment, input)
			},
		},
		{
			Name:     "bots.emailAddresses",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, _ orpc.Input) (any, *orpc.Error) {
				return bots.EmailAddresses(ctx, database, actor, deployment)
			},
		},
		{
			Name: "bots.claimEmailAddress",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return bots.ClaimEmailAddress(ctx, database, actor, deployment, input)
			},
		},
		{
			Name:     "memory.providerConfig",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, _ orpc.Input) (any, *orpc.Error) {
				return memorycfg.ProviderConfig(ctx, database, actor)
			},
		},
		{
			Name: "memory.setDefaultScope",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return memorycfg.SetDefaultScope(ctx, database, actor, input)
			},
		},
		{
			Name:     "groups.list",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, _ orpc.Input) (any, *orpc.Error) {
				return groups.List(ctx, database, deployment, actor)
			},
		},
		{
			Name:       "groups.get",
			ReadOnly:   true,
			MayDecline: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return groups.Get(ctx, database, deployment, actor, input)
			},
		},
		{
			Name:     "groups.listArchived",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, _ orpc.Input) (any, *orpc.Error) {
				return groups.ListArchived(ctx, database, deployment, actor)
			},
		},
		{
			Name: "groups.restore",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return groups.Restore(ctx, database, actor, deployment, input)
			},
		},
		{
			Name:     "agentSkills.list",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, _ orpc.Input) (any, *orpc.Error) {
				return agentskills.List(ctx, database, actor)
			},
		},
		{
			Name:     "agentSkills.get",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return agentskills.Get(ctx, database, actor, input)
			},
		},
		{
			Name: "agentSkills.remove",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return agentskills.Remove(ctx, database, actor, input)
			},
		},
		{
			Name:     "routines.listForMentions",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return routines.ListForMentions(ctx, database, actor, input)
			},
		},
		{
			Name:     "routines.list",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return routines.List(ctx, database, actor, input)
			},
		},
		{
			Name:     "routines.history",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return routines.History(ctx, database, actor, input)
			},
		},
		{
			Name: "routines.setPrepare",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return routines.SetPrepare(ctx, database, deployment, actor, input)
			},
		},
		{
			Name:     "routines.commands",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return routines.Commands(ctx, database, actor, input)
			},
		},
		{
			Name: "routines.testRun",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return routines.TestRun(ctx, database, deployment, actor, input)
			},
		},
		{
			Name:     "memory.roamer",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return memory.Roamer(ctx, database, actor)
			},
		},
		{
			Name: "memory.setRoamer",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return memory.SetRoamer(ctx, database, actor, input)
			},
		},
		{
			Name:     "memory.systemPrompt",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return memory.SystemPrompt(ctx, database, deployment, actor)
			},
		},
		{
			Name: "memory.setSystemPrompt",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return memory.SetSystemPrompt(ctx, database, deployment, actor, input)
			},
		},
		{
			Name:     "memory.list",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return memory.List(ctx, database, actor, deployment.Content, input)
			},
		},
		{
			Name:     "memory.budget",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return memory.Budget(ctx, database, actor, deployment.Content, input)
			},
		},
		{
			Name: "memory.update",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return memory.Update(ctx, database, actor, deployment.Content, input)
			},
		},
		{
			Name: "memory.remove",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return memory.Remove(ctx, database, actor, deployment.Content, input)
			},
		},
		{
			Name:     "memory.exportMarkdown",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return memory.ExportMarkdown(ctx, database, actor, deployment.Content, input)
			},
		},
		{
			Name: "onboarding.promptFocus",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return onboarding.PromptFocus(ctx, database, deployment, actor, input)
			},
		},
		{
			Name: "onboarding.dismissFocus",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return onboarding.DismissFocus(ctx, database, deployment, actor, input)
			},
		},
		{
			Name:     "computer.commands",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return computer.Commands(ctx, database, deployment, actor, input)
			},
		},
		{
			Name:     "tickets.list",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return tickets.List(ctx, database, deployment, actor, input)
			},
		},
		{
			Name: "tickets.create",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return tickets.Create(ctx, database, deployment, actor, input)
			},
		},
		{
			Name: "tickets.update",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return tickets.Update(ctx, database, deployment, actor, input)
			},
		},
		{
			Name: "tickets.move",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return tickets.Move(ctx, database, deployment, actor, input)
			},
		},
		{
			Name: "tickets.comment",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return tickets.Comment(ctx, database, deployment, actor, input)
			},
		},
		{
			Name: "tickets.decide",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return tickets.Decide(ctx, database, deployment, actor, input)
			},
		},
		{
			Name:     "tickets.get",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return tickets.Get(ctx, database, deployment, actor, input)
			},
		},
		{
			Name:     "tickets.comments",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return tickets.Comments(ctx, database, deployment, actor, input)
			},
		},
		{
			Name: "boards.subscribe",
			Stream: &local.Stream{
				Follow: func(ctx context.Context, actor db.Actor, input orpc.Input) (*local.Follow, *orpc.Error) {
					return tickets.FollowBoard(ctx, database, deployment, actor, input)
				},
				Frame: tickets.BoardFrame,
			},
		},
		{
			Name: "skills.updateDraft",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return skills.UpdateDraft(ctx, database, deployment, actor, input)
			},
		},
		{
			Name: "skills.save",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return skills.Save(ctx, database, deployment, actor, input)
			},
		},
		{
			Name: "skills.testRun",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				var publisher runslib.Publisher
				if deployment.Signals != nil {
					publisher = deployment.Signals
				}
				return skills.TestRun(ctx, database, deployment, publisher, actor, input)
			},
		},
		{
			Name:     "bots.templates",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, _ orpc.Input) (any, *orpc.Error) {
				return bots.ListTemplates(ctx, database, actor)
			},
		},
		{
			Name:     "skills.list",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return skills.List(ctx, database, deployment, actor, input)
			},
		},
		{
			Name:     "onboarding.start",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return onboarding.Start(ctx, database, deployment, actor, input)
			},
		},
		{
			Name:     "integrationSetup.get",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return integrationsetup.Get(ctx, deployment, actor, input)
			},
		},
		{
			Name:     "agentSecrets.list",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, _ orpc.Input) (any, *orpc.Error) {
				return agentsecrets.List(ctx, database, actor)
			},
		},
		{
			Name:     "audit.events",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return auditevents.List(ctx, database, actor, input)
			},
		},
		{
			Name:     "vault.activity",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return vaultactivity.List(ctx, database, actor, input)
			},
		},
		{
			Name:     "vault.list",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return vaultitems.List(ctx, database, deployment, actor, input)
			},
		},
		{
			Name:     "botSecrets.list",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return vaultitems.ListBotSecrets(ctx, database, deployment, actor, input)
			},
		},
		// Lane M: the vault writes. Their audit metadata can carry a user-typed name, which
		// TypeScript's redactor may rewrite, so every one of them may decline to it.
		{
			Name:       "agentSecrets.put",
			MayDecline: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return vaultstore.AgentPut(ctx, database, deployment, actor, input)
			},
		},
		{
			Name:       "agentSecrets.remove",
			MayDecline: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return vaultstore.AgentRemove(ctx, database, deployment, actor, input)
			},
		},
		{
			Name:       "botSecrets.put",
			MayDecline: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return vaultstore.BotPut(ctx, database, deployment, actor, input)
			},
		},
		{
			Name:       "botSecrets.remove",
			MayDecline: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return vaultstore.BotRemove(ctx, database, deployment, actor, input)
			},
		},
		{
			Name:       "vault.put",
			MayDecline: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return vaultstore.VaultPut(ctx, database, deployment, actor, input)
			},
		},
		{
			Name:       "vault.remove",
			MayDecline: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return vaultstore.VaultRemove(ctx, database, deployment, actor, input)
			},
		},
		{
			Name:        "vault.reveal",
			ReadOnly:    true,
			SelfAudited: true,
			MayDecline:  true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return vaultstore.VaultReveal(ctx, database, deployment, actor, input)
			},
		},
		{
			Name: "bots.rotateWebhookSecret",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return bots.RotateWebhookSecret(ctx, database, deployment, actor, input)
			},
		},
		{
			Name:        "bots.revealWebhookSecret",
			ReadOnly:    true,
			SelfAudited: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return bots.RevealWebhookSecret(ctx, database, deployment, actor, input)
			},
		},
		{
			Name:     "pages.get",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return pages.Get(ctx, database, deployment, actor, input)
			},
		},
		{
			Name: "pages.remove",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return pages.Remove(ctx, database, deployment, actor, input)
			},
		},
		{
			Name: "pages.setVisibility",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return pages.SetVisibility(ctx, database, deployment, actor, input)
			},
		},
		{
			Name: "computer.dismissUpdate",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return computer.DismissUpdate(ctx, database, deployment, actor, input)
			},
		},
		{
			Name: "computer.dismissDiskWarning",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return computer.DismissDiskWarning(ctx, database, actor, input)
			},
		},
		{
			Name: "boards.list",
			Serve: func(ctx context.Context, actor db.Actor, _ orpc.Input) (any, *orpc.Error) {
				return boards.List(ctx, database, deployment, actor)
			},
		},
		{
			Name: "boards.get",
			Serve: func(ctx context.Context, actor db.Actor, _ orpc.Input) (any, *orpc.Error) {
				return boards.Get(ctx, database, deployment, actor)
			},
		},
		{
			Name: "boards.rename",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return boards.Rename(ctx, database, deployment, actor, input)
			},
		},
		{
			Name: "threads.subscribe",
			Stream: &local.Stream{
				Follow: func(ctx context.Context, actor db.Actor, input orpc.Input) (*local.Follow, *orpc.Error) {
					return threads.Subscribe(ctx, database, deployment, actor, input)
				},
				Frame: livestream.Frame,
			},
		},
		{
			Name: "threads.helperSubscribe",
			Stream: &local.Stream{
				Follow: func(ctx context.Context, actor db.Actor, input orpc.Input) (*local.Follow, *orpc.Error) {
					return threads.HelperSubscribe(ctx, database, deployment, actor, input)
				},
				Frame: livestream.Frame,
			},
		},
		{
			Name: "notifications.subscribe",
			Stream: &local.Stream{
				Follow: func(ctx context.Context, actor db.Actor, input orpc.Input) (*local.Follow, *orpc.Error) {
					return livestream.Subscribe(ctx, database, deployment, actor, input)
				},
				Frame: livestream.Frame,
			},
		},
		{
			Name: "notifications.subscribeCalls",
			Stream: &local.Stream{
				Follow: func(ctx context.Context, actor db.Actor, input orpc.Input) (*local.Follow, *orpc.Error) {
					return livestream.SubscribeCalls(ctx, database, deployment, actor, input)
				},
				Frame: livestream.Frame,
			},
		},
		{
			Name: "notifications.registerPush",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return push.Register(ctx, database, deployment.Vault, actor, input)
			},
		},
		{
			Name: "notifications.registerCallPush",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return push.RegisterCall(ctx, database, deployment.Vault, actor, input)
			},
		},
		{
			Name: "notifications.unregisterPush",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				return push.Unregister(ctx, database, actor, input)
			},
		},
	}
	audit := deployment.Audit
	if audit == nil {
		audit = effects.NewRecorder(database, slog.Default())
	}
	procedures = append(procedures, drivefiles.Procedures(deployment.Drive)...)
	procedures = append(procedures, leftovers(database, deployment)...)
	procedures = append(procedures, voiceProcedures(database, deployment)...)
	procedures = append(procedures, commitChecksProcedures(database)...)
	procedures = append(procedures, conditional(database, deployment)...)
	return append(procedures, membership(database, deployment, audit)...)
}

// VaultProcedures are the procedures that need the credential store. The gateway reads
// ENCRYPTION_KEY at startup only when one of them is routed to shadow or go, so a proxy-only
// table still starts without it (Lane F), and a vault route fails loudly rather than sealing
// under a key TypeScript would not read.
func VaultProcedures() []string {
	return []string{
		"bots.rotateWebhookSecret",
		"bots.revealWebhookSecret",
		"pages.get",
		"pages.remove",
		"pages.setVisibility",
		"vault.list",
		"vault.put",
		"vault.remove",
		"vault.reveal",
		"botSecrets.list",
		"botSecrets.put",
		"botSecrets.remove",
		"agentSecrets.put",
		"agentSecrets.remove",
		"mcp.servers.list",
		"mcp.servers.agents",
		"mcp.servers.remove",
		"mcp.oauth.disconnect",
		"models.credentials",
		"voice.credentials",
		"voice.voices",
		"me",
		"bootstrap",
		"notifications.registerPush",
		"notifications.registerCallPush",
		"memory.disconnectProvider",
		"spaceSettings.setOverride",
	}
}
