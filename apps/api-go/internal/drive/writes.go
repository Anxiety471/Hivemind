package drive

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"strings"
	"time"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/effects"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/filepolicy"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/jstext"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// The Drive write procedures: files.createFolder .. files.emptyTrash, files.update and
// artifacts.create / artifacts.remove. Each follows apps/api/src/content/files/{folders,items}.ts
// and content/artifacts.ts statement for statement. Their Space-change signal is not
// published here: the procedure runner publishes "files" once after a successful call, as the
// TypeScript authed middleware does (space-change-procedures.ts).

var (
	errFolderNotFound = orpc.NotFound("Folder not found")
	errFileNotFound   = orpc.NotFound("File not found")
	// subtreeFolders is every folder under (and including) $1 in the Space $2, whatever its
	// trash state: loadSpaceFolders + collectDescendantIds. UNION, not UNION ALL, so a parent
	// cycle in the data ends the walk as TypeScript's visited set does.
	subtreeFolders = `WITH RECURSIVE sub(id) AS (
		SELECT id FROM "file_folders" WHERE id = $1 AND "spaceId" = $2
		UNION
		SELECT f.id FROM "file_folders" f JOIN sub ON f."parentId" = sub.id WHERE f."spaceId" = $2
	)`
	// stepScreenshotMIMETypes is STEP_SCREENSHOT_MIME_TYPES: the kept screenshots artifacts.remove
	// refuses to anchor on (content/artifacts.ts NOT_STEP_SCREENSHOT).
	stepScreenshotMIMETypes = hiddenDriveMIMETypes[1:]
)

const fileSelect = `SELECT a.id, a."botId", a."groupId", a."runId", a."folderId", a.source,
	a.name, a.slug, a.description, a."mimeType", a.size, a.hash, a.version,
	a."trashedAt", a."createdAt", a."updatedAt", COALESCE(a."rootArtifactId", a.id)
FROM "artifacts" a WHERE a.id = $1 AND a."spaceId" = $2`

// failed is the response for an error out of a transaction: a failure raised on purpose as is,
// an unreachable database as 503, anything else a logged 500.
func (s *Service) failed(operation string, err error) *orpc.Error {
	var failure *orpc.Error
	if errors.As(err, &failure) {
		return failure
	}
	if db.IsUnavailable(err) {
		answer := orpc.Unavailable()
		answer.Cause = err
		return answer
	}
	s.logger.Error("drive write failed", "operation", operation, "error", err)
	answer := orpc.Internal()
	answer.Cause = err
	return answer
}

func isUniqueViolation(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505"
}

// loadFileTx is loadDriveFile: the file as the Drive shows it, its version count the larger of
// the family size and its own version.
func loadFileTx(ctx context.Context, tx pgx.Tx, spaceID, fileID string) (DriveFile, error) {
	file, family, err := scanDriveFile(tx.QueryRow(ctx, fileSelect, fileID, spaceID))
	if errors.Is(err, pgx.ErrNoRows) {
		return DriveFile{}, errFileNotFound
	}
	if err != nil {
		return DriveFile{}, err
	}
	var count int
	if err := tx.QueryRow(ctx, `SELECT COUNT(*) FROM "artifacts"
		WHERE "spaceId" = $1 AND (id = $2 OR "rootArtifactId" = $2)`, spaceID, family).Scan(&count); err != nil {
		return DriveFile{}, err
	}
	if count > file.VersionCount {
		file.VersionCount = count
	}
	return file, nil
}

// removeBlobs is the best-effort blob cleanup after a committed delete: a failure is logged
// and never changes the answer.
func (s *Service) removeBlobs(ctx context.Context, spaceID string, keys []string) {
	for _, key := range keys {
		if err := s.store.Remove(ctx, spaceID, key); err != nil {
			s.logger.Warn("drive blob removal failed", "key", key, "error", err)
		}
	}
}

func scanFolder(row pgx.Row) (FileFolder, error) {
	var folder FileFolder
	var trashedAt *time.Time
	var createdAt, updatedAt time.Time
	if err := row.Scan(&folder.ID, &folder.ParentID, &folder.BotID, &folder.Name, &trashedAt, &createdAt, &updatedAt); err != nil {
		return FileFolder{}, err
	}
	folder.TrashedAt = formatOptTime(trashedAt)
	folder.CreatedAt = formatTime(createdAt)
	folder.UpdatedAt = formatTime(updatedAt)
	return folder, nil
}

const folderColumns = `id, "parentId", "botId", name, "trashedAt", "createdAt", "updatedAt"`

