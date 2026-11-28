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

// shadow answers from the TypeScript API and compares the Go implementation in
// the background. The caller always gets the TypeScript response, so a
// difference is observable in logs and never in behaviour.
//
// Every shadow request that reaches TypeScript gets one comparison unless the
// client left first (a disconnected client) or the Go side declines or runs out
// its own deadline: the comparison is never skipped for any other reason, and
// nothing it reads stops being valid when this handler returns.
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
	recorder := httptest.NewRecorder()
	g.proxy.ServeHTTP(recorder, typescriptRequest)
	result := recorder.Result()
	typescriptBody, _ := io.ReadAll(result.Body)
	result.Body.Close()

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

	typescript := local.Snapshot{Status: result.StatusCode, Header: result.Header, Body: typescriptBody}
	go func() {
		// The clone's context survives this handler's return; the deadline is the Go side's own,
		// so a snapshot that hangs is recorded as 499 and skipped rather than compared.
		ctx, cancel := context.WithTimeout(goRequest.Context(), 30*time.Second)
		defer cancel()
		snapshot := g.local.Snapshot(ctx, goRequest, procedure)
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
		if equal, reason := local.Compare(typescript, snapshot); !equal {
			g.logger.Error("go.wire.diff",
				"procedure", procedure,
				"reason", reason,
				"typescript.status", typescript.Status,
				"go.status", snapshot.Status,
			)
			return
		}
		g.logger.Debug("go.wire.match", "procedure", procedure)
	}()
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
