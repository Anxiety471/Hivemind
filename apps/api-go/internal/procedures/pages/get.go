package pages

// pages.get (getPage, apps/api/src/content/pages.ts:156-190): one version's source and the
// page's summary, for the caller who owns it in this Space. `link` also reads the share link;
// only the share controls need it, and an unreadable token hides the link rather than the page.

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"math"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/validate"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/wtf8"
)

// GetInput is pages.get's validated input.
type GetInput struct {
	PageID        string
	Version       int64
	HasVersion    bool
	Link, HasLink bool
}

// parseGet mirrors z.strictObject({ pageId: Id, version: z.number().int().positive().optional(),
// link: z.boolean().optional() }), reporting issues in schema order then unrecognized keys.
func parseGet(input orpc.Input) (GetInput, *orpc.Error) {
	var parsed GetInput
	object, issues := validate.Decode(input.Raw, nil)
	if issues != nil {
		return parsed, validate.Fail(issues)
	}
	pageID, problems := validate.String(validate.Path{"pageId"}, object.Field("pageId"), validate.StringRules{Min: 1})
	issues = append(issues, problems...)
	parsed.PageID = pageID
	if v := object.Field("version"); v != validate.Undefined {
		version, problems := versionIssues("version", v)
		if len(problems) > 0 {
			issues = append(issues, problems...)
		} else {
			parsed.Version, parsed.HasVersion = version, true
		}
	}
	if v := object.Field("link"); v != validate.Undefined {
		flag, problems := validate.Boolean(validate.Path{"link"}, v)
		if problems != nil {
			issues = append(issues, problems...)
		} else {
			parsed.Link, parsed.HasLink = flag, true
		}
	}
	issues = append(issues, object.Unrecognized(nil, "pageId", "version", "link")...)
	if issues != nil {
		return GetInput{}, validate.Fail(issues)
	}
	return parsed, nil
}

// versionIssues is z.number().int().positive(): the integer checks, then the positive bound.
func versionIssues(field string, raw any) (int64, []map[string]any) {
	number, ok := raw.(json.Number)
	if !ok {
		return 0, []map[string]any{typeIssue("number", validate.JSType(raw), field)}
	}
	value, err := strconv.ParseFloat(number.String(), 64)
	if err != nil {
		value = math.Inf(1)
		if strings.HasPrefix(number.String(), "-") {
			value = math.Inf(-1)
		}
	}
	path := []string{field}
	if math.IsInf(value, 0) {
		name := "Infinity"
		if value < 0 {
			name = "-Infinity"
		}
		return 0, []map[string]any{{
			"expected": "number", "code": "invalid_type", "received": name, "path": path,
			"message": "Invalid input: expected number, received " + name,
		}}
	}
	if value != math.Trunc(value) {
		return 0, []map[string]any{{
			"expected": "int", "format": "safeint", "code": "invalid_type", "path": path,
			"message": "Invalid input: expected int, received number",
		}}
	}
	var issues []map[string]any
	if math.Abs(value) > 9007199254740991 {
		if value > 0 {
			issues = append(issues, map[string]any{
				"code": "too_big", "maximum": int64(9007199254740991), "note": "Integers must be within the safe integer range.",
				"origin": "int", "inclusive": true, "path": path,
				"message": "Too big: expected int to be <=9007199254740991",
			})
		} else {
			issues = append(issues, map[string]any{
				"code": "too_small", "minimum": int64(-9007199254740991), "note": "Integers must be within the safe integer range.",
				"origin": "int", "inclusive": true, "path": path,
				"message": "Too small: expected int to be >=-9007199254740991",
			})
		}
	}
	if !(value > 0) {
		issues = append(issues, map[string]any{
			"origin": "number", "code": "too_small", "minimum": 0, "inclusive": false, "path": path,
			"message": "Too small: expected number to be >0",
		})
	}
	if len(issues) > 0 {
		return 0, issues
	}
	return int64(value), nil
}

// PageOwner is PageDetailSchema's owner.
type PageOwner struct {
	Name  string  `json:"name"`
	Image *string `json:"image"`
}

