package integration

import (
	"context"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/auth"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/local"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/secretstore"
)

// A lane R-A1 procedure that writes and then finds it cannot answer declines with the write rolled
// back: nothing of it may reach the database or the wire, because the gateway then hands the
// request to TypeScript, which makes the same write once.
//
// These run the real request pipeline (local.Server: session, Space, the procedure, and the effects
// `authed` records after a success), so "nothing escaped" covers the security event, the audit row
// and the realtime channel, not only the transaction's own rows.

// laneRA1Server is the gateway's pipeline over one deployment's procedures.
func laneRA1Server(t *testing.T, database *db.DB, deployment shared.Deployment) *local.Server {
	t.Helper()
	secret, authURL := testAuthConfig()
	sessions := auth.New(database, auth.Config{Secret: secret, AuthURL: authURL})
	return local.New(database, sessions, procedures.All(database, deployment),
		local.Config{BuildID: testBuildID, WebOrigin: "https://app.example.test"})
}

// laneRA1Call is one authenticated RPC through the pipeline.
func laneRA1Call(t *testing.T, server *local.Server, sessionToken, name, body string) local.Snapshot {
	t.Helper()
	request := httptest.NewRequest("POST", "/rpc/"+strings.ReplaceAll(name, ".", "/"), strings.NewReader(body))
	request.Header.Set("Cookie", "better-auth.session_token="+signedCookie(testSecret, sessionToken))
	request.Header.Set("Content-Type", "application/json")
	return server.Snapshot(context.Background(), request, name)
}

// realtimeListeners subscribes to the channel effects and secret announcements publish on, so a
// test can require that a declined call sent nothing. The connection lives for the whole test; the
// cleanup stops the reading goroutine before it closes the connection it reads.
type realtimeListeners struct {
	payload chan string
}

func listenRealtime(t *testing.T, database *db.DB) *realtimeListeners {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	acquired, err := database.Pool.Acquire(ctx)
	if err != nil {
		cancel()
		t.Fatal(err)
	}
	// Taken out of the pool: a connection that listens must never be handed to another test.
	conn := acquired.Hijack()
	if _, err := conn.Exec(ctx, "LISTEN rakazo_events"); err != nil {
		cancel()
		_ = conn.Close(context.Background())
		t.Fatal(err)
	}
	listener := &realtimeListeners{payload: make(chan string, 64)}
	exited := make(chan struct{})
	go func() {
		defer close(exited)
		for {
			notification, err := conn.WaitForNotification(ctx)
			if err != nil {
				return
			}
			select {
			case listener.payload <- notification.Payload:
			case <-ctx.Done():
				return
			}
		}
	}()
	t.Cleanup(func() {
		cancel()
		<-exited
		_ = conn.Close(context.Background())
	})
	return listener
}

// requireSilentAbout drains for a moment and fails on any signal naming one of the markers: the
// member, their Space, or the row the call was about.
func (l *realtimeListeners) requireSilentAbout(t *testing.T, markers ...string) {
	t.Helper()
	deadline := time.After(400 * time.Millisecond)
	for {
		select {
		case payload := <-l.payload:
			for _, marker := range markers {
				if marker != "" && strings.Contains(payload, marker) {
					t.Errorf("a declined call published %s", payload)
				}
			}
		case <-deadline:
			return
		}
	}
}

// requireSeen waits for a signal naming the marker, so the silence above means something.
func (l *realtimeListeners) requireSeen(t *testing.T, marker string) {
	t.Helper()
	deadline := time.After(3 * time.Second)
	for {
		select {
		case payload := <-l.payload:
			if strings.Contains(payload, marker) {
				return
			}
		case <-deadline:
			t.Fatalf("no signal naming %q arrived: the listener is not hearing the channel", marker)
		}
	}
}

// The silence the decline tests assert is only worth something if a signal would be heard.
func TestLaneRA1ListenerHearsWhatIsPublished(t *testing.T) {
	database := openTestDB(t)
	listener := listenRealtime(t, database)
	exec(t, database, `SELECT pg_notify('rakazo_events', 'ra1-listener-probe')`)
	listener.requireSeen(t, "ra1-listener-probe")
}

