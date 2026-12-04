// Package local serves the ported procedures with the middleware the TypeScript
// API applies to /rpc: CORS, request ids, the client-build gate, no-store, the
// signed-in body limit and the ORPC envelopes.
package local

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"sync/atomic"
	"time"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/auth"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/effects"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/filepolicy"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
)

// Procedure is one ported procedure. It runs inside the caller's tenant
// transaction only if it opens one itself, so it receives the actor and DB.
type Procedure struct {
	Name     string
	ReadOnly bool
	// SelfAudited marks a procedure that records its own security event inside the handler (the
	// hand-recorded events such as credential.revealed). It is never shadowed: the shadow's Go
	// snapshot runs the handler, so the event would be recorded a second time while the
	// TypeScript answer is served. The audited middleware's own events are not affected.
	SelfAudited bool
	Serve       func(ctx context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error)
	// MayDecline lets Serve return ErrDecline for a request it cannot answer exactly. The
	// gateway buffers such a procedure's answer so a declined request can still go to TypeScript.
	MayDecline bool
	// Public skips the session lookup: the TypeScript router builds these on its unauthenticated
	// builder (health), so the answer is the same signed out as signed in.
	Public bool
	// Stream, when set, replaces Serve: the procedure answers with an event stream. It is never
	// shadowed (a comparison would wait for a stream that does not end).
	Stream *Stream
}

// Stream is a procedure that answers with an oRPC event iterator over server-sent events.
// The server owns the framing, the keepalive comments, the heartbeat and the periodic
// re-check that the session is still the one that opened the stream.
type Stream struct {
	// Follow runs the procedure's own checks and starts listening. A failure is answered as an
	// ordinary error before any stream starts.
	Follow func(ctx context.Context, actor db.Actor, input orpc.Input) (*Follow, *orpc.Error)
	// Frame is the event a signal's payload stands for. An empty payload is the fanout's
	// catch-up after its listener reconnects: anything may have changed.
	Frame func(actor db.Actor, payload string) any
}

// Follow is a started stream: what its source produces, how to stop it, and the frame a quiet
// spell sends. The heartbeat belongs here rather than on Stream because it may name state only
// the source resolved (a chat's thread and bot, say), which the actor alone cannot supply.
type Follow struct {
	// Signals carries each payload Frame turns into an event.
	Signals <-chan string
	// Stop ends the listening; the server calls it once when the stream ends. It must be safe to
	// call while a source is blocked handing over a frame.
	Stop func()
	// Heartbeat is the frame sent after a quiet spell, so a half-open stream looks different
	// from an idle one and proxies keep the connection. Clients tell it apart from a change and
	// do not read for it.
	Heartbeat func() any
	// Failure, when set, is the error the source would raise at its first pull: the stream writes
	// the opening comment, then that error as an `error` event, and ends.
	Failure *orpc.Error
	// Ending reportshow a stream whose Signals channel has closed finishes. Nil is a normal end
	// (oRPC's controller.close(): the body simply stops); a Failure is one last `error` event
	// before that close; Abort drops the connection with no terminating chunk, the way
	// controller.error(err) does when a frame cannot even be written.
	Ending func() Ending
}

// Ending is how a closed stream finishes on the wire.
type Ending struct {
	// Failure, when set, goes out as one `error` event before the body ends.
	Failure *orpc.Error
	// Abort closes the connection without the terminating chunk.
	Abort bool
}

// Failed is a stream whose source raises before its first frame. oRPC discovers such a failure at
// the first pull — after the 200 is on the wire — and answers with one `error` event: a target
// that is not the caller's reaches a client as 200 then INTERNAL_SERVER_ERROR, not as a 404.
func Failed(failure *orpc.Error) *Follow {
	signals := make(chan string)
	close(signals)
	return &Follow{Signals: signals, Stop: func() {}, Failure: failure}
}

