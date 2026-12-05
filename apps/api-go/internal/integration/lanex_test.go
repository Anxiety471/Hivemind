package integration

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"testing"
	"time"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/local"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
)

// Lane X's autoReview.get against the fixture database, through the registered procedure. The
// scenarios are the ones the shipped TypeScript handler answered when the fixture was generated
// (apps/api-go/tools/x-fixture.mts, checked current by the autoreview package's own tests): each is a
// member's stored state, an input and an environment, and the answer must be byte for byte the
// handler's, or a decline where the handler needed what Go does not have.

const xFixturePath = "../procedures/autoreview/testdata/x-autoreview.json"

type xChoice struct {
	Position     int     `json:"position"`
	Provider     string  `json:"provider"`
	ModelID      string  `json:"modelId"`
	CredentialID *string `json:"credentialId"`
}

type xPref struct {
	Enabled       bool `json:"enabled"`
	SkipApprovals bool `json:"skipApprovals"`
}

type xState struct {
	Overrides   []string  `json:"overrides"`
	AccountRole []xChoice `json:"accountRole"`
	SpaceRole   []xChoice `json:"spaceRole"`
	AccountPref *xPref    `json:"accountPref"`
	SpacePref   *xPref    `json:"spacePref"`
	Credentials []struct {
		ID       string `json:"id"`
		Provider string `json:"provider"`
	} `json:"credentials"`
	Preferences []struct {
		CredentialID string  `json:"credentialId"`
		ModelID      *string `json:"modelId"`
	} `json:"preferences"`
	Credits *struct {
		Mode    *string `json:"mode"`
		Balance int64   `json:"balance"`
	} `json:"credits"`
	Guest bool `json:"guest"`
}

type xConfig struct {
	Checker *struct {
		Provider string `json:"provider"`
		Model    string `json:"model"`
	} `json:"checker"`
	CheckerConfigured bool `json:"checkerConfigured"`
	Deployment        struct {
		Provider   string `json:"provider"`
		Configured bool   `json:"configured"`
	} `json:"deployment"`
}

type xScenario struct {
	Name  string `json:"name"`
	Env   string `json:"env"`
	Input *struct {
		Scope *string `json:"scope"`
	} `json:"input"`
	State  json.RawMessage `json:"state"`
	Answer string          `json:"answer"`
	Output json.RawMessage `json:"output"`
	Error  *struct {
		Code   string `json:"code"`
		Status int    `json:"status"`
	} `json:"error"`
}

// xBody is the request body the scenario's input stands for: the harness's `undefined` is no body.
func (s xScenario) body(t *testing.T) string {
	t.Helper()
	if s.Input == nil {
		return ""
	}
	input := map[string]any{}
	if s.Input.Scope != nil {
		input["scope"] = *s.Input.Scope
	}
	encoded, err := json.Marshal(input)
	if err != nil {
		t.Fatal(err)
	}
	return string(encoded)
}

// xReset removes every row a scenario seeds, so the next one starts from the member's account as seed
// left it.
func xReset(t *testing.T, database *db.DB, s seeded) {
	t.Helper()
	for _, statement := range []string{
		`DELETE FROM user_model_role_choices WHERE "userId" = $1`,
		`DELETE FROM space_model_role_choices WHERE "userId" = $1`,
		`DELETE FROM user_action_auto_review_preferences WHERE "userId" = $1`,
		`DELETE FROM action_auto_review_preferences WHERE "userId" = $1`,
		`DELETE FROM space_setting_overrides WHERE "userId" = $1`,
		`DELETE FROM user_model_preferences WHERE "userId" = $1`,
		`DELETE FROM user_model_credentials WHERE "userId" = $1`,
		`UPDATE member SET role = 'owner' WHERE "userId" = $1`,
	} {
		exec(t, database, statement, s.UserID)
	}
	exec(t, database, `DELETE FROM model_credit_accounts WHERE "organizationId" = $1`, s.OrgID)
}