// CreateFolder is files.createFolder: nesting stops at maxFolderDepth, and a name clash among
// the active siblings is a 409.
func (s *Service) CreateFolder(ctx context.Context, actor db.Actor, parentID *string, rawName string) (FileFolder, *orpc.Error) {
	if s.db == nil {
		return FileFolder{}, orpc.Unavailable()
	}
	name, err := filepolicy.ValidateDriveName(rawName)
	if err != nil {
		return FileFolder{}, orpc.BadRequest(err.Error())
	}
	parentID = trimOpt(parentID)
	var out FileFolder
	err = s.db.Tenant(ctx, actor, func(tx pgx.Tx) error {
		if parentID != nil {
			crumbs, failure := s.loadBreadcrumbsTx(ctx, tx, actor.SpaceID, *parentID)
			if failure != nil {
				return failure
			}
			if len(crumbs) >= maxFolderDepth {
				return orpc.BadRequest("Folder nesting limit reached")
			}
		}
		folder, err := scanFolder(tx.QueryRow(ctx, `INSERT INTO "file_folders"
			(id, "spaceId", "createdByUserId", "parentId", name, "createdAt", "updatedAt")
			VALUES ($1, $2, $3, $4, $5, NOW(), NOW()) RETURNING `+folderColumns,
			db.Data(effects.NewID(), actor.SpaceID, actor.UserID, parentID, name)...))
		if isUniqueViolation(err) {
			return orpc.Conflict("A folder with that name already exists here")
		}
		out = folder
		return err
	})
	if err != nil {
		return FileFolder{}, s.failed("createFolder", err)
	}
	return out, nil
}

// RenameFolder is files.renameFolder: an active folder only.
func (s *Service) RenameFolder(ctx context.Context, actor db.Actor, folderID, rawName string) (FileFolder, *orpc.Error) {
	if s.db == nil {
		return FileFolder{}, orpc.Unavailable()
	}
	name, err := filepolicy.ValidateDriveName(rawName)
	if err != nil {
		return FileFolder{}, orpc.BadRequest(err.Error())
	}
	var out FileFolder
	err = s.db.Tenant(ctx, actor, func(tx pgx.Tx) error {
		folder, err := scanFolder(tx.QueryRow(ctx, `UPDATE "file_folders" SET name = $3, "updatedAt" = NOW()
			WHERE id = $1 AND "spaceId" = $2 AND "trashedAt" IS NULL RETURNING `+folderColumns,
			append([]any{folderID, actor.SpaceID}, db.Data(name)...)...))
		if errors.Is(err, pgx.ErrNoRows) {
			return errFolderNotFound
		}
		if isUniqueViolation(err) {
			return orpc.Conflict("A folder with that name already exists here")
		}
		out = folder
		return err
	})
	if err != nil {
		return FileFolder{}, s.failed("renameFolder", err)
	}
	return out, nil
}

// MoveFolder is files.moveFolder: not into itself or a descendant, and the deepest branch of
// the moved subtree must still fit under the new parent.
func (s *Service) MoveFolder(ctx context.Context, actor db.Actor, folderID string, parentID *string) (FileFolder, *orpc.Error) {
	if s.db == nil {
		return FileFolder{}, orpc.Unavailable()
	}
	parentID = trimOpt(parentID)
	if parentID != nil && *parentID == folderID {
		return FileFolder{}, orpc.BadRequest("Cannot move a folder into itself")
	}
	var out FileFolder
	err := s.db.Tenant(ctx, actor, func(tx pgx.Tx) error {
		var trashed bool
		err := tx.QueryRow(ctx, `SELECT "trashedAt" IS NOT NULL FROM "file_folders" WHERE id = $1 AND "spaceId" = $2`,
			folderID, actor.SpaceID).Scan(&trashed)
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && trashed) {
			return errFolderNotFound
		}
		if err != nil {
			return err
		}
		if parentID != nil {
			crumbs, failure := s.loadBreadcrumbsTx(ctx, tx, actor.SpaceID, *parentID)
			if failure != nil {
				return failure
			}
			for _, crumb := range crumbs {
				if crumb.ID == folderID {
					return orpc.BadRequest("Cannot move a folder into one of its descendants")
				}
			}
			height, err := activeSubtreeHeightTx(ctx, tx, actor.SpaceID, folderID)
			if err != nil {
				return err
			}
			if len(crumbs)+height > maxFolderDepth {
				return orpc.BadRequest("Folder nesting limit reached")
			}
		}
		folder, err := scanFolder(tx.QueryRow(ctx, `UPDATE "file_folders" SET "parentId" = $3, "updatedAt" = NOW()
			WHERE id = $1 AND "spaceId" = $2 RETURNING `+folderColumns,
			append([]any{folderID, actor.SpaceID}, db.Data(parentID)...)...))
		if isUniqueViolation(err) {
			return orpc.Conflict("A folder with that name already exists here")
		}
		out = folder
		return err
	})
	if err != nil {
		return FileFolder{}, s.failed("moveFolder", err)
	}
	return out, nil
}

