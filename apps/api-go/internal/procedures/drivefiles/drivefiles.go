// Package drivefiles exposes the Space Drive `files.*` and legacy `artifacts.*`
// oRPC procedures backed by internal/drive.
package drivefiles

import (
	"context"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/drive"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/local"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
)

// Procedures builds the local.Procedure entries for Space Drive and legacy artifacts: the reads and the writes.
func Procedures(svc *drive.Service) []local.Procedure {
	return append(writeProcedures(svc), []local.Procedure{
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
				result, failure := svc.List(ctx, actor, req)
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
	}...)
}