// xSeed writes a scenario's state for the member of `s`; fixture credential ids are the member's own.
func xSeed(t *testing.T, database *db.DB, s seeded, state xState) {
	t.Helper()
	own := func(id string) string { return s.UserID + "-" + id }
	// Models the member chose for other purposes: the approval check must not read them, whatever
	// connections they would find.
	exec(t, database, `INSERT INTO user_model_role_choices ("userId", role, "position", provider, "modelId")
		VALUES ($1, 'light', 0, 'openai', 'decoy')`, s.UserID)
	exec(t, database, `INSERT INTO space_model_role_choices ("spaceId", "userId", role, "position", provider, "modelId")
		VALUES ($1, $2, 'main', 0, 'openai', 'decoy')`, s.Space1, s.UserID)
	for _, c := range state.Credentials {
		exec(t, database, `INSERT INTO user_model_credentials (id, "userId", provider, label, "secretId", "createdAt", "updatedAt")
			VALUES ($1, $2, $3, $1, $4, now(), now())`, own(c.ID), s.UserID, c.Provider, own(c.ID)+"-secret")
	}
	for _, p := range state.Preferences {
		exec(t, database, `INSERT INTO user_model_preferences ("userId", "credentialId", "modelId", "createdAt", "updatedAt")
			VALUES ($1, $2, $3, now(), now())`, s.UserID, own(p.CredentialID), p.ModelID)
	}
	choice := func(c xChoice) *string {
		if c.CredentialID == nil {
			return nil
		}
		id := own(*c.CredentialID)
		return &id
	}
	for _, c := range state.AccountRole {
		exec(t, database, `INSERT INTO user_model_role_choices ("userId", role, "position", provider, "modelId", "credentialId")
			VALUES ($1, 'approval', $2, $3, $4, $5)`, s.UserID, c.Position, c.Provider, c.ModelID, choice(c))
	}
	for _, c := range state.SpaceRole {
		exec(t, database, `INSERT INTO space_model_role_choices ("spaceId", "userId", role, "position", provider, "modelId", "credentialId")
			VALUES ($1, $2, 'approval', $3, $4, $5, $6)`, s.Space1, s.UserID, c.Position, c.Provider, c.ModelID, choice(c))
	}
	if p := state.AccountPref; p != nil {
		exec(t, database, `INSERT INTO user_action_auto_review_preferences ("userId", enabled, "skipApprovals", "createdAt", "updatedAt")
			VALUES ($1, $2, $3, now(), now())`, s.UserID, p.Enabled, p.SkipApprovals)
	}
	if p := state.SpacePref; p != nil {
		exec(t, database, `INSERT INTO action_auto_review_preferences (id, "spaceId", "userId", enabled, "skipApprovals", "createdAt", "updatedAt")
			VALUES ($1, $2, $3, $4, $5, now(), now())`, "xp-"+s.UserID, s.Space1, s.UserID, p.Enabled, p.SkipApprovals)
	}
	for _, setting := range state.Overrides {
		exec(t, database, `INSERT INTO space_setting_overrides ("spaceId", "userId", setting) VALUES ($1, $2, $3)`, s.Space1, s.UserID, setting)
	}
	if c := state.Credits; c != nil {
		exec(t, database, `INSERT INTO model_credit_accounts ("organizationId", mode, "balanceMicros", "createdAt", "updatedAt")
			VALUES ($1, $2, $3, now(), now())`, s.OrgID, c.Mode, c.Balance)
	}
	if state.Guest {
		exec(t, database, `UPDATE member SET role = 'guest' WHERE "userId" = $1`, s.UserID)
	}
}

