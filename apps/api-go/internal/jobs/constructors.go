package jobs

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"strings"
	"time"
)

// This file is packages/adapter-kit/src/background-jobs.ts, one function per
// constructor, with the same names, keys, payload fields and attempt limits. A
// field TypeScript omits when it is empty is omitted here too. The job-row
// differential (tools/wq1-proof.mts) enqueues each through the TypeScript
// publisher and through these and compares the rows.

const (
	// HistoryCompactMaxAttempts is HISTORY_COMPACT_MAX_ATTEMPTS.
	HistoryCompactMaxAttempts = 4
	// MessagingSendMaxAttempts is MESSAGING_SEND_MAX_ATTEMPTS.
	MessagingSendMaxAttempts = 5
	// ConnectionCleanupMaxAttempts is CONNECTION_CLEANUP_MAX_ATTEMPTS.
	ConnectionCleanupMaxAttempts = 125
	// MachineCleanupMaxAttempts is MACHINE_CLEANUP_MAX_ATTEMPTS.
	MachineCleanupMaxAttempts = 20
)

// jsKey is `JSON.stringify(values)` as JavaScript writes it, for the keys that
// embed a list: Go's encoder escapes <, > and & and the separators U+2028/9,
// which JavaScript does not.
func jsKey(values ...any) string {
	var buffer bytes.Buffer
	encoder := json.NewEncoder(&buffer)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(values); err != nil {
		panic("jobs: key values are not JSON: " + err.Error())
	}
	out := strings.TrimSuffix(buffer.String(), "\n")
	out = strings.ReplaceAll(out, `\u2028`, "\u2028")
	return strings.ReplaceAll(out, `\u2029`, "\u2029")
}

// RunJobKey is runJobKey.
func RunJobKey(runID string) string { return "run:" + runID }

// RunContinue is runContinueJob. It is a constructor only: a transaction
// refuses run.continue (the run publisher in internal/runs starts runs).
func RunContinue(runID string) Job {
	return Job{Name: "run.continue", Payload: map[string]any{"runId": runID}, ReplaceKey: RunJobKey(runID)}
}

// RoutineRetry is routineRetryJob.
func RoutineRetry(runID string, availableAt time.Time) Job {
	return Job{
		Name: "routine.retry", Payload: map[string]any{"runId": runID},
		RunAt: availableAt, ReplaceKey: "routine.retry:" + runID,
	}
}

// ComputerSleepJobKey is computerSleepJobKey.
func ComputerSleepJobKey(computerID string) string { return "computer.sleep:" + computerID }

// ComputerSleep is computerSleepJob.
func ComputerSleep(computerID string, availableAt time.Time) Job {
	return Job{
		Name: "computer.sleep", Payload: map[string]any{"computerId": computerID},
		RunAt: availableAt, ReplaceKey: ComputerSleepJobKey(computerID),
	}
}

// ComputerControlExpireJobKey is computerControlExpireJobKey; an empty leaseID
// gives the key without a lease.
func ComputerControlExpireJobKey(computerID, leaseID string) string {
	if leaseID == "" {
		return "computer.control-expire:" + computerID
	}
	return "computer.control-expire:" + computerID + ":" + leaseID
}

// ComputerControlExpire is computerControlExpireJob.
func ComputerControlExpire(computerID, leaseID string, availableAt time.Time) Job {
	return Job{
		Name: "computer.control-expire", Payload: map[string]any{"computerId": computerID, "leaseId": leaseID},
		RunAt: availableAt, ReplaceKey: ComputerControlExpireJobKey(computerID, leaseID),
	}
}

// ComputerUpdate is the inline job in computers/computer-update.ts: one queued
// computer update.
func ComputerUpdate(updateID string) Job {
	return Job{
		Name: "computer.update", Payload: map[string]any{"updateId": updateID},
		ReplaceKey: "computer.update:" + updateID,
	}
}

// SkillTeachingExpireJobKey is skillTeachingExpireJobKey.
func SkillTeachingExpireJobKey(skillID string) string { return "skill.teaching-expire:" + skillID }