// systemCount reads as the owner does: the rows that matter here are the member's own, which
// row-level security hides from a connection with no tenant set.
func systemCount(t *testing.T, database *db.DB, query string, args ...any) int64 {
	t.Helper()
	var count int64
	err := database.System(context.Background(), "count the rows a declined call would have written", func(tx pgx.Tx) error {
		return tx.QueryRow(context.Background(), query, args...).Scan(&count)
	})
	if err != nil {
		t.Fatalf("%s: %v", query, err)
	}
	return count
}

func systemText(t *testing.T, database *db.DB, query string, args ...any) string {
	t.Helper()
	var text string
	err := database.System(context.Background(), "read what a declined call would have written", func(tx pgx.Tx) error {
		return tx.QueryRow(context.Background(), query, args...).Scan(&text)
	})
	if err != nil {
		t.Fatalf("%s: %v", query, err)
	}
	return text
}

// nothingRecorded is the effects half of the audit: a success records a security event and an audit
// event; the push itself travels on the realtime channel, which the listener watches separately.
func nothingRecorded(t *testing.T, database *db.DB, userID string) {
	t.Helper()
	for _, query := range []string{
		`SELECT count(*) FROM security_events WHERE "userId" = $1`,
		`SELECT count(*) FROM audit_events WHERE "actorId" = $1`,
	} {
		if count := systemCount(t, database, query, userID); count != 0 {
			t.Errorf("%s = %d, want 0", query, count)
		}
	}
}

