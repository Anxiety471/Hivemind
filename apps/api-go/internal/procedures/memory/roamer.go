package memory

// memory.roamer and memory.setRoamer (apps/api/src/routes/memory.ts:33-71,229-249): the
// background memory roamer's setting row and its last pass. The two JSON columns are read with
// readJsonColumn's contract (packages/db/src/database/json-column.ts:70-81): a value the schema
// refuses becomes [], and a value it accepts is returned with unknown keys stripped.

import (
	"bytes"
	"context"
	"encoding/json"
	"math"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/validate"
)

// defaultRoamerInterval is MEMORY_ROAMER_DEFAULT_INTERVAL (packages/contracts/src/bots/bot-memory.ts:51).
const defaultRoamerInterval = 360

// RoamerSettings is MemoryRoamerSettingsSchema.
type RoamerSettings struct {
	Enabled         bool    `json:"enabled"`
	IntervalMinutes int64   `json:"intervalMinutes"`
	LastRunAt       *string `json:"lastRunAt"`
	LastError       *string `json:"lastError"`
	LastChanges     int64   `json:"lastChanges"`
	LastModel       *string `json:"lastModel"`
	LastFailures    []any   `json:"lastFailures"`
	LastReport      []any   `json:"lastReport"`
	RetryAt         *string `json:"retryAt"`
	RetryAttempt    int64   `json:"retryAttempt"`
}

type roamerRow struct {
	enabled         bool
	intervalMinutes int32
	lastRunAt       *time.Time
	lastError       *string
	lastChanges     int32
	lastModel       *string
	lastFailures    []byte
	lastReport      []byte
	retryAt         *time.Time
	retryAttempt    int32
}

const roamerColumns = `enabled, "intervalMinutes", "lastRunAt", "lastError", "lastChanges", "lastModel",
	"lastFailures", "lastReport", "retryAt", "retryAttempt"`

func scanRoamer(source pgx.Row) (roamerRow, error) {
	var row roamerRow
	err := source.Scan(&row.enabled, &row.intervalMinutes, &row.lastRunAt, &row.lastError, &row.lastChanges,
		&row.lastModel, &row.lastFailures, &row.lastReport, &row.retryAt, &row.retryAttempt)
	return row, err
}

// invalid is what MemoryRoamerSettingsSchema refuses after the fallbacks: the stored interval and
// counters are bounded by the schema, so a row outside them fails the call as it does in TS.
func (row roamerRow) invalid() bool {
	return row.intervalMinutes < 15 || row.intervalMinutes > 10_080 || row.lastChanges < 0 || row.retryAttempt < 0
}

func (row roamerRow) settings() RoamerSettings {
	settings := RoamerSettings{
		Enabled:         row.enabled,
		IntervalMinutes: int64(row.intervalMinutes),
		LastRunAt:       shared.ISOOrNil(row.lastRunAt),
		LastError:       row.lastError,
		LastChanges:     int64(row.lastChanges),
		LastModel:       row.lastModel,
		LastFailures:    parseRoamerFailures(row.lastFailures),
		LastReport:      parseRoamerReport(row.lastReport),
		RetryAt:         shared.ISOOrNil(row.retryAt),
		RetryAttempt:    int64(row.retryAttempt),
	}
	return settings
}

// Roamer implements memory.roamer: the caller's row, or the defaults a missing row means.
func Roamer(ctx context.Context, database *db.DB, actor db.Actor) (any, *orpc.Error) {
	var row *roamerRow
	err := database.Tenant(ctx, actor, func(tx pgx.Tx) error {
		found, err := scanRoamer(tx.QueryRow(ctx, `SELECT `+roamerColumns+` FROM memory_roamer_settings WHERE "userId" = $1`, actor.UserID))
		if err == pgx.ErrNoRows {
			return nil
		}
		if err != nil {
			return err
		}
		row = &found
		return nil
	})
	if err != nil {
		return nil, shared.Failure(err)
	}
	if row == nil {
		return RoamerSettings{
			IntervalMinutes: defaultRoamerInterval,
			LastFailures:    []any{},
			LastReport:      []any{},
		}, nil
	}
	if row.invalid() {
		return nil, shared.OutputInvalid()
	}
	return row.settings(), nil
}

type setRoamerInput struct {
	enabled         bool
	intervalMinutes int64
}

// parseSetRoamer mirrors z.object({enabled: boolean, intervalMinutes: int 15..10080 optional});
// unknown keys are stripped, as a non-strict zod object does.
func parseSetRoamer(raw orpc.Input) (setRoamerInput, *orpc.Error) {
	var input setRoamerInput
	object, issues := validate.Decode(raw.Raw, nil)
	if issues != nil {
		return input, validate.Fail(issues)
	}
	var found []validate.Issue
	input.enabled, issues = validate.Boolean(validate.Path{"enabled"}, object.Field("enabled"))
	found = append(found, issues...)
	input.intervalMinutes = defaultRoamerInterval
	if value := object.Field("intervalMinutes"); value != validate.Undefined {
		input.intervalMinutes, issues = validate.Integer(validate.Path{"intervalMinutes"}, value,
			validate.NumberRules{Min: validate.Float(15), Max: validate.Float(10_080)})
		found = append(found, issues...)
	}
	if found != nil {
		return setRoamerInput{}, validate.Fail(found)
	}
	return input, nil
}

