package drivefiles

import (
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/drive"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/validate"
)

// The Drive reads' inputs as packages/contracts/src/artifacts/files-rpc.ts and
// artifacts-rpc.ts declare them. zod collects every issue in schema order and
// answers BAD_REQUEST "Input validation failed" with those issues under data;
// validate.Fail is that envelope.

const (
	cursorMaxLength = 500
	listMaxLimit    = 100
	changeMaxLimit  = 200
)

var (
	fileCategoryValues = []string{"all", "video", "image", "audio", "document", "code", "archive"}
	fileSortByValues   = []string{"updatedAt", "name", "size"}
	fileSortDirValues  = []string{"asc", "desc"}
)

// listInput is files.list's validated input, the same shape the service takes:
// parsing fills a drive.ListInput field by field, so the handler passes it through
// without re-reading fields (the write audit cannot tell a `Query` selector from
// the pgx method and would flag the copy).
type listInput = drive.ListInput

// optionalID reads an optional id. A present JSON null is "absent" only for a
// nullable schema (Id.nullable().optional()); otherwise zod reports invalid_type.
func optionalID(object *validate.Object, key string, nullable bool, found *[]validate.Issue) *string {
	value, present := object.Get(key)
	if !present {
		return nil
	}
	if value == nil {
		if !nullable {
			*found = append(*found, validate.TypeIssue("string", "null", validate.Path{key}))
		}
		return nil
	}
	text, issues := validate.String(validate.Path{key}, value, validate.StringRules{Min: 1})
	*found = append(*found, issues...)
	if issues != nil {
		return nil
	}
	return &text
}

// parseList mirrors
//
//	z.object({ folderId: Id.nullable().optional(), allFolders: z.boolean().optional(),
//	  botId: Id.optional(), madeByBots: z.boolean().optional(),
//	  category: FileCategorySchema.optional(), query: z.string().trim().max(200).optional(),
//	  trashed: z.boolean().optional(), sortBy: FileSortBySchema.optional(),
//	  sortDir: FileSortDirSchema.optional(), cursor: z.string().max(500).optional(),
//	  limit: z.number().int().min(1).max(100).optional() })
//
// (files-rpc.ts:21-37), reporting every issue in schema order.
func parseList(raw orpc.Input) (listInput, *orpc.Error) {
	var parsed listInput
	object, issues := validate.Decode(raw.Raw, nil)
	if issues != nil {
		return parsed, validate.Fail(issues)
	}
	var found []validate.Issue
	parsed.FolderID = optionalID(object, "folderId", true, &found)
	if value := object.Field("allFolders"); value != validate.Undefined {
		parsed.AllFolders, issues = validate.Boolean(validate.Path{"allFolders"}, value)
		found = append(found, issues...)
	}
	parsed.BotID = optionalID(object, "botId", false, &found)
	if value := object.Field("madeByBots"); value != validate.Undefined {
		parsed.MadeByBots, issues = validate.Boolean(validate.Path{"madeByBots"}, value)
		found = append(found, issues...)
	}
	if value := object.Field("category"); value != validate.Undefined {
		parsed.Category, issues = validate.Enum(validate.Path{"category"}, value, fileCategoryValues...)
		found = append(found, issues...)
	}
	if value := object.Field("query"); value != validate.Undefined {
		parsed.Query, issues = validate.String(validate.Path{"query"}, value, validate.StringRules{Trim: true, Max: 200})
		found = append(found, issues...)
	}
	if value := object.Field("trashed"); value != validate.Undefined {
		parsed.Trashed, issues = validate.Boolean(validate.Path{"trashed"}, value)
		found = append(found, issues...)
	}
	if value := object.Field("sortBy"); value != validate.Undefined {
		parsed.SortBy, issues = validate.Enum(validate.Path{"sortBy"}, value, fileSortByValues...)
		found = append(found, issues...)
	}
	if value := object.Field("sortDir"); value != validate.Undefined {
		parsed.SortDir, issues = validate.Enum(validate.Path{"sortDir"}, value, fileSortDirValues...)
		found = append(found, issues...)
	}
	if value := object.Field("cursor"); value != validate.Undefined {
		parsed.Cursor, issues = validate.String(validate.Path{"cursor"}, value, validate.StringRules{Max: cursorMaxLength})
		found = append(found, issues...)
	}
	if value := object.Field("limit"); value != validate.Undefined {
		limit, problems := validate.Integer(validate.Path{"limit"}, value, validate.NumberRules{Min: validate.Float(1), Max: validate.Float(listMaxLimit)})
		found = append(found, problems...)
		parsed.Limit = int(limit)
	}
	if found != nil {
		return listInput{}, validate.Fail(found)
	}
	return parsed, nil
}

