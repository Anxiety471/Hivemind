// Package commitchecks ports commitChecks.list (apps/api/src/routes/commit-checks.ts:9-11 over
// listCommitChecks, packages/db/src/checks/commit-checks.ts:88-155): the check runs of the commits
// a thread links to, and of the head commits of the pull requests it links to, in the caller's
// Space. It only reads; recordCommitCheck and recordPullRequestHead stay with the webhook.
package commitchecks

import (
	"context"
	"fmt"
	"math"
	"regexp"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/validate"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/wtf8"
)

// MaxTargets is COMMIT_CHECK_TARGETS_MAX (packages/contracts/src/checks/commit-checks.ts:27).
const MaxTargets = 50

// The patterns zod prints in an invalid_format issue (commit-checks.ts:5-9 and 11).
const (
	repositoryPatternSource = `/^[^/\s]+\/[^/\s]+\/[^/\s]+$/`
	shaPatternSource        = `/^[0-9a-f]{7,64}$/`
)

var shaPattern = regexp.MustCompile(`^[0-9a-f]{7,64}$`)

// Commit names one commit of a repository.
type Commit struct{ Repository, SHA string }

// PullRequest names one pull request of a repository.
type PullRequest struct {
	Repository string
	Number     int64
}

// Input is the validated commitChecks.list input.
type Input struct {
	Commits      []Commit
	PullRequests []PullRequest
}

// Check is one check of a commit (CommitCheckSchema, commit-checks.ts:17-23), in wire key order.
type Check struct {
	Name        string  `json:"name"`
	State       string  `json:"state"`
	URL         *string `json:"url"`
	StartedAt   *string `json:"startedAt"`
	CompletedAt *string `json:"completedAt"`
}

// CommitResult is one entry of the output's commits.
type CommitResult struct {
	Repository string  `json:"repository"`
	SHA        string  `json:"sha"`
	Checks     []Check `json:"checks"`
}

// PullRequestResult is one entry of the output's pullRequests; SHA is null when no event has
// named the pull request's head yet.
type PullRequestResult struct {
	Repository string  `json:"repository"`
	Number     int64   `json:"number"`
	SHA        *string `json:"sha"`
	Checks     []Check `json:"checks"`
}

// Result is the procedure's output.
type Result struct {
	Commits      []CommitResult      `json:"commits"`
	PullRequests []PullRequestResult `json:"pullRequests"`
}

// jsRepository is JS /^[^/\s]+\/[^/\s]+\/[^/\s]+$/: three non-empty parts split by "/", none holding
// a character of ECMAScript's \s class. An unpaired surrogate (WTF-8 bytes here) is neither.
func jsRepository(text string) bool {
	parts := 1
	length := 0
	for _, character := range text {
		switch {
		case character == '/':
			if length == 0 {
				return false
			}
			parts++
			length = 0
		case validate.IsJSSpace(character):
			return false
		default:
			length++
		}
	}
	return parts == 3 && length > 0
}

func regexIssue(path validate.Path, pattern string) validate.Issue {
	return validate.Issue{
		"origin": "string", "code": "invalid_format", "format": "regex",
		"pattern": pattern, "path": path.Raw(), "message": "Invalid string: must match pattern " + pattern,
	}
}

// repository validates CommitCheckRepository: .min(5).max(300).regex(...). A regex check runs after
// the length checks that failed, and only on a string.
func repository(path validate.Path, raw any) (string, []validate.Issue) {
	text, issues := validate.String(path, raw, validate.StringRules{Min: 5, Max: 300})
	if value, ok := raw.(string); ok {
		if !jsRepository(value) {
			issues = append(issues, regexIssue(path, repositoryPatternSource))
		}
		text = value
	}
	return text, issues
}

// sha validates CommitCheckSha: .regex(/^[0-9a-f]{7,64}$/).
func sha(path validate.Path, raw any) (string, []validate.Issue) {
	text, issues := validate.String(path, raw, validate.StringRules{})
	if value, ok := raw.(string); ok && !shaPattern.MatchString(value) {
		issues = append(issues, regexIssue(path, shaPatternSource))
	}
	return text, issues
}

