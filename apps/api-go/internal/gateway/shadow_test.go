package gateway

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/http/httptrace"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/auth"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/local"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/routes"
)

const shadowBuildID = "20261117113741"

// shadowLogs collects the JSON log records of one gateway (and the local server it shadows) so a
// test can count the lines production counts: the local server's own completion line is the only
// Info-level evidence that a shadow comparison ran (design §56a).
type shadowLogs struct {
	mu      sync.Mutex
	records []map[string]any
}

func (l *shadowLogs) Write(payload []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	for _, line := range strings.Split(string(payload), "\n") {
		if strings.TrimSpace(line) == "" {
			continue
		}
		var record map[string]any
		if err := json.Unmarshal([]byte(line), &record); err != nil {
			continue
		}
		l.records = append(l.records, record)
	}
	return len(payload), nil
}

func (l *shadowLogs) snapshot() []map[string]any {
	l.mu.Lock()
	defer l.mu.Unlock()
	return append([]map[string]any{}, l.records...)
}

// comparisons counts completed Go snapshots: one local completion line each.
func (l *shadowLogs) comparisons() int {
	count := 0
	for _, record := range l.snapshot() {
		if record["served_by"] == "go" {
			count++
		}
	}
	return count
}

func (l *shadowLogs) matching(msg string) []map[string]any {
	var found []map[string]any
	for _, record := range l.snapshot() {
		if record["msg"] == msg {
			found = append(found, record)
		}
	}
	return found
}

// completion is the gateway's own completion line: the one without served_by, which only the
// local server's shadow snapshot writes.
func (l *shadowLogs) completion() map[string]any {
	var found map[string]any
	for _, record := range l.snapshot() {
		if record["msg"] == "http.request.completed" && record["served_by"] == nil {
			found = record
		}
	}
	return found
}

