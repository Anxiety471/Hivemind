package integration

import (
	"bytes"
	"context"
	"encoding/base64"
	"fmt"
	"io"
	"sort"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/drive"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/filestore"
)

// The Drive upload and artifacts.create allocate a file's next version the way
// withResolvedArtifactVersion does (packages/db/src/artifacts/artifact-versions.ts:57-85): an
// advisory lock queues same-name publishes, the previous version is found with ILIKE, a hidden
// MIME type never joins a history, and the folder narrows the lookup only in drive scope.

func uploadService(t *testing.T, database *db.DB) *drive.Service {
	t.Helper()
	return drive.NewService(database, filestore.NewLocalStore(t.TempDir(), nil), nil, 0, 0, nil)
}

func uploadFile(t *testing.T, svc *drive.Service, actor db.Actor, params drive.UploadParams, body string) drive.DriveFile {
	t.Helper()
	file, failure := svc.UploadStream(context.Background(), actor, params, io.Reader(bytes.NewReader([]byte(body))))
	if failure != nil {
		t.Fatalf("upload %q: %d %s", params.Name, failure.Status, failure.Message)
	}
	return file
}

type versionRow struct {
	ID, Root, Folder string
	Version          int
}

func artifactRows(t *testing.T, database *db.DB, space, name string) []versionRow {
	t.Helper()
	var out []versionRow
	err := database.System(context.Background(), "read artifact versions", func(tx pgx.Tx) error {
		rows, err := tx.Query(context.Background(), `SELECT id, version, COALESCE("rootArtifactId", ''), COALESCE("folderId", '')
			FROM artifacts WHERE "spaceId" = $1 AND name = $2 ORDER BY version, "createdAt"`, space, name)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var row versionRow
			if err := rows.Scan(&row.ID, &row.Version, &row.Root, &row.Folder); err != nil {
				return err
			}
			out = append(out, row)
		}
		return rows.Err()
	})
	if err != nil {
		t.Fatal(err)
	}
	return out
}

// requireOneFamily fails unless the rows are one family of versions 1..len: a single root row
// (no rootArtifactId) and every other row pointing at it.
func requireOneFamily(t *testing.T, rows []versionRow, want int) {
	t.Helper()
	if len(rows) != want {
		t.Fatalf("rows = %+v, want %d", rows, want)
	}
	var root string
	for index, row := range rows {
		if row.Version != index+1 {
			t.Fatalf("versions are not 1..%d: %+v", want, rows)
		}
		if row.Root == "" {
			if root != "" {
				t.Fatalf("two root rows: %+v", rows)
			}
			root = row.ID
		}
	}
	for _, row := range rows {
		if row.Root != "" && row.Root != root {
			t.Fatalf("row %+v is not in the family of %s: %+v", row, root, rows)
		}
	}
	if root == "" {
		t.Fatalf("no root row: %+v", rows)
	}
}

func TestUploadConcurrentFirstUploadsShareOneFamily(t *testing.T) {
	database := openTestDB(t)
	s := seed(t, database)
	actor := db.Actor{UserID: s.UserID, SpaceID: s.Space1}
	svc := uploadService(t, database)

	const uploads = 8
	versions := make([]int, uploads)
	var wg sync.WaitGroup
	for i := 0; i < uploads; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			file, failure := svc.UploadStream(context.Background(), actor,
				drive.UploadParams{Name: "dup.txt", MimeType: "text/plain", Source: "upload"},
				bytes.NewReader([]byte(fmt.Sprintf("body %d", i))))
			if failure != nil {
				t.Errorf("upload %d: %d %s", i, failure.Status, failure.Message)
				return
			}
			versions[i] = file.Version
		}()
	}
	wg.Wait()
	sort.Ints(versions)
	for i, version := range versions {
		if version != i+1 {
			t.Fatalf("answered versions = %v, want 1..%d", versions, uploads)
		}
	}
	requireOneFamily(t, artifactRows(t, database, s.Space1, "dup.txt"), uploads)
}