func serveAutoReview(t *testing.T, database *db.DB, config shared.AutoReviewConfig, actor db.Actor, body string) (string, *orpc.Error) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	for _, procedure := range procedures.All(database, shared.Deployment{AutoReview: config}) {
		if procedure.Name != "autoReview.get" {
			continue
		}
		if !procedure.ReadOnly || !procedure.MayDecline {
			t.Fatalf("autoReview.get is registered ReadOnly=%v MayDecline=%v, want both", procedure.ReadOnly, procedure.MayDecline)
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
	t.Fatal("autoReview.get is not registered")
	return "", nil
}

func TestLaneXAutoReviewGetMatchesTheShippedHandler(t *testing.T) {
	database := openTestDB(t)
	raw, err := os.ReadFile(xFixturePath)
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Configs   map[string]xConfig `json:"configs"`
		Scenarios []xScenario        `json:"scenarios"`
	}
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	if len(fixture.Scenarios) < 500 {
		t.Fatalf("the fixture holds %d scenarios", len(fixture.Scenarios))
	}
	s := seed(t, database)
	actor := db.Actor{UserID: s.UserID, SpaceID: s.Space1, Email: s.Email, SessionID: s.SessionID}
	var seededState json.RawMessage
	answered, declined := 0, 0
	for _, scenario := range fixture.Scenarios {
		config, ok := fixture.Configs[scenario.Env]
		if !ok || config.Checker == nil {
			t.Fatalf("%s: no configuration for %q", scenario.Name, scenario.Env)
		}
		if !bytes.Equal(scenario.State, seededState) {
			xReset(t, database, s)
			var state xState
			if err := json.Unmarshal(scenario.State, &state); err != nil {
				t.Fatal(err)
			}
			xSeed(t, database, s, state)
			seededState = scenario.State
		}
		got, failure := serveAutoReview(t, database, shared.AutoReviewConfig{
			Known:                true,
			CheckerProvider:      config.Checker.Provider,
			CheckerModel:         config.Checker.Model,
			CheckerConfigured:    config.CheckerConfigured,
			DeploymentProvider:   config.Deployment.Provider,
			DeploymentConfigured: config.Deployment.Configured,
		}, actor, scenario.body(t))
		switch scenario.Answer {
		case "returned":
			answered++
			var want bytes.Buffer
			if err := json.Compact(&want, scenario.Output); err != nil {
				t.Fatal(err)
			}
			if failure != nil || got != want.String() {
				t.Errorf("%s: go %q (%v), TypeScript %s", scenario.Name, got, failure, want.String())
			}
		case "consulted":
			declined++
			if failure != local.ErrDecline {
				t.Errorf("%s: go (%q, %v), TypeScript needed more than Go reads: want a decline", scenario.Name, got, failure)
			}
		case "error":
			if failure == nil || failure.Code != scenario.Error.Code || failure.Status != scenario.Error.Status {
				t.Errorf("%s: go (%q, %v), TypeScript failed with %+v", scenario.Name, got, failure, scenario.Error)
			}
		default:
			t.Fatalf("%s: unknown answer %q", scenario.Name, scenario.Answer)
		}
	}
	if answered < 500 || declined == 0 {
		t.Errorf("answered %d, declined %d: the fixture no longer exercises both", answered, declined)
	}
}

// The member's rows are another member's business: a second member's connections, role and
// preference change nothing for the first.
func TestLaneXAutoReviewGetReadsOnlyTheMembersOwnRows(t *testing.T) {
	database := openTestDB(t)
	s := seed(t, database)
	actor := db.Actor{UserID: s.UserID, SpaceID: s.Space1, Email: s.Email, SessionID: s.SessionID}
	config := shared.AutoReviewConfig{Known: true, CheckerProvider: "openrouter", CheckerModel: "m", DeploymentProvider: "openrouter"}
	const bare = `{"mode":"auto","enabled":true,"checkerAvailable":false,"skipApprovals":false}`
	if got, failure := serveAutoReview(t, database, config, actor, ``); failure != nil || got != bare {
		t.Fatalf("a member with nothing stored: (%q, %v)", got, failure)
	}
	exec(t, database, `INSERT INTO user_model_credentials (id, "userId", provider, label, "secretId", "createdAt", "updatedAt")
		VALUES ($1, $2, 'openrouter', 'k', 'sec', now(), now())`, "xo-"+s.User2ID, s.User2ID)
	exec(t, database, `INSERT INTO user_action_auto_review_preferences ("userId", enabled, "skipApprovals", "createdAt", "updatedAt")
		VALUES ($1, false, true, now(), now())`, s.User2ID)
	if got, failure := serveAutoReview(t, database, config, actor, ``); failure != nil || got != bare {
		t.Fatalf("another member's connection and preference leaked: (%q, %v)", got, failure)
	}
	other := db.Actor{UserID: s.User2ID, SpaceID: s.Space2}
	const mine = `{"mode":"never","enabled":false,"checkerAvailable":true,"skipApprovals":true}`
	if got, failure := serveAutoReview(t, database, config, other, ``); failure != nil || got != mine {
		t.Fatalf("the second member's own rows: (%q, %v), want %s", got, failure, mine)
	}
}

// A checker the environment names with no provider needs no connection of the member's, whatever
// connection they hold: the answer is the environment's alone.
func TestLaneXAutoReviewGetWithNoCheckerProviderReadsNoConnection(t *testing.T) {
	database := openTestDB(t)
	s := seed(t, database)
	actor := db.Actor{UserID: s.UserID, SpaceID: s.Space1, Email: s.Email, SessionID: s.SessionID}
	exec(t, database, `INSERT INTO user_model_credentials (id, "userId", provider, label, "secretId", "createdAt", "updatedAt")
		VALUES ($1, $2, '', 'k', 'sec', now(), now())`, "xe-"+s.UserID, s.UserID)
	const bare = `{"mode":"auto","enabled":true,"checkerAvailable":false,"skipApprovals":false}`
	if got, failure := serveAutoReview(t, database, shared.AutoReviewConfig{Known: true}, actor, ``); failure != nil || got != bare {
		t.Fatalf("(%q, %v), want %s", got, failure, bare)
	}
}
