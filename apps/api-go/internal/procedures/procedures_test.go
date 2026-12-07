package procedures

import (
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
)

// The registry is the list of procedures the gateway can serve locally; a
// dropped entry would silently fall back to "not implemented" once routed.
func TestRegistryHasTheServedProceduresAndNotTrust(t *testing.T) {
	seen := map[string]bool{}
	for _, procedure := range All(nil, shared.Deployment{WebOrigin: "https://app.example.test"}) {
		if seen[procedure.Name] {
			t.Errorf("duplicate procedure %s", procedure.Name)
		}
		seen[procedure.Name] = true
		if procedure.Serve == nil && (procedure.Stream == nil || procedure.Stream.Follow == nil || procedure.Stream.Frame == nil) {
			t.Errorf("%s has no handler", procedure.Name)
		}
		if procedure.Serve != nil && procedure.Stream != nil {
			t.Errorf("%s is both a call and a stream", procedure.Name)
		}
	}
	for _, name := range []string{
		"health",
		"availability.items", "availability.set", "availability.chooseForSpace",
		"trustedLinkSites.list", "trustedLinkSites.trust", "trustedLinkSites.remove",
		"spaceSettings.setOverride", "memory.disconnectProvider", "accessGrants.list", "accessGrants.create", "accessGrants.revoke",
		"capabilities.sourcePresets", "memory.providers", "deployment.get", "deployment.update",
		"integrationSetup.save", "security.events", "updater.status", "updater.check", "updater.apply",
		"computer.releaseInterrupted",
		"spendingLimit.payments", "spendingLimit.get", "botSections.list", "pages.list",
		"spendingLimit.set",
		"threads.head", "threads.get", "threads.helperGet", "threads.messages", "threads.markRead", "threads.markUnread", "threads.snooze", "externalConversations.updatePolicy",
		"scratchpad.list", "scratchpad.create", "scratchpad.update", "scratchpad.remove",
		"approvalRules.list", "approvalRules.set", "approvalRules.remove", "spaceSettings.overrides",
		"messaging.status", "messaging.installations.list", "messaging.link.start", "messaging.identities.setBot", "messaging.identities.unlink", "messaging.channels.list",
		"messaging.channels.respond", "messaging.channels.leave", "messaging.connections.list", "messaging.connections.revoke", "botSections.create", "botSections.update", "botSections.remove",
		"connections.list", "connections.rename", "capabilities.list",
		"usage.list", "usage.summary", "usage.breakdown", "computer.updates",
		"mcp.assignments.all", "mcp.assignments.list", "models.backups", "models.credentials",
		"spaces.rename", "spaces.members.list", "spaces.members.add",
		"spaces.invites.preview", "spaces.invites.accept", "spaces.invites.cancel",
		"organizations.list", "organizations.rename", "organizations.members.list",
		"organizations.invitations.preview",
		"models.rename", "pages.get", "pages.rename", "pages.pin", "pages.remove", "pages.setVisibility",
		"marketplace.submissions", "integrationSetup.get", "artifacts.list", "artifacts.listSpace", "artifacts.listVersions",
		"artifacts.create", "artifacts.get", "artifacts.getById", "artifacts.remove",
		"files.list", "files.get", "files.folderTree", "files.changes",
		"files.createFolder", "files.renameFolder", "files.moveFolder", "files.trashFolder", "files.restoreFolder", "files.deleteFolder",
		"files.rename", "files.update", "files.move", "files.trash", "files.restore", "files.deletePermanent", "files.emptyTrash",
		"bots.rotateWebhookSecret", "bots.revealWebhookSecret",
		"memory.roamer", "memory.setRoamer", "memory.systemPrompt", "memory.setSystemPrompt",
		"memory.list", "memory.budget", "memory.update", "memory.remove", "memory.exportMarkdown",
		"routines.list", "routines.listForMentions", "routines.history", "routines.setPrepare",
		"routines.commands", "routines.testRun",
		"onboarding.promptFocus", "onboarding.dismissFocus", "onboarding.start", "computer.commands",
		"tickets.list", "tickets.create", "tickets.update", "tickets.move", "tickets.comment",
		"bots.templates", "skills.list", "agentSecrets.list", "audit.events", "vault.activity",
		"vault.list", "botSecrets.list", "mcp.servers.list",
		"computer.dismissUpdate", "computer.dismissDiskWarning",
		"boards.list", "boards.get", "boards.rename",
		"tickets.get", "tickets.comments", "boards.subscribe",
		"threads.subscribe", "threads.helperSubscribe",
		"notifications.subscribe", "notifications.subscribeCalls",
		"bots.list", "bots.listArchived", "bots.get", "groups.list", "groups.get", "groups.listArchived",
		"notifications.registerPush", "notifications.registerCallPush", "notifications.unregisterPush",
	} {
		if !seen[name] {
			t.Errorf("missing %s", name)
		}
	}
	// autoReview.get is served (the checker's availability is the environment's configuration and
	// the member's own rows); autoReview.set writes the preference and answers the same settings,
	// declining with the write rolled back when the settings are TypeScript's.
	for _, name := range []string{"autoReview.get", "autoReview.set", "preferences.adoptTimezone",
		"notifications.declineIncomingCall", "paymentWallet.status", "paymentWallet.disconnect"} {
		if !seen[name] {
			t.Errorf("missing %s", name)
		}
	}
	// The rest of threads read or write encrypted messages and events, or start runs; threads.get,
	// threads.messages, threads.subscribe and threads.helperSubscribe are served.
	for _, name := range []string{"threads.send", "threads.followUp", "threads.stop", "threads.clear"} {
		if seen[name] {
			t.Errorf("%s must not be served locally", name)
		}
	}
	// installations.start|complete|remove need Slack's OAuth exchange and the credential store;
	// connections.respond writes the outbox. status and installations.list read deployment
	// configuration from this unit's own environment, the same variables TypeScript's API reads.
	for _, name := range []string{"messaging.installations.start",
		"messaging.installations.complete", "messaging.installations.remove", "messaging.connections.respond"} {
		if seen[name] {
			t.Errorf("%s must not be served locally", name)
		}
	}
	// create seeds an encrypted memory document; remove, the departures and account deletion
	// run teardown; invites.create and organizations.invitations.create send email;
	// members.remove and invitations.accept hand Spaces over or sync billing seats. setRole and
	// invitations.cancel are served: their organization signal is internal/effects.
	for _, name := range []string{"spaces.create", "spaces.remove", "spaces.members.remove", "spaces.members.leave",
		"spaces.invites.create", "organizations.create", "organizations.remove",
		"organizations.members.remove", "organizations.invitations.create",
		"organizations.invitations.accept"} {
		if seen[name] {
			t.Errorf("%s must not be served locally", name)
		}
	}
}

