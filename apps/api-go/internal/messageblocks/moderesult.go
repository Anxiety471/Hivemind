package messageblocks

import (
	"encoding/json"
	"slices"
	"strconv"
)

// This file is ModeResultBlockSchema (packages/contracts/src/threads/message-blocks.ts): the card
// that ends a mode turn. The mode's own fields are optional on the block because the other modes
// leave them out, so the schema's `superRefine` rules are applied here too: a card that lacks what
// its mode must report, or that ends in a status its mode cannot reach, is refused.

// modeResultDocument is ModeResultDocumentSchema: one file a document-mode result touched.
var modeResultDocument = object(
	optional("fileId", id),
	required("name", str),
	optional("mimeType", str),
	optional("version", positive),
	optional("pages", positive),
	optional("size", nonNegative),
	optional("contentUrl", str),
	required("action", enum("created", "patched", "exported", "inspected", "checked")),
)

// modeResultFile is ModeResultFileSchema: one file a data-mode result wrote.
var modeResultFile = object(
	optional("fileId", id),
	required("name", str),
	optional("mimeType", str),
	optional("version", positive),
	optional("contentUrl", str),
)

// jsonNumber is z.number() for a value read from jsonb: any finite number.
func jsonNumber(value any) (any, bool) {
	number, ok := value.(json.Number)
	if !ok {
		return nil, false
	}
	if _, err := strconv.ParseFloat(number.String(), 64); err != nil {
		return nil, false
	}
	return number, true
}

// modeResultCell is ModeResultCell: text, a number, a flag, or empty.
func modeResultCell(value any) (any, bool) {
	switch value.(type) {
	case string, bool, nil:
		return value, true
	}
	return jsonNumber(value)
}

// modeResultSummaryValue is summary's z.union: a string or a number.
func modeResultSummaryValue(value any) (any, bool) {
	if text, ok := value.(string); ok {
		return text, true
	}
	return jsonNumber(value)
}

// recordOf is z.record(z.string(), inner): every value validated, every key kept.
func recordOf(inner parser) parser {
	return func(value any) (any, bool) {
		input, ok := value.(map[string]any)
		if !ok {
			return nil, false
		}
		out := make(map[string]any, len(input))
		for key, entry := range input {
			cleaned, ok := inner(entry)
			if !ok {
				return nil, false
			}
			out[key] = cleaned
		}
		return out, true
	}
}

// modeResultRules is MODE_RESULT_RULES: the statuses each mode ends in and the fields it must
// carry beyond the block's shared ones.
var modeResultRules = map[string]struct {
	statuses []string
	fields   []string
}{
	"code": {
		statuses: []string{"ok", "error", "paused", "truncated"},
		fields:   []string{"callsCount", "writesCount", "tools"},
	},
	"doc": {
		statuses: []string{"ok", "warning", "error"},
		fields:   []string{"documents"},
	},
	"data": {
		statuses: []string{"ok", "warning", "error"},
		fields:   []string{"columns", "rows", "totalRows"},
	},
}

// modeResultBlock is ModeResultBlockSchema's object.
var modeResultBlock = object(
	required("kind", literal("mode_result")),
	required("mode", enum("code", "doc", "data")),
	optional("title", str),
	required("status", enum("ok", "warning", "error", "paused", "truncated")),
	optional("callsCount", nonNegative),
	optional("writesCount", nonNegative),
	optional("durationMs", nonNegative),
	optional("tools", arrayMax(32, str)),
	optional("toolCounts", arrayMax(32, positive)),
	optional("failedTool", str),
	optional("savedCommands", arrayMax(20, str)),
	optional("returnPreview", str),
	optional("outputPreview", str),
	optional("error", str),
	optional("templateName", str),
	optional("documents", arrayMax(20, modeResultDocument)),
	optional("check", object(
		required("ok", boolean),
		required("errors", arrayMax(20, str)),
		required("warnings", arrayMax(20, str)),
	)),
	optional("sourceName", str),
	optional("columns", arrayMax(20, str)),
	optional("rows", arrayMax(50, recordOf(modeResultCell))),
	optional("totalRows", nonNegative),
	optional("truncated", boolean),
	optional("summary", recordOf(modeResultSummaryValue)),
	optional("formulaCheck", object(required("ok", boolean), required("errors", arrayMax(20, str)))),
	optional("files", arrayMax(20, modeResultFile)),
)

// modeResult is ModeResultBlockSchema: the block, then the rules its mode adds.
func modeResult(value any) (any, bool) {
	cleaned, ok := modeResultBlock(value)
	if !ok {
		return nil, false
	}
	block := cleaned.(map[string]any)
	rules := modeResultRules[block["mode"].(string)]
	if !slices.Contains(rules.statuses, block["status"].(string)) {
		return nil, false
	}
	for _, field := range rules.fields {
		if _, present := block[field]; !present {
			return nil, false
		}
	}
	return block, true
}
