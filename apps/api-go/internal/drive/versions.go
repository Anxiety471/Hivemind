package drive

import (
	"context"
	"errors"
	"strings"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/jstext"
	"github.com/jackc/pgx/v5"
)

// The version allocation shared by every path that publishes a file: artifacts.create and the
// Drive upload. It is withResolvedArtifactVersion (packages/db/src/artifacts/artifact-versions.ts)
// and what it calls.

const maxVersionAllocationAttempts = 5

// artifactVersionTarget is the identity resolveNextArtifactVersion and artifactVersionLockKey
// take: the Space, the bot and group a file belongs to, the folder it is published into, and
// its name.
type artifactVersionTarget struct {
	SpaceID  string
	BotID    *string
	GroupID  *string
	FolderID *string
	Name     string
}

func (t artifactVersionTarget) driveScope() bool {
	return (t.BotID == nil && t.GroupID == nil) || t.FolderID != nil
}

// lockKey is artifactVersionLockKey: the same identity as the name lookup, so those publishes
// share one lock. A file of neither bot nor group is scoped by its folder; one of a bot or
// group only by the folder it names.
func (t artifactVersionTarget) lockKey() string {
	name := jstext.Lower(t.Name)
	folder := ""
	if t.FolderID != nil {
		folder = *t.FolderID
	}
	bot, group := "", ""
	if t.BotID != nil {
		bot = *t.BotID
	}
	if t.GroupID != nil {
		group = *t.GroupID
	}
	switch {
	case t.BotID == nil && t.GroupID == nil:
		return strings.Join([]string{t.SpaceID, "drive", folder, name}, "\x1f")
	case t.FolderID != nil:
		return strings.Join([]string{t.SpaceID, bot, group, folder, name}, "\x1f")
	default:
		return strings.Join([]string{t.SpaceID, bot, group, name}, "\x1f")
	}
}

// resolveNext is resolveNextArtifactVersion: the newest listed, active, non-standalone file of
// this bot and group (and folder, in drive scope) whose name matches case-insensitively (ILIKE
// over the raw name, so "%" and "_" in it are wildcards, as Prisma's `insensitive` makes them)
// is the previous version; a hidden MIME type never starts or joins a history.
func (t artifactVersionTarget) resolveNext(ctx context.Context, tx pgx.Tx) (*string, int, error) {
	var previousID string
	var previousRoot *string
	var previousVersion int
	err := tx.QueryRow(ctx, `SELECT id, "rootArtifactId", version FROM "artifacts"
		WHERE "spaceId" = $1 AND "botId" IS NOT DISTINCT FROM $2::text AND "groupId" IS NOT DISTINCT FROM $3::text
			AND ($6::boolean = false OR "folderId" IS NOT DISTINCT FROM $4::text)
			AND "trashedAt" IS NULL AND name ILIKE $5 AND standalone = false
			AND "mimeType" <> ALL($7::text[])
		ORDER BY version DESC, "createdAt" DESC LIMIT 1`,
		t.SpaceID, t.BotID, t.GroupID, t.FolderID, t.Name, t.driveScope(), hiddenDriveMIMETypes,
	).Scan(&previousID, &previousRoot, &previousVersion)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, 1, nil
	}
	if err != nil {
		return nil, 0, err
	}
	root := previousID
	if previousRoot != nil {
		root = *previousRoot
	}
	return &root, previousVersion + 1, nil
}

// withResolvedArtifactVersion runs attempt in a transaction that holds the target's advisory
// lock, queueing same-name publishes, with the next version resolved under it; a unique
// family-version clash is retried, up to maxVersionAllocationAttempts times, and the last
// one is returned.
func (s *Service) withResolvedArtifactVersion(ctx context.Context, actor db.Actor, target artifactVersionTarget,
	attempt func(tx pgx.Tx, root *string, version int) error) error {
	var lastErr error
	for i := 0; i < maxVersionAllocationAttempts; i++ {
		lastErr = s.db.Tenant(ctx, actor, func(tx pgx.Tx) error {
			//writeaudit:dynamic transaction-scoped advisory lock; no row payload
			if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))::text`, target.lockKey()); err != nil {
				return err
			}
			root, version, err := target.resolveNext(ctx, tx)
			if err != nil {
				return err
			}
			return attempt(tx, root, version)
		})
		if lastErr == nil || !isUniqueViolation(lastErr) {
			return lastErr
		}
	}
	return lastErr
}