// StreamTiming sets how a stream paces itself; zero fields take the defaults the TypeScript
// API uses.
type StreamTiming struct {
	// Keepalive is how often an empty comment goes out (oRPC's event-stream default).
	Keepalive time.Duration
	// Heartbeat is the silence after which a stream sends a frame of its own (HEARTBEAT_MS).
	Heartbeat time.Duration
	// Recheck is how often the session is looked up again before a frame goes out
	// (SESSION_RECHECK_MS).
	Recheck time.Duration
}

func (t StreamTiming) withDefaults() StreamTiming {
	if t.Keepalive <= 0 {
		t.Keepalive = 5 * time.Second
	}
	if t.Heartbeat <= 0 {
		t.Heartbeat = 20 * time.Second
	}
	if t.Recheck <= 0 {
		t.Recheck = 10 * time.Second
	}
	return t
}

// Config is the per-deployment middleware configuration.
type Config struct {
	// BuildID is the web build id the server starts with; SetBuildID replaces it while running.
	BuildID        string
	Minimums       map[string]string
	MaxUploadBytes int64
	WebOrigin      string
	TrustedOrigins []string
	Logger         *slog.Logger
	// ClientIP resolves the caller's address for security events; nil trusts
	// loopback (or the container's networks), as an unset TRUSTED_PROXIES does.
	ClientIP       *effects.ClientIPResolver
	ClientIPHeader string
	// Effects runs the middleware's own effects and owns the audit recorder and realtime
	// notifier the procedures publish through. nil builds its own, which no procedure can
	// reach: a procedure that publishes signals needs the runner handed in.
	Effects *effects.Runner
	// Stream paces the procedures that answer with an event stream.
	Stream StreamTiming
}

// Server handles /rpc requests for procedures this build implements.
type Server struct {
	db       *db.DB
	auth     *auth.Service
	procs    map[string]Procedure
	config   Config
	maxBody  int64
	maxLabel string

	clientIP       *effects.ClientIPResolver
	clientIPHeader string
	effects        *effects.Runner

	// build is the web build id every answer names; the gateway's build-id follower replaces it.
	build atomic.Pointer[string]
}

// New builds the local server.
func New(database *db.DB, sessions *auth.Service, procedures []Procedure, config Config) *Server {
	registry := make(map[string]Procedure, len(procedures))
	for _, procedure := range procedures {
		registry[procedure.Name] = procedure
	}
	if config.Logger == nil {
		config.Logger = slog.New(slog.NewJSONHandler(io.Discard, nil))
	}
	label := filepolicy.AttachmentSizeLabel(10 * 1024 * 1024)
	if config.MaxUploadBytes > 0 {
		label = filepolicy.AttachmentSizeLabel(config.MaxUploadBytes)
	}
	resolver := config.ClientIP
	if resolver == nil {
		resolver, _ = effects.NewClientIPResolver(effects.DefaultTrustedProxies())
	}
	header := strings.ToLower(config.ClientIPHeader)
	if header == "" {
		header = "x-forwarded-for"
	}
	runner := config.Effects
	if runner == nil {
		runner = effects.NewRunner(database, config.Logger)
	}
	server := &Server{
		db:             database,
		auth:           sessions,
		procs:          registry,
		config:         config,
		maxBody:        RequestMaxBytes(config.MaxUploadBytes),
		maxLabel:       label,
		clientIP:       resolver,
		clientIPHeader: header,
		effects:        runner,
	}
	server.SetBuildID(config.BuildID)
	return server
}

// BuildID is the web build id named in X-Rakazo-Build; empty means no header.
func (s *Server) BuildID() string {
	if build := s.build.Load(); build != nil {
		return *build
	}
	return ""
}

// SetBuildID replaces the web build id; safe while requests are being served.
func (s *Server) SetBuildID(id string) { s.build.Store(&id) }

