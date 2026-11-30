package filepolicy

import (
	"encoding/base64"
	"math"
	"regexp"
	"strconv"
	"strings"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/jstext"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/validate"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/wtf8"
)

// The chat-attachment policy artifacts.create applies: inferAttachmentMimeType,
// validateAttachmentMimeType and decodeAttachmentBase64 (packages/core/src/messages/
// attachments.ts) over the contract's allow and block lists (packages/contracts/src/threads/
// attachments.ts). It is not the Drive upload policy above: that one allows every image/,
// audio/ and video/ type, blocks more extensions, reads the extension with filepath.Ext and
// words its errors differently.

var attachmentMIMESyntax = regexp.MustCompile(`^[a-z0-9][a-z0-9!#$&^_.+-]*/[a-z0-9][a-z0-9!#$&^_.+-]*$`)

var blockedAttachmentMIMETypes = map[string]bool{
	"application/x-msdownload":                      true,
	"application/x-dosexec":                         true,
	"application/x-msdos-program":                   true,
	"application/x-msi":                             true,
	"application/vnd.microsoft.portable-executable": true,
}

var blockedAttachmentExtensions = map[string]bool{
	".exe": true, ".dll": true, ".msi": true, ".scr": true, ".com": true, ".pif": true,
}

// allowedAttachmentMIMETypes is ATTACHMENT_ALLOWED_MIME_TYPES; any text/ type is allowed too.
var allowedAttachmentMIMETypes = func() map[string]bool {
	allowed := map[string]bool{}
	for _, list := range [][]string{
		// ATTACHMENT_IMAGE_MIME_TYPES, ATTACHMENT_EXTRA_IMAGE_MIME_TYPES
		{"image/jpeg", "image/png", "image/webp", "image/gif",
			"image/avif", "image/heic", "image/heif", "image/svg+xml", "image/x-icon"},
		// ATTACHMENT_VIDEO_MIME_TYPES
		{"video/mp4", "video/quicktime", "video/webm", "video/x-matroska", "video/ogg", "video/x-m4v"},
		// ATTACHMENT_AUDIO_MIME_TYPES
		{"audio/mpeg", "audio/wav", "audio/ogg", "audio/mp4", "audio/webm", "audio/flac", "audio/aac"},
		// ATTACHMENT_DOCUMENT_MIME_TYPES
		{"application/pdf", "application/msword",
			"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
			"application/vnd.ms-excel",
			"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
			"application/vnd.ms-powerpoint",
			"application/vnd.openxmlformats-officedocument.presentationml.presentation",
			"application/rtf", "application/vnd.oasis.opendocument.text",
			"application/vnd.oasis.opendocument.spreadsheet"},
		{"text/plain", "text/markdown", "text/csv", "text/tab-separated-values", "text/html"},
		// ATTACHMENT_CODE_MIME_TYPES
		{"application/x-sh", "application/javascript", "application/json", "application/xml",
			"application/yaml", "application/toml", "application/sql", "application/x-httpd-php",
			"text/typescript", "text/x-python", "text/x-go", "text/x-rust", "text/x-c", "text/x-c++",
			"text/x-java", "text/x-ruby", "text/x-swift", "text/x-kotlin", "text/css", "text/x-diff"},
		// ATTACHMENT_ARCHIVE_MIME_TYPES, then the catch-all
		{"application/zip", "application/vnd.rar", "application/x-7z-compressed", "application/gzip",
			"application/x-tar", "application/x-bzip2", "application/x-xz", "application/octet-stream"},
	} {
		for _, mimeType := range list {
			allowed[mimeType] = true
		}
	}
	return allowed
}()

// jsNormalizeMIME is normalizeMimeType: the part before the first ";", String.prototype.trim,
// then toLowerCase.
func jsNormalizeMIME(mimeType string) string {
	base, _, _ := strings.Cut(mimeType, ";")
	return jstext.Lower(validate.JSTrim(base))
}

// IsAllowedAttachmentMIME is isAllowedAttachmentMimeType.
func IsAllowedAttachmentMIME(mimeType string) bool {
	normalized := jsNormalizeMIME(mimeType)
	if normalized == "" || !attachmentMIMESyntax.MatchString(normalized) {
		return false
	}
	if blockedAttachmentMIMETypes[normalized] {
		return false
	}
	return strings.HasPrefix(normalized, "text/") || allowedAttachmentMIMETypes[normalized]
}

// jsExtensionLower is fileExtensionLower (attachments.ts:386): String.prototype.lastIndexOf
// over the lowercased, trimmed name, with the three compound extensions first.
func jsExtensionLower(name string) string {
	lower := jstext.Lower(validate.JSTrim(name))
	for _, compound := range compoundExtensions {
		if strings.HasSuffix(lower, compound) {
			return compound
		}
	}
	dot := strings.LastIndexByte(lower, '.')
	if dot < 0 {
		return ""
	}
	return lower[dot:]
}