// organizations.members.list builds invitation links from WEB_ORIGIN. For an origin the URL joiner does
// not normalise the way WHATWG does, it is left to TypeScript instead of answering a different link.
func TestMembersListIsServedOnlyForAnOriginItCanJoin(t *testing.T) {
	names := func(deployment shared.Deployment) map[string]bool {
		served := map[string]bool{}
		for _, procedure := range All(nil, deployment) {
			served[procedure.Name] = true
		}
		return served
	}
	for _, origin := range []string{"https://app.example.test", "http://127.0.0.1:5173", "https://Example.COM:443"} {
		if !names(shared.Deployment{WebOrigin: origin})["organizations.members.list"] {
			t.Errorf("not served for %q", origin)
		}
	}
	for _, origin := range []string{"", "https://bücher.example", "https://user:pw@example.com", "ftp://example.com", "not a url"} {
		served := names(shared.Deployment{WebOrigin: origin})
		if served["organizations.members.list"] {
			t.Errorf("served for %q", origin)
		}
		if !served["organizations.list"] || !served["spaces.rename"] {
			t.Errorf("the other membership procedures vanished for %q", origin)
		}
	}
}

// Public skips the session and actor resolution entirely. Only the router's unauthenticated
// builder (health) may carry it: an accidental Public on anything else would answer a signed-out
// request without the auth the TypeScript procedure has.
func TestOnlyHealthIsPublic(t *testing.T) {
	public := []string{}
	for _, procedure := range All(nil, shared.Deployment{WebOrigin: "https://app.example.test"}) {
		if procedure.Public {
			public = append(public, procedure.Name)
		}
	}
	if len(public) != 1 || public[0] != "health" {
		t.Fatalf("Public procedures = %v, want only health", public)
	}
}
