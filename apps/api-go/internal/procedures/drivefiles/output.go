package drivefiles

import "github.com/Anxiety471/Hivemind/apps/api-go/internal/drive"

// The reads' output schemas (packages/contracts/src/artifacts/files.ts) are
// validated by oRPC after the handler returns; a stored row outside them fails
// the whole call with 500 "Output validation failed". These checks are the same
// rules, restricted to what a stored row can actually violate: dates come from
// timestamps and are always ISO, and the fields below can hold anything.

var validSources = map[string]bool{
	"upload":    true,
	"chat":      true,
	"bot":       true,
	"email":     true,
	"messaging": true,
}

// nullableID reports a nullable Id: absent (null) or a non-empty string.
func nullableID(value *string) bool { return value == nil || *value != "" }

func validDriveFile(file drive.DriveFile) bool {
	return file.ID != "" &&
		nullableID(file.BotID) && nullableID(file.GroupID) &&
		nullableID(file.RunID) && nullableID(file.FolderID) &&
		validSources[file.Source] &&
		file.Size >= 0 && file.Version >= 1 && file.VersionCount >= 1
}

func validFileFolder(folder drive.FileFolder) bool {
	return folder.ID != "" && nullableID(folder.ParentID) && nullableID(folder.BotID)
}

func validFolderTreeEntry(entry drive.DriveFolderTreeEntry) bool {
	return entry.ID != "" && nullableID(entry.ParentID) && nullableID(entry.BotID)
}

func validChange(item drive.DriveChangeItem) bool {
	if item.ID == "" || !nullableID(item.ParentID) {
		return false
	}
	if item.Kind != "file" && item.Kind != "folder" {
		return false
	}
	if item.Size != nil && *item.Size < 0 {
		return false
	}
	if item.Version != nil && *item.Version < 1 {
		return false
	}
	return true
}

func validListResult(result drive.ListResult) bool {
	for _, crumb := range result.Breadcrumbs {
		if crumb.ID == "" {
			return false
		}
	}
	for _, folder := range result.Folders {
		if !validFileFolder(folder) {
			return false
		}
	}
	for _, file := range result.Files {
		if !validDriveFile(file) {
			return false
		}
	}
	return true
}

func validChangesResult(result drive.ChangesResult) bool {
	for _, item := range result.Items {
		if !validChange(item) {
			return false
		}
	}
	return true
}

func validFolderTree(entries []drive.DriveFolderTreeEntry) bool {
	for _, entry := range entries {
		if !validFolderTreeEntry(entry) {
			return false
		}
	}
	return true
}

// validArtifactContent is ArtifactWithContentSchema: the ids must be non-empty
// when present, and the content is a base64 string.
func validArtifactContent(item drive.LegacyArtifactContent) bool {
	return item.ID != "" &&
		nullableID(item.BotID) && nullableID(item.GroupID) && nullableID(item.RunID)
}

// validLegacyArtifact is ArtifactSchema, what artifacts.create answers.
func validLegacyArtifact(item drive.LegacyArtifact) bool {
	return item.ID != "" &&
		nullableID(item.BotID) && nullableID(item.GroupID) && nullableID(item.RunID)
}
