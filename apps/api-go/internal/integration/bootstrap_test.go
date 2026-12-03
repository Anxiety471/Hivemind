package integration

import (
	"context"
	"encoding/json"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/local"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/bootstrap"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
)

type bootstrapFixture struct {
	s                      seeded
	actor                  db.Actor
	bot1, bot2, otherBot   string
	routine                string
	group, otherGroup      string
	archivedGroup          string
	groupBotA, groupBotB   string
	otherGroupA, otherGrpB string
}

// bootstrapSeed is a user with two open bots in Space 1 (one with a routine), one in Space 2, a
// group in Space 1 and one in Space 2.
func bootstrapSeed(t *testing.T, database *db.DB) bootstrapFixture {
	t.Helper()
	s := seed(t, database)
	f := bootstrapFixture{
		s: s, actor: db.Actor{UserID: s.UserID, SpaceID: s.Space1, Email: s.Email, SessionID: s.SessionID},
		bot1: "bb1-" + s.UserID, bot2: "bb2-" + s.UserID, otherBot: "bo-" + s.UserID, routine: "br-" + s.UserID,
		group: "bg-" + s.UserID, otherGroup: "bgo-" + s.UserID,
		groupBotA: "bga-" + s.UserID, groupBotB: "bgb-" + s.UserID,
		otherGroupA: "bgoa-" + s.UserID, otherGrpB: "bgob-" + s.UserID,
	}
	for _, bot := range []struct{ id, space string }{
		{f.bot1, s.Space1}, {f.bot2, s.Space1}, {f.otherBot, s.Space2},
		{f.groupBotA, s.Space1}, {f.groupBotB, s.Space1}, {f.otherGroupA, s.Space2}, {f.otherGrpB, s.Space2},
	} {
		addBotRow(t, database, bot.id, bot.space, s.UserID, "Bot "+bot.id, nil, nil)
		id := bot.id
		addThread(t, database, "th-"+bot.id, bot.space, s.UserID, &id, nil, 1)
	}
	addRoutineRow(t, database, f.routine, s.Space1, f.bot1, s.UserID, []string{"0 9 * * *"}, true, false, nil)
	addGroupRow(t, database, f.group, s.Space1, s.UserID, "Group", nil)
	addGroupMemberRow(t, database, "m1-"+f.group, f.group, f.groupBotA, time.Now())
	addGroupMemberRow(t, database, "m2-"+f.group, f.group, f.groupBotB, time.Now())
	groupID := f.group
	addThread(t, database, "th-"+f.group, s.Space1, s.UserID, nil, &groupID, 1)
	addGroupRow(t, database, f.otherGroup, s.Space2, s.UserID, "Other", nil)
	otherGroupID := f.otherGroup
	addThread(t, database, "th-"+f.otherGroup, s.Space2, s.UserID, nil, &otherGroupID, 1)
	addGroupMemberRow(t, database, "m1-"+f.otherGroup, f.otherGroup, f.otherGroupA, time.Now())
	addGroupMemberRow(t, database, "m2-"+f.otherGroup, f.otherGroup, f.otherGrpB, time.Now())
	return f
}

