package drivefiles

import (
	"context"
	"regexp"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/drive"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/local"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/validate"
)

// The Drive write procedures (packages/contracts/src/artifacts/files-rpc.ts:62-90 and
// artifacts-rpc.ts:74-101). Each parses its input as the zod schema does, runs the service
// call, and validates what it answers against the output schema: the write has been made by
// then, so a row outside the schema is a 500 after the fact, as oRPC gives it.

const (
	nameMaxLength        = 255
	descriptionMaxLength = 280
	slugMaxLength        = 120
	clientNonceMaxLength = 200
)

var slugPattern = regexp.MustCompile(`^[a-z0-9]+(?:-[a-z0-9]+)*$`)

// writeProcedures lists files.createFolder .. files.emptyTrash and artifacts.create/remove.
func writeProcedures(svc *drive.Service) []local.Procedure {
	ok := map[string]any{"ok": true}
	folderProcedure := func(name string, parse func(orpc.Input) (func(context.Context, db.Actor) (drive.FileFolder, *orpc.Error), *orpc.Error)) local.Procedure {
		return local.Procedure{Name: name, Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
			if svc == nil {
				return nil, orpc.Unavailable()
			}
			run, failure := parse(input)
			if failure != nil {
				return nil, failure
			}
			folder, failure := run(ctx, actor)
			if failure != nil {
				return nil, failure
			}
			if !validFileFolder(folder) {
				return nil, shared.OutputInvalid()
			}
			return folder, nil
		}}
	}
	fileProcedure := func(name string, parse func(orpc.Input) (func(context.Context, db.Actor) (drive.DriveFile, *orpc.Error), *orpc.Error)) local.Procedure {
		return local.Procedure{Name: name, Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
			if svc == nil {
				return nil, orpc.Unavailable()
			}
			run, failure := parse(input)
			if failure != nil {
				return nil, failure
			}
			file, failure := run(ctx, actor)
			if failure != nil {
				return nil, failure
			}
			if !validDriveFile(file) {
				return nil, shared.OutputInvalid()
			}
			return file, nil
		}}
	}
	okProcedure := func(name, key string, run func(context.Context, db.Actor, string) *orpc.Error) local.Procedure {
		return local.Procedure{Name: name, Serve: func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
			if svc == nil {
				return nil, orpc.Unavailable()
			}
			id, failure := parseKeyedID(input, key)
			if failure != nil {
				return nil, failure
			}
			if failure := run(ctx, actor, id); failure != nil {
				return nil, failure
			}
			return ok, nil
		}}
	}
	idFolder := func(name string, run func(context.Context, db.Actor, string) (drive.FileFolder, *orpc.Error)) local.Procedure {
		return folderProcedure(name, func(input orpc.Input) (func(context.Context, db.Actor) (drive.FileFolder, *orpc.Error), *orpc.Error) {
			id, failure := parseKeyedID(input, "folderId")
			if failure != nil {
				return nil, failure
			}
			return func(ctx context.Context, actor db.Actor) (drive.FileFolder, *orpc.Error) { return run(ctx, actor, id) }, nil
		})
	}
	return []local.Procedure{
		folderProcedure("files.createFolder", func(input orpc.Input) (func(context.Context, db.Actor) (drive.FileFolder, *orpc.Error), *orpc.Error) {
			parentID, name, failure := parseCreateFolder(input)
			if failure != nil {
				return nil, failure
			}
			return func(ctx context.Context, actor db.Actor) (drive.FileFolder, *orpc.Error) {
				return svc.CreateFolder(ctx, actor, parentID, name)
			}, nil
		}),
		folderProcedure("files.renameFolder", func(input orpc.Input) (func(context.Context, db.Actor) (drive.FileFolder, *orpc.Error), *orpc.Error) {
			id, name, failure := parseRenameFolder(input)
			if failure != nil {
				return nil, failure
			}
			return func(ctx context.Context, actor db.Actor) (drive.FileFolder, *orpc.Error) {
				return svc.RenameFolder(ctx, actor, id, name)
			}, nil
		}),
		folderProcedure("files.moveFolder", func(input orpc.Input) (func(context.Context, db.Actor) (drive.FileFolder, *orpc.Error), *orpc.Error) {
			id, parentID, failure := parseMoveFolder(input)
			if failure != nil {
				return nil, failure
			}
			return func(ctx context.Context, actor db.Actor) (drive.FileFolder, *orpc.Error) {
				return svc.MoveFolder(ctx, actor, id, parentID)
			}, nil
		}),
		okProcedure("files.trashFolder", "folderId", func(ctx context.Context, actor db.Actor, id string) *orpc.Error {
			return svc.TrashFolder(ctx, actor, id)
		}),
		idFolder("files.restoreFolder", svc.RestoreFolder),
		okProcedure("files.deleteFolder", "folderId", func(ctx context.Context, actor db.Actor, id string) *orpc.Error {
			return svc.DeleteFolderPermanent(ctx, actor, id)
		}),
		fileProcedure("files.rename", func(input orpc.Input) (func(context.Context, db.Actor) (drive.DriveFile, *orpc.Error), *orpc.Error) {
			id, name, failure := parseRenameFile(input)
			if failure != nil {
				return nil, failure
			}
			return func(ctx context.Context, actor db.Actor) (drive.DriveFile, *orpc.Error) {
				return svc.RenameFile(ctx, actor, id, name)
			}, nil
		}),
		fileProcedure("files.update", func(input orpc.Input) (func(context.Context, db.Actor) (drive.DriveFile, *orpc.Error), *orpc.Error) {
			update, failure := parseUpdateFile(input)
			if failure != nil {
				return nil, failure
			}
			return func(ctx context.Context, actor db.Actor) (drive.DriveFile, *orpc.Error) {
				return svc.UpdateFile(ctx, actor, update)
			}, nil
		}),
		fileProcedure("files.move", func(input orpc.Input) (func(context.Context, db.Actor) (drive.DriveFile, *orpc.Error), *orpc.Error) {
			id, folderID, failure := parseMoveFile(input)
			if failure != nil {
				return nil, failure
			}
			return func(ctx context.Context, actor db.Actor) (drive.DriveFile, *orpc.Error) {
				return svc.MoveFile(ctx, actor, id, folderID)
			}, nil
		}),
		okProcedure("files.trash", "fileId", func(ctx context.Context, actor db.Actor, id string) *orpc.Error {
			return svc.TrashFile(ctx, actor, id)
		}),
		fileProcedure("files.restore", func(input orpc.Input) (func(context.Context, db.Actor) (drive.DriveFile, *orpc.Error), *orpc.Error) {
			id, failure := parseKeyedID(input, "fileId")
			if failure != nil {
				return nil, failure
			}
			return func(ctx context.Context, actor db.Actor) (drive.DriveFile, *orpc.Error) {
				return svc.RestoreFile(ctx, actor, id)
			}, nil
		}),
		okProcedure("files.deletePermanent", "fileId", func(ctx context.Context, actor db.Actor, id string) *orpc.Error {
			return svc.DeleteFilePermanent(ctx, actor, id)
		}),
		{
			// emptyTrash declares no input, so nothing the caller sends is read.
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
				create, failure := parseCreateArtifact(input)
				if failure != nil {
					return nil, failure
				}
				artifact, failure := svc.CreateArtifact(ctx, actor, create)
				if failure != nil {
					return nil, failure
				}
				if !validLegacyArtifact(artifact) {
					return nil, shared.OutputInvalid()
				}
				return artifact, nil
			},
		},
		okProcedure("artifacts.remove", "artifactId", func(ctx context.Context, actor db.Actor, id string) *orpc.Error {
			return svc.DeleteArtifactFamily(ctx, actor, id)
		}),
	}
}