// activeSubtreeHeightTx is activeSubtreeHeight (folders.ts): the levels of the active folders
// from rootID down, the root counting as one, walked breadth first over every folder in the
// Space with no depth cap, as TypeScript does.
func activeSubtreeHeightTx(ctx context.Context, tx pgx.Tx, spaceID, rootID string) (int, error) {
	rows, err := tx.Query(ctx, `SELECT id, "parentId" FROM "file_folders"
		WHERE "spaceId" = $1 AND "trashedAt" IS NULL`, spaceID)
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	children := map[string][]string{}
	for rows.Next() {
		var id string
		var parentID *string
		if err := rows.Scan(&id, &parentID); err != nil {
			return 0, err
		}
		if parentID != nil {
			children[*parentID] = append(children[*parentID], id)
		}
	}
	if err := rows.Err(); err != nil {
		return 0, err
	}
	height := 1
	level := []string{rootID}
	seen := map[string]bool{}
	for len(level) > 0 {
		var next []string
		for _, id := range level {
			if seen[id] {
				continue
			}
			seen[id] = true
			next = append(next, children[id]...)
		}
		if len(next) == 0 {
			break
		}
		height++
		level = next
	}
	return height, nil
}

// TrashFolder is files.trashFolder: the folder, every folder below it and the files in all of
// them, whatever their state; rows already trashed keep their trashedAt.
func (s *Service) TrashFolder(ctx context.Context, actor db.Actor, folderID string) *orpc.Error {
	if s.db == nil {
		return orpc.Unavailable()
	}
	err := s.db.Tenant(ctx, actor, func(tx pgx.Tx) error {
		var found string
		err := tx.QueryRow(ctx, `SELECT id FROM "file_folders" WHERE id = $1 AND "spaceId" = $2`,
			folderID, actor.SpaceID).Scan(&found)
		if errors.Is(err, pgx.ErrNoRows) {
			return errFolderNotFound
		}
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, subtreeFolders+`, trashed_folders AS (
				UPDATE "file_folders" SET "trashedAt" = COALESCE("trashedAt", NOW()), "updatedAt" = NOW()
				WHERE "spaceId" = $2 AND id IN (SELECT id FROM sub) RETURNING id
			)
			UPDATE "artifacts" SET "trashedAt" = COALESCE("trashedAt", NOW()), "updatedAt" = NOW()
			WHERE "spaceId" = $2 AND "folderId" IN (SELECT id FROM sub)`, folderID, actor.SpaceID); err != nil {
			return err
		}
		return nil
	})
	if err != nil {
		return s.failed("trashFolder", err)
	}
	return nil
}

// RestoreFolder is files.restoreFolder: the folder goes back under its old parent, or to the
// root when that parent is gone or trashed, and only then does its subtree follow. They are
// two separate transactions because TypeScript's are two separate statements: a name clash
// among the descendants fails the call with the root already restored.
func (s *Service) RestoreFolder(ctx context.Context, actor db.Actor, folderID string) (FileFolder, *orpc.Error) {
	if s.db == nil {
		return FileFolder{}, orpc.Unavailable()
	}
	var out FileFolder
	err := s.db.Tenant(ctx, actor, func(tx pgx.Tx) error {
		var parentID *string
		err := tx.QueryRow(ctx, `SELECT "parentId" FROM "file_folders" WHERE id = $1 AND "spaceId" = $2`,
			folderID, actor.SpaceID).Scan(&parentID)
		if errors.Is(err, pgx.ErrNoRows) {
			return errFolderNotFound
		}
		if err != nil {
			return err
		}
		if parentID != nil {
			var active bool
			err := tx.QueryRow(ctx, `SELECT "trashedAt" IS NULL FROM "file_folders" WHERE id = $1 AND "spaceId" = $2`,
				*parentID, actor.SpaceID).Scan(&active)
			if errors.Is(err, pgx.ErrNoRows) || (err == nil && !active) {
				parentID = nil
			} else if err != nil {
				return err
			}
		}
		folder, err := scanFolder(tx.QueryRow(ctx, `UPDATE "file_folders" SET "trashedAt" = NULL, "parentId" = $3, "updatedAt" = NOW()
			WHERE id = $1 AND "spaceId" = $2 RETURNING `+folderColumns,
			append([]any{folderID, actor.SpaceID}, db.Data(parentID)...)...))
		if isUniqueViolation(err) {
			return orpc.Conflict("A folder with that name already exists in the destination")
		}
		out = folder
		return err
	})
	if err != nil {
		return FileFolder{}, s.failed("restoreFolder", err)
	}
	// A clash among the descendants is not mapped: TypeScript lets the unique violation through as a 500.
	err = s.db.Tenant(ctx, actor, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, subtreeFolders+`, restored_folders AS (
				UPDATE "file_folders" SET "trashedAt" = NULL, "updatedAt" = NOW()
				WHERE "spaceId" = $2 AND id IN (SELECT id FROM sub) AND "trashedAt" IS NOT NULL RETURNING id
			)
			UPDATE "artifacts" SET "trashedAt" = NULL, "updatedAt" = NOW()
			WHERE "spaceId" = $2 AND "folderId" IN (SELECT id FROM sub) AND "trashedAt" IS NOT NULL`, folderID, actor.SpaceID)
		return err
	})
	if err != nil {
		return FileFolder{}, s.failed("restoreFolder", err)
	}
	return out, nil
}

