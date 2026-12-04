package gateway

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"time"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/local"
)

// shadowComparisons is the number of comparisons the gateway runs at once. A shadow route does the
// work twice, and each comparison holds its buffered request and the TypeScript answer for up to
// its 30 s deadline; past this many, the next request is served without a comparison instead of
// queueing for the database pool. Eight is well above the observed organic shadow traffic (§56a).
const shadowComparisons = 8

// shadowRecorder records TypeScript's answer and whether the gateway wrote it itself because the
// upstream call failed. That 503 is this gateway's envelope, not an answer from TypeScript, so it
// is never compared.
type shadowRecorder struct {
	*httptest.ResponseRecorder
	upstreamFailed bool
}

func (recorder *shadowRecorder) markUpstreamFailure() { recorder.upstreamFailed = true }

// shadow answers from the TypeScript API and compares the Go implementation in
// the background. The caller always gets the TypeScript response, so a
// difference is observable in logs and never in behaviour.
//
// Every shadow request that reaches TypeScript is compared unless its body is
// over the local limit, the Go procedure declines, the snapshot runs out its
// own deadline, the client left before TypeScript answered, the upstream call
// failed, or too many comparisons are already in flight. Nothing the comparison
// reads stops being valid when this handler returns.
func (g *Gateway) shadow(w http.ResponseWriter, r *http.Request, procedure string) {
	body, err := io.ReadAll(io.LimitReader(r.Body, g.local.MaxBody()+1))
	if err != nil {
		g.proxy.ServeHTTP(w, r)
		return
	}
	tooLarge := int64(len(body)) > g.local.MaxBody()
	if tooLarge {
		g.logger.Debug("shadow skipped: request body larger than the local limit", "procedure", procedure)
		r.Body = io.NopCloser(io.MultiReader(bytes.NewReader(body), r.Body))
		g.proxy.ServeHTTP(w, r)
		return
	}

	// The Go side runs after this handler returns, so it gets a request of its own. The clone keeps
	// the request's context values and drops its cancellation (net/http performs that cancellation
	// when ServeHTTP returns, not only when the connection closes); its body is a fresh reader over
	// the bytes buffered above, because net/http closes and invalidates the original when ServeHTTP
	// returns. The snapshot resolves its session and actor from the request's cookies and headers,
	// which the clone carries, not from context values.
	goRequest := r.Clone(context.WithoutCancel(r.Context()))
	goRequest.Body = io.NopCloser(bytes.NewReader(body))

	typescriptRequest := r.Clone(r.Context())
	typescriptRequest.Body = io.NopCloser(bytes.NewReader(body))
	recorder := &shadowRecorder{ResponseRecorder: httptest.NewRecorder()}
	typescriptStarted := time.Now()
	g.proxy.ServeHTTP(recorder, typescriptRequest)
	result := recorder.Result()
	typescriptBody, _ := io.ReadAll(result.Body)
	result.Body.Close()
	typescriptFinished := time.Now()

	// TypeScript has answered, so the request context can only be done if the client went away
	// while it was answering. That decision belongs here, synchronously: net/http cancels the
	// request context when ServeHTTP returns, not only when the connection closes, so a check
	// inside the goroutine below races this return and loses almost every time (design §56a).
	// A client that is gone reads nothing it was sent and the interrupted fetch is not an answer
	// to compare, so record the disconnect as 499 and skip the comparison.
	if r.Context().Err() != nil {
		g.logger.Debug("go.shadow.skipped", "procedure", procedure, "reason", "client disconnected")
		w.WriteHeader(local.StatusClientClosedRequest)
		return
	}

	for name, values := range result.Header {
		for _, value := range values {
			w.Header().Add(name, value)
		}
	}
	w.WriteHeader(result.StatusCode)
	_, _ = w.Write(typescriptBody)

	if recorder.upstreamFailed {
		// The gateway wrote this answer itself because the upstream call failed; it is not
		// TypeScript's answer, so there is nothing to compare. The WARN from upstreamFailed names
		// the failure.
		g.logger.Debug("go.shadow.skipped", "procedure", procedure, "reason", "upstream failed")
		return
	}

	// Reserve a comparison slot without waiting: the caller has its answer, and a request that
	// arrives while every slot is busy is served by TypeScript alone rather than queued.
	select {
	case g.shadowSlots <- struct{}{}:
	default:
		g.logger.Debug("go.shadow.skipped", "procedure", procedure, "reason", "comparison slots full")
		return
	}

	typescript := local.Snapshot{Status: result.StatusCode, Header: result.Header, Body: typescriptBody}
	go func() {
		defer func() { <-g.shadowSlots }()
		// The clone's context survives this handler's return; the deadline is the Go side's own,
		// so a snapshot that hangs is recorded as 499 and skipped rather than compared.
		ctx, cancel := context.WithTimeout(goRequest.Context(), 30*time.Second)
		defer cancel()
		goStarted := time.Now()
		snapshot := g.local.Snapshot(ctx, goRequest, procedure)
		goFinished := time.Now()
		if snapshot.Declined {
			// The Go procedure handed this request back, so there is nothing to compare.
			g.logger.Debug("go.decline", "procedure", procedure)
			return
		}
		if snapshot.Status == local.StatusClientClosedRequest {
			// The snapshot ran past its own deadline, so there is no Go answer to compare.
			g.logger.Debug("go.shadow.skipped", "procedure", procedure, "reason", "shadow deadline")
			return
		}
		// A build-id mismatch is its own record, whatever else differs, and the rest of the
		// comparison runs as if the headers agreed: a stale build id on either side must not hide
		// a body or header divergence, nor be mistaken for one.
		tsBuild, goBuild, buildDiffers := local.BuildHeaderDiff(typescript, snapshot)
		if buildDiffers {
			// WARN, not ERROR: a stale build id is a deployment fact (a process read the build-id
			// file before a web build rewrote it), not a correctness failure, and the ERROR-level
			// watch on go.wire.diff must stay a watch for divergences.
			g.logger.Warn("go.wire.diff",
				"procedure", procedure,
				"reason", local.BuildHeaderReason,
				"typescript.status", typescript.Status,
				"go.status", snapshot.Status,
				"typescript.build", tsBuild,
				"go.build", goBuild,
			)
		}
		if equal, reason, detail := local.CompareDetailed(typescript, snapshot); !equal {
			attributes := []any{
				"procedure", procedure,
				"reason", reason,
				"typescript.status", typescript.Status,
				"go.status", snapshot.Status,
			}
			if detail != nil {
				// A body diff: where the bodies differ (privacy-safe, bounded) and how far apart
				// the two reads were, which is what tells a write between them from a divergence.
				attributes = append(attributes, "detail", detail.String())
				attributes = append(attributes, readTiming(typescriptStarted, typescriptFinished, goStarted, goFinished)...)
			}
			g.logger.Error("go.wire.diff", attributes...)
			return
		}
		if !buildDiffers {
			g.logger.Debug("go.wire.match", "procedure", procedure)
		}
	}()
}