func (l *shadowLogs) waitForComparisons(t *testing.T, want int, timeout time.Duration) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for {
		if got := l.comparisons(); got >= want {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("shadow comparisons = %d, want %d within %s (logs: %v)",
				l.comparisons(), want, timeout, l.snapshot())
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func (l *shadowLogs) waitForCompletion(t *testing.T, timeout time.Duration) map[string]any {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for {
		if record := l.completion(); record != nil {
			return record
		}
		if time.Now().After(deadline) {
			t.Fatalf("no gateway completion line within %s (logs: %v)", timeout, l.snapshot())
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func (l *shadowLogs) waitForSkip(t *testing.T, reason string, timeout time.Duration) map[string]any {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for {
		for _, record := range l.matching("go.shadow.skipped") {
			if record["reason"] == reason {
				return record
			}
		}
		if time.Now().After(deadline) {
			t.Fatalf("no go.shadow.skipped reason=%q within %s (logs: %v)", reason, timeout, l.snapshot())
		}
		time.Sleep(5 * time.Millisecond)
	}
}

// shadowGateway serves availability.items in shadow mode through upstream, with a local server
// that answers 401: the requests carry no session cookie and the auth service has no database to
// read, so every snapshot runs the middleware chain and stops at auth. That is the same shape the
// live organic probes had (§56a) and needs no fixture database. The gateway is returned so a test
// can hold its comparison slots.
func shadowGateway(t *testing.T, logs *shadowLogs, upstream http.Handler) (*httptest.Server, *Gateway) {
	t.Helper()
	typescript := httptest.NewServer(upstream)
	t.Cleanup(typescript.Close)

	path := filepath.Join(t.TempDir(), "routes.json")
	if err := os.WriteFile(path, []byte(`{"default":"proxy","routes":{"availability.items":{"mode":"shadow","readOnly":true}}}`), 0o600); err != nil {
		t.Fatalf("write routes: %v", err)
	}
	store := routes.NewStore(path)
	if err := store.Load(); err != nil {
		t.Fatalf("load routes: %v", err)
	}
	target, err := url.Parse(typescript.URL)
	if err != nil {
		t.Fatalf("parse upstream: %v", err)
	}
	logger := slog.New(slog.NewJSONHandler(logs, &slog.HandlerOptions{Level: slog.LevelDebug}))
	localServer := local.New(nil, auth.New(nil, auth.Config{}), []local.Procedure{{
		Name:     "availability.items",
		ReadOnly: true,
		Serve: func(context.Context, db.Actor, orpc.Input) (any, *orpc.Error) {
			// Unreachable without a session; the snapshot's auth step answers 401 first.
			return nil, orpc.Unauthorized()
		},
	}}, local.Config{
		BuildID:        shadowBuildID,
		MaxUploadBytes: 10 * 1024 * 1024,
		WebOrigin:      "https://app.example.test",
		TrustedOrigins: []string{"https://app.example.test"},
		Logger:         logger,
	})
	gateway := New(Options{Upstream: target, Routes: store, Logger: logger, Local: localServer})
	server := httptest.NewServer(gateway)
	t.Cleanup(server.Close)
	return server, gateway
}

// typescriptUnauthorized answers exactly the 401 the local middleware writes, so a comparison that
// runs matches and only an undersampled one is visible.
func typescriptUnauthorized(t *testing.T) http.Handler {
	t.Helper()
	body, _ := orpc.ErrorBody(orpc.Unauthorized())
	return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Rakazo-Build", shadowBuildID)
		w.Header().Set("Access-Control-Allow-Origin", "https://app.example.test")
		w.Header().Set("Access-Control-Allow-Credentials", "true")
		w.Header().Set("Access-Control-Expose-Headers", "x-rakazo-build,x-voice-id")
		w.Header().Set("Vary", "Origin")
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write(body)
	})
}

// shadowPost sends one shadow request and checks the caller got the TypeScript answer.
func shadowPost(t *testing.T, client *http.Client, base string) {
	t.Helper()
	shadowPostExpecting(t, client, base, http.StatusUnauthorized)
}

func shadowPostExpecting(t *testing.T, client *http.Client, base string, want int) {
	t.Helper()
	request, err := http.NewRequest(http.MethodPost, base+"/rpc/availability/items", strings.NewReader(`{"json":{}}`))
	if err != nil {
		t.Fatalf("new request: %v", err)
	}
	request.Header.Set("content-type", "application/json")
	request.Header.Set("origin", "https://app.example.test")
	response, err := client.Do(request)
	if err != nil {
		t.Fatalf("post: %v", err)
	}
	body, _ := io.ReadAll(response.Body)
	response.Body.Close()
	if response.StatusCode != want {
		t.Fatalf("status = %d body = %s, want the TypeScript %d", response.StatusCode, body, want)
	}
}

// TestShadowComparesEveryRequest is the sampler guarantee §56a needs: N sequential shadow
// requests over real connections, one-shot and keep-alive, produce exactly N comparisons. Before
// the fix the goroutine's request-context check raced ServeHTTP's return and lost most requests.
func TestShadowComparesEveryRequest(t *testing.T) {
	const oneShotRequests, keepAliveRequests = 10, 10

	logs := &shadowLogs{}
	server, _ := shadowGateway(t, logs, typescriptUnauthorized(t))

	oneShotTransport := &http.Transport{DisableKeepAlives: true}
	t.Cleanup(oneShotTransport.CloseIdleConnections)
	oneShot := &http.Client{Transport: oneShotTransport}
	for index := 1; index <= oneShotRequests; index++ {
		shadowPost(t, oneShot, server.URL)
		// Waiting per request proves the comparison is the request's own, not a late arrival.
		logs.waitForComparisons(t, index, 5*time.Second)
	}

	keepAliveTransport := &http.Transport{}
	t.Cleanup(keepAliveTransport.CloseIdleConnections)
	keepAlive := &http.Client{Transport: keepAliveTransport}
	var reused []bool
	for index := 1; index <= keepAliveRequests; index++ {
		trace := &httptrace.ClientTrace{
			GotConn: func(info httptrace.GotConnInfo) { reused = append(reused, info.Reused) },
		}
		request, err := http.NewRequest(http.MethodPost, server.URL+"/rpc/availability/items", strings.NewReader(`{"json":{}}`))
		if err != nil {
			t.Fatalf("new request: %v", err)
		}
		request = request.WithContext(httptrace.WithClientTrace(context.Background(), trace))
		request.Header.Set("content-type", "application/json")
		request.Header.Set("origin", "https://app.example.test")
		response, err := keepAlive.Do(request)
		if err != nil {
			t.Fatalf("keep-alive post: %v", err)
		}
		io.Copy(io.Discard, response.Body)
		response.Body.Close()
		if response.StatusCode != http.StatusUnauthorized {
			t.Fatalf("keep-alive status = %d, want the TypeScript 401", response.StatusCode)
		}
		logs.waitForComparisons(t, oneShotRequests+index, 5*time.Second)
	}
	if len(reused) != keepAliveRequests {
		t.Fatalf("connection records = %d, want %d", len(reused), keepAliveRequests)
	}
	for index, wasReused := range reused {
		if index == 0 && wasReused {
			t.Fatal("the first keep-alive request reused a connection")
		}
		if index > 0 && !wasReused {
			t.Fatalf("keep-alive request %d opened a new connection", index+1)
		}
	}

	// Nothing may arrive after the last answer: N requests, N comparisons.
	time.Sleep(200 * time.Millisecond)
	if got, want := logs.comparisons(), oneShotRequests+keepAliveRequests; got != want {
		t.Fatalf("shadow comparisons = %d, want exactly %d", got, want)
	}
	if diffs := logs.matching("go.wire.diff"); len(diffs) != 0 {
		t.Fatalf("wire diffs = %v, want none (the TypeScript answer matches the Go one)", diffs)
	}
}

// typescriptUnauthorizedWith answers the same 401 as typescriptUnauthorized but lets the test change
// the decoded body, so Go's answer differs in exactly the place the test chose.
func typescriptUnauthorizedWith(t *testing.T, change func(envelope map[string]any)) http.Handler {
	t.Helper()
	body, _ := orpc.ErrorBody(orpc.Unauthorized())
	var envelope map[string]any
	if err := json.Unmarshal(body, &envelope); err != nil {
		t.Fatalf("decode the 401 body: %v", err)
	}
	change(envelope)
	changed, err := json.Marshal(envelope)
	if err != nil {
		t.Fatalf("encode: %v", err)
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		recorder := httptest.NewRecorder()
		typescriptUnauthorized(t).ServeHTTP(recorder, r)
		for name, values := range recorder.Header() {
			w.Header()[name] = values
		}
		w.WriteHeader(recorder.Code)
		_, _ = w.Write(changed)
	})
}

// TestShadowBodyDiffLogsDetailAndTimingButNoUserText is the diff-detail contract: a body diff's
// log line carries a bounded detail and the timing of the two reads, and none of the user text
// the bodies hold, in any shape: an identifier-shaped value, an identifier-shaped key, a number, a
// cuid- or UUID-shaped string, a timestamp-shaped string.
func TestShadowBodyDiffLogsDetailAndTimingButNoUserText(t *testing.T) {
	secrets := []string{
		"SECRET_VALUE_alpha", "SECRET_KEY_charlie", "5550123987", "cdeltadeltadeltadeltadelta",
		"deadbeef-dead-beef-dead-beefdeadbeef", "2031-04-05T06:07:08Z", "SECRET-USER-TEXT-do-not-log",
	}
	for _, c := range []struct {
		name   string
		change func(envelope map[string]any)
	}{
		{"a string value", func(envelope map[string]any) {
			envelope["json"].(map[string]any)["message"] = "SECRET_VALUE_alpha"
		}},
		{"a hyphenated string value", func(envelope map[string]any) {
			envelope["json"].(map[string]any)["message"] = "SECRET-USER-TEXT-do-not-log"
		}},
		{"a cuid-shaped string value", func(envelope map[string]any) {
			envelope["json"].(map[string]any)["message"] = "cdeltadeltadeltadeltadelta"
		}},
		{"a uuid-shaped string value", func(envelope map[string]any) {
			envelope["json"].(map[string]any)["message"] = "deadbeef-dead-beef-dead-beefdeadbeef"
		}},
		{"a timestamp-shaped string value", func(envelope map[string]any) {
			envelope["json"].(map[string]any)["message"] = "2031-04-05T06:07:08Z"
		}},
		{"an extra identifier-shaped key with a number", func(envelope map[string]any) {
			envelope["json"].(map[string]any)["SECRET_KEY_charlie"] = 5550123987
		}},
		{"a number where Go has a string", func(envelope map[string]any) {
			envelope["json"].(map[string]any)["message"] = 5550123987
		}},
	} {
		t.Run(c.name, func(t *testing.T) {
			logs := &shadowLogs{}
			server, _ := shadowGateway(t, logs, typescriptUnauthorizedWith(t, c.change))
			shadowPost(t, server.Client(), server.URL)
			logs.waitForComparisons(t, 1, 5*time.Second)
			deadline := time.Now().Add(5 * time.Second)
			for len(logs.matching("go.wire.diff")) == 0 && time.Now().Before(deadline) {
				time.Sleep(5 * time.Millisecond)
			}
			diffs := logs.matching("go.wire.diff")
			if len(diffs) != 1 {
				t.Fatalf("go.wire.diff lines = %d, want 1 (logs: %v)", len(diffs), logs.snapshot())
			}
			record := diffs[0]
			line, err := json.Marshal(record)
			if err != nil {
				t.Fatal(err)
			}
			for _, text := range secrets {
				if strings.Contains(string(line), text) {
					t.Errorf("the diff line carries user text %q: %s", text, line)
				}
			}
			if record["procedure"] != "availability.items" || !strings.HasPrefix(record["reason"].(string), "body differs at json.json") {
				t.Errorf("reason line = %v", record)
			}
			detail, ok := record["detail"].(string)
			if !ok || len(detail) == 0 || len(detail) > 1536 {
				t.Fatalf("detail = %v, want a JSON string of at most 1536 bytes", record["detail"])
			}
			var parsed map[string]any
			if err := json.Unmarshal([]byte(detail), &parsed); err != nil {
				t.Fatalf("detail is not JSON: %v", err)
			}
			if parsed["kind"] == nil || parsed["path"] == nil {
				t.Errorf("detail = %v", parsed)
			}
			checkReadTiming(t, record)
		})
	}
}

// checkReadTiming asserts the timing attributes of a body-diff line.
func checkReadTiming(t *testing.T, record map[string]any) {
	t.Helper()
	for _, name := range []string{"typescript.read_start", "go.read_start"} {
		text, ok := record[name].(string)
		if !ok {
			t.Fatalf("%s missing: %v", name, record)
		}
		if _, err := time.Parse("2006-01-02T15:04:05.000Z", text); err != nil {
			t.Errorf("%s = %q: %v", name, text, err)
		}
	}
	gap, _ := record["read_gap_ms"].(float64)
	span, _ := record["read_span_ms"].(float64)
	if _, ok := record["read_gap_ms"].(float64); !ok || gap < 0 || gap > 5000 || span < gap {
		t.Errorf("read_gap_ms = %v read_span_ms = %v: the Go read begins after TypeScript's answer and ends after it begins", record["read_gap_ms"], record["read_span_ms"])
	}
	for _, name := range []string{"typescript.read_ms", "go.read_ms"} {
		if value, ok := record[name].(float64); !ok || value < 0 {
			t.Errorf("%s = %v", name, record[name])
		}
	}
}

// TestShadowHeaderDiffCarriesNoBodyDetail: only a body diff has a detail; a header diff keeps the
// plain reason line.
func TestShadowHeaderDiffCarriesNoBodyDetail(t *testing.T) {
	logs := &shadowLogs{}
	upstream := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		recorder := httptest.NewRecorder()
		typescriptUnauthorized(t).ServeHTTP(recorder, r)
		for name, values := range recorder.Header() {
			w.Header()[name] = values
		}
		w.Header().Set("Cache-Control", "max-age=60")
		w.WriteHeader(recorder.Code)
		_, _ = w.Write(recorder.Body.Bytes())
	})
	server, _ := shadowGateway(t, logs, upstream)
	shadowPost(t, server.Client(), server.URL)
	deadline := time.Now().Add(5 * time.Second)
	for len(logs.matching("go.wire.diff")) == 0 && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	diffs := logs.matching("go.wire.diff")
	if len(diffs) != 1 {
		t.Fatalf("go.wire.diff lines = %d, want 1", len(diffs))
	}
	if diffs[0]["reason"] != "header Cache-Control differs" || diffs[0]["detail"] != nil {
		t.Errorf("header diff line = %v", diffs[0])
	}
}