// DeleteFolderPermanent is files.deleteFolder: the folder, its subtree and every file in them
// are deleted, then the blobs on a best-effort basis.
func (s *Service) DeleteFolderPermanent(ctx context.Context, actor db.Actor, folderID string) *orpc.Error {
	if s.db == nil {
		return orpc.Unavailable()
	}
	var keys []string
	err := s.db.Tenant(ctx, actor, func(tx pgx.Tx) error {
		var found string
		err := tx.QueryRow(ctx, `SELECT id FROM "file_folders" WHERE id = $1 AND "spaceId" = $2`,
			folderID, actor.SpaceID).Scan(&found)
		if errors.Is(err, pgx.ErrNoRows) {
			return errFolderNotFound
		}
		if err != nil {
			return err
		}
		rows, err := tx.Query(ctx, subtreeFolders+` DELETE FROM "artifacts"
			WHERE "spaceId" = $2 AND "folderId" IN (SELECT id FROM sub) RETURNING "storageKey"`, folderID, actor.SpaceID)
		if err != nil {
			return err
		}
		keys, err = collectKeys(rows)
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, subtreeFolders+` DELETE FROM "file_folders"
			WHERE "spaceId" = $2 AND id IN (SELECT id FROM sub)`, folderID, actor.SpaceID)
		return err
	})
	if err != nil {
		return s.failed("deleteFolder", err)
	}
	s.removeBlobs(ctx, actor.SpaceID, keys)
	return nil
}

func collectKeys(rows pgx.Rows) ([]string, error) {
	defer rows.Close()
	var keys []string
	for rows.Next() {
		var key string
		if err := rows.Scan(&key); err != nil {
			return nil, err
		}
		keys = append(keys, key)
	}
	return keys, rows.Err()
}

// familyRootTx is the root of the version family of a file in the Space: rootArtifactId, or
// the file itself. activeOnly refuses a trashed file; folderID is the file's own folder.
func familyRootTx(ctx context.Context, tx pgx.Tx, spaceID, fileID string, activeOnly bool) (root string, folderID *string, err error) {
	query := `SELECT COALESCE("rootArtifactId", id), "folderId" FROM "artifacts" WHERE id = $1 AND "spaceId" = $2`
	if activeOnly {
		query += ` AND "trashedAt" IS NULL`
	}
	err = tx.QueryRow(ctx, query, fileID, spaceID).Scan(&root, &folderID)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil, errFileNotFound
	}
	return root, folderID, err
}

// RenameFile is files.rename: every version of the file takes the name, trashed ones too.
func (s *Service) RenameFile(ctx context.Context, actor db.Actor, fileID, rawName string) (DriveFile, *orpc.Error) {
	if s.db == nil {
		return DriveFile{}, orpc.Unavailable()
	}
	name, err := filepolicy.ValidateDriveName(rawName)
	if err != nil {
		return DriveFile{}, orpc.BadRequest(err.Error())
	}
	var out DriveFile
	err = s.db.Tenant(ctx, actor, func(tx pgx.Tx) error {
		root, _, err := familyRootTx(ctx, tx, actor.SpaceID, fileID, false)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE "artifacts" SET name = $3, "updatedAt" = NOW()
			WHERE "spaceId" = $2 AND (id = $1 OR "rootArtifactId" = $1)`,
			append([]any{root, actor.SpaceID}, db.Data(name)...)...); err != nil {
			return err
		}
		out, err = loadFileTx(ctx, tx, actor.SpaceID, fileID)
		return err
	})
	if err != nil {
		return DriveFile{}, s.failed("rename", err)
	}
	return out, nil
}

// UpdateFile is files.update: name, description and slug of an active file, applied to every
// version. updatedAt moves even when the call changes nothing.
func (s *Service) UpdateFile(ctx context.Context, actor db.Actor, input UpdateFileInput) (DriveFile, *orpc.Error) {
	if s.db == nil {
		return DriveFile{}, orpc.Unavailable()
	}
	var name *string
	if input.Name != nil {
		valid, err := filepolicy.ValidateDriveName(*input.Name)
		if err != nil {
			return DriveFile{}, orpc.BadRequest(err.Error())
		}
		name = &valid
	}
	var description *string
	if input.HasDescription {
		description = trimOpt(input.Description)
		if description != nil && *description == "" {
			description = nil
		}
	}
	var slug *string
	if input.HasSlug && input.Slug != nil {
		if trimmed := trimOpt(input.Slug); trimmed != nil && *trimmed != "" {
			normalized, err := filepolicy.NormalizeSlug(*trimmed)
			if err != nil {
				return DriveFile{}, orpc.BadRequest(err.Error())
			}
			slug = &normalized
		}
	}
	var out DriveFile
	err := s.db.Tenant(ctx, actor, func(tx pgx.Tx) error {
		root, _, err := familyRootTx(ctx, tx, actor.SpaceID, input.FileID, true)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE "artifacts" SET name = COALESCE($3::text, name),
				description = CASE WHEN $4::boolean THEN $5::text ELSE description END,
				slug = CASE WHEN $6::boolean THEN $7::text ELSE slug END, "updatedAt" = NOW()
			WHERE "spaceId" = $2 AND (id = $1 OR "rootArtifactId" = $1)`,
			append([]any{root, actor.SpaceID}, db.Data(name, input.HasDescription, description, input.HasSlug, slug)...)...); err != nil {
			return err
		}
		out, err = loadFileTx(ctx, tx, actor.SpaceID, input.FileID)
		return err
	})
	if err != nil {
		return DriveFile{}, s.failed("update", err)
	}
	return out, nil
}