// SkillTeachingExpire is skillTeachingExpireJob.
func SkillTeachingExpire(skillID string, availableAt time.Time) Job {
	return Job{
		Name: "skill.teaching-expire", Payload: map[string]any{"skillId": skillID},
		RunAt: availableAt, ReplaceKey: SkillTeachingExpireJobKey(skillID),
	}
}

// RunForgetSecretsJobKey is the key runForgetSecretsJob uses.
func RunForgetSecretsJobKey(runID string) string { return "run.forget-secrets:" + runID }

// RunForgetSecrets is runForgetSecretsJob: keyed to the run, so each new pause
// moves the one pending cleanup.
func RunForgetSecrets(runID string, availableAt time.Time) Job {
	return Job{
		Name: "run.forget-secrets", Payload: map[string]any{"runId": runID},
		RunAt: availableAt, ReplaceKey: RunForgetSecretsJobKey(runID),
	}
}

// CallExpire is callExpireJob.
func CallExpire(threadID, callID string, availableAt time.Time) Job {
	return Job{
		Name: "call.expire", Payload: map[string]any{"threadId": threadID, "callId": callID},
		RunAt: availableAt, ReplaceKey: "call.expire:" + callID,
	}
}

// HistoryCompactJobKey is historyCompactJobKey.
func HistoryCompactJobKey(threadID string) string { return "history.compact:" + threadID }

// HistoryCompact is historyCompactJob; an empty userID leaves the field out.
func HistoryCompact(threadID, userID string) Job {
	payload := map[string]any{"threadId": threadID}
	if userID != "" {
		payload["userId"] = userID
	}
	return Job{
		Name: "history.compact", Payload: payload,
		ReplaceKey: HistoryCompactJobKey(threadID), MaxAttempts: HistoryCompactMaxAttempts,
	}
}

// MessagingSendJobKey is messagingSendJobKey.
func MessagingSendJobKey(outboundID string) string { return "messaging.send:" + outboundID }

// MessagingSend is messagingSendJob.
func MessagingSend(outboundID string, availableAt time.Time) Job {
	return Job{
		Name: "messaging.send", Payload: map[string]any{"outboundId": outboundID},
		RunAt: availableAt, ReplaceKey: MessagingSendJobKey(outboundID), MaxAttempts: MessagingSendMaxAttempts,
	}
}

// MessagingReplyJobKey is messagingReplyJobKey.
func MessagingReplyJobKey(runID string) string { return "messaging.reply:" + runID }

// MessagingReply is messagingReplyJob; a zero availableAt runs it now.
func MessagingReply(runID string, availableAt time.Time) Job {
	return Job{
		Name: "messaging.reply", Payload: map[string]any{"runId": runID},
		ReplaceKey: MessagingReplyJobKey(runID), RunAt: availableAt,
	}
}

// TeamChatEngageJobKey is teamChatEngageJobKey.
func TeamChatEngageJobKey(externalMessageID string) string {
	return "team_chat.engage:" + externalMessageID
}

// TeamChatEngage is teamChatEngageJob.
func TeamChatEngage(externalMessageID string, availableAt time.Time) Job {
	return Job{
		Name: "team_chat.engage", Payload: map[string]any{"externalMessageId": externalMessageID},
		RunAt: availableAt, ReplaceKey: TeamChatEngageJobKey(externalMessageID),
	}
}

// TeamChatAmbient is teamChatAmbientJob: the key doubles as the queue name, so
// two decisions for one conversation never run at once.
func TeamChatAmbient(conversationID string, availableAt time.Time) Job {
	name := "team_chat.ambient:" + conversationID
	return Job{
		Name: "team_chat.ambient", Payload: map[string]any{"conversationId": conversationID},
		RunAt: availableAt, ReplaceKey: name, QueueName: name,
	}
}

// NeedsYouTriageJobKey is needsYouTriageJobKey.
func NeedsYouTriageJobKey(ticketID string) string { return "needs-you-triage:" + ticketID }