func TestLaneRA1DeclinesLeaveNothingBehind(t *testing.T) {
	database := openTestDB(t)
	s := seed(t, database)
	listener := listenRealtime(t, database)

	t.Run("autoReview.set", func(t *testing.T) {
		// A member whose approval model is the deployment's own provider, in a Space they are only a
		// guest in: autoReview.get's credit lookup cannot be answered, so the set must decline after
		// it would have written the preference.
		exec(t, database, `INSERT INTO user_model_role_choices ("userId", role, "position", provider, "modelId")
			VALUES ($1, 'approval', 0, 'anthropic', 'member-model')`, s.UserID)
		exec(t, database, `UPDATE member SET role = 'guest' WHERE "userId" = $1`, s.UserID)
		t.Cleanup(func() {
			exec(t, database, `DELETE FROM user_model_role_choices WHERE "userId" = $1`, s.UserID)
			exec(t, database, `UPDATE member SET role = 'owner' WHERE "userId" = $1`, s.UserID)
		})
		config := shared.AutoReviewConfig{
			Known: true, CheckerProvider: "scripted",
			DeploymentProvider: "anthropic", DeploymentConfigured: true,
		}
		server := laneRA1Server(t, database, shared.Deployment{AutoReview: config})
		snapshot := laneRA1Call(t, server, s.SessionToken, "autoReview.set", `{"json":{"scope":"account","mode":"never"}}`)
		if !snapshot.Declined {
			t.Fatalf("autoReview.set = %d %s; want a decline", snapshot.Status, snapshot.Body)
		}
		if count := systemCount(t, database, `SELECT count(*) FROM user_action_auto_review_preferences WHERE "userId" = $1`, s.UserID); count != 0 {
			t.Errorf("the preference row survived the decline: %d", count)
		}
		if count := systemCount(t, database, `SELECT count(*) FROM action_auto_review_preferences WHERE "userId" = $1`, s.UserID); count != 0 {
			t.Errorf("a Space copy survived the decline: %d", count)
		}
		nothingRecorded(t, database, s.UserID)
		listener.requireSilentAbout(t, s.UserID, s.Space1)

		// The control: the same write, with the answer known, is reached and stored — and the effects
		// the decline must not have produced are produced here.
		answered := shared.AutoReviewConfig{Known: true, CheckerProvider: "scripted", CheckerConfigured: true}
		control := laneRA1Server(t, database, shared.Deployment{AutoReview: answered})
		snapshot = laneRA1Call(t, control, s.SessionToken, "autoReview.set", `{"json":{"scope":"account","mode":"never"}}`)
		if snapshot.Declined || snapshot.Status != 200 {
			t.Fatalf("the control call = %d %s", snapshot.Status, snapshot.Body)
		}
		if count := systemCount(t, database, `SELECT count(*) FROM user_action_auto_review_preferences WHERE "userId" = $1`, s.UserID); count != 1 {
			t.Errorf("the control wrote %d preference rows, want 1", count)
		}
		if count := systemCount(t, database, `SELECT count(*) FROM security_events WHERE "userId" = $1 AND type = 'approval.policy.changed'`, s.UserID); count != 1 {
			t.Errorf("the control recorded %d security events, want 1", count)
		}
		exec(t, database, `DELETE FROM user_action_auto_review_preferences WHERE "userId" = $1`, s.UserID)
		exec(t, database, `DELETE FROM security_events WHERE "userId" = $1`, s.UserID)
		exec(t, database, `DELETE FROM audit_events WHERE "actorId" = $1`, s.UserID)
	})

	t.Run("preferences.adoptTimezone", func(t *testing.T) {
		exec(t, database, `UPDATE "user" SET timezone = NULL WHERE id = $1`, s.UserID)
		t.Cleanup(func() {
			exec(t, database, `UPDATE "user" SET timezone = NULL WHERE id = $1`, s.UserID)
			exec(t, database, `DELETE FROM security_events WHERE "userId" = $1`, s.UserID)
			exec(t, database, `DELETE FROM audit_events WHERE "actorId" = $1`, s.UserID)
		})
		server := laneRA1Server(t, database, shared.Deployment{Me: shared.MeConfig{
			DeploymentModelHostCredentialsUnknown: true,
		}})
		snapshot := laneRA1Call(t, server, s.SessionToken, "preferences.adoptTimezone", `{"json":{"timezone":"Asia/Tokyo"}}`)
		if !snapshot.Declined {
			t.Fatalf("preferences.adoptTimezone = %d %s; want a decline", snapshot.Status, snapshot.Body)
		}
		if timezone := systemText(t, database, `SELECT coalesce(timezone, '<null>') FROM "user" WHERE id = $1`, s.UserID); timezone != "<null>" {
			t.Errorf("the update survived the decline: timezone = %q", timezone)
		}
		nothingRecorded(t, database, s.UserID)
		listener.requireSilentAbout(t, s.UserID, s.Space1)

		// The control: with every `me` field known the same update is reached and stored.
		control := laneRA1Server(t, database, shared.Deployment{})
		snapshot = laneRA1Call(t, control, s.SessionToken, "preferences.adoptTimezone", `{"json":{"timezone":"Asia/Tokyo"}}`)
		if snapshot.Declined || snapshot.Status != 200 {
			t.Fatalf("the control call = %d %s", snapshot.Status, snapshot.Body)
		}
		if timezone := systemText(t, database, `SELECT coalesce(timezone, '<null>') FROM "user" WHERE id = $1`, s.UserID); timezone != "Asia/Tokyo" {
			t.Errorf("the control stored timezone = %q", timezone)
		}
	})

	// Declines that come after the update: the zone is written, and only then does the answer turn
	// out to be one Go cannot give, so the rollback is the whole of what keeps the write from landing.
	t.Run("preferences.adoptTimezone, an answer the output schema refuses", func(t *testing.T) {
		exec(t, database, `UPDATE "user" SET timezone = NULL, email = 'not an email' WHERE id = $1`, s.UserID)
		t.Cleanup(func() {
			exec(t, database, `UPDATE "user" SET timezone = NULL, email = $2 WHERE id = $1`, s.UserID, s.Email)
		})
		server := laneRA1Server(t, database, shared.Deployment{})
		snapshot := laneRA1Call(t, server, s.SessionToken, "preferences.adoptTimezone", `{"json":{"timezone":"Asia/Tokyo"}}`)
		if !snapshot.Declined {
			t.Fatalf("preferences.adoptTimezone = %d %s; want a decline", snapshot.Status, snapshot.Body)
		}
		if timezone := systemText(t, database, `SELECT coalesce(timezone, '<null>') FROM "user" WHERE id = $1`, s.UserID); timezone != "<null>" {
			t.Errorf("the update survived the decline: timezone = %q", timezone)
		}
		nothingRecorded(t, database, s.UserID)
		listener.requireSilentAbout(t, s.UserID, s.Space1)
	})

	t.Run("preferences.adoptTimezone, a chosen model the vault would have to open", func(t *testing.T) {
		exec(t, database, `UPDATE "user" SET timezone = NULL WHERE id = $1`, s.UserID)
		exec(t, database, `INSERT INTO user_model_role_choices ("userId", role, "position", provider, "modelId")
			VALUES ($1, 'main', 0, 'anthropic', 'member-model')`, s.UserID)
		t.Cleanup(func() {
			exec(t, database, `DELETE FROM user_model_role_choices WHERE "userId" = $1`, s.UserID)
			exec(t, database, `UPDATE "user" SET timezone = NULL WHERE id = $1`, s.UserID)
		})
		server := laneRA1Server(t, database, shared.Deployment{})
		snapshot := laneRA1Call(t, server, s.SessionToken, "preferences.adoptTimezone", `{"json":{"timezone":"Asia/Tokyo"}}`)
		if !snapshot.Declined {
			t.Fatalf("preferences.adoptTimezone = %d %s; want a decline", snapshot.Status, snapshot.Body)
		}
		if timezone := systemText(t, database, `SELECT coalesce(timezone, '<null>') FROM "user" WHERE id = $1`, s.UserID); timezone != "<null>" {
			t.Errorf("the update survived the decline: timezone = %q", timezone)
		}
		nothingRecorded(t, database, s.UserID)
	})

	// A wallet a provider must revoke, or a sign-in the provider must settle, is TypeScript's: the
	// row stays, and no announcement tells the other processes it is gone.
	t.Run("paymentWallet, a provider's own business", func(t *testing.T) {
		store, err := secretstore.NewStore(laneMVaultKey)
		if err != nil {
			t.Fatal(err)
		}
		changes := &changeRecorder{}
		writer := secretstore.NewWriter(store, secretstore.NewNotifier(changes))
		deployment := shared.Deployment{Vault: &shared.SecretVault{Writer: writer, Persistence: secretstore.NewPersistence(database, writer)}}
		deployment.Me.PaymentWalletProvider = "emulator"
		server := laneRA1Server(t, database, deployment)
		wallet := func(status, extra string) {
			exec(t, database, `DELETE FROM payment_wallets WHERE "userId" = $1`, s.UserID)
			exec(t, database, `INSERT INTO payment_wallets (id, "userId", provider, status, ciphertext, "updatedAt"`+extra+`)
				VALUES ($1, $2, 'emulator', $3, $4, now()`+strings.Repeat(", now()", strings.Count(extra, ","))+`)`,
				"pw-"+s.UserID, s.UserID, status, "sealed-"+s.UserID)
		}
		rows := func() int64 {
			return systemCount(t, database, `SELECT count(*) FROM payment_wallets WHERE "userId" = $1`, s.UserID)
		}
		t.Cleanup(func() {
			exec(t, database, `DELETE FROM payment_wallets WHERE "userId" = $1`, s.UserID)
			exec(t, database, `DELETE FROM security_events WHERE "userId" = $1`, s.UserID)
			exec(t, database, `DELETE FROM audit_events WHERE "actorId" = $1`, s.UserID)
		})

		wallet("connected", `, "connectedAt"`)
		if snapshot := laneRA1Call(t, server, s.SessionToken, "paymentWallet.disconnect", `{"json":{}}`); !snapshot.Declined {
			t.Fatalf("disconnect of a connected wallet = %d %s; want a decline", snapshot.Status, snapshot.Body)
		}
		if rows() != 1 {
			t.Errorf("the connected wallet's row was deleted by the declined disconnect")
		}
		nothingRecorded(t, database, s.UserID)

		// A sign-in that has no window to wait in is removed by the status read: TypeScript's write.
		wallet("connecting", "")
		if snapshot := laneRA1Call(t, server, s.SessionToken, "paymentWallet.status", `{"json":{}}`); !snapshot.Declined {
			t.Fatalf("status of a sign-in with no expiry = %d %s; want a decline", snapshot.Status, snapshot.Body)
		}
		if rows() != 1 {
			t.Errorf("the declined status read deleted the row")
		}
		wallet("connecting", `, "verificationUrl", "expiresAt"`)
		exec(t, database, `UPDATE payment_wallets SET "verificationUrl" = 'https://wallet.example.test/sign-in', "expiresAt" = now() + interval '1 hour' WHERE "userId" = $1`, s.UserID)
		if snapshot := laneRA1Call(t, server, s.SessionToken, "paymentWallet.status", `{"json":{}}`); !snapshot.Declined {
			t.Fatalf("status of a pending sign-in = %d %s; want a decline", snapshot.Status, snapshot.Body)
		}
		if got := len(changes.refs); got != 0 {
			t.Errorf("the declined calls announced %d secret changes", got)
		}
		nothingRecorded(t, database, s.UserID)
		listener.requireSilentAbout(t, s.UserID, s.Space1)

		// The control: a pending sign-in is no wallet to revoke, so the same call answers, deletes the
		// row and announces it.
		if snapshot := laneRA1Call(t, server, s.SessionToken, "paymentWallet.disconnect", `{"json":{}}`); snapshot.Declined || snapshot.Status != 200 {
			t.Fatalf("the control disconnect = %d %s", snapshot.Status, snapshot.Body)
		}
		if rows() != 0 {
			t.Errorf("the control left %d rows", rows())
		}
		if got := len(changes.refs); got != 1 {
			t.Errorf("the control announced %d secret changes, want 1", got)
		}
	})

	t.Run("notifications.declineIncomingCall", func(t *testing.T) {
		// A ringing request of the member's own bot: the settle TypeScript does writes the message's
		// blocks, an event and a push, so Go declines and must have written nothing.
		botID, threadID := "ra1bot-"+s.UserID, "ra1th-"+s.UserID
		exec(t, database, `INSERT INTO bots (id, "spaceId", "userId", name, color, "updatedAt")
			VALUES ($1, $2, $3, 'Caller', 'blue', now())`, botID, s.Space1, s.UserID)
		exec(t, database, `INSERT INTO threads (id, "spaceId", "userId", "botId", "nextMessageSeq", "nextEventSeq", "createdAt")
			VALUES ($1, $2, $3, $4, 10, 10, now())`, threadID, s.Space1, s.UserID, botID)
		callID := "0f3f1a5e-6c2d-4e7f-8a9b-0c1d2e3f4a5b"
		exec(t, database, `INSERT INTO messages (id, "threadId", "botId", seq, role, "clientNonce", blocks)
			VALUES ($1, $2, $3, 1, 'bot', $4, $5::jsonb)`,
			"ra1msg-"+s.UserID, threadID, botID, "call:"+callID+":request",
			`[{"kind":"call_request","callId":"`+callID+`","reason":"r","opening":"o","status":"ringing","expiresAt":"2999-01-01T00:00:00.000Z"}]`)
		t.Cleanup(func() {
			exec(t, database, `DELETE FROM messages WHERE "threadId" = $1`, threadID)
			exec(t, database, `DELETE FROM events WHERE "threadId" = $1`, threadID)
			exec(t, database, `DELETE FROM threads WHERE id = $1`, threadID)
			exec(t, database, `DELETE FROM bots WHERE id = $1`, botID)
		})
		server := laneRA1Server(t, database, shared.Deployment{PhoneCallsEnabled: true})
		snapshot := laneRA1Call(t, server, s.SessionToken, "notifications.declineIncomingCall",
			`{"json":{"callId":"`+callID+`"}}`)
		if !snapshot.Declined {
			t.Fatalf("notifications.declineIncomingCall = %d %s; want a decline", snapshot.Status, snapshot.Body)
		}
		if count := systemCount(t, database, `SELECT count(*) FROM events WHERE "threadId" = $1`, threadID); count != 0 {
			t.Errorf("an event survived the decline: %d", count)
		}
		if blocks := systemText(t, database, `SELECT blocks::text FROM messages WHERE id = $1`, "ra1msg-"+s.UserID); !strings.Contains(blocks, `"ringing"`) {
			t.Errorf("the message's blocks changed: %s", blocks)
		}
		nothingRecorded(t, database, s.UserID)
		listener.requireSilentAbout(t, s.UserID, s.Space1, threadID)
	})
}