// MoveFile is files.move: an active file, into the root or an active folder.
func (s *Service) MoveFile(ctx context.Context, actor db.Actor, fileID string, folderID *string) (DriveFile, *orpc.Error) {
	if s.db == nil {
		return DriveFile{}, orpc.Unavailable()
	}
	folderID = trimOpt(folderID)
	var out DriveFile
	err := s.db.Tenant(ctx, actor, func(tx pgx.Tx) error {
		if folderID != nil {
			var trashed bool
			err := tx.QueryRow(ctx, `SELECT "trashedAt" IS NOT NULL FROM "file_folders" WHERE id = $1 AND "spaceId" = $2`,
				*folderID, actor.SpaceID).Scan(&trashed)
			if errors.Is(err, pgx.ErrNoRows) {
				return orpc.NotFound("Destination folder not found")
			}
			if err != nil {
				return err
			}
			if trashed {
				return orpc.BadRequest("Cannot move into a trashed folder")
			}
		}
		root, _, err := familyRootTx(ctx, tx, actor.SpaceID, fileID, true)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE "artifacts" SET "folderId" = $3, "updatedAt" = NOW()
			WHERE "spaceId" = $2 AND (id = $1 OR "rootArtifactId" = $1)`,
			append([]any{root, actor.SpaceID}, db.Data(folderID)...)...); err != nil {
			return err
		}
		out, err = loadFileTx(ctx, tx, actor.SpaceID, fileID)
		return err
	})
	if err != nil {
		return DriveFile{}, s.failed("move", err)
	}
	return out, nil
}

// TrashFile is files.trash: every version, keeping the trashedAt of one already trashed.
func (s *Service) TrashFile(ctx context.Context, actor db.Actor, fileID string) *orpc.Error {
	if s.db == nil {
		return orpc.Unavailable()
	}
	err := s.db.Tenant(ctx, actor, func(tx pgx.Tx) error {
		root, _, err := familyRootTx(ctx, tx, actor.SpaceID, fileID, false)
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `UPDATE "artifacts" SET "trashedAt" = COALESCE("trashedAt", NOW()), "updatedAt" = NOW()
			WHERE "spaceId" = $2 AND (id = $1 OR "rootArtifactId" = $1)`, root, actor.SpaceID)
		return err
	})
	if err != nil {
		return s.failed("trash", err)
	}
	return nil
}

// RestoreFile is files.restore: every version, back in its folder unless that folder is gone
// or trashed, then at the root.
func (s *Service) RestoreFile(ctx context.Context, actor db.Actor, fileID string) (DriveFile, *orpc.Error) {
	if s.db == nil {
		return DriveFile{}, orpc.Unavailable()
	}
	var out DriveFile
	err := s.db.Tenant(ctx, actor, func(tx pgx.Tx) error {
		root, folderID, err := familyRootTx(ctx, tx, actor.SpaceID, fileID, false)
		if err != nil {
			return err
		}
		if folderID != nil {
			var active bool
			err := tx.QueryRow(ctx, `SELECT "trashedAt" IS NULL FROM "file_folders" WHERE id = $1 AND "spaceId" = $2`,
				*folderID, actor.SpaceID).Scan(&active)
			if errors.Is(err, pgx.ErrNoRows) || (err == nil && !active) {
				folderID = nil
			} else if err != nil {
				return err
			}
		}
		// The file asked for decides the folder of every version, as in TypeScript.
		if _, err := tx.Exec(ctx, `UPDATE "artifacts" SET "trashedAt" = NULL, "folderId" = $3, "updatedAt" = NOW()
			WHERE "spaceId" = $2 AND (id = $1 OR "rootArtifactId" = $1)`,
			append([]any{root, actor.SpaceID}, db.Data(folderID)...)...); err != nil {
			return err
		}
		out, err = loadFileTx(ctx, tx, actor.SpaceID, fileID)
		return err
	})
	if err != nil {
		return DriveFile{}, s.failed("restore", err)
	}
	return out, nil
}

// DeleteFilePermanent is files.deletePermanent: every version, then the blobs.
func (s *Service) DeleteFilePermanent(ctx context.Context, actor db.Actor, fileID string) *orpc.Error {
	if s.db == nil {
		return orpc.Unavailable()
	}
	var keys []string
	err := s.db.Tenant(ctx, actor, func(tx pgx.Tx) error {
		root, _, err := familyRootTx(ctx, tx, actor.SpaceID, fileID, false)
		if err != nil {
			return err
		}
		rows, err := tx.Query(ctx, `DELETE FROM "artifacts"
			WHERE "spaceId" = $2 AND (id = $1 OR "rootArtifactId" = $1) RETURNING "storageKey"`, root, actor.SpaceID)
		if err != nil {
			return err
		}
		keys, err = collectKeys(rows)
		return err
	})
	if err != nil {
		return s.failed("deletePermanent", err)
	}
	s.removeBlobs(ctx, actor.SpaceID, keys)
	return nil
}

// EmptyTrash is files.emptyTrash: every trashed file, then every trashed folder. The count is
// the files deleted.
func (s *Service) EmptyTrash(ctx context.Context, actor db.Actor) (int, *orpc.Error) {
	if s.db == nil {
		return 0, orpc.Unavailable()
	}
	var keys []string
	err := s.db.Tenant(ctx, actor, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `DELETE FROM "artifacts"
			WHERE "spaceId" = $1 AND "trashedAt" IS NOT NULL RETURNING "storageKey"`, actor.SpaceID)
		if err != nil {
			return err
		}
		keys, err = collectKeys(rows)
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `DELETE FROM "file_folders" WHERE "spaceId" = $1 AND "trashedAt" IS NOT NULL`, actor.SpaceID)
		return err
	})
	if err != nil {
		return 0, s.failed("emptyTrash", err)
	}
	s.removeBlobs(ctx, actor.SpaceID, keys)
	return len(keys), nil
}

// CreateArtifact is artifacts.create (content/artifacts.ts createOwnedArtifact): the chat
// attachment policy, not the Drive upload policy, and a new version of the bot's or group's
// file of the same name. A group's file is stored under the group's first member.
func (s *Service) CreateArtifact(ctx context.Context, actor db.Actor, input CreateArtifactInput) (LegacyArtifact, *orpc.Error) {
	if s.db == nil || s.store == nil {
		return LegacyArtifact{}, orpc.Unavailable()
	}
	var botID string
	var replayed *LegacyArtifact
	err := s.db.Tenant(ctx, actor, func(tx pgx.Tx) error {
		resolved, err := artifactOwnerBotTx(ctx, tx, actor, input)
		if err != nil {
			return err
		}
		botID = resolved
		replayed, err = findReplayedArtifactTx(ctx, tx, actor, botID, input)
		return err
	})
	if err != nil {
		return LegacyArtifact{}, s.failed("artifacts.create", err)
	}
	if replayed != nil {
		return *replayed, nil
	}
	mimeType, ok := filepolicy.InferAttachmentMIME(input.Name, input.MimeType)
	if !ok {
		return LegacyArtifact{}, orpc.BadRequest("Unsupported or blocked file type for " + input.Name)
	}
	if !filepolicy.IsAllowedAttachmentMIME(mimeType) {
		return LegacyArtifact{}, orpc.BadRequest("Unsupported attachment type: " + mimeType)
	}
	data, decodeErr := filepolicy.DecodeAttachmentBase64(input.ContentBase64, s.maxLegacyBytes)
	if decodeErr != nil {
		return LegacyArtifact{}, orpc.BadRequest(decodeErr.Error())
	}
	slug := filepolicy.SlugifyFilename(input.Name)
	blob, putErr := s.store.PutStream(ctx, actor.SpaceID, bytes.NewReader(data))
	if putErr != nil {
		return LegacyArtifact{}, s.failed("artifacts.create", putErr)
	}
	digest := sha256.Sum256(data)
	hash := hex.EncodeToString(digest[:])
	var description *string
	if input.Description != nil {
		if trimmed := trimOpt(input.Description); trimmed != nil && *trimmed != "" {
			description = trimmed
		}
	}
	var out LegacyArtifact
	var replay bool
	var lastErr error
	for attempt := 0; attempt < maxVersionAllocationAttempts; attempt++ {
		lastErr = s.db.Tenant(ctx, actor, func(tx pgx.Tx) error {
			//writeaudit:dynamic transaction-scoped advisory lock; no row payload
			if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))::text`,
				artifactVersionLockKey(actor.SpaceID, botID, input.GroupID, input.Name)); err != nil {
				return err
			}
			root, version, err := resolveNextArtifactVersionTx(ctx, tx, actor.SpaceID, botID, input.GroupID, input.Name)
			if err != nil {
				return err
			}
			// A retry of the same upload has the same name and target, so it waits on the same lock.
			if raced, err := findReplayedArtifactTx(ctx, tx, actor, botID, input); err != nil || raced != nil {
				if raced != nil {
					out, replay = *raced, true
				}
				return err
			}
			created, err := scanLegacyArtifact(tx.QueryRow(ctx, `INSERT INTO "artifacts"
				(id, "spaceId", "userId", "botId", "groupId", name, slug, description, "mimeType", size, hash,
				 "storageKey", "rootArtifactId", version, "clientNonce", "createdAt", "updatedAt")
				VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, NOW(), NOW())
				RETURNING `+legacyArtifactColumns,
				db.Data(effects.NewID(), actor.SpaceID, actor.UserID, botID, input.GroupID, input.Name, slug,
					description, mimeType, len(data), hash, blob.ID, root, version, input.ClientNonce)...))
			out, replay = created, false
			return err
		})
		if lastErr == nil || !isUniqueViolation(lastErr) {
			break
		}
	}
	if lastErr != nil {
		_ = s.store.Remove(ctx, actor.SpaceID, blob.ID)
		return LegacyArtifact{}, s.failed("artifacts.create", lastErr)
	}
	if replay {
		_ = s.store.Remove(ctx, actor.SpaceID, blob.ID)
	}
	return out, nil
}