// staleBuild serves the TypeScript 401 with another X-Rakazo-Build id (the web build's file was
// rewritten after the TypeScript API read it), then whatever else the case changes.
func staleBuild(next http.Handler, build string, change func(http.Header)) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		recorder := httptest.NewRecorder()
		next.ServeHTTP(recorder, r)
		for name, values := range recorder.Header() {
			w.Header()[name] = values
		}
		w.Header().Set("X-Rakazo-Build", build)
		if change != nil {
			change(w.Header())
		}
		w.WriteHeader(recorder.Code)
		_, _ = w.Write(recorder.Body.Bytes())
	})
}

// withStatus serves the wrapped answer with another status code (its body and headers kept).
func withStatus(next http.Handler, code int) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		recorder := httptest.NewRecorder()
		next.ServeHTTP(recorder, r)
		for name, values := range recorder.Header() {
			w.Header()[name] = values
		}
		w.WriteHeader(code)
		_, _ = w.Write(recorder.Body.Bytes())
	})
}

func waitForDiffs(t *testing.T, logs *shadowLogs, want int) []map[string]any {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for len(logs.matching("go.wire.diff")) < want && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	// Give a record that should not be there the chance to show up.
	time.Sleep(50 * time.Millisecond)
	return logs.matching("go.wire.diff")
}

