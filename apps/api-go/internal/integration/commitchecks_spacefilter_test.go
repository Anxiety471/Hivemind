package integration

import (
	"context"
	"encoding/json"
	"os"
	"testing"
	"time"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/commitchecks"
)

// TestCommitChecksSpaceFilterWithoutRLS runs commitChecks.list through a pool that bypasses row-level
// security (the owner role). The tenant policies already hide another Space from the app role, so the
// explicit "spaceId" filter of both statements (TypeScript has it too) is invisible to the harness; here
// it is the only thing keeping another Space's checks and pull request head out of the answer.
func TestCommitChecksSpaceFilterWithoutRLS(t *testing.T) {
	app := openTestDB(t)
	s := seed(t, app)
	ownerURL := os.Getenv("RAKAZO_TEST_MIGRATION_DATABASE_URL")
	if ownerURL == "" {
		t.Skip("set RAKAZO_TEST_MIGRATION_DATABASE_URL to the fixture owner login to run this test")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	owner, err := db.Open(ctx, ownerURL, "rakazo-api-go-tests-owner")
	if err != nil {
		t.Fatal(err)
	}
	defer owner.Close()
	var bypasses bool
	if err := owner.Pool.QueryRow(ctx, `SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user`).Scan(&bypasses); err != nil || !bypasses {
		t.Fatalf("the owner login must bypass RLS for this test to mean anything (bypass=%v, err=%v)", bypasses, err)
	}
	if _, err := owner.Pool.Exec(ctx, `INSERT INTO commit_checks ("spaceId","repository","headSha","name","checkRunId","state")
		VALUES ($1,'h.x/a/b','abcdef0','mine',1,'passed'), ($2,'h.x/a/b','abcdef0','theirs',2,'failed')`, s.Space1, s.Space2); err != nil {
		t.Fatal(err)
	}
	if _, err := owner.Pool.Exec(ctx, `INSERT INTO pull_request_heads ("spaceId","repository","number","headSha","updatedAt")
		VALUES ($1,'h.x/a/b',7,'abcdef0',now()), ($2,'h.x/a/b',8,'abcdef0',now())`, s.Space1, s.Space2); err != nil {
		t.Fatal(err)
	}
	input, failure := commitchecks.Parse(orpc.Input{Raw: json.RawMessage(
		`{"commits":[{"repository":"h.x/a/b","sha":"abcdef0"}],` +
			`"pullRequests":[{"repository":"h.x/a/b","number":7},{"repository":"h.x/a/b","number":8}]}`)})
	if failure != nil {
		t.Fatal(failure)
	}
	out, failure := commitchecks.List(ctx, owner, db.Actor{UserID: s.UserID, SpaceID: s.Space1}, input)
	if failure != nil {
		t.Fatal(failure)
	}
	result := out.(commitchecks.Result)
	if len(result.Commits[0].Checks) != 1 || result.Commits[0].Checks[0].Name != "mine" {
		t.Errorf("commit checks leaked across Spaces: %+v", result.Commits[0].Checks)
	}
	if result.PullRequests[0].SHA == nil || len(result.PullRequests[0].Checks) != 1 {
		t.Errorf("the caller's own pull request head is missing: %+v", result.PullRequests[0])
	}
	if result.PullRequests[1].SHA != nil || len(result.PullRequests[1].Checks) != 0 {
		t.Errorf("the pull request head of another Space leaked: %+v", result.PullRequests[1])
	}
}
