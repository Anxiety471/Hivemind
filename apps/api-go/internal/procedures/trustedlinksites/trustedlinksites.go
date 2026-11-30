// Package trustedlinksites ports trustedLinkSites.list, trust and remove. trust names the site
// with internal/publicsuffix, the byte-exact port of the WHATWG URL parse and the tldts suffix
// list that TypeScript's urlSite uses.
package trustedlinksites

import (
	"context"

	"github.com/jackc/pgx/v5"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/effects"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/publicsuffix"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/validate"
)

const maxSiteLength = 253

// List implements trustedLinkSites.list: the actor's own sites, sorted by the
// database collation exactly as Prisma's orderBy does. The trusted_link_sites
// policy keys on app.user_id, which the tenant transaction sets.
func List(ctx context.Context, database *db.DB, actor db.Actor) ([]string, *orpc.Error) {
	sites := []string{}
	err := database.Tenant(ctx, actor, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT site FROM trusted_link_sites WHERE "userId" = $1 ORDER BY site ASC`, actor.UserID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var site string
			if err := rows.Scan(&site); err != nil {
				return err
			}
			sites = append(sites, site)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, shared.Failure(err)
	}
	return sites, nil
}

// Trust implements trustedLinkSites.trust (routes/account.ts:346-355): the server names the site
// of the link, so the list only ever holds sites. A link that is not http(s) is BAD_REQUEST. The
// insert is createMany with skipDuplicates, so trusting a site twice succeeds and keeps the row.
func Trust(ctx context.Context, database *db.DB, actor db.Actor, input orpc.Input) (map[string]any, *orpc.Error) {
	object, issues := validate.Decode(input.Raw, nil)
	if issues != nil {
		return nil, validate.Fail(issues)
	}
	link, issues := validate.String(validate.Path{"url"}, object.Field("url"), validate.StringRules{Min: 1, Max: 8192})
	if issues != nil {
		return nil, validate.Fail(issues)
	}
	site, ok := publicsuffix.URLSite(link)
	if !ok || site == "" {
		return nil, orpc.BadRequest("Not a web link.")
	}
	err := database.Tenant(ctx, actor, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO trusted_link_sites (id, "userId", site) VALUES ($1, $2, $3)
			ON CONFLICT ("userId", site) DO NOTHING`, db.Data(effects.NewID(), actor.UserID, site)...)
		return err
	})
	if err != nil {
		return nil, shared.Failure(err)
	}
	return map[string]any{"site": site}, nil
}

// Remove implements trustedLinkSites.remove; removing an absent site succeeds.
func Remove(ctx context.Context, database *db.DB, actor db.Actor, input orpc.Input) (map[string]any, *orpc.Error) {
	site, invalid := parseRemove(input)
	if invalid != nil {
		return nil, invalid
	}
	err := database.Tenant(ctx, actor, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `DELETE FROM trusted_link_sites WHERE "userId" = $1 AND site = $2`, actor.UserID, site)
		return err
	})
	if err != nil {
		return nil, shared.Failure(err)
	}
	return map[string]any{"ok": true}, nil
}

// parseRemove mirrors z.object({ site: z.string().min(1).max(253) }), reading the body with the
// shared decoder so a type issue names the value the way zod does (1e400 is "Infinity").
func parseRemove(input orpc.Input) (string, *orpc.Error) {
	object, issues := validate.Decode(input.Raw, nil)
	if issues != nil {
		return "", validate.Fail(issues)
	}
	site, issues := validate.String(validate.Path{"site"}, object.Field("site"),
		validate.StringRules{Min: 1, Max: maxSiteLength})
	if issues != nil {
		return "", validate.Fail(issues)
	}
	return site, nil
}