// TestShadowBuildHeaderMismatchIsItsOwnReason: a stale build id on the TypeScript side is logged as
// its own go.wire.diff, with both ids, and never as a header diff that ends the comparison.
func TestShadowBuildHeaderMismatchIsItsOwnReason(t *testing.T) {
	const stale = "20261101000000"
	for _, c := range []struct {
		name        string
		change      func(envelope map[string]any)
		headers     func(http.Header)
		status      int
		wantReasons []string
		wantDetail  bool
	}{
		{name: "only the build differs", wantReasons: []string{"build header differs"}},
		{
			name:        "the build and the body differ: both are reported, the body with its detail",
			change:      func(envelope map[string]any) { envelope["json"].(map[string]any)["message"] = "SECRET_VALUE_alpha" },
			wantReasons: []string{"build header differs", "body differs at json.json.message"}, wantDetail: true,
		},
		{
			name:        "the build and Cache-Control differ: the other header keeps its exact reason",
			headers:     func(h http.Header) { h.Set("Cache-Control", "max-age=60") },
			wantReasons: []string{"build header differs", "header Cache-Control differs"},
		},
		{
			name:        "the build and Vary differ: Vary was masked by the build before",
			headers:     func(h http.Header) { h.Set("Vary", "Cookie") },
			wantReasons: []string{"build header differs", "header Vary differs"},
		},
		{
			name:        "the build and the status differ: the build record is still emitted",
			status:      http.StatusInternalServerError,
			wantReasons: []string{"build header differs", "status 500 != 401"},
		},
	} {
		t.Run(c.name, func(t *testing.T) {
			logs := &shadowLogs{}
			change := c.change
			if change == nil {
				change = func(map[string]any) {}
			}
			upstream := typescriptUnauthorizedWith(t, change)
			if c.status != 0 {
				upstream = withStatus(upstream, c.status)
			}
			server, _ := shadowGateway(t, logs, staleBuild(upstream, stale, c.headers))
			want := http.StatusUnauthorized
			if c.status != 0 {
				want = c.status
			}
			shadowPostExpecting(t, server.Client(), server.URL, want)
			logs.waitForComparisons(t, 1, 5*time.Second)
			diffs := waitForDiffs(t, logs, len(c.wantReasons))
			if len(diffs) != len(c.wantReasons) {
				t.Fatalf("go.wire.diff lines = %d, want %d: %v", len(diffs), len(c.wantReasons), diffs)
			}
			reasons := map[string]map[string]any{}
			for _, record := range diffs {
				reasons[record["reason"].(string)] = record
			}
			for _, want := range c.wantReasons {
				if reasons[want] == nil {
					t.Errorf("no go.wire.diff with reason %q in %v", want, diffs)
				}
			}
			build := reasons["build header differs"]
			if build == nil {
				return
			}
			// The build record is a deployment fact: WARN. Every other diff stays ERROR.
			for reason, record := range reasons {
				want := "ERROR"
				if reason == "build header differs" {
					want = "WARN"
				}
				if record["level"] != want {
					t.Errorf("go.wire.diff %q logged at %v, want %s", reason, record["level"], want)
				}
			}
			if build["typescript.build"] != stale || build["go.build"] != shadowBuildID || build["detail"] != nil {
				t.Errorf("build record = %v", build)
			}
			for _, record := range diffs {
				line, _ := json.Marshal(record)
				if strings.Contains(string(line), "SECRET_VALUE_alpha") {
					t.Errorf("user text in %s", line)
				}
				if record["reason"] != "build header differs" && record["typescript.build"] != nil {
					t.Errorf("build attributes on a non-build record: %v", record)
				}
				if (record["detail"] != nil) != (c.wantDetail && record["reason"] != "build header differs") {
					t.Errorf("detail on %v: want %v", record["reason"], c.wantDetail)
				}
			}
			if len(logs.matching("go.wire.match")) != 0 {
				t.Error("a go.wire.match was logged for a pair whose build differs")
			}
		})
	}
}

