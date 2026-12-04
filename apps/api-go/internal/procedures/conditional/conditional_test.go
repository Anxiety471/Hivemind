package conditional

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"reflect"
	"strings"
	"testing"

	"github.com/Anxiety471/Hivemind/apps/api-go/internal/db"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/effects"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/local"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/orpc"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/procedures/shared"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/tsoracle"
	"github.com/Anxiety471/Hivemind/apps/api-go/internal/validate"
)

const tool = "apps/api-go/tools/conditional-fixture.mts"

// TestFixturesAreCurrent regenerates both fixtures from TypeScript and requires the committed
// bytes to match: a reworded NOT_FOUND, a new analytics screen, a changed credit amount or input
// schema fails here until the Go side follows.
func TestFixturesAreCurrent(t *testing.T) {
	for _, entry := range []struct {
		args []string
		path string
	}{{nil, "testdata/conditional.json"}, {[]string{"cases"}, "testdata/conditional-cases.json"}} {
		out := tsoracle.Generate(t, tool, entry.args...)
		want, err := os.ReadFile(entry.path)
		if err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(out, want) {
			t.Errorf("%s is stale: regenerate it with\n  node_modules/.bin/tsx %s %s > apps/api-go/internal/procedures/conditional/%s",
				entry.path, tool, strings.Join(entry.args, " "), entry.path)
		}
	}
}

type caseGroup struct {
	Procedure string `json:"procedure"`
	Entries   []struct {
		Raw    *string `json:"raw"`
		Issues []any   `json:"issues"`
	} `json:"entries"`
}

var parsers = map[string]func(orpc.Input) []validate.Issue{
	"analytics.screen":                         AnalyticsScreenInput,
	"billing.status":                           BillingStatusInput,
	"billing.checkout":                         BillingCheckoutInput,
	"billing.portal":                           BillingPortalInput,
	"billing.selectFunding":                    SelectFundingInput,
	"billing.purchaseCredits":                  PurchaseCreditsInput,
	"billing.setMonthlyCredits":                SetMonthlyCreditsInput,
	"billing.changeTier":                       ChangeTierInput,
	"billing.claimReferral":                    ClaimReferralInput,
	"cloudComputers.setSize":                   SetSizeInput,
	"notifications.followWorkActivity":         FollowWorkActivityInput,
	"notifications.registerWorkActivityStarts": RegisterWorkActivityStartsInput,
}

