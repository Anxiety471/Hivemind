// Package worker holds the Go handlers for background jobs the TypeScript worker
// used to own, and the registry that hands them to internal/graphile.
package worker

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
)

// correlationField is CORRELATION_FIELD (packages/logging/src/jobs.ts).
const correlationField = "__rakazoLog"

// Correlation is what wrapJobPayload stamps on a job so its logs join the
// request that enqueued it.
type Correlation struct {
	JobID        string `json:"jobId"`
	TraceID      string `json:"traceId"`
	ParentSpanID string `json:"parentSpanId,omitempty"`
}

// Unwrap is unwrapJobPayload (packages/logging/src/jobs.ts:53-70): the payload a
// producer meant, and the correlation it travelled with when there is one.
//
// Two stored shapes exist: the sidecar, where the payload's own fields sit beside
// `__rakazoLog`, and the envelope `{v, correlation, payload}` a non-object payload
// is wrapped in. Anything else is the payload itself.
func Unwrap(stored json.RawMessage) (json.RawMessage, *Correlation, error) {
	var object map[string]json.RawMessage
	if err := json.Unmarshal(stored, &object); err != nil {
		// Not a JSON object: the payload is the value itself.
		return stored, nil, nil
	}
	if raw, ok := object[correlationField]; ok {
		if correlation, ok := readMeta(raw); ok {
			delete(object, correlationField)
			payload, err := json.Marshal(object)
			if err != nil {
				return nil, nil, fmt.Errorf("re-encode job payload: %w", err)
			}
			return payload, correlation, nil
		}
	}
	if correlation, ok := readMeta(stored); ok {
		if inner, found := object["payload"]; found {
			return inner, correlation, nil
		}
	}
	return stored, nil, nil
}

// readMeta is asCorrelationMeta: `{v: 1, correlation: {jobId, traceId, parentSpanId?}}`.
func readMeta(raw json.RawMessage) (*Correlation, bool) {
	var meta struct {
		V           json.Number     `json:"v"`
		Correlation json.RawMessage `json:"correlation"`
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	if err := decoder.Decode(&meta); err != nil || meta.V.String() != "1" {
		return nil, false
	}
	var correlation Correlation
	var loose map[string]any
	if err := json.Unmarshal(meta.Correlation, &loose); err != nil {
		return nil, false
	}
	jobID, okJob := loose["jobId"].(string)
	traceID, okTrace := loose["traceId"].(string)
	if !okJob || !okTrace {
		return nil, false
	}
	correlation.JobID, correlation.TraceID = jobID, traceID
	if span, ok := loose["parentSpanId"].(string); ok {
		correlation.ParentSpanID = span
	}
	return &correlation, true
}

// RunPayload is the payload of the jobs that name one run.
type RunPayload struct {
	RunID string `json:"runId"`
}

// ParseRunPayload is the zod `z.object({ runId: z.string().min(1) })`: a payload
// without a non-empty string runId fails the job, as parseBackgroundJob does.
func ParseRunPayload(stored json.RawMessage) (RunPayload, *Correlation, error) {
	payload, correlation, err := Unwrap(stored)
	if err != nil {
		return RunPayload{}, nil, err
	}
	var loose map[string]any
	if err := json.Unmarshal(payload, &loose); err != nil {
		return RunPayload{}, nil, errors.New("Invalid job payload: expected an object")
	}
	runID, ok := loose["runId"].(string)
	if !ok || runID == "" {
		return RunPayload{}, nil, errors.New("Invalid job payload: runId must be a non-empty string")
	}
	return RunPayload{RunID: runID}, correlation, nil
}
