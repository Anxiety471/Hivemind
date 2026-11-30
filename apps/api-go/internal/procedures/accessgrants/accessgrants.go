// Package accessgrants ports accessGrants.list, create and revoke (apps/api/src/routes/account.ts:
// 188-200 over apps/api/src/auth/access-grants.ts): an operator's grants of model credits or free
// months, claimed by the address's owner when they join an organization.
//
// Every call is gated by requireGrantAdmin (account.ts:740): the caller's verified address must be in
// RAKAZO_ADMIN_EMAILS (FORBIDDEN "Admins only"), and the deployment must have model credits
// (NOT_FOUND "Model credits are not enabled"). Model credits are on exactly when billing is
// configured: Stripe's secrets, or the billing emulator outside production.
package accessgrants

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/effects"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/publicsuffix"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/validate"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/wtf8"
)

const listLimit = 200

//go:embed testdata/email.json
var emailFixture []byte

// emailPattern is the grammar zod's .email() applies, read from the generated fixture (as
// JavaScript prints the regular expression) and compiled for RE2: the class and group syntax it
// uses means the same in both.
var emailPattern, emailSource = func() (*regexp.Regexp, string) {
	var fixture struct {
		EmailPattern string `json:"emailPattern"`
	}
	if err := json.Unmarshal(emailFixture, &fixture); err != nil {
		panic(fmt.Sprintf("accessgrants email fixture is unreadable: %v", err))
	}
	source := strings.TrimSuffix(strings.TrimPrefix(fixture.EmailPattern, "/"), "/")
	return regexp.MustCompile(source), fixture.EmailPattern
}()

// Grant is AccessGrantSchema's wire shape.
type Grant struct {
	ID          string  `json:"id"`
	Email       string  `json:"email"`
	CreditCents int     `json:"creditCents"`
	FreeMonths  int     `json:"freeMonths"`
	CreatedBy   *string `json:"createdBy"`
	Status      string  `json:"status"`
	CreatedAt   string  `json:"createdAt"`
	AppliedAt   *string `json:"appliedAt"`
}

type createInput struct {
	Email       string
	CreditCents int64
	FreeMonths  int64
}

// parseCreate is AccessGrantInputSchema: the address is trimmed and lower-cased before its
// length and grammar are checked, the amounts default to 0, and the refinement runs only when the
// fields parsed.
func parseCreate(raw orpc.Input) (createInput, []validate.Issue) {
	object, issues := validate.Decode(raw.Raw, nil)
	if issues != nil {
		return createInput{}, issues
	}
	var found []validate.Issue
	// aborted is a field zod could not read at all (a type issue): the object's refinement does
	// not run over it. A bound or grammar issue leaves the value in place and the refinement runs.
	aborted := false
	path := validate.Path{"email"}
	var email string
	if text, ok := object.Field("email").(string); ok {
		email = publicsuffix.LowerJS(validate.JSTrim(text))
		if !wtf8.ZodMaxPass(email, 254) {
			found = append(found, validate.Issue{
				"origin": "string", "code": "too_big", "maximum": 254, "inclusive": true,
				"path": path.Raw(), "message": "Too big: expected string to have <=254 characters",
			})
		}
		if !emailPattern.MatchString(email) {
			found = append(found, validate.Issue{
				"origin": "string", "code": "invalid_format", "format": "email", "pattern": emailSource,
				"path": path.Raw(), "message": "Invalid email address",
			})
		}
	} else {
		_, problems := validate.String(path, object.Field("email"), validate.StringRules{Max: 254})
		found = append(found, problems...)
		aborted = true
	}
	amount := func(key string, max float64) float64 {
		value := object.Field(key)
		if value == validate.Undefined {
			return 0
		}
		parsed, problems := validate.Integer(validate.Path{key}, value,
			validate.NumberRules{Min: validate.Float(0), Max: validate.Float(max)})
		found = append(found, problems...)
		if problems == nil {
			return float64(parsed)
		}
		for _, problem := range problems {
			if problem["code"] == "invalid_type" {
				aborted = true
			}
		}
		number, _ := value.(json.Number)
		out, _ := number.Float64()
		return out
	}
	credit := amount("creditCents", 100000)
	months := amount("freeMonths", 12)
	if !aborted && credit <= 0 && months <= 0 {
		found = append(found, validate.Issue{
			"code": "custom", "path": validate.Path{}.Raw(), "message": "Grant credits, free months, or both",
		})
	}
	if found != nil {
		return createInput{}, found
	}
	return createInput{Email: email, CreditCents: int64(credit), FreeMonths: int64(months)}, nil
}