// A publish through artifacts.create and one through the Drive upload of the same bot's file
// share the advisory lock, so a mix of both still makes one family.
func TestUploadAndArtifactCreateShareTheVersionLock(t *testing.T) {
	database := openTestDB(t)
	s := seed(t, database)
	actor := db.Actor{UserID: s.UserID, SpaceID: s.Space1}
	svc := uploadService(t, database)
	bot := "mixbot-" + s.UserID
	addBot(t, database, bot, s.Space1, s.UserID, "Mix")

	const each = 4
	var wg sync.WaitGroup
	for i := 0; i < each; i++ {
		wg.Add(2)
		go func() {
			defer wg.Done()
			if _, failure := svc.UploadStream(context.Background(), actor,
				drive.UploadParams{Name: "mix.txt", MimeType: "text/plain", Source: "chat", BotID: &bot},
				bytes.NewReader([]byte(fmt.Sprintf("upload %d", i)))); failure != nil {
				t.Errorf("upload %d: %d %s", i, failure.Status, failure.Message)
			}
		}()
		go func() {
			defer wg.Done()
			if _, failure := svc.CreateArtifact(context.Background(), actor, drive.CreateArtifactInput{
				BotID: &bot, Name: "mix.txt", MimeType: "text/plain",
				ContentBase64: base64.StdEncoding.EncodeToString([]byte(fmt.Sprintf("create %d", i))),
			}); failure != nil {
				t.Errorf("create %d: %d %s", i, failure.Status, failure.Message)
			}
		}()
	}
	wg.Wait()
	requireOneFamily(t, artifactRows(t, database, s.Space1, "mix.txt"), 2*each)
}

func TestUploadMovedFileKeepsItsFamilyForABotUpload(t *testing.T) {
	database := openTestDB(t)
	s := seed(t, database)
	actor := db.Actor{UserID: s.UserID, SpaceID: s.Space1}
	svc := uploadService(t, database)
	bot := "mvbot-" + s.UserID
	addBot(t, database, bot, s.Space1, s.UserID, "Mv")

	first := uploadFile(t, svc, actor, drive.UploadParams{Name: "r.txt", MimeType: "text/plain", Source: "chat", BotID: &bot}, "one")
	folder := "mvf-" + s.UserID
	exec(t, database, `INSERT INTO file_folders (id, "spaceId", "createdByUserId", name, "updatedAt") VALUES ($1, $2, $3, 'F', NOW())`, folder, s.Space1, s.UserID)
	exec(t, database, `UPDATE artifacts SET "folderId" = $1 WHERE id = $2`, folder, first.ID)

	// No folder named: a bot's lookup is not narrowed by the folder, so the moved file is the
	// previous version.
	second := uploadFile(t, svc, actor, drive.UploadParams{Name: "r.txt", MimeType: "text/plain", Source: "chat", BotID: &bot}, "two")
	if second.Version != 2 || second.VersionCount != 2 {
		t.Fatalf("second upload = v%d count %d, want v2 count 2", second.Version, second.VersionCount)
	}
	requireOneFamily(t, artifactRows(t, database, s.Space1, "r.txt"), 2)

	// Naming a folder narrows the lookup to it: another folder starts its own family.
	other := "mvg-" + s.UserID
	exec(t, database, `INSERT INTO file_folders (id, "spaceId", "createdByUserId", name, "updatedAt") VALUES ($1, $2, $3, 'G', NOW())`, other, s.Space1, s.UserID)
	third := uploadFile(t, svc, actor, drive.UploadParams{Name: "r.txt", MimeType: "text/plain", Source: "chat", BotID: &bot, FolderID: &other}, "three")
	if third.Version != 1 {
		t.Fatalf("upload into another folder = v%d, want v1", third.Version)
	}
}

