package integration

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/local"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
)

// Lane W's SQL paths and the way procedures.All hands each procedure the deployment's services,
// run against the fixture database through the registered procedures themselves, so the tests
// reach the production wiring and not only the functions. The contract harness covers the same
// ground against TypeScript but is not part of `go test`.

// noServices is a deployment known to lack object storage, Composio and Pipedream: the only one
// the three procedures answer for.
var noServices = shared.ServicesConfig{ObjectStorageAbsent: true, ComposioAbsent: true, PipedreamAbsent: true}

// serveW runs the registered procedure `name` for `actor`.
func serveW(t *testing.T, database *db.DB, services shared.ServicesConfig, name string, actor db.Actor, body string) (string, *orpc.Error) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	for _, procedure := range procedures.All(database, shared.Deployment{Services: services}) {
		if procedure.Name != name {
			continue
		}
		if !procedure.MayDecline || !procedure.ReadOnly {
			t.Fatalf("%s is registered ReadOnly=%v MayDecline=%v, want both", name, procedure.ReadOnly, procedure.MayDecline)
		}
		out, failure := procedure.Serve(ctx, actor, orpc.Input{Raw: json.RawMessage(body)})
		if failure != nil {
			return "", failure
		}
		encoded, err := json.Marshal(out)
		if err != nil {
			t.Fatal(err)
		}
		return string(encoded), nil
	}
	t.Fatalf("procedure %s is not registered", name)
	return "", nil
}

func addComputerWith(t *testing.T, database *db.DB, id, spaceID, userID, state string, providerRef *string) {
	t.Helper()
	exec(t, database, `INSERT INTO computers (id, "spaceId", "userId", scope, "scopeKey", "homeKey", kind, state, "providerRef", "createdAt", "updatedAt")
		VALUES ($1, $2, $3, 'team', $4, $5, 'fake', $6, $7, now(), now())`, id, spaceID, userID, "scope-"+id, "home-"+id, state, providerRef)
}

type wFixture struct {
	s     seeded
	actor db.Actor
	bots  map[string]string
}

// wSeed is a user with, in Space 1, a bot per computer shape the preview tells apart plus an
// archived bot with a running computer, and in Space 2 a bot with a running computer.
func wSeed(t *testing.T, database *db.DB) wFixture {
	t.Helper()
	s := seed(t, database)
	f := wFixture{s: s, actor: db.Actor{UserID: s.UserID, SpaceID: s.Space1, Email: s.Email, SessionID: s.SessionID}, bots: map[string]string{}}
	ref, empty := "machine-1", ""
	type shape struct {
		key, space, state string
		ref               *string
		computer, archive bool
	}
	for _, c := range []shape{
		{key: "nocomputer", space: s.Space1},
		{key: "stopped", space: s.Space1, state: "stopped", ref: &ref, computer: true},
		{key: "booting", space: s.Space1, state: "booting", ref: &ref, computer: true},
		{key: "runnull", space: s.Space1, state: "running", computer: true},
		{key: "runempty", space: s.Space1, state: "running", ref: &empty, computer: true},
		{key: "running", space: s.Space1, state: "running", ref: &ref, computer: true},
		{key: "archived", space: s.Space1, state: "running", ref: &ref, computer: true, archive: true},
		{key: "otherspace", space: s.Space2, state: "running", ref: &ref, computer: true},
	} {
		id := "wb-" + c.key + "-" + s.UserID
		f.bots[c.key] = id
		var computerID *string
		if c.computer {
			value := "wc-" + c.key + "-" + s.UserID
			computerID = &value
			addComputerWith(t, database, value, c.space, s.UserID, c.state, c.ref)
		}
		var archived *time.Time
		if c.archive {
			archived = archivedAt(t)
		}
		addBotRow(t, database, id, c.space, s.UserID, "W "+c.key, archived, computerID)
	}
	return f
}

func wFailureCode(failure *orpc.Error) string {
	if failure == nil {
		return "<none>"
	}
	return failure.Code
}