// idField reads z.string().min(1), the contract's Id; the value is kept verbatim.
func idField(object *validate.Object, key string, found *[]validate.Issue) string {
	text, issues := validate.String(validate.Path{key}, object.Field(key), validate.StringRules{Min: 1})
	*found = append(*found, issues...)
	return text
}

// nullableIDField reads Id.nullable(): required, and a present null is the root.
func nullableIDField(object *validate.Object, key string, found *[]validate.Issue) *string {
	if object.Field(key) == nil {
		return nil
	}
	text, issues := validate.String(validate.Path{key}, object.Field(key), validate.StringRules{Min: 1})
	*found = append(*found, issues...)
	if issues != nil {
		return nil
	}
	return &text
}

// invalidDriveName is invalidDriveName (files.ts:12): the dot names, the separators and the
// control characters. It runs on the trimmed value.
func invalidDriveName(name string) bool {
	if name == "." || name == ".." {
		return true
	}
	for index := range len(name) {
		if c := name[index]; c < 0x20 || c == 0x7f || c == '/' || c == '\\' {
			return true
		}
	}
	return false
}

// nameField reads FileFolderNameSchema / FileNameSchema: string, trim, min 1, max 255, then
// the refinement, which zod runs after a length failure but not after a type failure.
func nameField(object *validate.Object, key, label string, found *[]validate.Issue) string {
	raw := object.Field(key)
	text, issues := validate.String(validate.Path{key}, raw, validate.StringRules{Trim: true, Min: 1, Max: nameMaxLength})
	*found = append(*found, issues...)
	if value, isString := raw.(string); isString && invalidDriveName(validate.JSTrim(value)) {
		*found = append(*found, validate.Issue{
			"code": "custom", "path": []any{key},
			"message": label + " name cannot contain slashes or control characters",
		})
	}
	return text
}