// RequestMaxBytes is rpcRequestMaxBytes (request-body-limit.ts:65): room for base64 expansion,
// ceil(max/3)*4, plus the JSON envelope, at least 16 MiB.
func RequestMaxBytes(maxUpload int64) int64 {
	limit := ((maxUpload+2)/3)*4 + 1024*1024
	if limit < 16*1024*1024 {
		limit = 16 * 1024 * 1024
	}
	return limit
}

// Has reports whether this build implements the procedure.
func (s *Server) Has(name string) bool {
	_, ok := s.procs[name]
	return ok
}

// Streams reports whether the procedure answers with an event stream.
func (s *Server) Streams(name string) bool {
	procedure, ok := s.procs[name]
	return ok && procedure.Stream != nil
}

// SelfAudited reports whether the procedure records its own security event, which makes it
// unsafe to shadow (the snapshot would record the event twice).
func (s *Server) SelfAudited(name string) bool {
	procedure, ok := s.procs[name]
	return ok && procedure.SelfAudited
}

// Wait blocks until the background realtime signals of served procedures have gone out.
func (s *Server) Wait() { s.effects.Wait() }

// Count is how many procedures this build serves locally.
func (s *Server) Count() int { return len(s.procs) }

// MaxBody is the largest request shadow mode can copy.
func (s *Server) MaxBody() int64 { return s.maxBody }

// ErrDecline is what a procedure returns for a request it cannot answer exactly (the
// TypeScript answer depends on a library with no Go equivalent): the gateway then proxies
// that one request to the TypeScript API as it would in proxy mode. It writes nothing and
// records no effect. Only a procedure with MayDecline set may return it.
var ErrDecline = orpc.New("DECLINED", 0, "Declined")

// ServeHTTP runs the middleware chain and the procedure.
func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request, procedure string) {
	s.serve(w, r, procedure)
}

// MayDecline reports whether the procedure may hand a request back.
func (s *Server) MayDecline(name string) bool {
	procedure, ok := s.procs[name]
	return ok && procedure.MayDecline
}

// ServeOrDecline is ServeHTTP for a MayDecline procedure: it reports true when the procedure
// declined and nothing was written, so the caller answers the request another way. The
// headers and cookies it set on w are not wanted then, so pass a recorder.
func (s *Server) ServeOrDecline(w http.ResponseWriter, r *http.Request, procedure string) bool {
	return s.serve(w, r, procedure)
}

// StatusClientClosedRequest is the status recorded for a request whose client went away before
// the procedure answered. It is what nginx calls a 499 and what the TypeScript API's
// markExpectedFailure stands for: a warn, no 5xx, and no body for a caller that is not there.
const StatusClientClosedRequest = 499

// fail answers a failed request, or records that nobody is left to answer a 5xx.
//
// A request whose own context is done has a client that disconnected. A failure that would
// otherwise be a 5xx — context.Canceled, SQLSTATE 57014, a pool acquire under the canceled
// context — has no one waiting for it, so it is logged as a disconnect and recorded as 499,
// never as a 5xx that would blame the deployment for a browser navigating away
// (rpc-errors.ts:147-155 suppresses every failure that is not an oRPC error). A 4xx under a
// canceled request keeps its status and envelope, as TypeScript's own oRPC errors do. A failure
// under a live context is unchanged.
func (s *Server) fail(w http.ResponseWriter, r *http.Request, procedure string, failure *orpc.Error) {
	if failure.Status >= 500 {
		if r.Context().Err() != nil {
			s.clientDisconnected(w, procedure, failure.Err())
			return
		}
		s.config.Logger.Error(procedure+" failed", "error", failure.Err())
	}
	orpc.WriteError(w, failure)
}

// clientDisconnected records a request whose client went away before its 5xx could be answered:
// a warn naming the cause, and status 499 with no body. The status is what nginx calls a closed
// client request; writing it (headers only) is what makes the completion line here — and the
// gateway's, through the same writer — count 499 instead of a 5xx.
func (s *Server) clientDisconnected(w http.ResponseWriter, procedure string, cause error) {
	s.config.Logger.Warn("client disconnected", "procedure", procedure, "error", cause)
	w.WriteHeader(StatusClientClosedRequest)
}

