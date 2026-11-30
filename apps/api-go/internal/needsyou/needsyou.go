// Package needsyou is the write side of the Needs-you triage: the in-transaction backup job a
// ticket write records, and the immediate triage job the TypeScript notifier's direct call becomes
// here (packages/adapters/src/tasks/needs-you-backup.ts, needs-you-rule.ts, ticket-changes.ts).
//
// The triage itself calls a decision model and stays in the TypeScript worker, which handles the
// `ticket.needs-you-triage` job (background-job-handlers.ts:216). Go only records the jobs.
package needsyou

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/jobs"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/validate"
)

// JobName is the graphile task the worker runs (needsYouTriageJob, background-jobs.ts:327).
const JobName = "ticket.needs-you-triage"

// BackupDelay is NEEDS_YOU_BACKUP_DELAY_MS (needs-you-backup.ts:9): the direct triage's budget
// plus a margin.
const BackupDelay = 30 * time.Second

// BackupMaxAttempts is the backup job's maxAttempts (background-jobs.ts:337).
const BackupMaxAttempts = 3

// BackupKey is needsYouTriageJobKey (background-jobs.ts:322): the one backup per ticket.
func BackupKey(ticketID string) string { return "needs-you-triage:" + ticketID }

// DirectKey keys the immediate triage job. TypeScript runs that triage in the writing process
// with no job; Go has no model runtime, so it queues the same task now under its own key, which
// leaves the backup job's key (and the success path that cancels it) as TypeScript has them.
func DirectKey(ticketID string) string { return "needs-you-triage-direct:" + ticketID }

// Ticket is the part of a just-written ticket row the rule reads.
type Ticket struct {
	ID          string
	SpaceID     string
	Status      string
	Title       string
	Description *string
	// PendingDecision is hasPendingTicketDecision over the stored decision: a readable decision
	// with no answer.
	PendingDecision bool
}

// IsCandidate is isNeedsYouCandidate (needs-you-rule.ts:57): open in blocked or review, with a
// decision still waiting on the person or a mention of the user.
func IsCandidate(ticket Ticket) bool {
	if ticket.Status != "blocked" && ticket.Status != "review" {
		return false
	}
	if ticket.PendingDecision || TextMentionsUser(ticket.Title) {
		return true
	}
	return ticket.Description != nil && TextMentionsUser(*ticket.Description)
}

// SyncBackup is syncNeedsYouBackup (needs-you-backup.ts:15), run in the write's transaction: a
// ticket now waiting on the person gets its backup job due BackupDelay from now, any other ticket
// loses one. now is the write's clock, truncated to the millisecond as Date.toISOString is.
func SyncBackup(ctx context.Context, tx pgx.Tx, ticket Ticket, now time.Time) error {
	if !IsCandidate(ticket) {
		return jobs.CancelIn(ctx, tx, BackupKey(ticket.ID))
	}
	return jobs.EnqueueIn(ctx, tx, jobs.Job{
		Name:        JobName,
		Payload:     map[string]any{"spaceId": ticket.SpaceID, "ticketId": ticket.ID},
		RunAt:       now.Add(BackupDelay).UTC().Truncate(time.Millisecond),
		ReplaceKey:  BackupKey(ticket.ID),
		MaxAttempts: BackupMaxAttempts,
	})
}

// QueueDirect is the notifier's `needsYou.triageTicket` call (ticket-changes.ts:75) after a write:
// triageTicket skips a ticket that is not a candidate, so only a candidate gets a job. It is not
// retried, as the TypeScript call is best effort and the backup job covers a miss.
func QueueDirect(ctx context.Context, tx pgx.Tx, ticket Ticket) error {
	if !IsCandidate(ticket) {
		return nil
	}
	return jobs.EnqueueIn(ctx, tx, jobs.Job{
		Name:        JobName,
		Payload:     map[string]any{"spaceId": ticket.SpaceID, "ticketId": ticket.ID},
		ReplaceKey:  DirectKey(ticket.ID),
		MaxAttempts: 1,
	})
}

// TextMentionsUser is textMentionsUser (user-mention.ts) with no user names, which is how the
// rule calls it:
//
//	/(?:^|[^\w])@(?:user|me|owner|you)(?=$|[^\w])/i  or
//	/\b(?:blocked|waiting)\s+on\s+@?(?:user|me|owner|you)\b/i
//
// Written by hand rather than with regexp: JavaScript's /i without the u flag folds ASCII only
// (RE2's folds U+017F and U+212A onto s and k), \s is ECMAScript's whitespace set, and RE2 has no
// lookahead.
func TextMentionsUser(text string) bool {
	runes := []rune(text)
	if len(trimJS(runes)) == 0 {
		return false
	}
	for i, r := range runes {
		if r == '@' && (i == 0 || !isWord(runes[i-1])) {
			if end, ok := matchUserWord(runes, i+1); ok && (end == len(runes) || !isWord(runes[end])) {
				return true
			}
		}
	}
	for i := range runes {
		if i > 0 && isWord(runes[i-1]) {
			continue
		}
		for _, lead := range []string{"blocked", "waiting"} {
			next, ok := matchFold(runes, i, lead)
			if !ok {
				continue
			}
			if next, ok = skipSpace(runes, next); !ok {
				continue
			}
			if next, ok = matchFold(runes, next, "on"); !ok {
				continue
			}
			if next, ok = skipSpace(runes, next); !ok {
				continue
			}
			// "@?": taken when present; without it the word cannot begin at an @.
			if next < len(runes) && runes[next] == '@' {
				next++
			}
			if end, ok := matchUserWord(runes, next); ok && (end == len(runes) || !isWord(runes[end])) {
				return true
			}
		}
	}
	return false
}

// matchUserWord matches (?:user|me|owner|you) at index. The four words start with different
// letters, so at most one can match.
func matchUserWord(runes []rune, index int) (int, bool) {
	for _, word := range []string{"user", "me", "owner", "you"} {
		if end, ok := matchFold(runes, index, word); ok {
			return end, true
		}
	}
	return 0, false
}

// matchFold matches an ASCII-lowercase word at index, folding ASCII letters only.
func matchFold(runes []rune, index int, word string) (int, bool) {
	if index+len(word) > len(runes) {
		return 0, false
	}
	for offset := 0; offset < len(word); offset++ {
		r := runes[index+offset]
		if r >= 'A' && r <= 'Z' {
			r += 'a' - 'A'
		}
		if r != rune(word[offset]) {
			return 0, false
		}
	}
	return index + len(word), true
}

// skipSpace is \s+: at least one ECMAScript whitespace rune.
func skipSpace(runes []rune, index int) (int, bool) {
	end := index
	for end < len(runes) && validate.IsJSSpace(runes[end]) {
		end++
	}
	return end, end > index
}

// isWord is \w: [A-Za-z0-9_].
func isWord(r rune) bool {
	return r == '_' || r >= '0' && r <= '9' || r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z'
}

func trimJS(runes []rune) []rune {
	start, end := 0, len(runes)
	for start < end && validate.IsJSSpace(runes[start]) {
		start++
	}
	for end > start && validate.IsJSSpace(runes[end-1]) {
		end--
	}
	return runes[start:end]
}