// TestInputRefusalsMatchTheContractSchemas runs every generated raw input through the Go parser
// and requires the zod issue list TypeScript's own schema produced.
func TestInputRefusalsMatchTheContractSchemas(t *testing.T) {
	body, err := os.ReadFile("testdata/conditional-cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var groups []caseGroup
	if err := json.Unmarshal(body, &groups); err != nil {
		t.Fatal(err)
	}
	if len(groups) != len(parsers) {
		t.Fatalf("fixture has %d procedures, parsers cover %d", len(groups), len(parsers))
	}
	for _, group := range groups {
		parse, ok := parsers[group.Procedure]
		if !ok {
			t.Fatalf("no Go parser for %s", group.Procedure)
		}
		mismatches := 0
		for _, entry := range group.Entries {
			var input orpc.Input
			if entry.Raw != nil {
				input.Raw = json.RawMessage(*entry.Raw)
			}
			got := roundTrip(t, parse(input))
			want := roundTrip(t, entry.Issues)
			if !reflect.DeepEqual(got, want) {
				mismatches++
				if mismatches <= 5 {
					raw := "<none>"
					if entry.Raw != nil {
						raw = *entry.Raw
						if len(raw) > 200 {
							raw = raw[:200] + "..."
						}
					}
					t.Errorf("%s %s\n   go: %s\n   ts: %s", group.Procedure, raw, mustJSON(t, got), mustJSON(t, want))
				}
			}
		}
		if mismatches > 5 {
			t.Errorf("%s: %d more mismatches", group.Procedure, mismatches-5)
		}
		if len(group.Entries) < 30 {
			t.Errorf("%s: only %d corpus entries", group.Procedure, len(group.Entries))
		}
	}
}

func roundTrip(t *testing.T, value any) any {
	t.Helper()
	if issues, ok := value.([]validate.Issue); ok && issues == nil {
		return []any{}
	}
	body, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	var out any
	if err := json.Unmarshal(body, &out); err != nil {
		t.Fatal(err)
	}
	if out == nil {
		return []any{}
	}
	return out
}

func mustJSON(t *testing.T, value any) string {
	t.Helper()
	body, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return string(body)
}

func find(t *testing.T, config shared.ConditionalConfig, name string) local.Procedure {
	t.Helper()
	for _, procedure := range Procedures(config) {
		if procedure.Name == name {
			return procedure
		}
	}
	t.Fatalf("%s is not registered", name)
	return local.Procedure{}
}

func raw(text string) orpc.Input { return orpc.Input{Raw: json.RawMessage(text)} }

var (
	signedIn  = db.Actor{UserID: "user-1", SpaceID: "space-1", SessionID: "session-1"}
	tokenText = strings.Repeat("a", 64)
)

// every is each procedure with an input valid for it, the feature that turns it on, and the
// answer TypeScript gives while that feature is off.
var every = []struct {
	name  string
	input string
	on    shared.ConditionalConfig
	want  string
}{
	{"analytics.screen", `{"screen":"home","surface":"web"}`, shared.ConditionalConfig{AnalyticsActive: true}, `{"ok":true}`},
	{"cloudComputers.list", ``, shared.ConditionalConfig{BillingConfigured: true}, `null`},
	{"billing.selectFunding", `{"funding":"byok"}`, shared.ConditionalConfig{BillingConfigured: true}, ""},
	{"billing.purchaseCredits", `{"amountCents":2000,"monthly":false}`, shared.ConditionalConfig{BillingConfigured: true}, ""},
	{"billing.setMonthlyCredits", `{"amountCents":3000}`, shared.ConditionalConfig{BillingConfigured: true}, ""},
	{"billing.status", ``, shared.ConditionalConfig{BillingConfigured: true}, ""},
	{"billing.computerUsage", ``, shared.ConditionalConfig{BillingConfigured: true}, ""},
	{"billing.refresh", ``, shared.ConditionalConfig{BillingConfigured: true}, ""},
	{"billing.checkout", ``, shared.ConditionalConfig{BillingConfigured: true}, ""},
	{"billing.portal", ``, shared.ConditionalConfig{BillingConfigured: true}, ""},
	{"billing.endTrial", ``, shared.ConditionalConfig{BillingConfigured: true}, ""},
	{"billing.switchToYearly", ``, shared.ConditionalConfig{BillingConfigured: true}, ""},
	{"billing.changeTier", `{"tier":"pro"}`, shared.ConditionalConfig{BillingConfigured: true}, ""},
	{"billing.claimReferral", `{"code":"ABC"}`, shared.ConditionalConfig{BillingConfigured: true}, ""},
	{"cloudComputers.setSize", `{"computerId":"c1","size":"large"}`, shared.ConditionalConfig{BillingConfigured: true}, ""},
	{"paymentWallet.connect", ``, shared.ConditionalConfig{PaymentWalletProvider: "link"}, ""},
	{"notifications.followWorkActivity", `{"token":"` + tokenText + `"}`, shared.ConditionalConfig{WorkActivities: true}, `{"following":false}`},
	{"notifications.registerWorkActivityStarts", `{"token":"` + tokenText + `"}`, shared.ConditionalConfig{WorkActivities: true}, `{"ok":true}`},
}

func TestEveryProcedureIsRegisteredReadOnlyAndMayDecline(t *testing.T) {
	registered := map[string]local.Procedure{}
	for _, procedure := range Procedures(shared.ConditionalConfig{}) {
		if _, dup := registered[procedure.Name]; dup {
			t.Errorf("%s is registered twice", procedure.Name)
		}
		registered[procedure.Name] = procedure
	}
	if len(registered) != len(every) {
		t.Errorf("registered %d procedures, expected %d", len(registered), len(every))
	}
	for _, entry := range every {
		procedure, ok := registered[entry.name]
		if !ok {
			t.Errorf("%s is not registered", entry.name)
			continue
		}
		if !procedure.ReadOnly || !procedure.MayDecline || procedure.Serve == nil || procedure.Stream != nil {
			t.Errorf("%s: ReadOnly=%v MayDecline=%v", entry.name, procedure.ReadOnly, procedure.MayDecline)
		}
	}
}

// TestFeatureOffAnswersTypeScriptsConstant: with the feature off every procedure answers what the
// shipped handler does, for the fixture's own outcome and with no database.
func TestFeatureOffAnswersTypeScriptsConstant(t *testing.T) {
	for _, entry := range every {
		t.Run(entry.name, func(t *testing.T) {
			procedure := find(t, shared.ConditionalConfig{}, entry.name)
			output, failure := procedure.Serve(context.Background(), signedIn, raw2(entry.input))
			if entry.want == "" {
				want := data.Outcomes[entry.name].Error
				if failure == nil || want == nil || output != nil {
					t.Fatalf("output %v failure %+v, want the recorded error %+v", output, failure, want)
				}
				if failure.Code != want.Code || failure.Status != want.Status || failure.Message != want.Message {
					t.Fatalf("failure %+v, want %+v", failure, want)
				}
				return
			}
			if failure != nil {
				t.Fatalf("failure %+v", failure)
			}
			if got := mustJSON(t, output); got != entry.want {
				t.Fatalf("output %s, want %s", got, entry.want)
			}
		})
	}
}

func raw2(text string) orpc.Input {
	if text == "" {
		return orpc.Input{}
	}
	return raw(text)
}

// TestTypeScriptsWordsAreServed pins the three refusals' texts the harness will also compare.
func TestTypeScriptsWordsAreServed(t *testing.T) {
	billing := data.Outcomes["billing.status"].Error
	if billing == nil || billing.Code != "NOT_FOUND" || billing.Status != 404 || billing.Message != "Billing is not enabled" {
		t.Errorf("billing refusal = %+v", billing)
	}
	wallet := data.Outcomes["paymentWallet.connect"].Error
	if wallet == nil || wallet.Code != "NOT_FOUND" || wallet.Status != 404 || wallet.Message != "Not Found" {
		t.Errorf("wallet refusal = %+v", wallet)
	}
	for name, unauthorized := range data.Unauthorized {
		if unauthorized.Error == nil || unauthorized.Error.Code != "UNAUTHORIZED" || unauthorized.Error.Status != 401 ||
			unauthorized.Error.Message != "Unauthorized" {
			t.Errorf("%s unauthorized = %+v", name, unauthorized.Error)
		}
	}
}

// TestFeatureOnDeclinesBeforeAnything proves a decline reads no input and touches no service: the
// procedures are built over a nil database, an empty actor and a body that would otherwise be
// refused, and only ErrDecline comes back.
func TestFeatureOnDeclinesBeforeAnything(t *testing.T) {
	for _, entry := range every {
		for _, body := range []orpc.Input{{}, raw(`null`), raw(`{"unknownKey":1}`), raw(`not json`), raw2(entry.input)} {
			procedure := find(t, entry.on, entry.name)
			output, failure := procedure.Serve(context.Background(), db.Actor{}, body)
			if failure != local.ErrDecline || output != nil {
				t.Errorf("%s with %s: output %v failure %+v, want ErrDecline", entry.name, body.Raw, output, failure)
			}
		}
	}
}

// TestOnlyItsOwnFeatureDeclines: a switch for another feature changes nothing.
func TestOnlyItsOwnFeatureDeclines(t *testing.T) {
	others := map[string]shared.ConditionalConfig{
		"analytics.screen":                         {BillingConfigured: true, WorkActivities: true, PaymentWalletProvider: "link"},
		"cloudComputers.list":                      {AnalyticsActive: true, WorkActivities: true, PaymentWalletProvider: "link"},
		"billing.status":                           {AnalyticsActive: true, WorkActivities: true, PaymentWalletProvider: "link"},
		"paymentWallet.connect":                    {AnalyticsActive: true, BillingConfigured: true, WorkActivities: true},
		"notifications.followWorkActivity":         {AnalyticsActive: true, BillingConfigured: true, PaymentWalletProvider: "emulator"},
		"notifications.registerWorkActivityStarts": {AnalyticsActive: true, BillingConfigured: true, PaymentWalletProvider: "emulator"},
	}
	inputs := map[string]string{}
	for _, entry := range every {
		inputs[entry.name] = entry.input
	}
	for name, config := range others {
		procedure := find(t, config, name)
		_, failure := procedure.Serve(context.Background(), signedIn, raw2(inputs[name]))
		if failure == local.ErrDecline {
			t.Errorf("%s declined for another feature's switch", name)
		}
	}
}

func TestPaymentWalletProviders(t *testing.T) {
	for provider, declines := range map[string]bool{"": false, "none": false, "link": true, "emulator": true, "anything": true} {
		procedure := find(t, shared.ConditionalConfig{PaymentWalletProvider: provider}, "paymentWallet.connect")
		_, failure := procedure.Serve(context.Background(), signedIn, orpc.Input{})
		if declines != (failure == local.ErrDecline) {
			t.Errorf("provider %q: failure %+v, declines=%v", provider, failure, declines)
		}
		if !declines && (failure == nil || failure.Code != "NOT_FOUND") {
			t.Errorf("provider %q: failure %+v, want NOT_FOUND", provider, failure)
		}
	}
}

// TestBadInputIsTheZodRefusalWhileTheFeatureIsOff: the input schema runs before the constant.
func TestBadInputIsTheZodRefusalWhileTheFeatureIsOff(t *testing.T) {
	bad := map[string]string{
		"analytics.screen":                         `{"screen":"nope","surface":"web"}`,
		"billing.selectFunding":                    `{"funding":"x"}`,
		"billing.purchaseCredits":                  `{"amountCents":1,"monthly":false}`,
		"billing.setMonthlyCredits":                `{"amountCents":"2000"}`,
		"billing.status":                           `{"referralCode":""}`,
		"billing.checkout":                         `{"client":"web"}`,
		"billing.portal":                           `null`,
		"billing.changeTier":                       `{}`,
		"billing.claimReferral":                    `{"code":"` + strings.Repeat("x", 65) + `"}`,
		"cloudComputers.setSize":                   `{"computerId":"","size":"large"}`,
		"notifications.followWorkActivity":         `{"token":"` + strings.Repeat("a", 63) + `"}`,
		"notifications.registerWorkActivityStarts": `{}`,
	}
	for name, body := range bad {
		for _, actor := range []db.Actor{signedIn, {UserID: "user-1", SpaceID: "space-1"}} {
			procedure := find(t, shared.ConditionalConfig{}, name)
			output, failure := procedure.Serve(context.Background(), actor, raw(body))
			if output != nil || failure == nil || failure.Code != "BAD_REQUEST" || failure.Message != "Input validation failed" {
				t.Errorf("%s %s: output %v failure %+v, want the zod BAD_REQUEST", name, body, output, failure)
			}
		}
	}
}

// TestBodiesTypeScriptAccepts: the no-input procedures take any body, the optional-object ones take none.
func TestBodiesTypeScriptAccepts(t *testing.T) {
	for _, name := range []string{"cloudComputers.list", "paymentWallet.connect", "billing.computerUsage", "billing.refresh",
		"billing.endTrial", "billing.switchToYearly"} {
		for _, body := range []string{``, `null`, `1`, `"x"`, `[]`, `{"a":1}`} {
			_, failure := find(t, shared.ConditionalConfig{}, name).Serve(context.Background(), signedIn, raw2(body))
			if failure != nil && failure.Code == "BAD_REQUEST" {
				t.Errorf("%s %q: %+v", name, body, failure)
			}
		}
	}
	for _, name := range []string{"billing.status", "billing.checkout", "billing.portal"} {
		for _, body := range []string{``, `{}`, `{"unknown":1}`} {
			_, failure := find(t, shared.ConditionalConfig{}, name).Serve(context.Background(), signedIn, raw2(body))
			if failure == nil || failure.Code != "NOT_FOUND" {
				t.Errorf("%s %q: %+v, want NOT_FOUND", name, body, failure)
			}
		}
	}
}

// TestWorkActivitiesNeedASession: the session check follows the input parse and precedes the answer.
func TestWorkActivitiesNeedASession(t *testing.T) {
	anonymous := db.Actor{UserID: "user-1", SpaceID: "space-1"}
	for _, name := range []string{"notifications.followWorkActivity", "notifications.registerWorkActivityStarts"} {
		procedure := find(t, shared.ConditionalConfig{}, name)
		for _, body := range []string{`{"token":"` + tokenText + `"}`, `{"token":"` + strings.Repeat("F", 512) + `"}`} {
			output, failure := procedure.Serve(context.Background(), anonymous, raw(body))
			if output != nil || failure == nil || failure.Code != "UNAUTHORIZED" || failure.Status != 401 {
				t.Errorf("%s without a session: %v %+v", name, output, failure)
			}
			_, failure = procedure.Serve(context.Background(), signedIn, raw(body))
			if failure != nil {
				t.Errorf("%s with a session: %+v", name, failure)
			}
		}
	}
	// followWorkActivity answers the same with no token.
	follow := find(t, shared.ConditionalConfig{}, "notifications.followWorkActivity")
	for _, body := range []string{`{}`, `{"other":1}`} {
		output, failure := follow.Serve(context.Background(), signedIn, raw(body))
		if failure != nil || mustJSON(t, output) != `{"following":false}` {
			t.Errorf("follow %s: %v %+v", body, output, failure)
		}
		if _, failure = follow.Serve(context.Background(), anonymous, raw(body)); failure == nil || failure.Code != "UNAUTHORIZED" {
			t.Errorf("follow %s without a session: %+v", body, failure)
		}
	}
}

// TestTokenBoundaries: 64..512 hex digits of either case.
func TestTokenBoundaries(t *testing.T) {
	for length, ok := range map[int]bool{63: false, 64: true, 65: true, 200: true, 201: true, 511: true, 512: true, 513: false} {
		for _, name := range []string{"notifications.followWorkActivity", "notifications.registerWorkActivityStarts"} {
			_, failure := find(t, shared.ConditionalConfig{}, name).Serve(context.Background(), signedIn,
				raw(`{"token":"`+strings.Repeat("aB0", 200)[:length]+`"}`))
			if ok != (failure == nil) {
				t.Errorf("%s with %d digits: %+v", name, length, failure)
			}
		}
	}
}

// TestNothingIsAudited: TypeScript's audit trail names paymentWallet.connect only, and that
// procedure answers NOT_FOUND here, which the server never records (a security event follows a
// procedure that returned). None of these procedures is audited, publishes a roster change or a
// Space change in this build either, so an answer from here records nothing.
func TestNothingIsAudited(t *testing.T) {
	for _, entry := range every {
		if _, audited := effects.SecurityEventFor(entry.name, map[string]any{}, signedIn); audited {
			t.Errorf("%s is audited by the Go effects layer", entry.name)
		}
		if _, changed := effects.RosterChangeFor(entry.name, signedIn, map[string]any{}, nil); changed {
			t.Errorf("%s publishes a roster change", entry.name)
		}
		if kinds := effects.SpaceChangesFor(entry.name); len(kinds) != 0 {
			t.Errorf("%s publishes Space changes %v", entry.name, kinds)
		}
	}
}
