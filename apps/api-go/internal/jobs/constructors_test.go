package jobs

import (
	"context"
	"encoding/json"
	"os"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

var at = time.Date(2026, 12, 7, 10, 30, 15, 123_000_000, time.UTC)

// The expected keys, attempt limits and payloads below are read from
// packages/adapter-kit/src/background-jobs.ts. The differential in
// tools/wq1-proof.mts is the check against the real constructors; this table is
// the fast guard that fails first.
func TestConstructorsMatchTheTypeScriptShapes(t *testing.T) {
	cases := []struct {
		name    string
		job     Job
		jobName string
		key     string
		max     int
		queue   string
		payload string
	}{
		{"run.continue", RunContinue("r1"), "run.continue", "run:r1", 0, "", `{"runId":"r1"}`},
		{"routine.wakeup", RoutineWakeup("rt", at), "routine.wakeup", "routine:rt", 0, "", `{"routineId":"rt","scheduledFor":"2026-12-07T10:30:15.123Z"}`},
		{"routine.retry", RoutineRetry("r1", at), "routine.retry", "routine.retry:r1", 0, "", `{"runId":"r1"}`},
		{"computer.update", ComputerUpdate("u1"), "computer.update", "computer.update:u1", 0, "", `{"updateId":"u1"}`},
		{"computer.sleep", ComputerSleep("c1", at), "computer.sleep", "computer.sleep:c1", 0, "", `{"computerId":"c1"}`},
		{"computer.control-expire", ComputerControlExpire("c1", "l1", at), "computer.control-expire", "computer.control-expire:c1:l1", 0, "", `{"computerId":"c1","leaseId":"l1"}`},
		{"skill.teaching-expire", SkillTeachingExpire("s1", at), "skill.teaching-expire", "skill.teaching-expire:s1", 0, "", `{"skillId":"s1"}`},
		{"run.forget-secrets", RunForgetSecrets("r1", at), "run.forget-secrets", "run.forget-secrets:r1", 0, "", `{"runId":"r1"}`},
		{"call.expire", CallExpire("t1", "k1", at), "call.expire", "call.expire:k1", 0, "", `{"callId":"k1","threadId":"t1"}`},
		{"history.compact", HistoryCompact("t1", ""), "history.compact", "history.compact:t1", 4, "", `{"threadId":"t1"}`},
		{"history.compact user", HistoryCompact("t1", "u1"), "history.compact", "history.compact:t1", 4, "", `{"threadId":"t1","userId":"u1"}`},
		{"messaging.send", MessagingSend("o1", at), "messaging.send", "messaging.send:o1", 5, "", `{"outboundId":"o1"}`},
		{"messaging.reply", MessagingReply("r1", time.Time{}), "messaging.reply", "messaging.reply:r1", 0, "", `{"runId":"r1"}`},
		{"team_chat.engage", TeamChatEngage("m1", at), "team_chat.engage", "team_chat.engage:m1", 0, "", `{"externalMessageId":"m1"}`},
		{"team_chat.ambient", TeamChatAmbient("cv", at), "team_chat.ambient", "team_chat.ambient:cv", 0, "team_chat.ambient:cv", `{"conversationId":"cv"}`},
		{"needs-you", NeedsYouTriage("sp", "tk", at), "ticket.needs-you-triage", "needs-you-triage:tk", 3, "", `{"spaceId":"sp","ticketId":"tk"}`},
		{"memory.purge-history", MemoryPurgeHistoryJob(MemoryPurgeHistory{SpaceID: "sp", UserID: "u", BotID: "b", ThreadID: "t", Generations: []int{1, 2}, ConnectionIdentity: "ci"}),
			"memory.purge-history", `memory.purge-history:["sp","b","t",[1,2],"ci"]`, 12, "",
			`{"botId":"b","connectionIdentity":"ci","generations":[1,2],"spaceId":"sp","threadId":"t","userId":"u"}`},
		{"connection.cleanup", ConnectionCleanupJob(ConnectionCleanup{SpaceID: "sp", UserID: "u", ConnectorID: "cn", Provider: "pv"}, time.Time{}),
			"connection.cleanup", `connection.cleanup:["sp","u","cn","pv",null]`, 125, "", `{"connectorId":"cn","provider":"pv","spaceId":"sp","userId":"u"}`},
		{"connection.cleanup ref", ConnectionCleanupJob(ConnectionCleanup{SpaceID: "sp", UserID: "u", ConnectorID: "cn", Provider: "pv", Ref: "rf"}, at),
			"connection.cleanup", `connection.cleanup:["sp","u","cn","pv","rf"]`, 125, "", `{"connectorId":"cn","provider":"pv","ref":"rf","spaceId":"sp","userId":"u"}`},
		{"machine-cleanup", MachineCleanupJob("pv", "m1", "", at), "computer.machine-cleanup", `computer.machine-cleanup:["pv","m1"]`, 20, "", `{"machineId":"m1","provider":"pv"}`},
		{"machine-cleanup home", MachineCleanupJob("pv", "m1", "hk", at), "computer.machine-cleanup", `computer.machine-cleanup:["pv","m1"]`, 20, "", `{"homeKey":"hk","machineId":"m1","provider":"pv"}`},
		{"retain-turn", MemoryRetainTurn("r1", nil, nil, time.Time{}), "memory.retain-turn", "memory.retain-turn:r1", 4, "", `{"runId":"r1"}`},
		{"retain-turn messages", MemoryRetainTurn("r1", []string{"a", "b"}, nil, at), "memory.retain-turn", "memory.retain-turn:r1", 4, "", `{"messageIds":["a","b"],"runId":"r1"}`},
		{"retain-turn settle", MemoryRetainTurn("r1", nil, &RetainTurnPending{Token: "tk", Generation: 2, Checks: 1, ConnectionIdentity: "ci", Source: RetainTurnSource{"sp", "u", "b", "t"}}, at),
			"memory.retain-turn", "memory.retain-turn:r1:settle", 4, "",
			`{"pending":{"checks":1,"connectionIdentity":"ci","generation":2,"source":{"botId":"b","spaceId":"sp","threadId":"t","userId":"u"},"token":"tk"},"runId":"r1"}`},
		{"retain-turn recover", MemoryRetainTurn("r1", nil, &RetainTurnPending{Unconfirmed: true, ConnectionIdentity: "ci", Source: RetainTurnSource{"sp", "u", "b", "t"}}, at),
			"memory.retain-turn", "memory.retain-turn:r1:recover", 4, "",
			`{"pending":{"checks":0,"connectionIdentity":"ci","generation":0,"source":{"botId":"b","spaceId":"sp","threadId":"t","userId":"u"},"unconfirmed":true},"runId":"r1"}`},
		{"task.detect", TaskDetect("r1", []string{"m"}), "task.detect", "task.detect:r1", 3, "", `{"messageIds":["m"],"runId":"r1"}`},
		{"push.receipt", PushReceipt("u", "tk", "dg", at), "push.receipt", "", 8, "", `{"ticketId":"tk","tokenDigest":"dg","userId":"u"}`},
		{"cloud_agent.poll", CloudAgentPoll("a1", time.Time{}), "cloud_agent.poll", "cloud_agent.poll:a1", 0, "", `{"agentId":"a1"}`},
		{"purchase.poll", PurchasePoll("p1", at), "purchase.poll", "purchase.poll:p1", 0, "", `{"purchaseId":"p1"}`},
		{"media.poll", MediaPoll("j1", at), "media.poll", "media.poll:j1", 0, "", `{"jobId":"j1"}`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if tc.job.Name != tc.jobName || tc.job.ReplaceKey != tc.key || tc.job.MaxAttempts != tc.max || tc.job.QueueName != tc.queue {
				t.Fatalf("job = name %q key %q max %d queue %q; want %q %q %d %q",
					tc.job.Name, tc.job.ReplaceKey, tc.job.MaxAttempts, tc.job.QueueName, tc.jobName, tc.key, tc.max, tc.queue)
			}
			body, err := json.Marshal(tc.job.Payload)
			if err != nil || string(body) != tc.payload {
				t.Fatalf("payload = %s (%v), want %s", body, err, tc.payload)
			}
		})
	}
}