// SetRoamer implements memory.setRoamer: the row is upserted on its userId key and returned.
func SetRoamer(ctx context.Context, database *db.DB, actor db.Actor, raw orpc.Input) (any, *orpc.Error) {
	input, failure := parseSetRoamer(raw)
	if failure != nil {
		return nil, failure
	}
	var saved RoamerSettings
	err := database.Tenant(ctx, actor, func(tx pgx.Tx) error {
		now := time.Now().UTC().Truncate(time.Millisecond)
		row, err := scanRoamer(tx.QueryRow(ctx, `INSERT INTO memory_roamer_settings
				("userId", enabled, "intervalMinutes", "createdAt", "updatedAt")
			VALUES ($1, $2, $3, $4, $4)
			ON CONFLICT ("userId") DO UPDATE SET enabled = $2, "intervalMinutes" = $3, "updatedAt" = $4
			RETURNING `+roamerColumns,
			db.Data(actor.UserID, input.enabled, input.intervalMinutes, now)...))
		if err != nil {
			return err
		}
		if row.invalid() {
			return shared.OutputInvalid()
		}
		saved = row.settings()
		return nil
	})
	if err != nil {
		return nil, shared.Failure(err)
	}
	return saved, nil
}

// The stored JSON columns. Each parser returns []any{} for a value the schema refuses, exactly
// the fallback readJsonColumn uses; a valid value keeps only the declared keys.

func parseRoamerFailures(raw []byte) []any {
	value, ok := decodeJSONColumn(raw)
	items, list := value.([]any)
	if !ok || !list || len(items) > 50 {
		return []any{}
	}
	out := make([]any, 0, len(items))
	for _, item := range items {
		record, ok := item.(map[string]any)
		if !ok {
			return []any{}
		}
		kind, ok := jsonString(record["kind"])
		if !ok || (kind != "bot" && kind != "shared" && kind != "skills") {
			return []any{}
		}
		id, ok := jsonString(record["id"])
		if !ok {
			return []any{}
		}
		name, ok := jsonString(record["name"])
		if !ok {
			return []any{}
		}
		message, ok := jsonString(record["error"])
		if !ok {
			return []any{}
		}
		out = append(out, map[string]any{"kind": kind, "id": id, "name": name, "error": message})
	}
	return out
}

func parseRoamerReport(raw []byte) []any {
	value, ok := decodeJSONColumn(raw)
	items, list := value.([]any)
	if !ok || !list || len(items) > 200 {
		return []any{}
	}
	out := make([]any, 0, len(items))
	for _, item := range items {
		record, ok := item.(map[string]any)
		if !ok {
			return []any{}
		}
		kind, ok := jsonString(record["kind"])
		if !ok || (kind != "bot" && kind != "shared" && kind != "skills") {
			return []any{}
		}
		id, ok := jsonString(record["id"])
		if !ok {
			return []any{}
		}
		name, ok := jsonString(record["name"])
		if !ok {
			return []any{}
		}
		status, ok := jsonString(record["status"])
		if !ok || (status != "ok" && status != "failed") {
			return []any{}
		}
		target := map[string]any{"kind": kind, "id": id, "name": name, "status": status}
		for _, key := range []string{"error", "model", "inputHash"} {
			if value, present := record[key]; present {
				text, ok := jsonString(value)
				if !ok {
					return []any{}
				}
				target[key] = text
			}
		}
		changes, ok := record["changes"].([]any)
		if !ok {
			return []any{}
		}
		kept := make([]any, 0, len(changes))
		for _, change := range changes {
			made, ok := change.(map[string]any)
			if !ok {
				return []any{}
			}
			item := map[string]any{}
			if value, present := made["command"]; present {
				text, ok := jsonString(value)
				if !ok {
					return []any{}
				}
				item["command"] = text
			}
			scope, ok := jsonString(made["scope"])
			if !ok || (scope != "bot" && scope != "user" && scope != "skill") {
				return []any{}
			}
			path, ok := jsonString(made["path"])
			if !ok {
				return []any{}
			}
			action, ok := jsonString(made["action"])
			if !ok {
				return []any{}
			}
			before, ok := jsonCount(made["beforeBytes"])
			if !ok {
				return []any{}
			}
			after, ok := jsonCount(made["afterBytes"])
			if !ok {
				return []any{}
			}
			item["scope"], item["path"], item["action"] = scope, path, action
			item["beforeBytes"], item["afterBytes"] = before, after
			if value, present := made["created"]; present {
				created, ok := value.(bool)
				if !ok {
					return []any{}
				}
				item["created"] = created
			}
			kept = append(kept, item)
		}
		target["changes"] = kept
		checkedAt, ok := jsonString(record["checkedAt"])
		if !ok {
			return []any{}
		}
		target["checkedAt"] = checkedAt
		out = append(out, target)
	}
	return out
}

func decodeJSONColumn(raw []byte) (any, bool) {
	if len(raw) == 0 {
		return nil, false
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	var value any
	if err := decoder.Decode(&value); err != nil {
		return nil, false
	}
	return value, true
}

func jsonString(value any) (string, bool) {
	text, ok := value.(string)
	return text, ok
}

// jsonCount is z.number().int().nonnegative(): a JSON number that is a safe, non-negative integer.
func jsonCount(value any) (int64, bool) {
	number, ok := value.(json.Number)
	if !ok {
		return 0, false
	}
	parsed, err := strconv.ParseFloat(number.String(), 64)
	if err != nil || math.IsNaN(parsed) || math.IsInf(parsed, 0) || parsed != math.Trunc(parsed) ||
		parsed < 0 || parsed > 9007199254740991 {
		return 0, false
	}
	return int64(parsed), true
}