func TestLaneWPreviewReadsTheBotsComputer(t *testing.T) {
	database := openTestDB(t)
	f := wSeed(t, database)
	const idle = `{"image":null}`
	for _, c := range []struct {
		name, body, want, code string
	}{
		{"no computer", `{"botId":"` + f.bots["nocomputer"] + `"}`, idle, ""},
		{"stopped", `{"botId":"` + f.bots["stopped"] + `"}`, idle, ""},
		{"booting", `{"botId":"` + f.bots["booting"] + `"}`, idle, ""},
		{"running without a machine", `{"botId":"` + f.bots["runnull"] + `"}`, idle, ""},
		{"running with an empty machine reference", `{"botId":"` + f.bots["runempty"] + `"}`, idle, ""},
		{"idle with a run", `{"botId":"` + f.bots["stopped"] + `","runId":"r1"}`, idle, ""},
		// The sandbox answers these, so they are TypeScript's.
		{"running with a machine", `{"botId":"` + f.bots["running"] + `"}`, "", "DECLINED"},
		{"running with a machine and a run", `{"botId":"` + f.bots["running"] + `","runId":"r1"}`, "", "DECLINED"},
		// getBot: an archived bot, another Space's bot and an unknown bot are not found, and are
		// not handed over even where their computer would be.
		{"archived", `{"botId":"` + f.bots["archived"] + `"}`, "", "NOT_FOUND"},
		{"another Space", `{"botId":"` + f.bots["otherspace"] + `"}`, "", "NOT_FOUND"},
		{"unknown", `{"botId":"nope"}`, "", "NOT_FOUND"},
		{"invalid input", `{"botId":""}`, "", "BAD_REQUEST"},
		{"invalid run", `{"botId":"` + f.bots["stopped"] + `","runId":""}`, "", "BAD_REQUEST"},
	} {
		got, failure := serveW(t, database, noServices, "computer.preview", f.actor, c.body)
		if wFailureCode(failure) != wOrElse(c.code, "<none>") || got != c.want {
			t.Errorf("%s: got (%q, %s), want (%q, %s)", c.name, got, wFailureCode(failure), c.want, wOrElse(c.code, "<none>"))
		}
	}
	// The services take no part in it: the zero value serves the same.
	if got, failure := serveW(t, database, shared.ServicesConfig{}, "computer.preview", f.actor, `{"botId":"`+f.bots["stopped"]+`"}`); failure != nil || got != idle {
		t.Errorf("zero services: (%q, %v)", got, failure)
	}
}

func wOrElse(value, fallback string) string {
	if value == "" {
		return fallback
	}
	return value
}

func TestLaneWHomeVersionsAnswersAnEmptyListWithoutObjectStorage(t *testing.T) {
	database := openTestDB(t)
	f := wSeed(t, database)
	for _, key := range []string{"nocomputer", "stopped", "running"} {
		got, failure := serveW(t, database, noServices, "computer.homeVersions", f.actor, `{"botId":"`+f.bots[key]+`"}`)
		if failure != nil || got != "[]" {
			t.Errorf("%s: (%q, %v), want []", key, got, failure)
		}
	}
	for _, c := range []struct{ name, body, code string }{
		{"archived", `{"botId":"` + f.bots["archived"] + `"}`, "NOT_FOUND"},
		{"another Space", `{"botId":"` + f.bots["otherspace"] + `"}`, "NOT_FOUND"},
		{"unknown", `{"botId":"nope"}`, "NOT_FOUND"},
		{"invalid", `{}`, "BAD_REQUEST"},
	} {
		if got, failure := serveW(t, database, noServices, "computer.homeVersions", f.actor, c.body); wFailureCode(failure) != c.code || got != "" {
			t.Errorf("%s: (%q, %s), want %s", c.name, got, wFailureCode(failure), c.code)
		}
	}
}

// With object storage the answer is the home store's list, so the call is handed over unread:
// for a bot that exists, one that does not, and a body that is not valid.
func TestLaneWHomeVersionsDeclinesWhenObjectStorageMayBeConfigured(t *testing.T) {
	database := openTestDB(t)
	f := wSeed(t, database)
	for name, services := range map[string]shared.ServicesConfig{
		"object storage configured": {ComposioAbsent: true, PipedreamAbsent: true},
		"zero value":                {},
	} {
		for _, body := range []string{`{"botId":"` + f.bots["stopped"] + `"}`, `{"botId":"nope"}`, `{}`, `null`} {
			if got, failure := serveW(t, database, services, "computer.homeVersions", f.actor, body); failure != local.ErrDecline || got != "" {
				t.Errorf("%s %s: (%q, %s), want a decline", name, body, got, wFailureCode(failure))
			}
		}
	}
}