func (s *Server) serve(w http.ResponseWriter, r *http.Request, procedure string) (declined bool) {
	started := time.Now()
	status := &statusWriter{ResponseWriter: w}
	s.cors(status, r)
	s.correlation(status, r)

	if r.Method == http.MethodOptions {
		status.WriteHeader(http.StatusNoContent)
		s.log(r, procedure, status.Status(), started)
		return
	}
	status.Header().Set("Cache-Control", "no-store")

	if r.Method != http.MethodPost {
		s.fail(status, r, procedure, orpc.New("METHOD_NOT_SUPPORTED", http.StatusMethodNotAllowed, "Method Not Supported"))
		s.log(r, procedure, status.Status(), started)
		return
	}
	if s.updateRequired(r) {
		if build := s.BuildID(); build != "" {
			status.Header().Set("x-rakazo-build", build)
		}
		s.fail(status, r, procedure, orpc.New("CLIENT_UPDATE_REQUIRED", 426, "Update required"))
		s.log(r, procedure, status.Status(), started)
		return
	}
	if build := s.BuildID(); build != "" {
		status.Header().Set("x-rakazo-build", build)
	}

	handler, known := s.procs[procedure]
	var actor db.Actor
	// publicSession is the session a public procedure's caller presented, if it was valid.
	var publicSession *auth.Session
	if !known || !handler.Public {
		session, renewal, failure := s.auth.Authenticate(r.Context(), r)
		if failure != nil {
			s.fail(status, r, procedure, failure)
			s.log(r, procedure, status.Status(), started)
			return
		}
		actor, failure = s.auth.Actor(r.Context(), session, r.Header.Get("x-rakazo-space-id"))
		if failure != nil {
			s.fail(status, r, procedure, failure)
			s.log(r, procedure, status.Status(), started)
			return
		}
		if session.ViaCookie && renewal != nil {
			status.Header().Add("Set-Cookie", renewal.String())
		}
	} else {
		// TypeScript's /rpc/* middleware reads the session (and may renew its cookie) for every
		// request before dispatch, including the public builder (app.ts:895-919,1125-1127). The
		// body ignores the actor, so an absent or failed session stays anonymous; a renewal is
		// still appended. Membership is not resolved again: it cannot change the answer.
		session, renewal, failure := s.auth.Authenticate(r.Context(), r)
		if failure == nil {
			publicSession = session
			if session.ViaCookie && renewal != nil {
				status.Header().Add("Set-Cookie", renewal.String())
			}
		}
	}

	if !known {
		s.fail(status, r, procedure, orpc.New("NOT_IMPLEMENTED", http.StatusNotImplemented, "Not Implemented"))
		s.log(r, procedure, status.Status(), started)
		return
	}
	input, failure := orpc.DecodeInput(r, s.maxBody)
	if failure != nil && handler.Public && !s.signedIn(r, publicSession) {
		// rpcBodyLimit (request-body-limit.ts:73-90): a signed-out caller's body is discarded
		// unread and oRPC answers as it would anyway, so an oversized or malformed one changes
		// nothing for the bodiless public procedure.
		input, failure = orpc.Input{}, nil
	}
	if failure != nil {
		if failure.Status == 413 {
			// rpcBodyLimit (http/request-body-limit.ts:78) answers before oRPC: a bare
			// {"error": message}, with the limit worded by attachmentSizeLabel.
			body, _ := json.Marshal(map[string]string{
				"error": fmt.Sprintf("Request body is too large. Upload limit: %s per file.", s.maxLabel),
			})
			status.Header().Set("Content-Type", "application/json")
			status.WriteHeader(http.StatusRequestEntityTooLarge)
			_, _ = status.Write(body)
			s.log(r, procedure, status.Status(), started)
			return
		}
		s.fail(status, r, procedure, failure)
		s.log(r, procedure, status.Status(), started)
		return
	}
	// The caller a security event records: the resolved client address and user agent.
	caller := effects.Caller{
		IP:        s.clientIP.Resolve(effects.PeerIP(r.RemoteAddr), strings.Join(r.Header.Values(s.clientIPHeader), ", ")),
		UserAgent: r.Header.Get("User-Agent"),
	}
	ctx := effects.WithCaller(r.Context(), caller)
	if handler.Stream != nil {
		s.serveStream(status, r, procedure, handler.Stream, actor, input, ctx)
		s.log(r, procedure, status.Status(), started)
		return
	}
	output, failure := handler.Serve(ctx, actor, input)
	if failure == ErrDecline {
		// Only a procedure marked MayDecline is run through a recorder the gateway can discard;
		// anything else answering this is a bug, never a silent success.
		if !handler.MayDecline {
			s.fail(status, r, procedure, orpc.Internal())
			s.log(r, procedure, status.Status(), started)
			return false
		}
		if r.Context().Err() != nil {
			// A request the client abandoned is not handed to the proxy: nothing would read the
			// answer, and the proxy's failed upstream call would be logged as an outage and a 503.
			s.clientDisconnected(status, procedure, r.Context().Err())
			s.log(r, procedure, status.Status(), started)
			return false
		}
		return true
	}
	if failure != nil {
		s.fail(status, r, procedure, failure)
		s.log(r, procedure, status.Status(), started)
		return
	}
	// What `authed` does once a procedure has returned: its security event is
	// written before the reply, roster and Space signals go out in the background.
	s.effects.After(context.WithoutCancel(ctx), procedure, actor, input.Raw, output)
	orpc.WriteJSON(status, http.StatusOK, output)
	s.log(r, procedure, status.Status(), started)
	return
}