// NeedsYouTriage is needsYouTriageJob.
func NeedsYouTriage(spaceID, ticketID string, availableAt time.Time) Job {
	return Job{
		Name: "ticket.needs-you-triage", Payload: map[string]any{"spaceId": spaceID, "ticketId": ticketID},
		RunAt: availableAt, ReplaceKey: NeedsYouTriageJobKey(ticketID), MaxAttempts: 3,
	}
}

// MemoryPurgeHistory is the payload of memory.purge-history.
type MemoryPurgeHistory struct {
	SpaceID            string
	UserID             string
	BotID              string
	ThreadID           string
	Generations        []int
	ConnectionIdentity string
}

// MemoryPurgeHistoryJob is memoryPurgeHistoryJob.
func MemoryPurgeHistoryJob(purge MemoryPurgeHistory) Job {
	return Job{
		Name: "memory.purge-history",
		Payload: map[string]any{
			"spaceId": purge.SpaceID, "userId": purge.UserID, "botId": purge.BotID,
			"threadId": purge.ThreadID, "generations": purge.Generations,
			"connectionIdentity": purge.ConnectionIdentity,
		},
		ReplaceKey:  "memory.purge-history:" + jsKey(purge.SpaceID, purge.BotID, purge.ThreadID, purge.Generations, purge.ConnectionIdentity),
		MaxAttempts: 12,
	}
}

// ConnectionCleanup is the payload of connection.cleanup; an empty Ref is absent.
type ConnectionCleanup struct {
	SpaceID     string
	UserID      string
	ConnectorID string
	Provider    string
	Ref         string
}

// ConnectionCleanupJobKey is connectionCleanupJobKey.
func ConnectionCleanupJobKey(cleanup ConnectionCleanup) string {
	var ref any
	if cleanup.Ref != "" {
		ref = cleanup.Ref
	}
	return "connection.cleanup:" + jsKey(cleanup.SpaceID, cleanup.UserID, cleanup.ConnectorID, cleanup.Provider, ref)
}

// ConnectionCleanupJob is connectionCleanupJob; a zero availableAt runs it now.
func ConnectionCleanupJob(cleanup ConnectionCleanup, availableAt time.Time) Job {
	payload := map[string]any{
		"spaceId": cleanup.SpaceID, "userId": cleanup.UserID,
		"connectorId": cleanup.ConnectorID, "provider": cleanup.Provider,
	}
	if cleanup.Ref != "" {
		payload["ref"] = cleanup.Ref
	}
	return Job{
		Name: "connection.cleanup", Payload: payload, RunAt: availableAt,
		ReplaceKey: ConnectionCleanupJobKey(cleanup), MaxAttempts: ConnectionCleanupMaxAttempts,
	}
}

// MachineCleanupJobKey is machineCleanupJobKey.
func MachineCleanupJobKey(provider, machineID string) string {
	return "computer.machine-cleanup:" + jsKey(provider, machineID)
}

// MachineCleanupJob is machineCleanupJob for an UnreferencedMachine; an empty
// homeKey is absent.
func MachineCleanupJob(provider, machineID, homeKey string, availableAt time.Time) Job {
	payload := map[string]any{"provider": provider, "machineId": machineID}
	if homeKey != "" {
		payload["homeKey"] = homeKey
	}
	return Job{
		Name: "computer.machine-cleanup", Payload: payload, RunAt: availableAt,
		ReplaceKey: MachineCleanupJobKey(provider, machineID), MaxAttempts: MachineCleanupMaxAttempts,
	}
}

// RetainTurnSource is the `source` of a pending memory retain.
type RetainTurnSource struct {
	SpaceID  string
	UserID   string
	BotID    string
	ThreadID string
}

// RetainTurnPending is the `pending` state of a memory.retain-turn job.
type RetainTurnPending struct {
	Token              string // optional
	Unconfirmed        bool
	Generation         int
	Checks             int
	ConnectionIdentity string
	Source             RetainTurnSource
}

// MemoryRetainTurnRecoveryJobKey is memoryRetainTurnRecoveryJobKey.
func MemoryRetainTurnRecoveryJobKey(runID string) string {
	return "memory.retain-turn:" + runID + ":recover"
}