// Parse validates the input as the contract's z.object does (commit-checks-rpc.ts:10-26): commits
// then pullRequests, each at most MaxTargets long, unknown keys ignored.
func Parse(raw orpc.Input) (Input, *orpc.Error) {
	object, issues := validate.Decode(raw.Raw, nil)
	if issues != nil {
		return Input{}, validate.Fail(issues)
	}
	var parsed Input
	var found []validate.Issue

	commitsPath := validate.Path{"commits"}
	_, problems, _ := validate.Array(commitsPath, object.Field("commits"), validate.ArrayRules{Max: MaxTargets},
		func(path validate.Path, item any) []validate.Issue {
			entry, problems := validate.AsObject(item, path)
			if problems != nil {
				return problems
			}
			repo, problems := repository(path.With("repository"), entry.Field("repository"))
			commit, more := sha(path.With("sha"), entry.Field("sha"))
			problems = append(problems, more...)
			if problems == nil {
				parsed.Commits = append(parsed.Commits, Commit{Repository: repo, SHA: commit})
			}
			return problems
		})
	found = append(found, problems...)

	pullsPath := validate.Path{"pullRequests"}
	_, problems, _ = validate.Array(pullsPath, object.Field("pullRequests"), validate.ArrayRules{Max: MaxTargets},
		func(path validate.Path, item any) []validate.Issue {
			entry, problems := validate.AsObject(item, path)
			if problems != nil {
				return problems
			}
			repo, problems := repository(path.With("repository"), entry.Field("repository"))
			number, more := validate.Integer(path.With("number"), entry.Field("number"),
				validate.NumberRules{Gt: validate.Float(0)})
			problems = append(problems, more...)
			if problems == nil {
				parsed.PullRequests = append(parsed.PullRequests, PullRequest{Repository: repo, Number: number})
			}
			return problems
		})
	found = append(found, problems...)

	if found != nil {
		return Input{}, validate.Fail(found)
	}
	return parsed, nil
}

type key struct{ repository, sha string }

// stored is one commit_checks row as the database returns it.
type stored struct {
	repository, headSHA, name, state string
	url                              *string
	startedAt, completedAt           pgtype.Timestamp
}

// List implements commitChecks.list. TypeScript runs two Prisma reads inside the caller's tenant
// context: the pull requests' head rows, then every check row of the named commits and heads, ordered
// by name in the database's collation. Both are one tenant transaction here (each statement of a
// read-committed transaction has its own snapshot, as the two TypeScript transactions do).
func List(ctx context.Context, database *db.DB, actor db.Actor, input Input) (any, *orpc.Error) {
	heads := map[PullRequest]string{}
	var rows []stored
	err := database.Tenant(ctx, actor, func(tx pgx.Tx) error {
		if len(input.PullRequests) > 0 {
			repositories := make([]string, len(input.PullRequests))
			numbers := make([]int64, len(input.PullRequests))
			for index, pull := range input.PullRequests {
				// The column is INTEGER: Prisma refuses a larger number, which is a 500 there.
				if pull.Number > math.MaxInt32 {
					return fmt.Errorf("pull request number %d does not fit the INTEGER column", pull.Number)
				}
				repositories[index], numbers[index] = pull.Repository, pull.Number
			}
			found, err := tx.Query(ctx, `SELECT "repository", "number", "headSha" FROM pull_request_heads
				WHERE "spaceId" = $1 AND ("repository", "number") IN (SELECT * FROM unnest($2::text[], $3::bigint[]))`,
				actor.SpaceID, repositories, numbers)
			if err != nil {
				return err
			}
			defer found.Close()
			for found.Next() {
				var pull PullRequest
				var number int32
				var head string
				if err := found.Scan(&pull.Repository, &number, &head); err != nil {
					return err
				}
				pull.Number = int64(number)
				if _, seen := heads[pull]; !seen {
					heads[pull] = head
				}
			}
			if err := found.Err(); err != nil {
				return err
			}
		}
		var repositories, shas []string
		for _, commit := range input.Commits {
			repositories, shas = append(repositories, commit.Repository), append(shas, commit.SHA)
		}
		for _, pull := range input.PullRequests {
			if head, ok := heads[pull]; ok {
				repositories, shas = append(repositories, pull.Repository), append(shas, head)
			}
		}
		if len(shas) == 0 {
			return nil
		}
		found, err := tx.Query(ctx, `SELECT "repository", "headSha", "name", "state", "url", "startedAt", "completedAt"
			FROM commit_checks
			WHERE "spaceId" = $1 AND ("repository", "headSha") IN (SELECT * FROM unnest($2::text[], $3::text[]))
			ORDER BY "name" ASC`, actor.SpaceID, repositories, shas)
		if err != nil {
			return err
		}
		defer found.Close()
		for found.Next() {
			var entry stored
			if err := found.Scan(&entry.repository, &entry.headSHA, &entry.name, &entry.state, &entry.url,
				&entry.startedAt, &entry.completedAt); err != nil {
				return err
			}
			rows = append(rows, entry)
		}
		return found.Err()
	})
	if err != nil {
		return nil, shared.Failure(err)
	}
	result, failure := assemble(input, heads, rows)
	if failure != nil {
		return nil, failure
	}
	return result, nil
}

