// Package drivefiles exposes the Space Drive `files.*` and legacy `artifacts.*`
// oRPC procedures backed by internal/drive.
package drivefiles

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/drive"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/local"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
)

type nullableString struct {
	Present bool
	Value   *string
}

func (n *nullableString) UnmarshalJSON(data []byte) error {
	n.Present = true
	if string(data) == "null" {
		n.Value = nil
		return nil
	}
	var s string
	if err := json.Unmarshal(data, &s); err != nil {
		return err
	}
	n.Value = &s
	return nil
}

// Procedures builds the local.Procedure entries for Space Drive and legacy artifacts mutations.
func Procedures(svc *drive.Service) []local.Procedure {
	ok := map[string]any{"ok": true}
	return []local.Procedure{
		{
			Name:     "files.list",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				if svc == nil {
					return nil, orpc.Unavailable()
				}
				req, failure := parseList(input)
				if failure != nil {
					return nil, failure
				}
				result, failure := svc.List(ctx, actor, drive.ListInput{
					FolderID:   req.FolderID,
					AllFolders: req.AllFolders,
					BotID:      req.BotID,
					MadeByBots: req.MadeByBots,
					Category:   req.Category,
					Query:      req.Query,
					Trashed:    req.Trashed,
					SortBy:     req.SortBy,
					SortDir:    req.SortDir,
					Cursor:     req.Cursor,
					Limit:      req.Limit,
				})
				if failure != nil {
					return nil, failure
				}
				if !validListResult(result) {
					return nil, shared.OutputInvalid()
				}
				return result, nil
			},
		},
		{
			Name:     "files.get",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				if svc == nil {
					return nil, orpc.Unavailable()
				}
				id, failure := parseFileID(input)
				if failure != nil {
					return nil, failure
				}
				file, failure := svc.GetFile(ctx, actor, id)
				if failure != nil {
					return nil, failure
				}
				if !validDriveFile(file) {
					return nil, shared.OutputInvalid()
				}
				return file, nil
			},
		},
		{
			Name:     "files.folderTree",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, _ orpc.Input) (any, *orpc.Error) {
				if svc == nil {
					return nil, orpc.Unavailable()
				}
				folders, failure := svc.FolderTree(ctx, actor)
				if failure != nil {
					return nil, failure
				}
				if !validFolderTree(folders) {
					return nil, shared.OutputInvalid()
				}
				return map[string]any{"folders": folders}, nil
			},
		},
		{
			Name:     "files.changes",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				if svc == nil {
					return nil, orpc.Unavailable()
				}
				req, failure := parseChanges(input)
				if failure != nil {
					return nil, failure
				}
				result, failure := svc.Changes(ctx, actor, req.Cursor, req.Limit)
				if failure != nil {
					return nil, failure
				}
				if !validChangesResult(result) {
					return nil, shared.OutputInvalid()
				}
				return result, nil
			},
		},
		{
			Name: "files.createFolder",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				if svc == nil {
					return nil, orpc.Unavailable()
				}
				var req struct {
					ParentID *string `json:"parentId"`
					Name     string  `json:"name"`
				}
				if failure := input.DecodeInto(&req); failure != nil {
					return nil, failure
				}
				return svc.CreateFolder(ctx, actor, req.ParentID, req.Name)
			},
		},
		{
			Name: "files.renameFolder",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				if svc == nil {
					return nil, orpc.Unavailable()
				}
				var req struct {
					FolderID string `json:"folderId"`
					Name     string `json:"name"`
				}
				if failure := input.DecodeInto(&req); failure != nil {
					return nil, failure
				}
				id, failure := decodeID(req.FolderID, "folderId")
				if failure != nil {
					return nil, failure
				}
				return svc.RenameFolder(ctx, actor, id, req.Name)
			},
		},
		{
			Name: "files.moveFolder",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				if svc == nil {
					return nil, orpc.Unavailable()
				}
				var req struct {
					FolderID string  `json:"folderId"`
					ParentID *string `json:"parentId"`
				}
				if failure := input.DecodeInto(&req); failure != nil {
					return nil, failure
				}
				id, failure := decodeID(req.FolderID, "folderId")
				if failure != nil {
					return nil, failure
				}
				return svc.MoveFolder(ctx, actor, id, req.ParentID)
			},
		},
		{
			Name: "files.trashFolder",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				if svc == nil {
					return nil, orpc.Unavailable()
				}
				var req struct {
					FolderID string `json:"folderId"`
				}
				if failure := input.DecodeInto(&req); failure != nil {
					return nil, failure
				}
				id, failure := decodeID(req.FolderID, "folderId")
				if failure != nil {
					return nil, failure
				}
				if failure := svc.TrashFolder(ctx, actor, id); failure != nil {
					return nil, failure
				}
				return ok, nil
			},
		},
		{
			Name: "files.restoreFolder",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				if svc == nil {
					return nil, orpc.Unavailable()
				}
				var req struct {
					FolderID string `json:"folderId"`
				}
				if failure := input.DecodeInto(&req); failure != nil {
					return nil, failure
				}
				id, failure := decodeID(req.FolderID, "folderId")
				if failure != nil {
					return nil, failure
				}
				return svc.RestoreFolder(ctx, actor, id)
			},
		},
		{
			Name: "files.deleteFolder",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				if svc == nil {
					return nil, orpc.Unavailable()
				}
				var req struct {
					FolderID string `json:"folderId"`
				}
				if failure := input.DecodeInto(&req); failure != nil {
					return nil, failure
				}
				id, failure := decodeID(req.FolderID, "folderId")
				if failure != nil {
					return nil, failure
				}
				if failure := svc.DeleteFolderPermanent(ctx, actor, id); failure != nil {
					return nil, failure
				}
				return ok, nil
			},
		},
		{
			Name: "files.rename",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				if svc == nil {
					return nil, orpc.Unavailable()
				}
				var req struct {
					FileID string `json:"fileId"`
					Name   string `json:"name"`
				}
				if failure := input.DecodeInto(&req); failure != nil {
					return nil, failure
				}
				id, failure := decodeID(req.FileID, "fileId")
				if failure != nil {
					return nil, failure
				}
				return svc.RenameFile(ctx, actor, id, req.Name)
			},
		},
		{
			Name: "files.update",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				if svc == nil {
					return nil, orpc.Unavailable()
				}
				var req struct {
					FileID      string         `json:"fileId"`
					Name        *string        `json:"name"`
					Description nullableString `json:"description"`
					Slug        nullableString `json:"slug"`
				}
				if failure := input.DecodeInto(&req); failure != nil {
					return nil, failure
				}
				id, failure := decodeID(req.FileID, "fileId")
				if failure != nil {
					return nil, failure
				}
				return svc.UpdateFile(ctx, actor, drive.UpdateFileInput{
					FileID:         id,
					Name:           req.Name,
					HasDescription: req.Description.Present,
					Description:    req.Description.Value,
					HasSlug:        req.Slug.Present,
					Slug:           req.Slug.Value,
				})
			},
		},
		{
			Name: "files.move",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				if svc == nil {
					return nil, orpc.Unavailable()
				}
				var req struct {
					FileID   string  `json:"fileId"`
					FolderID *string `json:"folderId"`
				}
				if failure := input.DecodeInto(&req); failure != nil {
					return nil, failure
				}
				id, failure := decodeID(req.FileID, "fileId")
				if failure != nil {
					return nil, failure
				}
				return svc.MoveFile(ctx, actor, id, req.FolderID)
			},
		},
		{
			Name: "files.trash",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				if svc == nil {
					return nil, orpc.Unavailable()
				}
				var req struct {
					FileID string `json:"fileId"`
				}
				if failure := input.DecodeInto(&req); failure != nil {
					return nil, failure
				}
				id, failure := decodeID(req.FileID, "fileId")
				if failure != nil {
					return nil, failure
				}
				if failure := svc.TrashFile(ctx, actor, id); failure != nil {
					return nil, failure
				}
				return ok, nil
			},
		},
		{
			Name: "files.restore",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				if svc == nil {
					return nil, orpc.Unavailable()
				}
				var req struct {
					FileID string `json:"fileId"`
				}
				if failure := input.DecodeInto(&req); failure != nil {
					return nil, failure
				}
				id, failure := decodeID(req.FileID, "fileId")
				if failure != nil {
					return nil, failure
				}
				return svc.RestoreFile(ctx, actor, id)
			},
		},
		{
			Name: "files.deletePermanent",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				if svc == nil {
					return nil, orpc.Unavailable()
				}
				var req struct {
					FileID string `json:"fileId"`
				}
				if failure := input.DecodeInto(&req); failure != nil {
					return nil, failure
				}
				id, failure := decodeID(req.FileID, "fileId")
				if failure != nil {
					return nil, failure
				}
				if failure := svc.DeleteFilePermanent(ctx, actor, id); failure != nil {
					return nil, failure
				}
				return ok, nil
			},
		},
		{
			Name: "files.emptyTrash",
			Serve: func(ctx context.Context, actor db.Actor, _ orpc.Input) (any, *orpc.Error) {
				if svc == nil {
					return nil, orpc.Unavailable()
				}
				deleted, failure := svc.EmptyTrash(ctx, actor)
				if failure != nil {
					return nil, failure
				}
				return map[string]any{"ok": true, "deletedFiles": deleted}, nil
			},
		},
		{
			Name: "artifacts.create",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				if svc == nil {
					return nil, orpc.Unavailable()
				}
				var req drive.LegacyArtifactCreateInput
				if failure := input.DecodeInto(&req); failure != nil {
					return nil, failure
				}
				if (req.BotID == nil || strings.TrimSpace(*req.BotID) == "") && (req.GroupID == nil || strings.TrimSpace(*req.GroupID) == "") {
					return nil, orpc.InvalidInput(map[string]any{"message": "botId or groupId is required"})
				}
				return svc.CreateBase64Artifact(ctx, actor, req)
			},
		},
		{
			Name:     "artifacts.get",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				if svc == nil {
					return nil, orpc.Unavailable()
				}
				req, failure := parseArtifactGet(input)
				if failure != nil {
					return nil, failure
				}
				item, failure := svc.GetBase64Artifact(ctx, actor, req.ArtifactID, req.BotID, req.GroupID)
				if failure != nil {
					return nil, failure
				}
				if !validArtifactContent(item) {
					return nil, shared.OutputInvalid()
				}
				return item, nil
			},
		},
		{
			Name:     "artifacts.getById",
			ReadOnly: true,
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				if svc == nil {
					return nil, orpc.Unavailable()
				}
				id, failure := parseArtifactID(input)
				if failure != nil {
					return nil, failure
				}
				item, failure := svc.GetBase64Artifact(ctx, actor, id, nil, nil)
				if failure != nil {
					return nil, failure
				}
				if !validArtifactContent(item) {
					return nil, shared.OutputInvalid()
				}
				return item, nil
			},
		},
		{
			Name: "artifacts.remove",
			Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
				if svc == nil {
					return nil, orpc.Unavailable()
				}
				var req struct {
					ArtifactID string `json:"artifactId"`
				}
				if failure := input.DecodeInto(&req); failure != nil {
					return nil, failure
				}
				id, failure := decodeID(req.ArtifactID, "artifactId")
				if failure != nil {
					return nil, failure
				}
				if failure := svc.DeleteFilePermanent(ctx, actor, id); failure != nil {
					return nil, failure
				}
				return ok, nil
			},
		},
	}
}
