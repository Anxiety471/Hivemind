package tickets

import (
	"context"

	"github.com/jackc/pgx/v5"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/needsyou"
)

// syncNeedsYou records the Needs-you triage for a ticket a write just left in this state, in the
// write's transaction. The writes in ticket-tools.ts (createTicket 577, updateTicket 763 and
// decideTicket 938) call syncNeedsYouBackup there, and every write's change notifier then calls
// needsYou.triageTicket (ticket-changes.ts:75), which commentTicket relies on alone. The triage
// calls a decision model, so Go queues the worker's own job for it (internal/needsyou).
func syncNeedsYou(ctx context.Context, tx pgx.Tx, row ticketRow, backup bool) error {
	ticket := needsyou.Ticket{ID: row.ID, SpaceID: row.SpaceID, Status: row.Status, Title: row.Title, Description: row.Description}
	if decision := readStoredDecision(row.Decision); decision != nil && decision.Answer == "" {
		ticket.PendingDecision = true
	}
	if backup {
		if err := needsyou.SyncBackup(ctx, tx, ticket, now()); err != nil {
			return err
		}
	}
	return needsyou.QueueDirect(ctx, tx, ticket)
}
