package integration

import (
	"context"
	"encoding/json"
	"os"
	osexec "os/exec"
	"strings"
	"testing"
	"time"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/usage"
)

// usageRangeChildEnv marks the child half of the usage-range test: the process zone can only be
// chosen before the runtime resolves it, so the body runs in a child started under TZ.
const usageRangeChildEnv = "USAGE_RANGE_CHILD"

// TestUsageBreakdownBoundsUseUTCWalls pins the createdAt bounds to UTC walls. The column stores
// UTC walls, and TypeScript's Date parameters reach it through Prisma's timestamptz -> timestamp
// cast under the session timezone (UTC). pgx instead encodes a `timestamp` argument from the
// value's wall clock, so binding time.Now()/time.UnixMilli in the process zone shifts `since`
// by the zone offset. With the process in Asia/Manila (+08, production's zone) that drops rows
// just after UTC midnight: every row of a UTC day before 08:00 wall clock falls below a
// local-wall `since` of 08:00. Both rows below are chosen to fail the old binding at any hour.
func TestUsageBreakdownBoundsUseUTCWalls(t *testing.T) {
	if os.Getenv(usageRangeChildEnv) != "1" {
		if os.Getenv("RAKAZO_TEST_DATABASE_URL") == "" {
			t.Skip("set RAKAZO_TEST_DATABASE_URL to the fixture database to run integration tests")
		}
		// The process zone is resolved once per process; a child under TZ=Asia/Manila is the
		// only way to run the body in production's +08 without touching time.Local, which the
		// internal/tz audit forbids. The child inherits the database environment.
		command := osexec.Command(os.Args[0], "-test.run=^TestUsageBreakdownBoundsUseUTCWalls$")
		command.Env = append(environmentWithoutTZ(), usageRangeChildEnv+"=1", "TZ=Asia/Manila")
		var stderr strings.Builder
		command.Stderr = &stderr
		if out, err := command.Output(); err != nil {
			t.Fatalf("child under TZ=Asia/Manila: %v: %s%s", err, out, stderr.String())
		}
		return
	}
	database := openTestDB(t)
	s := seed(t, database)
	actor := db.Actor{UserID: s.UserID, SpaceID: s.Space1}

	now := time.Now()
	utc := now.UTC()
	midnight := time.Date(utc.Year(), utc.Month(), utc.Day(), 0, 0, 0, 0, time.UTC)
	todayRow := midnight
	if todayRow.After(now) {
		// Only possible in the first instant of a UTC day.
		todayRow = now
	}
	sixDaysAgo := midnight.AddDate(0, 0, -6)

	insert := func(id string, createdAt time.Time) {
		t.Helper()
		exec(t, database, `INSERT INTO usage_records (id, "spaceId", "userId", provider, model,
			"inputTokens", "outputTokens", "totalTokens", "costUsd", "createdAt")
			VALUES ($1, $2, $3, 'openai', 'gpt-a', 1, 1, 2, 0.5, $4)`,
			id, s.Space1, s.UserID, createdAt)
	}
	insert("ur-today-"+s.UserID, todayRow)
	insert("ur-six-"+s.UserID, sixDaysAgo)

	totals := func(input string) (int, int) {
		t.Helper()
		result, failure := usage.Breakdown(context.Background(), database, actor, raw(input))
		if failure != nil {
			t.Fatalf("breakdown %s: %v", input, failure)
		}
		encoded, err := json.Marshal(result)
		if err != nil {
			t.Fatalf("breakdown %s marshal: %v", input, err)
		}
		var body struct {
			Totals struct {
				ModelCalls  int `json:"modelCalls"`
				TotalTokens int `json:"totalTokens"`
			} `json:"totals"`
		}
		if err := json.Unmarshal(encoded, &body); err != nil {
			t.Fatalf("breakdown %s unmarshal: %v", input, err)
		}
		return body.Totals.ModelCalls, body.Totals.TotalTokens
	}

	if calls, tokens := totals(`{"range":"today"}`); calls != 1 || tokens != 2 {
		t.Fatalf("today = %d calls / %d tokens, want the row at UTC midnight", calls, tokens)
	}
	if calls, tokens := totals(`{"range":"7d"}`); calls != 2 || tokens != 4 {
		t.Fatalf("7d = %d calls / %d tokens, want both rows", calls, tokens)
	}
}

// environmentWithoutTZ is the current environment without a TZ entry, so the child can name its
// own zone regardless of the parent's.
func environmentWithoutTZ() []string {
	var environment []string
	for _, entry := range os.Environ() {
		if strings.HasPrefix(entry, "TZ=") {
			continue
		}
		environment = append(environment, entry)
	}
	return environment
}