// Snapshot runs the same pipeline into a recorder, for shadow comparison. A request the
// procedure declined comes back with Declined set and nothing else.
func (s *Server) Snapshot(ctx context.Context, r *http.Request, procedure string) Snapshot {
	recorder := httptest.NewRecorder()
	clone := r.Clone(ctx)
	if s.serve(recorder, clone, procedure) {
		return Snapshot{Declined: true}
	}
	result := recorder.Result()
	defer result.Body.Close()
	body, _ := io.ReadAll(result.Body)
	return Snapshot{Status: result.StatusCode, Header: result.Header, Body: body}
}

// Snapshot is one captured response.
type Snapshot struct {
	Status int
	Header http.Header
	Body   []byte
	// Declined means the procedure handed the request back (ErrDecline): no response was made.
	Declined bool
}

func (s *Server) cors(w http.ResponseWriter, r *http.Request) {
	origin := r.Header.Get("Origin")
	w.Header().Add("Vary", "Origin")
	w.Header().Set("Access-Control-Allow-Credentials", "true")
	w.Header().Set("Access-Control-Expose-Headers", "x-rakazo-build,x-voice-id")
	if origin == "" {
		w.Header().Set("Access-Control-Allow-Origin", s.config.WebOrigin)
	} else if s.trustedOrigin(origin) {
		w.Header().Set("Access-Control-Allow-Origin", origin)
	}
	if r.Method == http.MethodOptions {
		w.Header().Set("Access-Control-Allow-Methods", "GET,HEAD,PUT,POST,DELETE,PATCH,QUERY")
	}
}

func (s *Server) trustedOrigin(origin string) bool {
	if strings.HasPrefix(origin, "rakazo://") {
		return true
	}
	for _, candidate := range s.config.TrustedOrigins {
		if candidate == "" {
			continue
		}
		if origin == candidate {
			return true
		}
		if twin := loopbackTwin(candidate); twin != "" && origin == twin {
			return true
		}
	}
	return false
}