func TestSecretCleanupKeyIsThe3ff6c05723bb069d19953340320fa9512f0be584742703e60226ded28bb43861256OfTheReference(t *testing.T) {
	const want = "secret.cleanup:3ff6c05723bb069d19953340320fa9512f0be584742703e60226ded28bb43861"
	if got := SecretCleanupJobKey("ref"); got != want {
		t.Fatalf("key = %q, want %q", got, want)
	}
	job := SecretCleanup("secret_row", "rec", "ref", time.Time{})
	if job.MaxAttempts != 20 || !job.RunAt.IsZero() || job.Name != "secret.cleanup" || job.ReplaceKey != want {
		t.Fatalf("job = %+v", job)
	}
}

func TestComputerControlExpireKeyWithoutALease(t *testing.T) {
	if got := ComputerControlExpireJobKey("c1", ""); got != "computer.control-expire:c1" {
		t.Fatalf("key = %q", got)
	}
}

// JSON.stringify leaves <, >, & and U+2028/9 alone; Go's encoder escapes them,
// and a key that differs would stop the Go and TypeScript sides replacing each
// other's job.
func TestKeysEncodeLikeJSONStringify(t *testing.T) {
	got := MachineCleanupJobKey("a<b>&c", "x\u2028y\"z\\")
	want := "computer.machine-cleanup:[\"a<b>&c\",\"x\u2028y\\\"z\\\\\"]"
	if got != want {
		t.Fatalf("key = %q, want %q", got, want)
	}
}