// PageDetail is PageDetailSchema.
type PageDetail struct {
	ID             string    `json:"id"`
	Title          string    `json:"title"`
	BotID          *string   `json:"botId"`
	GroupID        *string   `json:"groupId"`
	Visibility     string    `json:"visibility"`
	CurrentVersion int       `json:"currentVersion"`
	Pinned         bool      `json:"pinned"`
	CreatedAt      string    `json:"createdAt"`
	UpdatedAt      string    `json:"updatedAt"`
	Version        int       `json:"version"`
	Code           string    `json:"code"`
	Owner          PageOwner `json:"owner"`
	ShareURL       *string   `json:"shareUrl"`
}

// Get implements pages.get.
func Get(
	ctx context.Context,
	database *db.DB,
	deployment shared.Deployment,
	actor db.Actor,
	raw orpc.Input,
) (any, *orpc.Error) {
	input, failure := parseGet(raw)
	if failure != nil {
		return nil, failure
	}
	var detail PageDetail
	var pinnedAt *time.Time
	var createdAt, updatedAt time.Time
	var shareSecretID string
	var code string
	version := 0
	err := database.Tenant(ctx, actor, func(tx pgx.Tx) error {
		err := tx.QueryRow(ctx, `SELECT id, title, "botId", "groupId", visibility, "currentVersion",
				"pinnedAt", "createdAt", "updatedAt", coalesce("shareSecretId", '')
			FROM pages WHERE id = $1 AND "spaceId" = $2 AND "userId" = $3`,
			input.PageID, actor.SpaceID, actor.UserID).
			Scan(&detail.ID, &detail.Title, &detail.BotID, &detail.GroupID, &detail.Visibility,
				&detail.CurrentVersion, &pinnedAt, &createdAt, &updatedAt, &shareSecretID)
		if errors.Is(err, pgx.ErrNoRows) {
			return shared.NotFound
		}
		if err != nil {
			return err
		}
		version = detail.CurrentVersion
		if input.HasVersion {
			version = int(input.Version)
		}
		err = tx.QueryRow(ctx, `SELECT code FROM page_versions WHERE "pageId" = $1 AND version = $2`,
			input.PageID, version).Scan(&code)
		if errors.Is(err, pgx.ErrNoRows) {
			return shared.NotFound
		}
		if err != nil {
			return err
		}
		// owner?.name ?? "": a page outliving its owner's row still reads.
		ownerErr := tx.QueryRow(ctx, `SELECT name, image FROM "user" WHERE id = $1`, actor.UserID).
			Scan(&detail.Owner.Name, &detail.Owner.Image)
		if errors.Is(ownerErr, pgx.ErrNoRows) {
			detail.Owner = PageOwner{}
			return nil
		}
		return ownerErr
	})
	if err != nil {
		if failure := shared.Failure(err); failure != nil {
			return nil, failure
		}
	}

	detail.Visibility = normalizeVisibility(detail.Visibility)
	detail.Pinned = pinnedAt != nil
	detail.CreatedAt = shared.ISO(createdAt)
	detail.UpdatedAt = shared.ISO(updatedAt)
	detail.Version = version
	detail.Code = code
	if input.Link {
		vault, err := shared.VaultDeps(deployment.Vault)
		if err != nil {
			return nil, shared.Failure(err)
		}
		link, found, err := shareURLFor(ctx, database, vault, actor,
			pageShareRow{title: detail.Title, visibility: detail.Visibility, secretID: shareSecretID},
			deployment.WebOrigin)
		switch {
		case err != nil:
			// Cards skip the secret store; a token it cannot read hides only the link.
			slog.Default().Error("page link token load", "error", err)
		case found:
			detail.ShareURL = &link
		}
	}
	if !detailValid(detail) {
		return nil, shared.OutputInvalid()
	}
	return detail, nil
}

// detailValid is what the router's output validation enforces on PageDetailSchema
// (packages/contracts/src/artifacts/pages.ts:37-53) beyond what the row's types guarantee: a
// stored title over 200 UTF-16 units, a non-positive stored version, or an empty id is a 500 in
// TypeScript, never a 200 with a value the schema rejects.
func detailValid(detail PageDetail) bool {
	if detail.ID == "" || detail.CurrentVersion <= 0 || detail.Version <= 0 {
		return false
	}
	if len(wtf8.Units(detail.Title)) > 200 {
		return false
	}
	if detail.BotID != nil && *detail.BotID == "" {
		return false
	}
	if detail.GroupID != nil && *detail.GroupID == "" {
		return false
	}
	return true
}

func normalizeVisibility(visibility string) string {
	if visibility == "link" {
		return "link"
	}
	return "private"
}