// TestShadowEqualBuildLogsNoBuildRecord: the usual case stays silent at diff level.
func TestShadowEqualBuildLogsNoBuildRecord(t *testing.T) {
	logs := &shadowLogs{}
	server, _ := shadowGateway(t, logs, typescriptUnauthorized(t))
	shadowPost(t, server.Client(), server.URL)
	logs.waitForComparisons(t, 1, 5*time.Second)
	if diffs := waitForDiffs(t, logs, 1); len(diffs) != 0 {
		t.Errorf("go.wire.diff for equal answers: %v", diffs)
	}
	if len(logs.matching("go.wire.match")) != 1 {
		t.Errorf("go.wire.match lines = %d, want 1", len(logs.matching("go.wire.match")))
	}
}

// TestShadowSkipsComparisonWhenClientLeaves keeps §48's intent: a client that goes away before
// TypeScript answers gets no comparison, and the request is recorded as 499, not as an upstream
// failure its own cancellation caused.
func TestShadowSkipsComparisonWhenClientLeaves(t *testing.T) {
	logs := &shadowLogs{}
	arrived := make(chan struct{})
	release := make(chan struct{})
	var releaseOnce sync.Once
	upstream := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		close(arrived)
		<-release
		w.WriteHeader(http.StatusOK)
	})
	server, _ := shadowGateway(t, logs, upstream)
	// The upstream holds its answer until the test has seen the gateway finish: the gateway must
	// return on the cancellation, not on an answer that is never sent. Registered after the
	// upstream's Close, so a failing assertion still lets that Close complete.
	t.Cleanup(func() { releaseOnce.Do(func() { close(release) }) })

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, server.URL+"/rpc/availability/items", strings.NewReader(`{"json":{}}`))
	if err != nil {
		t.Fatalf("new request: %v", err)
	}
	request.Header.Set("content-type", "application/json")
	request.Header.Set("origin", "https://app.example.test")
	go func() {
		<-arrived
		cancel()
	}()
	response, err := (&http.Client{}).Do(request)
	if err == nil {
		response.Body.Close()
		t.Fatalf("client did not go away: %d", response.StatusCode)
	}

	completion := logs.waitForCompletion(t, 5*time.Second)
	releaseOnce.Do(func() { close(release) })
	if status, ok := completion["http.status"].(float64); !ok || int(status) != local.StatusClientClosedRequest {
		t.Fatalf("completion status = %v, want %d (the client left)", completion["http.status"], local.StatusClientClosedRequest)
	}

	// Give a comparison that must not exist time to appear.
	time.Sleep(300 * time.Millisecond)
	if got := logs.comparisons(); got != 0 {
		t.Fatalf("shadow comparisons = %d, want 0 for a client that left before TypeScript answered", got)
	}
	skips := logs.matching("go.shadow.skipped")
	if len(skips) != 1 || skips[0]["reason"] != "client disconnected" {
		t.Fatalf("go.shadow.skipped = %v, want one client-disconnected skip", skips)
	}
}

