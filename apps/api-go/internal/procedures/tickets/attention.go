package tickets

import (
	"bytes"
	"encoding/json"
	"math"
	"slices"
	"strconv"
)

// TicketAttentionTriage is TicketAttentionTriageSchema (packages/contracts/src/artifacts/board.ts):
// the Needs-you verdict the triage stored on a ticket. Probabilities is a pointer so that a stored
// null stays null: the schema's `.nullable()` is not `.optional()`.
type TicketAttentionTriage struct {
	Verdict         string             `json:"verdict"`
	Category        string             `json:"category"`
	Probabilities   *ProbabilityRecord `json:"probabilities"`
	Model           string             `json:"model"`
	RubricVersion   string             `json:"rubricVersion"`
	TicketUpdatedAt string             `json:"ticketUpdatedAt"`
	TriagedAt       string             `json:"triagedAt"`
	SteerCount      *float64           `json:"steerCount,omitempty"`
	SteeredAt       *string            `json:"steeredAt,omitempty"`
}

// ProbabilityRecord is z.record(z.string(), z.number().min(0).max(1)) in the order a JavaScript
// object enumerates it: integer-like keys ascending first, then the rest in stored order.
type ProbabilityRecord struct {
	Keys   []string
	Values []float64
}

// MarshalJSON writes the record as an object in enumeration order.
func (record ProbabilityRecord) MarshalJSON() ([]byte, error) {
	var out bytes.Buffer
	out.WriteByte('{')
	for i, key := range record.Keys {
		if i > 0 {
			out.WriteByte(',')
		}
		encoded, err := json.Marshal(key)
		if err != nil {
			return nil, err
		}
		out.Write(encoded)
		out.WriteByte(':')
		number, err := json.Marshal(record.Values[i])
		if err != nil {
			return nil, err
		}
		out.Write(number)
	}
	out.WriteByte('}')
	return out.Bytes(), nil
}

var attentionVerdicts = []string{"needs_person", "bot_can_proceed"}
var attentionCategories = []string{
	"bot_can_do", "credential", "payment", "irreversible", "preference", "physical", "unsure", "returned",
}

// maxSafeInteger is Number.MAX_SAFE_INTEGER, the bound zod 4's .int() applies.
const maxSafeInteger = 1<<53 - 1

// readStoredAttentionTriage is readTicketAttentionTriage (packages/db/src/artifacts/board.ts): the
// stored column parsed with TicketAttentionTriageSchema.nullable(), where a shape this release does
// not know reads as not triaged. Every field zod requires is required here, strings must be
// strings, and keys the schema does not name are dropped.
func readStoredAttentionTriage(raw []byte) *TicketAttentionTriage {
	if len(raw) == 0 {
		return nil
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil || fields == nil {
		return nil
	}
	var value TicketAttentionTriage
	for _, field := range []struct {
		name string
		into *string
	}{
		{"verdict", &value.Verdict}, {"category", &value.Category}, {"model", &value.Model},
		{"rubricVersion", &value.RubricVersion}, {"ticketUpdatedAt", &value.TicketUpdatedAt},
		{"triagedAt", &value.TriagedAt},
	} {
		if !decodeString(fields[field.name], field.into) {
			return nil
		}
	}
	if !slices.Contains(attentionVerdicts, value.Verdict) || !slices.Contains(attentionCategories, value.Category) {
		return nil
	}
	probabilities, ok := fields["probabilities"]
	if !ok {
		return nil
	}
	if string(probabilities) != "null" {
		record, ok := readProbabilities(probabilities)
		if !ok {
			return nil
		}
		value.Probabilities = record
	}
	if steer, present := fields["steerCount"]; present {
		var number float64
		if !decodeNumber(steer, &number) || number != math.Trunc(number) || number < 0 || number > maxSafeInteger {
			return nil
		}
		value.SteerCount = &number
	}
	if steered, present := fields["steeredAt"]; present {
		var text string
		if !decodeString(steered, &text) {
			return nil
		}
		value.SteeredAt = &text
	}
	return &value
}

func decodeString(raw json.RawMessage, into *string) bool {
	return len(raw) > 0 && raw[0] == '"' && json.Unmarshal(raw, into) == nil
}

func decodeNumber(raw json.RawMessage, into *float64) bool {
	if len(raw) == 0 || raw[0] == '"' || raw[0] == 't' || raw[0] == 'f' || raw[0] == 'n' || raw[0] == '{' || raw[0] == '[' {
		return false
	}
	return json.Unmarshal(raw, into) == nil
}

// readProbabilities parses the record keeping its key order, which the object decode would lose.
func readProbabilities(raw json.RawMessage) (*ProbabilityRecord, bool) {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	if token, err := decoder.Token(); err != nil || token != json.Delim('{') {
		return nil, false
	}
	var stored ProbabilityRecord
	for decoder.More() {
		keyToken, err := decoder.Token()
		key, isString := keyToken.(string)
		if err != nil || !isString {
			return nil, false
		}
		var item json.RawMessage
		if err := decoder.Decode(&item); err != nil {
			return nil, false
		}
		var number float64
		if !decodeNumber(item, &number) || number < 0 || number > 1 || math.IsNaN(number) {
			return nil, false
		}
		stored.Keys = append(stored.Keys, key)
		stored.Values = append(stored.Values, number)
	}
	return enumerationOrder(stored), true
}

// enumerationOrder reorders a record the way Object.keys does: canonical array indexes (below
// 2^32 - 1) ascending, then every other key in insertion order.
func enumerationOrder(stored ProbabilityRecord) *ProbabilityRecord {
	type entry struct {
		key   string
		value float64
		index uint64
		isIdx bool
	}
	entries := make([]entry, len(stored.Keys))
	for i, key := range stored.Keys {
		entries[i] = entry{key: key, value: stored.Values[i]}
		if index, err := strconv.ParseUint(key, 10, 64); err == nil && index < 4294967295 && strconv.FormatUint(index, 10) == key {
			entries[i].index, entries[i].isIdx = index, true
		}
	}
	slices.SortStableFunc(entries, func(a, b entry) int {
		switch {
		case a.isIdx && b.isIdx:
			if a.index < b.index {
				return -1
			}
			if a.index > b.index {
				return 1
			}
			return 0
		case a.isIdx:
			return -1
		case b.isIdx:
			return 1
		}
		return 0
	})
	record := &ProbabilityRecord{Keys: make([]string, len(entries)), Values: make([]float64, len(entries))}
	for i, item := range entries {
		record.Keys[i], record.Values[i] = item.key, item.value
	}
	return record
}