const (
	maxVersionAllocationAttempts = 5
	legacyArtifactColumns        = `id, "botId", "groupId", "runId", name, description, "mimeType", size, version, "createdAt"`
)

func scanLegacyArtifact(row pgx.Row) (LegacyArtifact, error) {
	var artifact LegacyArtifact
	var size int
	var createdAt time.Time
	if err := row.Scan(&artifact.ID, &artifact.BotID, &artifact.GroupID, &artifact.RunID, &artifact.Name,
		&artifact.Description, &artifact.MimeType, &size, &artifact.Version, &createdAt); err != nil {
		return LegacyArtifact{}, err
	}
	artifact.Size = int64(size)
	artifact.CreatedAt = formatTime(createdAt)
	return artifact, nil
}

// artifactOwnerBotTx is the routes/content.ts target gate of artifacts.create: the bot must
// exist unarchived in the Space; a group stands in with its first member bot (createdAt, then
// botId), and a group with no active member is not found.
func artifactOwnerBotTx(ctx context.Context, tx pgx.Tx, actor db.Actor, input CreateArtifactInput) (string, error) {
	if input.GroupID == nil {
		var botID string
		err := tx.QueryRow(ctx, `SELECT id FROM "bots" WHERE id = $1 AND "spaceId" = $2 AND "archivedAt" IS NULL`,
			*input.BotID, actor.SpaceID).Scan(&botID)
		if errors.Is(err, pgx.ErrNoRows) {
			return "", artifactNotFound
		}
		return botID, err
	}
	if err := requireArtifactTarget(ctx, tx, actor, nil, input.GroupID); err != nil {
		return "", err
	}
	var botID string
	err := tx.QueryRow(ctx, `SELECT m."botId" FROM "chat_group_members" m JOIN "bots" b ON b.id = m."botId"
		WHERE m."groupId" = $1 AND b."archivedAt" IS NULL ORDER BY m."createdAt" ASC, m."botId" ASC LIMIT 1`,
		*input.GroupID).Scan(&botID)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", artifactNotFound
	}
	return botID, err
}