// TestShadowSkipsComparisonWhenUpstreamFails: when the upstream call itself fails, the gateway
// writes its own 503 envelope. That is not TypeScript's answer, so the request is served but not
// compared, and no diff is logged for the failure.
func TestShadowSkipsComparisonWhenUpstreamFails(t *testing.T) {
	logs := &shadowLogs{}
	upstream := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		connection, _, err := w.(http.Hijacker).Hijack()
		if err != nil {
			t.Errorf("hijack: %v", err)
			return
		}
		connection.Close()
	})
	server, _ := shadowGateway(t, logs, upstream)

	request, err := http.NewRequest(http.MethodPost, server.URL+"/rpc/availability/items", strings.NewReader(`{"json":{}}`))
	if err != nil {
		t.Fatalf("new request: %v", err)
	}
	request.Header.Set("content-type", "application/json")
	request.Header.Set("origin", "https://app.example.test")
	response, err := (&http.Client{}).Do(request)
	if err != nil {
		t.Fatalf("post: %v", err)
	}
	body, _ := io.ReadAll(response.Body)
	response.Body.Close()
	if response.StatusCode != http.StatusServiceUnavailable {
		t.Fatalf("status = %d body = %s, want the gateway's 503", response.StatusCode, body)
	}
	logs.waitForSkip(t, "upstream failed", 5*time.Second)

	time.Sleep(200 * time.Millisecond)
	if got := logs.comparisons(); got != 0 {
		t.Fatalf("shadow comparisons = %d, want 0 for the gateway's own 503", got)
	}
	if diffs := logs.matching("go.wire.diff"); len(diffs) != 0 {
		t.Fatalf("wire diffs = %v, want none for an upstream failure", diffs)
	}
}

