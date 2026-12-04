// Package conditional ports the procedures TypeScript answers with a constant, or a fixed refusal,
// only while a feature is off, and hands to the feature's own code when it is on (Lane U):
//
//	analytics.screen                          {ok:true}: no product analytics client
//	cloudComputers.list                       null: no billing (routes/account.ts:118-120)
//	billing.* (12), cloudComputers.setSize    NOT_FOUND "Billing is not enabled": no billing
//	                                          (routes/account.ts:121-186, requireBilling at :735)
//	paymentWallet.connect                     NOT_FOUND: no wallet provider (routes/payment-wallet.ts:28)
//	notifications.followWorkActivity          {following:false}: no Live Activity push key
//	notifications.registerWorkActivityStarts  {ok:true}: no Live Activity push key (routes/account.ts:534-558)
//
// The deployment this answers is shared.ConditionalConfig's zero value. With the feature on, the
// request is DECLINED to TypeScript before any input is read, so TypeScript's own validation,
// side effects and errors apply untouched. Nothing here reads the database.
//
// Every answer is TypeScript-originated: testdata/conditional.json is written by
// tools/conditional-fixture.mts, which builds the shipped route handlers over a deployment
// without the optional services and records what each returns or throws (the NOT_FOUND text, the
// UNAUTHORIZED, the outputs) plus the enums the input schemas list. TestFixturesAreCurrent pins it,
// and testdata/conditional-cases.json proves every input parser against the real zod issues.
package conditional

import (
	"context"
	_ "embed"
	"encoding/json"
	"fmt"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/local"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/validate"
)

//go:embed testdata/conditional.json
var fixtureJSON []byte

// outcome is what a shipped handler returned or threw.
type outcome struct {
	Output json.RawMessage `json:"output"`
	Error  *struct {
		Code    string `json:"code"`
		Status  int    `json:"status"`
		Message string `json:"message"`
	} `json:"error"`
}

// answer is the handler's response: its output, or the ORPCError it threw.
func (o outcome) answer() (any, *orpc.Error) {
	if o.Error != nil {
		return nil, orpc.New(o.Error.Code, o.Error.Status, o.Error.Message)
	}
	if len(o.Output) == 0 {
		return json.RawMessage("null"), nil
	}
	return o.Output, nil
}

type fixture struct {
	Outcomes      map[string]outcome `json:"outcomes"`
	Unauthorized  map[string]outcome `json:"unauthorized"`
	Screens       []string           `json:"screens"`
	Surfaces      []string           `json:"surfaces"`
	PlanLayouts   []string           `json:"planLayouts"`
	Intervals     []string           `json:"intervals"`
	Tiers         []string           `json:"tiers"`
	ComputerSizes []string           `json:"computerSizes"`
	CreditAmounts []int              `json:"creditAmounts"`
}

var data = func() fixture {
	var loaded fixture
	if err := json.Unmarshal(fixtureJSON, &loaded); err != nil {
		panic(fmt.Sprintf("conditional fixture is unreadable: %v", err))
	}
	if len(loaded.Outcomes) == 0 || len(loaded.Screens) == 0 || len(loaded.Surfaces) == 0 ||
		len(loaded.PlanLayouts) == 0 || len(loaded.Intervals) == 0 || len(loaded.Tiers) == 0 ||
		len(loaded.ComputerSizes) == 0 || len(loaded.CreditAmounts) == 0 {
		panic("conditional fixture is missing a list: regenerate it with tools/conditional-fixture.mts")
	}
	return loaded
}()

// Billing is the set of procedures that answer NOT_FOUND while billing is off, with the schema
// each parses its input with first (nil: the procedure takes none, and any body is accepted).
var billing = []struct {
	Name  string
	Parse func(orpc.Input) []validate.Issue
}{
	{"billing.selectFunding", SelectFundingInput},
	{"billing.purchaseCredits", PurchaseCreditsInput},
	{"billing.setMonthlyCredits", SetMonthlyCreditsInput},
	{"billing.status", BillingStatusInput},
	{"billing.computerUsage", nil},
	{"billing.refresh", nil},
	{"billing.checkout", BillingCheckoutInput},
	{"billing.portal", BillingPortalInput},
	{"billing.endTrial", nil},
	{"billing.switchToYearly", nil},
	{"billing.changeTier", ChangeTierInput},
	{"billing.claimReferral", ClaimReferralInput},
	{"cloudComputers.setSize", SetSizeInput},
}

