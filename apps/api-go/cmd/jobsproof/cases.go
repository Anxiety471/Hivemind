package main

import (
	"errors"
	"fmt"
	"time"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/graphile"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/jobs"
)

// constructorCase names a TypeScript constructor in packages/adapter-kit/src/background-jobs.ts
// (or the inline job it stands for) and its arguments, by the same field names on both sides.
type constructorCase struct {
	Name string         `json:"name"`
	Args map[string]any `json:"args"`
}

func asReturn(err error, target **graphile.ReturnError) bool { return errors.As(err, target) }

type args map[string]any

func (a args) str(key string) string {
	value, _ := a[key].(string)
	return value
}

func (a args) at(key string) time.Time {
	text := a.str(key)
	if text == "" {
		return time.Time{}
	}
	parsed, err := time.Parse(time.RFC3339Nano, text)
	if err != nil {
		panic(fmt.Sprintf("jobsproof: %s is not a time: %v", key, err))
	}
	return parsed
}

func (a args) strings(key string) []string {
	list, _ := a[key].([]any)
	out := make([]string, 0, len(list))
	for _, item := range list {
		out = append(out, item.(string))
	}
	return out
}

func (a args) ints(key string) []int {
	list, _ := a[key].([]any)
	out := make([]int, 0, len(list))
	for _, item := range list {
		out = append(out, int(item.(float64)))
	}
	return out
}

func (a args) number(key string) int {
	value, _ := a[key].(float64)
	return int(value)
}

func (a args) object(key string) args {
	value, _ := a[key].(map[string]any)
	return args(value)
}

// build is the Go constructor for a case.
func build(one constructorCase) (job jobs.Job, err error) {
	defer func() {
		if recovered := recover(); recovered != nil {
			err = fmt.Errorf("%v", recovered)
		}
	}()
	a := args(one.Args)
	switch one.Name {
	case "runContinueJob":
		return jobs.RunContinue(a.str("runId")), nil
	case "routineWakeupJob":
		return jobs.RoutineWakeup(a.str("routineId"), a.at("scheduledFor")), nil
	case "routineRetryJob":
		return jobs.RoutineRetry(a.str("runId"), a.at("availableAt")), nil
	case "computerUpdateJob":
		return jobs.ComputerUpdate(a.str("updateId")), nil
	case "computerSleepJob":
		return jobs.ComputerSleep(a.str("computerId"), a.at("availableAt")), nil
	case "computerControlExpireJob":
		return jobs.ComputerControlExpire(a.str("computerId"), a.str("leaseId"), a.at("availableAt")), nil
	case "skillTeachingExpireJob":
		return jobs.SkillTeachingExpire(a.str("skillId"), a.at("availableAt")), nil
	case "runForgetSecretsJob":
		return jobs.RunForgetSecrets(a.str("runId"), a.at("availableAt")), nil
	case "callExpireJob":
		return jobs.CallExpire(a.str("threadId"), a.str("callId"), a.at("availableAt")), nil
	case "historyCompactJob":
		return jobs.HistoryCompact(a.str("threadId"), a.str("userId")), nil
	case "messagingSendJob":
		return jobs.MessagingSend(a.str("outboundId"), a.at("availableAt")), nil
	case "messagingReplyJob":
		return jobs.MessagingReply(a.str("runId"), a.at("availableAt")), nil
	case "teamChatEngageJob":
		return jobs.TeamChatEngage(a.str("externalMessageId"), a.at("availableAt")), nil
	case "teamChatAmbientJob":
		return jobs.TeamChatAmbient(a.str("conversationId"), a.at("availableAt")), nil
	case "needsYouTriageJob":
		return jobs.NeedsYouTriage(a.str("spaceId"), a.str("ticketId"), a.at("availableAt")), nil
	case "memoryPurgeHistoryJob":
		return jobs.MemoryPurgeHistoryJob(jobs.MemoryPurgeHistory{
			SpaceID: a.str("spaceId"), UserID: a.str("userId"), BotID: a.str("botId"), ThreadID: a.str("threadId"),
			Generations: a.ints("generations"), ConnectionIdentity: a.str("connectionIdentity"),
		}), nil
	case "connectionCleanupJob":
		p := a.object("payload")
		return jobs.ConnectionCleanupJob(jobs.ConnectionCleanup{
			SpaceID: p.str("spaceId"), UserID: p.str("userId"), ConnectorID: p.str("connectorId"),
			Provider: p.str("provider"), Ref: p.str("ref"),
		}, a.at("availableAt")), nil
	case "machineCleanupJob":
		m := a.object("machine")
		return jobs.MachineCleanupJob(m.str("provider"), m.str("machineId"), m.str("homeKey"), a.at("availableAt")), nil
	case "memoryRetainTurnJob":
		var pending *jobs.RetainTurnPending
		if p := a.object("pending"); p != nil {
			source := p.object("source")
			pending = &jobs.RetainTurnPending{
				Token: p.str("token"), Unconfirmed: p["unconfirmed"] == true,
				Generation: p.number("generation"), Checks: p.number("checks"), ConnectionIdentity: p.str("connectionIdentity"),
				Source: jobs.RetainTurnSource{
					SpaceID: source.str("spaceId"), UserID: source.str("userId"),
					BotID: source.str("botId"), ThreadID: source.str("threadId"),
				},
			}
		}
		return jobs.MemoryRetainTurn(a.str("runId"), a.strings("messageIds"), pending, a.at("availableAt")), nil
	case "taskDetectJob":
		return jobs.TaskDetect(a.str("runId"), a.strings("messageIds")), nil
	case "pushReceiptJob":
		p := a.object("payload")
		return jobs.PushReceipt(p.str("userId"), p.str("ticketId"), p.str("tokenDigest"), a.at("availableAt")), nil
	case "cloudAgentPollJob":
		return jobs.CloudAgentPoll(a.object("payload").str("agentId"), a.at("availableAt")), nil
	case "purchasePollJob":
		return jobs.PurchasePoll(a.str("purchaseId"), a.at("availableAt")), nil
	case "mediaPollJob":
		return jobs.MediaPoll(a.str("jobId"), a.at("availableAt")), nil
	case "secretCleanupJob":
		c := a.object("cleanup")
		return jobs.SecretCleanup(c.str("kind"), c.str("recordId"), c.str("ref"), a.at("availableAt")), nil
	}
	return jobs.Job{}, fmt.Errorf("unknown constructor %q", one.Name)
}
