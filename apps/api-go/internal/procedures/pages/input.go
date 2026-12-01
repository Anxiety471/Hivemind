package pages

import (
	"encoding/json"
	"math"
	"strconv"
	"strings"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/validate"
)

const (
	pageListMaxLimit = 60
	cursorMaxLength  = 500
	queryMaxLength   = 200
)

// ListInput is pages.list's validated input.
type ListInput struct {
	BotID   string
	GroupID string
	Cursor  string
	Limit   int
	Query   string
	// Presence flags: validation guarantees a present string is non-empty.
	HasBotID, HasGroupID, HasCursor, HasLimit, HasQuery bool
}

// parseList mirrors
//
//	z.strictObject({ botId: Id.optional(), groupId: Id.optional(),
//	  cursor: z.string().max(500).optional(), limit: z.number().int().min(1).max(60).optional(),
//	  query: z.string().trim().min(1).max(200).optional() })
//
// and reports every issue, in zod's order: shape keys first, then unrecognized keys.
func parseList(input orpc.Input) (ListInput, *orpc.Error) {
	var parsed ListInput
	object, issues := validate.Decode(input.Raw, nil)
	if issues != nil {
		return parsed, validate.Fail(issues)
	}
	for _, field := range []string{"botId", "groupId"} {
		v := object.Field(field)
		if v == validate.Undefined {
			continue
		}
		text, problems := validate.String(validate.Path{field}, v, validate.StringRules{Min: 1})
		if problems != nil {
			issues = append(issues, problems...)
			continue
		}
		if field == "botId" {
			parsed.BotID, parsed.HasBotID = text, true
		} else {
			parsed.GroupID, parsed.HasGroupID = text, true
		}
	}
	if v := object.Field("cursor"); v != validate.Undefined {
		text, problems := validate.String(validate.Path{"cursor"}, v, validate.StringRules{Max: cursorMaxLength})
		if problems != nil {
			issues = append(issues, problems...)
		} else {
			// An empty cursor is falsy in the handler (`input.cursor ?`), so it is no cursor.
			parsed.Cursor, parsed.HasCursor = text, text != ""
		}
	}
	if v := object.Field("limit"); v != validate.Undefined {
		limit, problems := numberIssues("limit", v)
		if len(problems) > 0 {
			issues = append(issues, problems...)
		} else {
			parsed.Limit, parsed.HasLimit = limit, true
		}
	}
	if v := object.Field("query"); v != validate.Undefined {
		text, problems := validate.String(validate.Path{"query"}, v,
			validate.StringRules{Trim: true, Min: 1, Max: queryMaxLength})
		if problems != nil {
			issues = append(issues, problems...)
		} else {
			parsed.Query, parsed.HasQuery = text, true
		}
	}
	issues = append(issues, object.Unrecognized(nil, "botId", "groupId", "cursor", "limit", "query")...)
	if issues != nil {
		return ListInput{}, validate.Fail(issues)
	}
	return parsed, nil
}

func typeIssue(expected, received string, path ...string) map[string]any {
	if path == nil {
		path = []string{}
	}
	return map[string]any{
		"expected": expected, "code": "invalid_type", "path": path,
		"message": "Invalid input: expected " + expected + ", received " + received,
	}
}

func numberIssues(field string, raw any) (int, []map[string]any) {
	number, ok := raw.(json.Number)
	if !ok {
		return 0, []map[string]any{typeIssue("number", validate.JSType(raw), field)}
	}
	value, err := strconv.ParseFloat(number.String(), 64)
	if err != nil {
		// Out of float64 range: JSON.parse reads it as Infinity, which is not a finite number.
		value = math.Inf(1)
		if strings.HasPrefix(number.String(), "-") {
			value = math.Inf(-1)
		}
	}
	path := []string{field}
	if math.IsInf(value, 0) {
		// z.number() refuses Infinity as an invalid_type, with the value named in the message.
		name := "Infinity"
		if value < 0 {
			name = "-Infinity"
		}
		return 0, []map[string]any{{
			"expected": "number", "code": "invalid_type", "received": name, "path": path,
			"message": "Invalid input: expected number, received " + name,
		}}
	}
	var issues []map[string]any
	if value != math.Trunc(value) {
		// An integer check that fails stops the checks after it.
		return 0, []map[string]any{{
			"expected": "int", "format": "safeint", "code": "invalid_type", "path": path,
			"message": "Invalid input: expected int, received number",
		}}
	}
	if math.Abs(value) > 9007199254740991 {
		if value > 0 {
			issues = append(issues, map[string]any{
				"code": "too_big", "maximum": int64(9007199254740991), "note": "Integers must be within the safe integer range.",
				"origin": "int", "inclusive": true, "path": path,
				"message": "Too big: expected int to be <=9007199254740991",
			})
		} else {
			issues = append(issues, map[string]any{
				"code": "too_small", "minimum": int64(-9007199254740991), "note": "Integers must be within the safe integer range.",
				"origin": "int", "inclusive": true, "path": path,
				"message": "Too small: expected int to be >=-9007199254740991",
			})
		}
	}
	if value < 1 {
		issues = append(issues, map[string]any{
			"origin": "number", "code": "too_small", "minimum": 1, "inclusive": true, "path": path,
			"message": "Too small: expected number to be >=1",
		})
	}
	if value > pageListMaxLimit {
		issues = append(issues, map[string]any{
			"origin": "number", "code": "too_big", "maximum": pageListMaxLimit, "inclusive": true, "path": path,
			"message": "Too big: expected number to be <=60",
		})
	}
	if len(issues) > 0 {
		return 0, issues
	}
	return int(value), nil
}