// findReplayedArtifactTx is findReplayedArtifact: the artifact an earlier call with this nonce
// created. A nonce reused for another bot or group is not found.
func findReplayedArtifactTx(ctx context.Context, tx pgx.Tx, actor db.Actor, botID string, input CreateArtifactInput) (*LegacyArtifact, error) {
	if input.ClientNonce == nil || *input.ClientNonce == "" {
		return nil, nil
	}
	row := tx.QueryRow(ctx, `SELECT `+legacyArtifactColumns+` FROM "artifacts"
		WHERE "spaceId" = $1 AND "userId" = $2 AND "clientNonce" = $3 LIMIT 1`,
		actor.SpaceID, actor.UserID, *input.ClientNonce)
	found, err := scanLegacyArtifact(row)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var sameTarget bool
	if input.GroupID != nil {
		sameTarget = found.GroupID != nil && *found.GroupID == *input.GroupID
	} else {
		sameTarget = found.BotID != nil && *found.BotID == botID && found.GroupID == nil
	}
	if !sameTarget {
		return nil, artifactNotFound
	}
	return &found, nil
}

// artifactVersionLockKey is artifactVersionLockKey (artifact-versions.ts) for a call with a
// bot and no folder: the same identity as the name lookup.
func artifactVersionLockKey(spaceID, botID string, groupID *string, name string) string {
	group := ""
	if groupID != nil {
		group = *groupID
	}
	return strings.Join([]string{spaceID, botID, group, jstext.Lower(name)}, "\x1f")
}