func runBootstrap(t *testing.T, database *db.DB, deployment shared.Deployment, actor db.Actor, body string) (map[string]any, *orpc.Error) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	out, failure := bootstrap.Bootstrap(ctx, database, &deployment, actor, orpc.Input{Raw: json.RawMessage(body)})
	if failure != nil {
		return nil, failure
	}
	encoded, err := json.Marshal(out)
	if err != nil {
		t.Fatal(err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(encoded, &decoded); err != nil {
		t.Fatal(err)
	}
	return decoded, nil
}

// A bootstrap never holds more than one pooled connection, because the process has four and a
// fan-out (TypeScript's Promise.all) would take them all. On a one-connection pool a bootstrap that
// held a second connection while it held the first would wait for itself until the deadline.
func TestBootstrapNeedsOnlyOnePooledConnection(t *testing.T) {
	database := openTestDB(t)
	f := bootstrapSeed(t, database)
	single, err := database.NewPool(context.Background(), 1, "bootstrap-one-connection")
	if err != nil {
		t.Fatal(err)
	}
	defer single.Close()

	var peak atomic.Int32
	stop := make(chan struct{})
	var sampler sync.WaitGroup
	sampler.Add(1)
	go func() {
		defer sampler.Done()
		for {
			if in := single.Pool.Stat().AcquiredConns(); in > peak.Load() {
				peak.Store(in)
			}
			select {
			case <-stop:
				return
			case <-time.After(200 * time.Microsecond):
			}
		}
	}()
	for _, body := range []string{`{}`, `{"botId":"` + f.bot2 + `"}`, `{"botId":"` + f.otherBot + `","groupId":"` + f.otherGroup + `"}`} {
		decoded, failure := runBootstrap(t, single, shared.Deployment{}, f.actor, body)
		if failure != nil {
			t.Fatalf("bootstrap %s on a one-connection pool = %+v", body, failure)
		}
		if decoded["thread"] == nil {
			t.Fatalf("bootstrap %s answered no thread", body)
		}
	}
	close(stop)
	sampler.Wait()
	if peak.Load() > 1 {
		t.Fatalf("peak acquired connections = %d, want at most 1", peak.Load())
	}
}

// A deployment whose configuration declines every `me` is handed to TypeScript before anything is
// read: on a closed pool any read would be an error, not the decline.
func TestBootstrapDeclinesBeforeReadingAnything(t *testing.T) {
	database := openTestDB(t)
	closed, err := database.NewPool(context.Background(), 1, "bootstrap-decline")
	if err != nil {
		t.Fatal(err)
	}
	closed.Close()
	for name, deployment := range map[string]shared.Deployment{
		"nav links":     {Me: shared.MeConfig{NavLinksUnknown: true}},
		"billing":       {Me: shared.MeConfig{BillingConfigured: true}},
		"mobile app":    {Me: shared.MeConfig{MobileAppUnknown: true}},
		"drive url":     {Me: shared.MeConfig{DriveURLUnknown: true}},
		"uploads":       {Me: shared.MeConfig{UploadsUnknown: true}},
		"attachments":   {Me: shared.MeConfig{AttachmentsUnknown: true}},
		"host creds":    {Me: shared.MeConfig{DeploymentModelHostCredentialsUnknown: true}},
		"invalid input": {Me: shared.MeConfig{NavLinksUnknown: true}},
	} {
		body := `{}`
		if name == "invalid input" {
			body = `{"botId":5}`
		}
		_, failure := bootstrap.Bootstrap(context.Background(), closed, &deployment, db.Actor{UserID: "u", SpaceID: "s"},
			orpc.Input{Raw: json.RawMessage(body)})
		if failure != local.ErrDecline {
			t.Errorf("%s: failure = %v, want the decline", name, failure)
		}
	}
}

func TestBootstrapSelectsTheBotAndTheOtherSpaces(t *testing.T) {
	database := openTestDB(t)
	f := bootstrapSeed(t, database)
	threadBot := func(decoded map[string]any) any {
		thread, _ := decoded["thread"].(map[string]any)
		return thread["botId"]
	}
	cases := []struct {
		name, body string
		wantBot    any
		botSpace   any
		groupSpace any
		routines   int
	}{
		{name: "requested bot", body: `{"botId":"` + f.bot1 + `"}`, wantBot: f.bot1, routines: 1},
		{name: "second bot has no routine", body: `{"botId":"` + f.bot2 + `"}`, wantBot: f.bot2},
		{name: "bot of another Space", body: `{"botId":"` + f.otherBot + `"}`, botSpace: f.s.Space2},
		{name: "unknown bot", body: `{"botId":"nope"}`},
		{name: "group of another Space", body: `{"groupId":"` + f.otherGroup + `"}`, groupSpace: f.s.Space2},
		{name: "group of this Space", body: `{"groupId":"` + f.group + `"}`},
		{name: "unknown group", body: `{"groupId":"nope"}`},
	}
	for _, c := range cases {
		decoded, failure := runBootstrap(t, database, shared.Deployment{}, f.actor, c.body)
		if failure != nil {
			t.Fatalf("%s: %+v", c.name, failure)
		}
		got := threadBot(decoded)
		if c.wantBot != nil && got != c.wantBot {
			t.Errorf("%s: thread bot = %v, want %v", c.name, got, c.wantBot)
		}
		if c.wantBot == nil && got == nil {
			t.Errorf("%s: no thread, want the first bot's", c.name)
		}
		if decoded["botSpaceId"] != c.botSpace {
			t.Errorf("%s: botSpaceId = %v, want %v", c.name, decoded["botSpaceId"], c.botSpace)
		}
		if decoded["groupSpaceId"] != c.groupSpace {
			t.Errorf("%s: groupSpaceId = %v, want %v", c.name, decoded["groupSpaceId"], c.groupSpace)
		}
		if _, present := decoded["botSpaceId"]; present != (c.botSpace != nil) {
			t.Errorf("%s: botSpaceId present = %v", c.name, present)
		}
		if c.routines > 0 {
			if list, _ := decoded["routines"].([]any); len(list) != c.routines {
				t.Errorf("%s: routines = %v, want %d", c.name, decoded["routines"], c.routines)
			}
		}
	}
}

// An account with nothing open to look at answers a null thread and no routines.
func TestBootstrapWithoutABot(t *testing.T) {
	database := openTestDB(t)
	f := bootstrapSeed(t, database)
	decoded, failure := runBootstrap(t, database, shared.Deployment{}, db.Actor{
		UserID: f.s.UserID, SpaceID: f.s.Space3, Email: f.s.Email, SessionID: f.s.SessionID,
	}, `{}`)
	if failure != nil {
		t.Fatal(failure)
	}
	if thread, present := decoded["thread"]; !present || thread != nil {
		t.Errorf("thread = %v (present %v), want null", thread, present)
	}
	if list, ok := decoded["routines"].([]any); !ok || len(list) != 0 {
		t.Errorf("routines = %v, want []", decoded["routines"])
	}
}