// loopbackTwin mirrors buildTrustedOrigins: localhost and 127.0.0.1 are the
// same host for a browser, so both spellings are trusted.
func loopbackTwin(origin string) string {
	switch {
	case strings.Contains(origin, "://localhost"):
		return strings.Replace(origin, "://localhost", "://127.0.0.1", 1)
	case strings.Contains(origin, "://127.0.0.1"):
		return strings.Replace(origin, "://127.0.0.1", "://localhost", 1)
	}
	return ""
}

func (s *Server) updateRequired(r *http.Request) bool {
	kind, build, ok := parseClientBuild(r.Header.Get("x-rakazo-client-build"))
	if !ok {
		return false
	}
	minimum, ok := s.config.Minimums[kind]
	if !ok {
		return false
	}
	return build < minimum
}

var requestIDPattern = regexp.MustCompile(`^[\w.:-]{1,128}$`)
var traceparentPattern = regexp.MustCompile(`^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$`)

func (s *Server) correlation(w http.ResponseWriter, r *http.Request) {
	requestID := r.Header.Get("x-request-id")
	if !requestIDPattern.MatchString(requestID) {
		requestID = newUUID()
	}
	traceID := randomHex(16)
	parentSpan := ""
	if match := traceparentPattern.FindStringSubmatch(strings.TrimSpace(r.Header.Get("traceparent"))); match != nil {
		if !isZero(match[1]) && !isZero(match[2]) {
			traceID = match[1]
			parentSpan = match[2]
		}
	}
	spanID := randomHex(8)
	w.Header().Set("x-request-id", requestID)
	w.Header().Set("traceparent", "00-"+traceID+"-"+spanID+"-01")
	_ = parentSpan
}

func isZero(value string) bool {
	return strings.Trim(value, "0") == ""
}

func newUUID() string {
	bytes := make([]byte, 16)
	_, _ = rand.Read(bytes)
	bytes[6] = (bytes[6] & 0x0f) | 0x40
	bytes[8] = (bytes[8] & 0x3f) | 0x80
	encoded := hex.EncodeToString(bytes)
	return encoded[0:8] + "-" + encoded[8:12] + "-" + encoded[12:16] + "-" + encoded[16:20] + "-" + encoded[20:32]
}

func randomHex(bytes int) string {
	buffer := make([]byte, bytes)
	_, _ = rand.Read(buffer)
	return hex.EncodeToString(buffer)
}

var buildPattern = regexp.MustCompile(`^(web|mobile)/(\d{14})$`)

func parseClientBuild(header string) (kind, build string, ok bool) {
	match := buildPattern.FindStringSubmatch(strings.TrimSpace(header))
	if match == nil {
		return "", "", false
	}
	return match[1], match[2], true
}

// ParseMinimums parses RAKAZO_MIN_CLIENT_BUILD (`web=...,mobile=...`).
func ParseMinimums(raw string) (map[string]string, error) {
	minimums := map[string]string{}
	for _, entry := range strings.Split(raw, ",") {
		entry = strings.TrimSpace(entry)
		if entry == "" {
			continue
		}
		kind, build, ok := strings.Cut(entry, "=")
		if !ok || (kind != "web" && kind != "mobile") || len(build) != 14 || !digits(build) {
			return nil, fmt.Errorf("invalid RAKAZO_MIN_CLIENT_BUILD entry %q: use web=YYYYMMDDHHMMSS or mobile=YYYYMMDDHHMMSS", entry)
		}
		minimums[kind] = build
	}
	return minimums, nil
}

func digits(value string) bool {
	for _, char := range value {
		if char < '0' || char > '9' {
			return false
		}
	}
	return true
}

func (s *Server) log(r *http.Request, procedure string, status int, started time.Time) {
	s.config.Logger.Info("http.request.completed",
		"http.method", r.Method,
		"http.path", r.URL.Path,
		"http.status", status,
		"http.duration_ms", time.Since(started).Milliseconds(),
		"procedure", procedure,
		"served_by", "go",
	)
}

// BuildHeaderReason is the go.wire.diff reason for a response pair whose X-Rakazo-Build headers
// differ. It is its own reason, logged on its own line, so a stale build id (the web build's
// build-id file is rewritten after a process read it) is told apart from a real divergence and
// cannot mask the comparison of everything else.
const BuildHeaderReason = "build header differs"

