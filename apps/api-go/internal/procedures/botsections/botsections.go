// Package botsections ports botSections.list. create, update and remove stay on
// the TypeScript API: they publish roster changes (roster-procedures.ts:44-46).
package botsections

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
)

// Section is the wire shape of BotSectionSchema; the Space id is stripped there.
type Section struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Position  int32  `json:"position"`
	CreatedAt string `json:"createdAt"`
	UpdatedAt string `json:"updatedAt"`
}

const isoMillis = "2006-01-02T15:04:05.000Z"

// List implements botSections.list (repos.ts listBotSections): every section of
// the actor's Space, whoever made it, by position then creation time.
func List(ctx context.Context, database *db.DB, actor db.Actor) ([]Section, *orpc.Error) {
	sections := []Section{}
	err := database.Tenant(ctx, actor, func(tx pgx.Tx) error {
		loaded, err := ListForSpaces(ctx, tx, []string{actor.SpaceID})
		for _, section := range loaded {
			sections = append(sections, section.Section)
		}
		return err
	})
	if err != nil {
		return nil, shared.Failure(err)
	}
	// The router parses the answer (BotSectionSchema): an id is a nonempty string and a position a
	// nonnegative integer. ListForSpaces leaves that to its callers, so that a caller that reads
	// more than sections can let an error thrown by a later read win over an invalid row.
	if failure := ValidateSections(sections); failure != nil {
		return nil, failure
	}
	return sections, nil
}

// SectionWithSpace is a BotSection row plus the Space it belongs to, which is what
// listBotSectionsForSpaces returns and SpaceNavigation needs to partition; BotSectionSchema
// on the wire has no Space id.
type SectionWithSpace struct {
	Section
	SpaceID string
}

// ListForSpaces is listBotSectionsForSpaces (packages/db/src/bots/bot-repository.ts:167):
// every section of each Space, by position then creation time. `spaces.list` reads the
// member's Spaces as system; the caller limits the ids.
func ListForSpaces(ctx context.Context, tx pgx.Tx, spaceIDs []string) ([]SectionWithSpace, error) {
	sections := []SectionWithSpace{}
	if len(spaceIDs) == 0 {
		return sections, nil
	}
	rows, err := tx.Query(ctx, `SELECT id, name, position, "createdAt", "updatedAt", "spaceId"
		FROM bot_sections WHERE "spaceId" = ANY($1) ORDER BY position ASC, "createdAt" ASC`, spaceIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var section SectionWithSpace
		var createdAt, updatedAt time.Time
		if err := rows.Scan(&section.ID, &section.Name, &section.Position, &createdAt, &updatedAt,
			&section.SpaceID); err != nil {
			return nil, err
		}
		section.CreatedAt = createdAt.UTC().Format(isoMillis)
		section.UpdatedAt = updatedAt.UTC().Format(isoMillis)
		sections = append(sections, section)
	}
	return sections, rows.Err()
}

// validateSection is BotSectionSchema's parse of a mapped row (packages/contracts/src/bots/
// bot.ts:110): `id: Id` is a nonempty string, `position` a nonnegative integer.
func validateSection(section Section) *orpc.Error {
	if section.ID == "" || section.Position < 0 {
		return shared.OutputInvalid()
	}
	return nil
}

// ValidateSections is z.array(BotSectionSchema).parse over a list: botSections.list's answer, and
// the sections inside SpaceNavigation and the app bootstrap.
func ValidateSections(sections []Section) *orpc.Error {
	for _, section := range sections {
		if failure := validateSection(section); failure != nil {
			return failure
		}
	}
	return nil
}