// keyedIDObject parses z.object({ <key>: Id }).
func parseKeyedID(raw orpc.Input, key string) (string, *orpc.Error) {
	object, issues := validate.Decode(raw.Raw, nil)
	if issues != nil {
		return "", validate.Fail(issues)
	}
	var found []validate.Issue
	id := idField(object, key, &found)
	if found != nil {
		return "", validate.Fail(found)
	}
	return id, nil
}

// parseCreateFolder mirrors z.object({ parentId: Id.nullable().optional(), name: FileFolderNameSchema }).
func parseCreateFolder(raw orpc.Input) (*string, string, *orpc.Error) {
	object, issues := validate.Decode(raw.Raw, nil)
	if issues != nil {
		return nil, "", validate.Fail(issues)
	}
	var found []validate.Issue
	var parentID *string
	if _, present := object.Get("parentId"); present {
		parentID = nullableIDField(object, "parentId", &found)
	}
	name := nameField(object, "name", "Folder", &found)
	if found != nil {
		return nil, "", validate.Fail(found)
	}
	return parentID, name, nil
}

// parseRenameFolder mirrors z.object({ folderId: Id, name: FileFolderNameSchema }).
func parseRenameFolder(raw orpc.Input) (string, string, *orpc.Error) {
	object, issues := validate.Decode(raw.Raw, nil)
	if issues != nil {
		return "", "", validate.Fail(issues)
	}
	var found []validate.Issue
	id := idField(object, "folderId", &found)
	name := nameField(object, "name", "Folder", &found)
	if found != nil {
		return "", "", validate.Fail(found)
	}
	return id, name, nil
}

// parseMoveFolder mirrors z.object({ folderId: Id, parentId: Id.nullable() }).
func parseMoveFolder(raw orpc.Input) (string, *string, *orpc.Error) {
	object, issues := validate.Decode(raw.Raw, nil)
	if issues != nil {
		return "", nil, validate.Fail(issues)
	}
	var found []validate.Issue
	id := idField(object, "folderId", &found)
	parentID := nullableIDField(object, "parentId", &found)
	if found != nil {
		return "", nil, validate.Fail(found)
	}
	return id, parentID, nil
}

// parseRenameFile mirrors z.object({ fileId: Id, name: FileNameSchema }).
func parseRenameFile(raw orpc.Input) (string, string, *orpc.Error) {
	object, issues := validate.Decode(raw.Raw, nil)
	if issues != nil {
		return "", "", validate.Fail(issues)
	}
	var found []validate.Issue
	id := idField(object, "fileId", &found)
	name := nameField(object, "name", "File", &found)
	if found != nil {
		return "", "", validate.Fail(found)
	}
	return id, name, nil
}

// parseMoveFile mirrors z.object({ fileId: Id, folderId: Id.nullable() }).
func parseMoveFile(raw orpc.Input) (string, *string, *orpc.Error) {
	object, issues := validate.Decode(raw.Raw, nil)
	if issues != nil {
		return "", nil, validate.Fail(issues)
	}
	var found []validate.Issue
	id := idField(object, "fileId", &found)
	folderID := nullableIDField(object, "folderId", &found)
	if found != nil {
		return "", nil, validate.Fail(found)
	}
	return id, folderID, nil
}