// pool opens the fixture database, or skips.
func pool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	url := os.Getenv("RAKAZO_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("set RAKAZO_TEST_DATABASE_URL to the fixture database")
	}
	p, err := pgxpool.New(context.Background(), url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(p.Close)
	return p
}

func TestEnqueueInAndManyWriteTheRowsTypeScriptWrites(t *testing.T) {
	p := pool(t)
	ctx := context.Background()
	tx, err := p.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	if err := EnqueueIn(ctx, tx, TeamChatAmbient("conv-1", at)); err != nil {
		t.Fatal(err)
	}
	if err := EnqueueIn(ctx, tx, RunContinue("r1")); err == nil {
		t.Fatal("run.continue must be refused inside a transaction")
	}
	batch := []Job{
		MessagingSend("o1", at),
		TaskDetect("r9", nil),
		MessagingSend("o1", at.Add(time.Hour)), // same key: keeps the first slot, takes the last content
		PushReceipt("u", "tk", "dg", at),
		PushReceipt("u", "tk2", "dg", at), // no key: both stay
	}
	if err := EnqueueManyIn(ctx, tx, batch); err != nil {
		t.Fatal(err)
	}
	if err := EnqueueManyIn(ctx, tx, []Job{RunContinue("r1")}); err == nil {
		t.Fatal("run.continue must be refused in a batch")
	}
	if err := EnqueueManyIn(ctx, tx, nil); err != nil {
		t.Fatalf("an empty batch is a no-op: %v", err)
	}
	var queue, key string
	var maxAttempts int
	var runAt string
	if err := tx.QueryRow(ctx, `select q.queue_name, j.key, j.max_attempts, to_char(j.run_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
		from graphile_worker._private_jobs j join graphile_worker._private_job_queues q on q.id = j.job_queue_id
		where j.key = 'team_chat.ambient:conv-1'`).Scan(&queue, &key, &maxAttempts, &runAt); err != nil {
		t.Fatalf("ambient job: %v", err)
	}
	if queue != "team_chat.ambient:conv-1" || runAt != "2026-12-07T10:30:15.123Z" {
		t.Fatalf("ambient job queue=%q run_at=%q", queue, runAt)
	}
	var sends, receipts int
	var sendRunAt string
	if err := tx.QueryRow(ctx, `select count(*) filter (where k.identifier = 'messaging.send'), count(*) filter (where k.identifier = 'push.receipt'),
		max(to_char(j.run_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')) filter (where k.identifier = 'messaging.send')
		from graphile_worker._private_jobs j join graphile_worker._private_tasks k on k.id = j.task_id
		where j.key = 'messaging.send:o1' or (k.identifier = 'push.receipt' and j.payload::jsonb->>'tokenDigest' = 'dg' and j.payload::jsonb->>'userId' = 'u')`).Scan(&sends, &receipts, &sendRunAt); err != nil {
		t.Fatal(err)
	}
	if sends != 1 || receipts != 2 || sendRunAt != "2026-12-07T11:30:15Z" {
		t.Fatalf("sends=%d receipts=%d sendRunAt=%s; want one send at the later time and two unkeyed receipts", sends, receipts, sendRunAt)
	}
}
