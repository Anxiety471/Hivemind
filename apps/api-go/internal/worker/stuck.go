package worker

import (
	"context"
	"log/slog"
	"math"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/events"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/mdtext"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/runs"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/validate"
)

// notificationMaxChars is COMPLETION_NOTIFICATION_MAX_CHARS
// (packages/adapters/src/runs/lifecycle/run-notifications.ts:20).
const notificationMaxChars = 180

// parseMillis is Number(raw) for stuckWorkMsFromEnv: a blank or non-numeric value is
// not a number, and neither is an infinite one.
func parseMillis(raw string) (float64, bool) {
	text := validate.JSTrim(raw)
	if text == "" {
		return 0, false
	}
	if value, err := strconv.ParseFloat(text, 64); err == nil {
		return value, !math.IsInf(value, 0) && !math.IsNaN(value)
	}
	if len(text) > 2 && text[0] == '0' && strings.ContainsRune("xXoObB", rune(text[1])) && !strings.Contains(text, "_") {
		if value, err := strconv.ParseInt(text, 0, 64); err == nil {
			return float64(value), true
		}
	}
	return 0, false
}

// expiry is what the cancelled wait leaves for the caller to announce.
type expiry struct {
	seq int32
}

// expireOne is expireOne (stuck-work.ts:357): the expiry transaction under the thread
// lock, then the signals a committed expiry sends.
func (h *ForgetSecrets) expireOne(ctx context.Context, logger *slog.Logger, actor db.Actor, run candidate) error {
	state := h.Vault.NewState()
	canceller := runs.Canceller{Ring: h.Ring, Vault: h.Vault}
	var result *expiry
	txErr := runs.ThreadLockTransaction(ctx, h.DB, actor, run.ThreadID, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		result, err = h.expireStuckRun(ctx, tx, canceller, state, run)
		return err
	})
	h.Vault.Finish(ctx, state, txErr)
	if txErr != nil {
		return txErr
	}
	if result == nil {
		logger.Info("run.forget_secrets.moved_on")
		return nil
	}
	events.NotifyCommitted(ctx, h.Events, h.logger(), h.DB, run.ThreadID, result.seq, "", "")
	if h.Signals != nil {
		h.Signals.PublishSpaceChange(run.SpaceID, "runs")
	}
	logger.Info("run.forget_secrets.expired", "thread.id", run.ThreadID, "event.seq", result.seq)
	if !run.noticesEnabled() {
		return nil
	}
	if h.Signals != nil {
		h.Signals.PublishChatAlert(run.UserID, h.alert(run).marshal())
	}
	return nil
}

// alert is publishChatAlert's message for a stopped wait: the bot's display name,
// the status line, both cut to the notification length.
func (h *ForgetSecrets) alert(run candidate) chatAlert {
	name := run.BotName
	alert := chatAlert{
		Kind:     "failure",
		Title:    mdtext.TruncatePlainText(shared.DisplayName(&name, "Bot")+" stopped", notificationMaxChars),
		Body:     mdtext.TruncatePlainText(stoppedText, notificationMaxChars),
		SpaceID:  run.SpaceID,
		BotID:    run.BotID,
		ThreadID: run.ThreadID,
	}
	if run.GroupID != nil {
		alert.GroupID = *run.GroupID
	}
	return alert
}