// parseUpdateFile mirrors z.object({ fileId: Id, name: FileNameSchema.optional(),
// description: z.string().trim().max(280).nullable().optional(),
// slug: FileSlugSchema.nullable().optional() }).
func parseUpdateFile(raw orpc.Input) (drive.UpdateFileInput, *orpc.Error) {
	var update drive.UpdateFileInput
	object, issues := validate.Decode(raw.Raw, nil)
	if issues != nil {
		return update, validate.Fail(issues)
	}
	var found []validate.Issue
	update.FileID = idField(object, "fileId", &found)
	if _, present := object.Get("name"); present {
		// An optional name is a name when sent: null is a type issue, not "unset".
		name := nameField(object, "name", "File", &found)
		update.Name = &name
	}
	if value, present := object.Get("description"); present {
		update.HasDescription = true
		if value != nil {
			text, problems := validate.String(validate.Path{"description"}, value, validate.StringRules{Trim: true, Max: descriptionMaxLength})
			found = append(found, problems...)
			update.Description = &text
		}
	}
	if value, present := object.Get("slug"); present {
		update.HasSlug = true
		if value != nil {
			text, problems := validate.String(validate.Path{"slug"}, value, validate.StringRules{Trim: true, Min: 1, Max: slugMaxLength})
			found = append(found, problems...)
			if raw, isString := value.(string); isString && !slugPattern.MatchString(validate.JSTrim(raw)) {
				found = append(found, validate.Issue{
					"code": "custom", "path": []any{"slug"},
					"message": "Slug must use lowercase letters, digits, and hyphens",
				})
			}
			update.Slug = &text
		}
	}
	if found != nil {
		return drive.UpdateFileInput{}, validate.Fail(found)
	}
	return update, nil
}

// readThreadTarget is threadTarget (packages/contracts/src/threads/thread-send.ts:6): two
// optional ids refined to exactly one. A type error aborts the refinement; a length error
// does not.
func readThreadTarget(object *validate.Object) (botID, groupID *string, found []validate.Issue) {
	aborted := false
	read := func(key string, into **string) {
		value, present := object.Get(key)
		if !present {
			return
		}
		if value == nil {
			// The ids are Id.optional(), not nullable: a present null is a type issue.
			found = append(found, validate.TypeIssue("string", "null", validate.Path{key}))
			aborted = true
			return
		}
		text, problems := validate.String(validate.Path{key}, value, validate.StringRules{Min: 1})
		if _, isString := value.(string); !isString {
			aborted = true
		}
		found = append(found, problems...)
		if problems == nil {
			*into = &text
		}
	}
	read("botId", &botID)
	read("groupId", &groupID)
	if !aborted && (botID != nil) == (groupID != nil) {
		found = append(found, validate.Issue{
			"code": "custom", "path": []any{"botId"}, "message": "Provide exactly one of botId or groupId",
		})
	}
	return botID, groupID, found
}

// optionalString reads z.string().<rules>.optional(): a present null is a type issue.
func optionalString(object *validate.Object, key string, rules validate.StringRules, found *[]validate.Issue) *string {
	value, present := object.Get(key)
	if !present {
		return nil
	}
	text, issues := validate.String(validate.Path{key}, value, rules)
	*found = append(*found, issues...)
	if issues != nil {
		return nil
	}
	return &text
}

// parseCreateArtifact mirrors threadTarget.and(z.object({ name: z.string().min(1).max(255),
// description: z.string().max(280).optional(), mimeType: z.string().min(1),
// contentBase64: z.string().min(1), clientNonce: z.string().min(1).max(200).optional() })).
// An intersection parses the whole value with each side and concatenates the issues, so a
// non-object reports its type issue twice.
func parseCreateArtifact(raw orpc.Input) (drive.CreateArtifactInput, *orpc.Error) {
	var parsed drive.CreateArtifactInput
	object, issues := validate.Decode(raw.Raw, nil)
	if issues != nil {
		return parsed, validate.Fail(append(append([]validate.Issue{}, issues...), issues...))
	}
	var found []validate.Issue
	var target []validate.Issue
	parsed.BotID, parsed.GroupID, target = readThreadTarget(object)
	found = append(found, target...)
	var problems []validate.Issue
	parsed.Name, problems = validate.String(validate.Path{"name"}, object.Field("name"), validate.StringRules{Min: 1, Max: nameMaxLength})
	found = append(found, problems...)
	parsed.Description = optionalString(object, "description", validate.StringRules{Max: descriptionMaxLength}, &found)
	parsed.MimeType, problems = validate.String(validate.Path{"mimeType"}, object.Field("mimeType"), validate.StringRules{Min: 1})
	found = append(found, problems...)
	parsed.ContentBase64, problems = validate.String(validate.Path{"contentBase64"}, object.Field("contentBase64"), validate.StringRules{Min: 1})
	found = append(found, problems...)
	parsed.ClientNonce = optionalString(object, "clientNonce", validate.StringRules{Min: 1, Max: clientNonceMaxLength}, &found)
	if found != nil {
		return drive.CreateArtifactInput{}, validate.Fail(found)
	}
	return parsed, nil
}