// A first save names neither flag; saveAutoReviewPreference fills the defaults (enabled, do not skip)
// and the audit row carries the request's own fields.
func TestLaneRA1AutoReviewSetStoresTheDefaultsAndRecordsThePreference(t *testing.T) {
	database := openTestDB(t)
	s := seed(t, database)
	t.Cleanup(func() {
		exec(t, database, `DELETE FROM user_action_auto_review_preferences WHERE "userId" = $1`, s.UserID)
		exec(t, database, `DELETE FROM security_events WHERE "userId" = $1`, s.UserID)
		exec(t, database, `DELETE FROM audit_events WHERE "actorId" = $1`, s.UserID)
	})
	config := shared.AutoReviewConfig{Known: true, CheckerProvider: "scripted", CheckerConfigured: true}
	server := laneRA1Server(t, database, shared.Deployment{AutoReview: config})
	if snapshot := laneRA1Call(t, server, s.SessionToken, "autoReview.set", `{"json":{"scope":"account"}}`); snapshot.Declined || snapshot.Status != 200 {
		t.Fatalf("autoReview.set = %d %s", snapshot.Status, snapshot.Body)
	}
	stored := systemText(t, database, `SELECT enabled::text || ',' || "skipApprovals"::text
		FROM user_action_auto_review_preferences WHERE "userId" = $1`, s.UserID)
	if stored != "true,false" {
		t.Errorf("a first save stored %s, want enabled and not skipping", stored)
	}
	if count := systemCount(t, database, `SELECT count(*) FROM security_events WHERE "userId" = $1 AND type = 'approval.policy.changed'`, s.UserID); count != 1 {
		t.Errorf("security events = %d, want 1", count)
	}
	metadata := systemText(t, database, `SELECT metadata::text FROM audit_events
		WHERE "actorId" = $1 AND action = 'approval.policy.changed'`, s.UserID)
	if !strings.Contains(metadata, `"procedure": "autoReview.set"`) {
		t.Errorf("audit metadata %s lacks the procedure", metadata)
	}
	// The flags a call names are the ones recorded; both, when both are sent.
	exec(t, database, `DELETE FROM audit_events WHERE "actorId" = $1`, s.UserID)
	if snapshot := laneRA1Call(t, server, s.SessionToken, "autoReview.set",
		`{"json":{"scope":"account","enabled":false,"skipApprovals":true}}`); snapshot.Declined || snapshot.Status != 200 {
		t.Fatalf("autoReview.set with flags = %d %s", snapshot.Status, snapshot.Body)
	}
	metadata = systemText(t, database, `SELECT metadata::text FROM audit_events
		WHERE "actorId" = $1 AND action = 'approval.policy.changed'`, s.UserID)
	for _, want := range []string{`"enabled": false`, `"skipApprovals": true`} {
		if !strings.Contains(metadata, want) {
			t.Errorf("audit metadata %s lacks %s", metadata, want)
		}
	}
	stored = systemText(t, database, `SELECT enabled::text || ',' || "skipApprovals"::text
		FROM user_action_auto_review_preferences WHERE "userId" = $1`, s.UserID)
	if stored != "false,true" {
		t.Errorf("a flags save stored %s, want neither enabled nor approving", stored)
	}
}