func requireGrantAdmin(ctx context.Context, database *db.DB, deployment shared.Deployment, actor db.Actor) *orpc.Error {
	admin, err := shared.ActorIsAdmin(ctx, database, deployment, actor)
	if err != nil {
		return shared.Failure(err)
	}
	if !admin {
		return orpc.Forbidden("Admins only")
	}
	if !deployment.Me.BillingConfigured {
		return orpc.NotFound("Model credits are not enabled")
	}
	return nil
}

const grantColumns = `g.id, g.email, g."creditCents", g."freeMonths", u.email, g."revokedAt", g."appliedAt", g."createdAt"`

// scan reads a grant row joined to its creator. The join runs under the caller's row-level
// security like Prisma's nested select: a creator the caller cannot read is a null createdBy.
func scan(row pgx.Row) (Grant, error) {
	var grant Grant
	var revoked, applied *time.Time
	var created time.Time
	if err := row.Scan(&grant.ID, &grant.Email, &grant.CreditCents, &grant.FreeMonths, &grant.CreatedBy,
		&revoked, &applied, &created); err != nil {
		return Grant{}, err
	}
	switch {
	case revoked != nil:
		grant.Status = "revoked"
	case applied != nil:
		grant.Status = "applied"
	default:
		grant.Status = "pending"
	}
	grant.CreatedAt = shared.ISO(created)
	grant.AppliedAt = shared.ISOOrNil(applied)
	return grant, nil
}

const fromGrants = ` FROM access_grants g LEFT JOIN "user" u ON u.id = g."createdById"`

// List implements accessGrants.list: the newest 200 grants.
func List(ctx context.Context, database *db.DB, deployment shared.Deployment, actor db.Actor) (any, *orpc.Error) {
	if failure := requireGrantAdmin(ctx, database, deployment, actor); failure != nil {
		return nil, failure
	}
	grants := []Grant{}
	err := database.Tenant(ctx, actor, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT `+grantColumns+fromGrants+` ORDER BY g."createdAt" DESC LIMIT $1`, listLimit)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			grant, err := scan(rows)
			if err != nil {
				return err
			}
			grants = append(grants, grant)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, shared.Failure(err)
	}
	return grants, nil
}

// Create implements accessGrants.create: the input is validated, then the gate, then one insert.
func Create(ctx context.Context, database *db.DB, deployment shared.Deployment, actor db.Actor, raw orpc.Input) (any, *orpc.Error) {
	input, issues := parseCreate(raw)
	if issues != nil {
		return nil, validate.Fail(issues)
	}
	if failure := requireGrantAdmin(ctx, database, deployment, actor); failure != nil {
		return nil, failure
	}
	var grant Grant
	err := database.Tenant(ctx, actor, func(tx pgx.Tx) error {
		id := effects.NewID()
		if _, err := tx.Exec(ctx, `INSERT INTO access_grants (id, email, "creditCents", "freeMonths", "createdById", "createdAt")
			VALUES ($1, $2, $3, $4, $5, $6)`,
			db.Data(id, input.Email, input.CreditCents, input.FreeMonths, actor.UserID, time.Now().UTC().Truncate(time.Millisecond))...); err != nil {
			return err
		}
		var err error
		grant, err = scan(tx.QueryRow(ctx, `SELECT `+grantColumns+fromGrants+` WHERE g.id = $1`, id))
		return err
	})
	if err != nil {
		return nil, shared.Failure(err)
	}
	return grant, nil
}

// Revoke implements accessGrants.revoke (access-grants.ts:50-60): a grant nobody has claimed is
// revoked; revoking a revoked one answers it again; a claimed one is a CONFLICT.
func Revoke(ctx context.Context, database *db.DB, deployment shared.Deployment, actor db.Actor, raw orpc.Input) (any, *orpc.Error) {
	values, failure := shared.IDFields(raw, "id")
	if failure != nil {
		return nil, failure
	}
	if failure := requireGrantAdmin(ctx, database, deployment, actor); failure != nil {
		return nil, failure
	}
	var grant Grant
	var count int64
	var revokedAt *time.Time
	err := database.Tenant(ctx, actor, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `UPDATE access_grants SET "revokedAt" = $2
			WHERE id = $1 AND "organizationId" IS NULL AND "revokedAt" IS NULL`,
			append([]any{values["id"]}, db.Data(time.Now().UTC().Truncate(time.Millisecond))...)...)
		if err != nil {
			return err
		}
		count = tag.RowsAffected()
		grant, err = scan(tx.QueryRow(ctx, `SELECT `+grantColumns+fromGrants+` WHERE g.id = $1`, values["id"]))
		if err != nil {
			return err
		}
		if grant.Status == "revoked" {
			revokedAt = new(time.Time)
		}
		return nil
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, orpc.NotFound("Grant not found")
	}
	if err != nil {
		return nil, shared.Failure(err)
	}
	if count == 0 && revokedAt == nil {
		return nil, orpc.Conflict("Already applied")
	}
	return grant, nil
}