// readTiming is the log attributes that place the two reads of a shadow comparison against each
// other. The TypeScript read is the upstream call, the Go read is the snapshot; the Go read starts
// after TypeScript has answered, so a row written inside [typescript.read_start, go.read_end] can
// explain a diff and one written outside it cannot. read_gap_ms is how long after TypeScript's
// answer Go began, read_span_ms the whole window.
func readTiming(typescriptStart, typescriptEnd, goStart, goEnd time.Time) []any {
	const layout = "2006-01-02T15:04:05.000Z"
	return []any{
		"typescript.read_start", typescriptStart.UTC().Format(layout),
		"typescript.read_ms", typescriptEnd.Sub(typescriptStart).Milliseconds(),
		"go.read_start", goStart.UTC().Format(layout),
		"go.read_ms", goEnd.Sub(goStart).Milliseconds(),
		"read_gap_ms", goStart.Sub(typescriptEnd).Milliseconds(),
		"read_span_ms", goEnd.Sub(typescriptStart).Milliseconds(),
	}
}

// serveOrDecline answers a procedure that may decline: the Go answer is recorded first, and a
// declined request goes to the TypeScript API as a proxy-mode request would, with the original
// headers, cookies and body. The recorded headers (a renewed session cookie, say) are dropped
// on a decline, so the client sees only what TypeScript sends.
func (g *Gateway) serveOrDecline(w http.ResponseWriter, r *http.Request, procedure string) {
	body, err := io.ReadAll(io.LimitReader(r.Body, g.local.MaxBody()+1))
	if err != nil || int64(len(body)) > g.local.MaxBody() {
		// Too large for Go's own limit (it answers that itself) or unreadable: let the shared
		// path handle it with whatever was read.
		r.Body = io.NopCloser(io.MultiReader(bytes.NewReader(body), r.Body))
		g.local.ServeHTTP(w, r, procedure)
		return
	}
	goRequest := r.Clone(r.Context())
	goRequest.Body = io.NopCloser(bytes.NewReader(body))
	recorder := httptest.NewRecorder()
	if g.local.ServeOrDecline(recorder, goRequest, procedure) {
		g.logger.Debug("go.decline", "procedure", procedure)
		r.Body = io.NopCloser(bytes.NewReader(body))
		g.proxy.ServeHTTP(w, r)
		return
	}
	result := recorder.Result()
	defer result.Body.Close()
	for name, values := range result.Header {
		for _, value := range values {
			w.Header().Add(name, value)
		}
	}
	w.WriteHeader(result.StatusCode)
	_, _ = io.Copy(w, result.Body)
}