// TestShadowSkipsComparisonWhenSlotsAreFull: the comparison bound skips a request rather than
// queueing it, and a finished comparison hands its slot back.
func TestShadowSkipsComparisonWhenSlotsAreFull(t *testing.T) {
	logs := &shadowLogs{}
	server, gateway := shadowGateway(t, logs, typescriptUnauthorized(t))
	if got := cap(gateway.shadowSlots); got != shadowComparisons {
		t.Fatalf("comparison slots = %d, want %d", got, shadowComparisons)
	}
	for range shadowComparisons {
		gateway.shadowSlots <- struct{}{}
	}

	client := &http.Client{}
	shadowPost(t, client, server.URL)
	logs.waitForSkip(t, "comparison slots full", 5*time.Second)
	time.Sleep(200 * time.Millisecond)
	if got := logs.comparisons(); got != 0 {
		t.Fatalf("shadow comparisons = %d, want 0 while every slot is busy", got)
	}

	// One slot freed: the next request is compared and gives the slot back when it finishes.
	<-gateway.shadowSlots
	shadowPost(t, client, server.URL)
	logs.waitForComparisons(t, 1, 5*time.Second)
	deadline := time.Now().Add(5 * time.Second)
	for len(gateway.shadowSlots) != shadowComparisons-1 {
		if time.Now().After(deadline) {
			t.Fatalf("comparison slots in use = %d, want %d after the comparison finished",
				len(gateway.shadowSlots), shadowComparisons-1)
		}
		time.Sleep(5 * time.Millisecond)
	}
}