// outcomeOf is a procedure's recorded answer while its feature is off.
func outcomeOf(procedure string) outcome {
	recorded, ok := data.Outcomes[procedure]
	if !ok {
		panic("conditional fixture has no answer for " + procedure)
	}
	return recorded
}

// refuse parses input with parse (nil: no schema) and returns the zod refusal, if any.
func refuse(parse func(orpc.Input) []validate.Issue, input orpc.Input) *orpc.Error {
	if parse == nil {
		return nil
	}
	if issues := parse(input); issues != nil {
		return validate.Fail(issues)
	}
	return nil
}

// Procedures is the Lane U conditional constants for one deployment. Each is read-only and may
// decline; a decline happens before the input is looked at.
func Procedures(config shared.ConditionalConfig) []local.Procedure {
	var procedures []local.Procedure
	add := func(name string, serve func(context.Context, db.Actor, orpc.Input) (any, *orpc.Error)) {
		procedures = append(procedures, local.Procedure{Name: name, ReadOnly: true, MayDecline: true, Serve: serve})
	}

	// analytics.screen: the handler records through deps.analytics?.capture and answers {ok:true}.
	screen := outcomeOf("analytics.screen")
	add("analytics.screen", func(_ context.Context, _ db.Actor, input orpc.Input) (any, *orpc.Error) {
		if config.AnalyticsActive {
			return nil, local.ErrDecline
		}
		if failure := refuse(AnalyticsScreenInput, input); failure != nil {
			return nil, failure
		}
		return screen.answer()
	})

	// cloudComputers.list: `(await deps.billing?.cloudComputers(actor)) ?? null`; it has no input
	// schema, so any body is accepted.
	list := outcomeOf("cloudComputers.list")
	add("cloudComputers.list", func(context.Context, db.Actor, orpc.Input) (any, *orpc.Error) {
		if config.BillingConfigured {
			return nil, local.ErrDecline
		}
		return list.answer()
	})

	for _, entry := range billing {
		refusal := outcomeOf(entry.Name)
		parse := entry.Parse
		add(entry.Name, func(_ context.Context, _ db.Actor, input orpc.Input) (any, *orpc.Error) {
			if config.BillingConfigured {
				return nil, local.ErrDecline
			}
			// requireBilling runs inside the handler, after oRPC has parsed the input.
			if failure := refuse(parse, input); failure != nil {
				return nil, failure
			}
			return refusal.answer()
		})
	}

	// paymentWallet.connect: `if (!deps.paymentWallet) throw new ORPCError("NOT_FOUND")`. It takes
	// no input. The wallet's own errors and its audit event belong to TypeScript, so any provider
	// (and one this process cannot name) declines. A NOT_FOUND records nothing: the audit event
	// of paymentWallet.connect is written only for a procedure that returned.
	connect := outcomeOf("paymentWallet.connect")
	add("paymentWallet.connect", func(context.Context, db.Actor, orpc.Input) (any, *orpc.Error) {
		if provider := config.PaymentWalletProvider; provider != "" && provider != "none" {
			return nil, local.ErrDecline
		}
		return connect.answer()
	})

	// The two Live Activity procedures: with no push key (deps.workActivities undefined) the
	// session check comes first, then a fixed answer whatever the token.
	for _, entry := range []struct {
		name  string
		parse func(orpc.Input) []validate.Issue
	}{
		{"notifications.followWorkActivity", FollowWorkActivityInput},
		{"notifications.registerWorkActivityStarts", RegisterWorkActivityStartsInput},
	} {
		answer := outcomeOf(entry.name)
		unauthorized, ok := data.Unauthorized[entry.name]
		if !ok || unauthorized.Error == nil {
			panic("conditional fixture has no UNAUTHORIZED for " + entry.name)
		}
		parse := entry.parse
		add(entry.name, func(_ context.Context, actor db.Actor, input orpc.Input) (any, *orpc.Error) {
			if config.WorkActivities {
				return nil, local.ErrDecline
			}
			if failure := refuse(parse, input); failure != nil {
				return nil, failure
			}
			if actor.SessionID == "" {
				return unauthorized.answer()
			}
			return answer.answer()
		})
	}
	return procedures
}