// MemoryRetainTurn is memoryRetainTurnJob; empty messageIDs, a nil pending and a
// zero availableAt are left out.
func MemoryRetainTurn(runID string, messageIDs []string, pending *RetainTurnPending, availableAt time.Time) Job {
	payload := map[string]any{"runId": runID}
	if len(messageIDs) > 0 {
		payload["messageIds"] = messageIDs
	}
	key := "memory.retain-turn:" + runID
	if pending != nil {
		state := map[string]any{
			"generation": pending.Generation, "checks": pending.Checks,
			"connectionIdentity": pending.ConnectionIdentity,
			"source": map[string]any{
				"spaceId": pending.Source.SpaceID, "userId": pending.Source.UserID,
				"botId": pending.Source.BotID, "threadId": pending.Source.ThreadID,
			},
		}
		if pending.Token != "" {
			state["token"] = pending.Token
		}
		if pending.Unconfirmed {
			state["unconfirmed"] = true
			key = MemoryRetainTurnRecoveryJobKey(runID)
		} else {
			key += ":settle"
		}
		payload["pending"] = state
	}
	return Job{Name: "memory.retain-turn", Payload: payload, ReplaceKey: key, RunAt: availableAt, MaxAttempts: 4}
}

// TaskDetect is taskDetectJob: keyed to the completed run.
func TaskDetect(runID string, messageIDs []string) Job {
	payload := map[string]any{"runId": runID}
	if len(messageIDs) > 0 {
		payload["messageIds"] = messageIDs
	}
	return Job{Name: "task.detect", Payload: payload, ReplaceKey: "task.detect:" + runID, MaxAttempts: 3}
}

// PushReceipt is pushReceiptJob: it has no key, so each ticket is its own job.
func PushReceipt(userID, ticketID, tokenDigest string, availableAt time.Time) Job {
	return Job{
		Name:    "push.receipt",
		Payload: map[string]any{"userId": userID, "ticketId": ticketID, "tokenDigest": tokenDigest},
		RunAt:   availableAt, MaxAttempts: 8,
	}
}

// CloudAgentPollJobKey is cloudAgentPollJobKey.
func CloudAgentPollJobKey(agentID string) string { return "cloud_agent.poll:" + agentID }

// CloudAgentPoll is cloudAgentPollJob; a zero availableAt runs it now.
func CloudAgentPoll(agentID string, availableAt time.Time) Job {
	return Job{
		Name: "cloud_agent.poll", Payload: map[string]any{"agentId": agentID},
		ReplaceKey: CloudAgentPollJobKey(agentID), RunAt: availableAt,
	}
}

// PurchasePoll is purchasePollJob.
func PurchasePoll(purchaseID string, availableAt time.Time) Job {
	return Job{
		Name: "purchase.poll", Payload: map[string]any{"purchaseId": purchaseID},
		ReplaceKey: "purchase.poll:" + purchaseID, RunAt: availableAt,
	}
}

// MediaPoll is mediaPollJob.
func MediaPoll(jobID string, availableAt time.Time) Job {
	return Job{
		Name: "media.poll", Payload: map[string]any{"jobId": jobID},
		ReplaceKey: "media.poll:" + jobID, RunAt: availableAt,
	}
}

// SecretCleanupJobKey is secretCleanupJobKey: keyed by a digest, so the queue's
// own key never carries the reference.
func SecretCleanupJobKey(ref string) string {
	digest := sha256.Sum256([]byte(ref))
	return "secret.cleanup:" + hex.EncodeToString(digest[:])
}

// SecretCleanup is secretCleanupJob; a zero availableAt runs it now.
func SecretCleanup(kind, recordID, ref string, availableAt time.Time) Job {
	return Job{
		Name:    "secret.cleanup",
		Payload: map[string]any{"kind": kind, "recordId": recordID, "ref": ref},
		RunAt:   availableAt, ReplaceKey: SecretCleanupJobKey(ref), MaxAttempts: 20,
	}
}