// adoptTimezone saves a zone only while the member has none (updateMany's `timezone: null`): a
// second detection must not overwrite what the member has.
func TestLaneRA1AdoptTimezoneKeepsTheFirstZone(t *testing.T) {
	database := openTestDB(t)
	s := seed(t, database)
	exec(t, database, `UPDATE "user" SET timezone = NULL WHERE id = $1`, s.UserID)
	t.Cleanup(func() {
		exec(t, database, `UPDATE "user" SET timezone = NULL WHERE id = $1`, s.UserID)
		exec(t, database, `DELETE FROM security_events WHERE "userId" = $1`, s.UserID)
		exec(t, database, `DELETE FROM audit_events WHERE "actorId" = $1`, s.UserID)
	})
	server := laneRA1Server(t, database, shared.Deployment{})
	for _, zone := range []string{"Asia/Tokyo", "Europe/Paris"} {
		if snapshot := laneRA1Call(t, server, s.SessionToken, "preferences.adoptTimezone", `{"json":{"timezone":"`+zone+`"}}`); snapshot.Declined || snapshot.Status != 200 {
			t.Fatalf("adoptTimezone(%s) = %d %s", zone, snapshot.Status, snapshot.Body)
		}
	}
	if timezone := systemText(t, database, `SELECT timezone FROM "user" WHERE id = $1`, s.UserID); timezone != "Asia/Tokyo" {
		t.Errorf("the second detection overwrote the first: %q", timezone)
	}
}