// BuildHeaderDiff reports whether the two answers name different web builds, with the two ids as
// they may be logged. A build id is 14 digits and sent to every client; anything else (a header
// some other layer set) is reported as "[not a build id]", never echoed.
func BuildHeaderDiff(ts, goResp Snapshot) (tsBuild, goBuild string, differs bool) {
	left, right := ts.Header.Get("X-Rakazo-Build"), goResp.Header.Get("X-Rakazo-Build")
	return buildForLog(left), buildForLog(right), left != right
}

func buildForLog(value string) string {
	if value == "" || (len(value) == 14 && digits(value)) {
		return value
	}
	return "[not a build id]"
}

// CompareDetailed reports whether two responses are wire-equivalent. Volatile headers (request
// id, traceparent, date, set-cookie) are ignored; the JSON body is compared structurally. The
// reason names the first difference (a path of at most maxPathBytes, then "..."; an object key that is not a
// declared property appears as a keyed hash, never as the key). For a body difference the detail
// says, privacy-safely, where the two bodies differ (see diffdetail.go); it is nil for any other
// difference and for equal responses.
//
// X-Rakazo-Build is deliberately not compared here: BuildHeaderDiff reports it, so that a stale
// build id on one side neither hides a body or another header's difference (it used to end the
// comparison at the first differing header) nor is lost. Every other header is compared exactly,
// in the order below, and the first difference ends the comparison as before.
func CompareDetailed(ts, goResp Snapshot) (bool, string, *DiffDetail) {
	if ts.Status != goResp.Status {
		return false, fmt.Sprintf("status %d != %d", ts.Status, goResp.Status), nil
	}
	for _, name := range []string{"Content-Type", "Cache-Control", "Access-Control-Allow-Origin", "Access-Control-Allow-Credentials", "Access-Control-Expose-Headers", "Vary"} {
		if ts.Header.Get(name) != goResp.Header.Get(name) {
			return false, fmt.Sprintf("header %s differs", name), nil
		}
	}
	var left, right any
	if err := json.Unmarshal(ts.Body, &left); err != nil {
		return false, "typescript body is not JSON", nil
	}
	if err := json.Unmarshal(goResp.Body, &right); err != nil {
		return false, "go body is not JSON", nil
	}
	// Equal bodies are the common case and cost one allocation-free comparison, no path and no hashing.
	if jsonEqual(left, right) {
		return true, "", nil
	}
	w := newWalker()
	if !w.walk(left, right, false, "") {
		return true, "", nil
	}
	return false, w.finish(), w.detail
}

// statusWriter keeps the streaming capabilities while recording the status.
type statusWriter struct {
	http.ResponseWriter
	status int
}

func (w *statusWriter) WriteHeader(status int) {
	if w.status == 0 && (status >= 200 || status == http.StatusSwitchingProtocols) {
		w.status = status
	}
	w.ResponseWriter.WriteHeader(status)
}

func (w *statusWriter) Write(body []byte) (int, error) {
	if w.status == 0 {
		w.status = http.StatusOK
	}
	return w.ResponseWriter.Write(body)
}

func (w *statusWriter) Flush() {
	if flusher, ok := w.ResponseWriter.(http.Flusher); ok {
		flusher.Flush()
	}
}

func (w *statusWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

func (w *statusWriter) Status() int {
	if w.status == 0 {
		return http.StatusOK
	}
	return w.status
}

// signedIn is whether app.ts's requestSession resolves an actor for this request: a valid session
// whose user is a member of the Space asked for (or of one it can open).
func (s *Server) signedIn(r *http.Request, session *auth.Session) bool {
	if session == nil {
		return false
	}
	_, failure := s.auth.Actor(r.Context(), session, r.Header.Get("x-rakazo-space-id"))
	return failure == nil
}