// assemble is listCommitChecks after its reads (commit-checks.ts:123-154) and the router's output
// validation: the checks of a target are the rows that match it exactly (a JavaScript string
// comparison there, byte equality here), in the order the rows arrive, whose state is one of the
// five the contract knows. A row no target selects is never looked at. Two stored values fail the
// whole call:
//   - a timestamp outside years 0001-9999 (a BC date, or past 9999): Prisma hands node-postgres's text
//     to `new Date`, which is an Invalid Date, and toISOString throws while the checks are built, an
//     unhandled 500 ("Internal server error"), before any validation;
//   - what the contract's output schema (commit-checks-rpc.ts:27-44) refuses: a check name past 300
//     characters or a pull request head that is not a commit hash: "Output validation failed".
func assemble(input Input, heads map[PullRequest]string, rows []stored) (Result, *orpc.Error) {
	byTarget := map[key][]stored{}
	for _, entry := range rows {
		if !knownState(entry.state) {
			continue
		}
		target := key{entry.repository, entry.headSHA}
		byTarget[target] = append(byTarget[target], entry)
	}
	thrown, refused := false, false
	checksFor := func(repository, commit string) []Check {
		checks := []Check{}
		for _, entry := range byTarget[key{repository, commit}] {
			for _, at := range []pgtype.Timestamp{entry.startedAt, entry.completedAt} {
				thrown = thrown || unreadable(at)
			}
			refused = refused || !wtf8.ZodMaxPass(entry.name, 300)
			checks = append(checks, Check{Name: entry.name, State: entry.state, URL: entry.url,
				StartedAt: isoOrNil(entry.startedAt), CompletedAt: isoOrNil(entry.completedAt)})
		}
		return checks
	}
	result := Result{
		Commits:      make([]CommitResult, len(input.Commits)),
		PullRequests: make([]PullRequestResult, len(input.PullRequests)),
	}
	for index, commit := range input.Commits {
		result.Commits[index] = CommitResult{Repository: commit.Repository, SHA: commit.SHA,
			Checks: checksFor(commit.Repository, commit.SHA)}
	}
	for index, pull := range input.PullRequests {
		answer := PullRequestResult{Repository: pull.Repository, Number: pull.Number, Checks: []Check{}}
		if head, ok := heads[pull]; ok {
			refused = refused || !shaPattern.MatchString(head)
			answer.SHA, answer.Checks = &head, checksFor(pull.Repository, head)
		}
		result.PullRequests[index] = answer
	}
	switch {
	case thrown:
		return Result{}, orpc.Internal()
	case refused:
		return Result{}, shared.OutputInvalid()
	}
	return result, nil
}

// unreadable is whether JavaScript reads the stored timestamp as an Invalid Date: infinity, and a year
// outside 0001-9999. Nothing is decided until a row is selected, so a row TypeScript never converts
// (a state outside the enum, another commit) cannot fail the call.
func unreadable(at pgtype.Timestamp) bool {
	if !at.Valid {
		return false
	}
	if at.InfinityModifier != pgtype.Finite {
		return true
	}
	year := at.Time.UTC().Year()
	return year < 1 || year > 9999
}

func isoOrNil(at pgtype.Timestamp) *string {
	if !at.Valid || at.InfinityModifier != pgtype.Finite {
		return nil
	}
	value := shared.ISO(at.Time)
	return &value
}

func knownState(state string) bool {
	switch state {
	case "queued", "running", "passed", "failed", "skipped":
		return true
	}
	return false
}