// Without a bot or group the folder is part of the identity: one name in two folders is two files.
func TestUploadDriveScopeSeparatesFolders(t *testing.T) {
	database := openTestDB(t)
	s := seed(t, database)
	actor := db.Actor{UserID: s.UserID, SpaceID: s.Space1}
	svc := uploadService(t, database)
	folder := "dsf-" + s.UserID
	exec(t, database, `INSERT INTO file_folders (id, "spaceId", "createdByUserId", name, "updatedAt") VALUES ($1, $2, $3, 'F', NOW())`, folder, s.Space1, s.UserID)

	root := uploadFile(t, svc, actor, drive.UploadParams{Name: "d.txt", MimeType: "text/plain", Source: "upload"}, "one")
	inFolder := uploadFile(t, svc, actor, drive.UploadParams{Name: "d.txt", MimeType: "text/plain", Source: "upload", FolderID: &folder}, "two")
	again := uploadFile(t, svc, actor, drive.UploadParams{Name: "D.TXT", MimeType: "text/plain", Source: "upload", FolderID: &folder}, "three")
	if root.Version != 1 || inFolder.Version != 1 || again.Version != 2 {
		t.Fatalf("versions = %d, %d, %d; want 1, 1, 2", root.Version, inFolder.Version, again.Version)
	}
}

// A kept step screenshot never starts or joins a file's history, and Prisma's insensitive match
// is an ILIKE, so "_" in a name is a wildcard (TypeScript's quirk, kept).
func TestUploadSkipsHiddenFamiliesAndMatchesILike(t *testing.T) {
	database := openTestDB(t)
	s := seed(t, database)
	actor := db.Actor{UserID: s.UserID, SpaceID: s.Space1}
	svc := uploadService(t, database)
	bot := "hdbot-" + s.UserID
	addBot(t, database, bot, s.Space1, s.UserID, "Hd")

	exec(t, database, `INSERT INTO artifacts (id, "spaceId", "userId", "botId", name, "mimeType", size, hash, "storageKey", version, "updatedAt")
		VALUES ($1, $2, $3, $4, 'shot.png', 'image/png;profile=step-screenshot', 1, 'h', 'k', 1, NOW())`, "hid-"+s.UserID, s.Space1, s.UserID, bot)
	png := "\x89PNG\r\n\x1a\nxxxx"
	shot := uploadFile(t, svc, actor, drive.UploadParams{Name: "shot.png", MimeType: "image/png", Source: "chat", BotID: &bot}, png)
	if shot.Version != 1 || shot.VersionCount != 1 {
		t.Fatalf("upload over a hidden screenshot = v%d count %d, want v1 count 1", shot.Version, shot.VersionCount)
	}
	rows := artifactRows(t, database, s.Space1, "shot.png")
	if len(rows) != 2 || rows[1].Root != "" && rows[1].Root == "hid-"+s.UserID {
		t.Fatalf("the upload joined the hidden family: %+v", rows)
	}

	uploadFile(t, svc, actor, drive.UploadParams{Name: "abc.txt", MimeType: "text/plain", Source: "chat", BotID: &bot}, "one")
	wild := uploadFile(t, svc, actor, drive.UploadParams{Name: "a_c.txt", MimeType: "text/plain", Source: "chat", BotID: &bot}, "two")
	if wild.Version != 2 {
		t.Fatalf("a_c.txt after abc.txt = v%d, want v2 (ILIKE wildcard)", wild.Version)
	}
}

// Concurrent retries of one clientNonce answer the same file.
func TestUploadNonceRetriesAnswerOneFile(t *testing.T) {
	database := openTestDB(t)
	s := seed(t, database)
	actor := db.Actor{UserID: s.UserID, SpaceID: s.Space1}
	svc := uploadService(t, database)
	nonce := "nonce-" + s.UserID

	const retries = 6
	ids := make([]string, retries)
	var wg sync.WaitGroup
	for i := 0; i < retries; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			file, failure := svc.UploadStream(context.Background(), actor,
				drive.UploadParams{Name: "n.txt", MimeType: "text/plain", Source: "upload", ClientNonce: &nonce},
				bytes.NewReader([]byte("same")))
			if failure != nil {
				t.Errorf("retry %d: %d %s", i, failure.Status, failure.Message)
				return
			}
			ids[i] = file.ID
		}()
	}
	wg.Wait()
	for _, id := range ids {
		if id != ids[0] {
			t.Fatalf("retries answered different files: %v", ids)
		}
	}
	requireOneFamily(t, artifactRows(t, database, s.Space1, "n.txt"), 1)
}