// resolveNextArtifactVersionTx is resolveNextArtifactVersion: the newest listed, active,
// non-standalone file of this bot and group whose name matches case-insensitively (ILIKE
// over the raw name, so "%" and "_" in it are wildcards, as Prisma's `insensitive` makes
// them) is the previous version.
func resolveNextArtifactVersionTx(ctx context.Context, tx pgx.Tx, spaceID, botID string, groupID *string, name string) (*string, int, error) {
	var previousID string
	var previousRoot *string
	var previousVersion int
	err := tx.QueryRow(ctx, `SELECT id, "rootArtifactId", version FROM "artifacts"
		WHERE "spaceId" = $1 AND "botId" = $2 AND "groupId" IS NOT DISTINCT FROM $3::text
			AND "trashedAt" IS NULL AND name ILIKE $4 AND standalone = false
			AND "mimeType" <> ALL($5::text[])
		ORDER BY version DESC, "createdAt" DESC LIMIT 1`,
		spaceID, botID, groupID, name, hiddenDriveMIMETypes).Scan(&previousID, &previousRoot, &previousVersion)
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

// DeleteArtifactFamily is artifacts.remove (content/artifacts.ts deleteArtifactFamily): the
// anchor must be a file of the Space that is not a kept screenshot. Versions go one at a time,
// blob first and then row, the root last and only while it has no version left.
func (s *Service) DeleteArtifactFamily(ctx context.Context, actor db.Actor, artifactID string) *orpc.Error {
	if s.db == nil || s.store == nil {
		return orpc.Unavailable()
	}
	var rootID string
	err := s.db.Tenant(ctx, actor, func(tx pgx.Tx) error {
		var anchorRoot *string
		err := tx.QueryRow(ctx, `SELECT "rootArtifactId" FROM "artifacts"
			WHERE id = $1 AND "spaceId" = $2 AND "mimeType" <> ALL($3::text[])`,
			artifactID, actor.SpaceID, stepScreenshotMIMETypes).Scan(&anchorRoot)
		if errors.Is(err, pgx.ErrNoRows) {
			return artifactNotFound
		}
		rootID = artifactID
		if anchorRoot != nil {
			rootID = *anchorRoot
		}
		return err
	})
	if err != nil {
		return s.failed("artifacts.remove", err)
	}
	for {
		type member struct{ id, key string }
		var members []member
		err := s.db.Tenant(ctx, actor, func(tx pgx.Tx) error {
			rows, err := tx.Query(ctx, `SELECT id, "storageKey" FROM "artifacts"
				WHERE "spaceId" = $1 AND (id = $2 OR "rootArtifactId" = $2)`, actor.SpaceID, rootID)
			if err != nil {
				return err
			}
			defer rows.Close()
			for rows.Next() {
				var m member
				if err := rows.Scan(&m.id, &m.key); err != nil {
					return err
				}
				members = append(members, m)
			}
			return rows.Err()
		})
		if err != nil {
			return s.failed("artifacts.remove", err)
		}
		if len(members) == 0 {
			return nil
		}
		var child *member
		root := false
		for index := range members {
			if members[index].id == rootID {
				root = true
			} else if child == nil {
				child = &members[index]
			}
		}
		if child == nil && !root {
			return artifactNotFound
		}
		if child != nil {
			if err := s.store.Remove(ctx, actor.SpaceID, child.key); err != nil {
				return s.failed("artifacts.remove", err)
			}
			err := s.db.Tenant(ctx, actor, func(tx pgx.Tx) error {
				_, err := tx.Exec(ctx, `DELETE FROM "artifacts" WHERE id = $1 AND "spaceId" = $2`, child.id, actor.SpaceID)
				return err
			})
			if err != nil {
				return s.failed("artifacts.remove", err)
			}
			continue
		}
		var hasVersion bool
		err = s.db.Tenant(ctx, actor, func(tx pgx.Tx) error {
			var key string
			err := tx.QueryRow(ctx, `SELECT "storageKey" FROM "artifacts" WHERE id = $1 AND "spaceId" = $2 FOR UPDATE`,
				rootID, actor.SpaceID).Scan(&key)
			if errors.Is(err, pgx.ErrNoRows) {
				return nil
			}
			if err != nil {
				return err
			}
			if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM "artifacts" WHERE "rootArtifactId" = $1)`, rootID).Scan(&hasVersion); err != nil || hasVersion {
				return err
			}
			if err := s.store.Remove(ctx, actor.SpaceID, key); err != nil {
				return err
			}
			_, err = tx.Exec(ctx, `DELETE FROM "artifacts" WHERE id = $1 AND "spaceId" = $2`, rootID, actor.SpaceID)
			return err
		})
		if err != nil {
			return s.failed("artifacts.remove", err)
		}
		if !hasVersion {
			return nil
		}
	}
}