// changesInput is files.changes' validated input.
type changesInput struct {
	Cursor string
	Limit  int
}

// parseChanges mirrors z.object({ cursor: z.string().max(500).optional(),
// limit: z.number().int().min(1).max(200).optional() }) (files-rpc.ts:49-55).
func parseChanges(raw orpc.Input) (changesInput, *orpc.Error) {
	var parsed changesInput
	object, issues := validate.Decode(raw.Raw, nil)
	if issues != nil {
		return parsed, validate.Fail(issues)
	}
	var found []validate.Issue
	if value := object.Field("cursor"); value != validate.Undefined {
		parsed.Cursor, issues = validate.String(validate.Path{"cursor"}, value, validate.StringRules{Max: cursorMaxLength})
		found = append(found, issues...)
	}
	if value := object.Field("limit"); value != validate.Undefined {
		limit, problems := validate.Integer(validate.Path{"limit"}, value, validate.NumberRules{Min: validate.Float(1), Max: validate.Float(changeMaxLimit)})
		found = append(found, problems...)
		parsed.Limit = int(limit)
	}
	if found != nil {
		return changesInput{}, validate.Fail(found)
	}
	return parsed, nil
}

// parseFileID mirrors z.object({ fileId: Id }) (files-rpc.ts:46).
func parseFileID(raw orpc.Input) (string, *orpc.Error) {
	object, issues := validate.Decode(raw.Raw, nil)
	if issues != nil {
		return "", validate.Fail(issues)
	}
	var found []validate.Issue
	id, problems := validate.String(validate.Path{"fileId"}, object.Field("fileId"), validate.StringRules{Min: 1})
	found = append(found, problems...)
	if found != nil {
		return "", validate.Fail(found)
	}
	return id, nil
}

// artifactGetInput is artifacts.get's validated input: exactly one of botId/groupId
// plus the artifact id (artifacts-rpc.ts:85).
type artifactGetInput struct {
	BotID      *string
	GroupID    *string
	ArtifactID string
}

// parseArtifactGet mirrors threadTarget.and(z.object({ artifactId: Id })): an
// intersection parses the whole value with each side and concatenates the issues,
// so a non-object reports its type issue twice (threads/threads.go:69 does the same).
func parseArtifactGet(raw orpc.Input) (artifactGetInput, *orpc.Error) {
	var parsed artifactGetInput
	object, issues := validate.Decode(raw.Raw, nil)
	if issues != nil {
		return parsed, validate.Fail(append(append([]validate.Issue{}, issues...), issues...))
	}
	var found []validate.Issue
	// threadTarget (packages/contracts/src/threads/thread-send.ts:6): two optional
	// ids refined to exactly one. A type error aborts the refinement; a length
	// error does not.
	aborted := false
	read := func(key string, into **string) {
		value, present := object.Get(key)
		if !present {
			return
		}
		if value == nil {
			// threadSend's ids are Id.optional(), not nullable: a present null is a
			// type issue, and a type issue aborts the exactly-one refinement.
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
	read("botId", &parsed.BotID)
	read("groupId", &parsed.GroupID)
	if !aborted && (parsed.BotID != nil) == (parsed.GroupID != nil) {
		found = append(found, validate.Issue{
			"code": "custom", "path": []any{"botId"}, "message": "Provide exactly one of botId or groupId",
		})
	}
	parsed.ArtifactID, issues = validate.String(validate.Path{"artifactId"}, object.Field("artifactId"), validate.StringRules{Min: 1})
	found = append(found, issues...)
	if found != nil {
		return artifactGetInput{}, validate.Fail(found)
	}
	return parsed, nil
}

// parseArtifactID mirrors z.object({ artifactId: Id }) (artifacts-rpc.ts:86).
func parseArtifactID(raw orpc.Input) (string, *orpc.Error) {
	object, issues := validate.Decode(raw.Raw, nil)
	if issues != nil {
		return "", validate.Fail(issues)
	}
	var found []validate.Issue
	id, problems := validate.String(validate.Path{"artifactId"}, object.Field("artifactId"), validate.StringRules{Min: 1})
	found = append(found, problems...)
	if found != nil {
		return "", validate.Fail(found)
	}
	return id, nil
}

// decodeID keeps the write procedures' shape (routed separately): a trimmed id up
// to 128 characters. The reads above use their zod schemas instead.
func decodeID(raw string, label string) (string, *orpc.Error) {
	trimmed := validate.JSTrim(raw)
	if trimmed == "" || len(trimmed) > 128 {
		return "", orpc.InvalidInput(map[string]any{"message": "Invalid " + label})
	}
	return trimmed, nil
}