// The request message is found only in the caller's own one-to-one chat with their own bot: another
// member's message carrying the same nonce is NOT_FOUND, as is a nonce that belongs to nobody.
func TestLaneRA1DeclineIncomingCallIsNotFoundForSomeoneElsesMessage(t *testing.T) {
	database := openTestDB(t)
	s := seed(t, database)
	callID := "7c9e2b1d-3f4a-4b6c-9d8e-0a1b2c3d4e5f"
	botID, threadID := "ra1other-"+s.User2ID, "ra1otherth-"+s.User2ID
	exec(t, database, `INSERT INTO bots (id, "spaceId", "userId", name, color, "updatedAt")
		VALUES ($1, $2, $3, 'Their bot', 'blue', now())`, botID, s.Space1, s.User2ID)
	exec(t, database, `INSERT INTO threads (id, "spaceId", "userId", "botId", "nextMessageSeq", "nextEventSeq", "createdAt")
		VALUES ($1, $2, $3, $4, 10, 10, now())`, threadID, s.Space1, s.User2ID, botID)
	exec(t, database, `INSERT INTO messages (id, "threadId", "botId", seq, role, "clientNonce", blocks)
		VALUES ($1, $2, $3, 1, 'bot', $4, '[]'::jsonb)`,
		"ra1othermsg-"+s.User2ID, threadID, botID, "call:"+callID+":request")
	t.Cleanup(func() {
		exec(t, database, `DELETE FROM messages WHERE "threadId" = $1`, threadID)
		exec(t, database, `DELETE FROM threads WHERE id = $1`, threadID)
		exec(t, database, `DELETE FROM bots WHERE id = $1`, botID)
	})
	server := laneRA1Server(t, database, shared.Deployment{PhoneCallsEnabled: true})
	for _, id := range []string{callID, "11111111-2222-4333-8444-555555555555"} {
		snapshot := laneRA1Call(t, server, s.SessionToken, "notifications.declineIncomingCall",
			`{"json":{"callId":"`+id+`"}}`)
		if snapshot.Declined || snapshot.Status != 404 {
			t.Errorf("%s: = %d %s; want NOT_FOUND", id, snapshot.Status, snapshot.Body)
		}
	}
}