// providerRow stores an integration_provider_configs row and removes every such row afterwards:
// the table belongs to no user, so a row left behind would reach other tests.
func providerRows(t *testing.T, database *db.DB, ids ...string) {
	t.Helper()
	clear := func() {
		exec(t, database, `DELETE FROM integration_provider_configs WHERE id IN ('composio', 'pipedream', 'lane-w-other')`)
	}
	clear()
	t.Cleanup(clear)
	for _, id := range ids {
		exec(t, database, `INSERT INTO integration_provider_configs (id, ciphertext, "updatedAt") VALUES ($1, 'sealed', now())`, id)
	}
}

func TestLaneWCatalogIsEmptyWithoutAProvider(t *testing.T) {
	database := openTestDB(t)
	f := wSeed(t, database)
	providerRows(t, database)
	for _, body := range []string{`{}`, `{"query":"mail"}`, `{"connectorId":"composio"}`, `{"query":"x","connectorId":"pipedream"}`} {
		if got, failure := serveW(t, database, noServices, "connections.catalog", f.actor, body); failure != nil || got != "[]" {
			t.Errorf("%s: (%q, %v), want []", body, got, failure)
		}
	}
	// The input is parsed on the way: a refusal is Go's own zod answer, not an empty list.
	for _, body := range []string{`{"query":1}`, `{"connectorId":null}`, `null`, ``} {
		if got, failure := serveW(t, database, noServices, "connections.catalog", f.actor, body); wFailureCode(failure) != "BAD_REQUEST" || got != "" {
			t.Errorf("%q: (%q, %s), want BAD_REQUEST", body, got, wFailureCode(failure))
		}
	}
	// A row of an id that is no provider configures nothing.
	providerRows(t, database, "lane-w-other")
	if got, failure := serveW(t, database, noServices, "connections.catalog", f.actor, `{}`); failure != nil || got != "[]" {
		t.Errorf("a row of another id: (%q, %v), want []", got, failure)
	}
}

// A stored row for either provider hands the call to TypeScript, which loads its credentials and
// asks the provider; the zero value and either environment flag do too, whatever the row table holds.
func TestLaneWCatalogDeclinesWhenAProviderMayBeConfigured(t *testing.T) {
	database := openTestDB(t)
	f := wSeed(t, database)
	for _, rows := range [][]string{{"composio"}, {"pipedream"}, {"composio", "pipedream"}} {
		providerRows(t, database, rows...)
		for _, body := range []string{`{}`, `{"query":"x"}`, `{"connectorId":"pipedream"}`} {
			if got, failure := serveW(t, database, noServices, "connections.catalog", f.actor, body); failure != local.ErrDecline || got != "" {
				t.Errorf("rows %v %s: (%q, %s), want a decline", rows, body, got, wFailureCode(failure))
			}
		}
		// The input is read first: an invalid one is Go's refusal even where the answer would be declined.
		if got, failure := serveW(t, database, noServices, "connections.catalog", f.actor, `{"query":1}`); wFailureCode(failure) != "BAD_REQUEST" || got != "" {
			t.Errorf("rows %v, invalid input: (%q, %s), want BAD_REQUEST", rows, got, wFailureCode(failure))
		}
	}
	providerRows(t, database)
	for name, services := range map[string]shared.ServicesConfig{
		"composio configured":   {ObjectStorageAbsent: true, PipedreamAbsent: true},
		"pipedream configured":  {ObjectStorageAbsent: true, ComposioAbsent: true},
		"both configured":       {ObjectStorageAbsent: true},
		"zero value":            {},
		"object storage absent": {ObjectStorageAbsent: true},
		"composio absent only":  {ComposioAbsent: true},
	} {
		for _, body := range []string{`{}`, `{"query":1}`, `null`} {
			if got, failure := serveW(t, database, services, "connections.catalog", f.actor, body); failure != local.ErrDecline || got != "" {
				t.Errorf("%s %s: (%q, %s), want a decline", name, body, got, wFailureCode(failure))
			}
		}
	}
}