// isBlockedAttachmentExtension is isBlockedAttachmentExtension: the text after the last dot,
// with no compound extensions.
func isBlockedAttachmentExtension(name string) bool {
	lower := jstext.Lower(validate.JSTrim(name))
	dot := strings.LastIndexByte(lower, '.')
	return dot >= 0 && blockedAttachmentExtensions[lower[dot:]]
}

// InferAttachmentMIME is inferAttachmentMimeType (attachments.ts:562). ok is false where
// TypeScript returns null: a blocked extension, a MIME type that is not one, or a blocked one.
func InferAttachmentMIME(name, reportedType string) (mimeType string, ok bool) {
	if isBlockedAttachmentExtension(name) {
		return "", false
	}
	rawReported := ""
	if reportedType != "" {
		rawReported = jsNormalizeMIME(reportedType)
	}
	if rawReported != "" {
		if !attachmentMIMESyntax.MatchString(rawReported) || blockedAttachmentMIMETypes[rawReported] {
			return "", false
		}
	}
	normalized := rawReported
	if alias, found := mimeAliases[rawReported]; found && rawReported != "" {
		normalized = alias
	}
	extensionType := ""
	if ext := jsExtensionLower(name); ext != "" {
		extensionType = extensionMIMETypes[ext]
	}
	if extensionType != "" {
		if normalized == "" || normalized == "application/octet-stream" {
			return extensionType, true
		}
		// Browsers and document pickers often report .md, .sh, .ts, .py, .yaml, .sql, or .csv as text/plain.
		if normalized == "text/plain" && (strings.HasPrefix(extensionType, "text/") || textPlainOverridable[extensionType]) {
			return extensionType, true
		}
		if extensionType == "text/csv" && normalized == "application/vnd.ms-excel" {
			return extensionType, true
		}
		if extensionType == "audio/mp4" && normalized == "audio/aac" {
			return extensionType, true
		}
	}
	if normalized != "" && IsAllowedAttachmentMIME(normalized) {
		return normalized, true
	}
	if extensionType != "" {
		return extensionType, true
	}
	return "application/octet-stream", true
}

// textPlainOverridable are the non-text/ types a .sh, .js, .yaml, ... file wins over a
// reported text/plain.
var textPlainOverridable = map[string]bool{
	"application/x-sh": true, "application/javascript": true, "application/yaml": true,
	"application/toml": true, "application/sql": true, "application/json": true,
	"application/xml": true, "application/x-httpd-php": true,
}

// AttachmentSizeLabel is attachmentSizeLabel: the limit in MiB with at most one decimal.
func AttachmentSizeLabel(maxBytes int64) string {
	mebibytes := math.Floor(float64(maxBytes)/(1024*1024)*10+0.5) / 10
	return strconv.FormatFloat(mebibytes, 'f', -1, 64) + " MiB"
}

// AttachmentError is an AttachmentValidationError: the caller's content or type is wrong, and
// the procedure answers BAD_REQUEST with its message.
type AttachmentError struct{ Message string }

func (e *AttachmentError) Error() string { return e.Message }

// DecodeAttachmentBase64 is decodeAttachmentBase64 (attachments.ts:92): the content trimmed
// like String.prototype.trim, capped on its length before it is decoded, and strict base64
// (no whitespace, no padding but at the very end).
func DecodeAttachmentBase64(content string, maxBytes int64) ([]byte, error) {
	normalized := validate.JSTrim(content)
	if normalized == "" {
		return nil, &AttachmentError{"Attachment content is empty"}
	}
	tooLarge := &AttachmentError{"Attachment exceeds the " + AttachmentSizeLabel(maxBytes) + " limit"}
	if int64(wtf8.Length(normalized)) > (maxBytes+2)/3*4 {
		return nil, tooLarge
	}
	if len(normalized)%4 != 0 || !wellFormedBase64(normalized) {
		return nil, &AttachmentError{"Attachment content is not valid base64"}
	}
	decoded, err := base64.StdEncoding.DecodeString(normalized)
	if err != nil {
		return nil, &AttachmentError{"Attachment content is not valid base64"}
	}
	if len(decoded) == 0 {
		return nil, &AttachmentError{"Attachment content is empty"}
	}
	if int64(len(decoded)) > maxBytes {
		return nil, tooLarge
	}
	return decoded, nil
}

// wellFormedBase64 is isWellFormedBase64: at most two trailing "=" and nothing but
// [A-Za-z0-9+/] before them.
func wellFormedBase64(value string) bool {
	body := strings.TrimSuffix(strings.TrimSuffix(value, "="), "=")
	if strings.Contains(body, "=") {
		return false
	}
	for index := range len(body) {
		character := body[index]
		if !(character >= 'A' && character <= 'Z' || character >= 'a' && character <= 'z' ||
			character >= '0' && character <= '9' || character == '+' || character == '/') {
			return false
		}
	}
	return true
}
